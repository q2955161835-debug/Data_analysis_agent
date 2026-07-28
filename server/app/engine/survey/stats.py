"""问卷统计核心：纯函数集合，输入 pandas 对象，输出 dict/DataFrame，不做任何 IO。"""

import logging
import math

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats as scipy_stats
from statsmodels.stats.outliers_influence import variance_inflation_factor

logger = logging.getLogger(__name__)


def _finite(value: float) -> float | None:
    """将 NaN/inf 归一为 None，避免退化输入（单人分组、常量列、n<3 等）产生的
    非有限浮点数泄漏到返回 dict——下游 JSON 序列化（json.dumps allow_nan=False）
    遇到 NaN/inf 会直接抛异常导致响应 500。"""
    v = float(value)
    return v if math.isfinite(v) else None


def cronbach_alpha(items: pd.DataFrame) -> float:
    data = items.dropna()
    k = data.shape[1]
    if k < 2 or len(data) < 3:
        raise ValueError("信度分析至少需要 2 个条目和 3 条有效记录")
    total_var = data.sum(axis=1).var(ddof=1)
    if total_var == 0:
        # 条目总分方差完全退化：α 数学上未定义（分母为 0）。不能返回 0.0——
        # 0.0 是一个有限值，会被 chain.py 的 _safe_float 当作"计算成功"，既不
        # 触发 alpha is None 的告警分支，也不进入 except 告警分支，导致报告
        # 把"未定义"误呈现为"信度偏低"这一具体结论。抛异常与"条目/记录不足"
        # 的既有异常路径保持一致，chain.py 的 except 分支会自动记入 warnings。
        raise ValueError("条目总分方差为 0，无法计算信度")
    return k / (k - 1) * (1 - data.var(ddof=1).sum() / total_var)


def profile(df: pd.DataFrame) -> dict:
    """样本概况：行数/列数，以及每列 dtype 与缺失数。"""
    return {
        "n_rows": int(df.shape[0]),
        "n_cols": int(df.shape[1]),
        "columns": [
            {
                "name": str(col),
                "dtype": str(df[col].dtype),
                "missing": int(df[col].isna().sum()),
            }
            for col in df.columns
        ],
    }


def descriptives(df: pd.DataFrame, cols: list[str]) -> pd.DataFrame:
    """数值列描述性统计：count/mean/std/min/max/skew/kurtosis，索引为列名。"""
    data = df[cols]
    return pd.DataFrame(
        {
            "count": data.count(),
            "mean": data.mean(),
            "std": data.std(ddof=1),
            "min": data.min(),
            "max": data.max(),
            "skew": data.skew(),
            "kurtosis": data.kurtosis(),
        }
    )


def normality(series: pd.Series) -> dict:
    """Shapiro-Wilk 正态性检验，n>5000 时固定种子抽样 5000 条。"""
    data = series.dropna().to_numpy()
    if len(data) > 5000:
        rng = np.random.default_rng(42)
        idx = rng.choice(len(data), size=5000, replace=False)
        data = data[idx]
    stat, p = scipy_stats.shapiro(data)
    p_value = float(p)
    normal = bool(p_value > 0.05) if math.isfinite(p_value) else False
    return {"stat": _finite(stat), "p": _finite(p_value), "normal": normal}


def group_test(df: pd.DataFrame, dv: str, group: str) -> dict:
    """两组用 t 检验（levene 决定 equal_var），多组用单因素方差分析。"""
    data = df[[dv, group]].dropna()
    grouped = data.groupby(group)[dv]
    names = list(grouped.groups.keys())
    samples = [grouped.get_group(name).to_numpy(dtype=float) for name in names]
    if len(samples) < 2:
        raise ValueError("差异检验至少需要两个有效分组")
    if any(len(sample) < 2 for sample in samples):
        raise ValueError("每个分组至少需要两条有效记录")
    if sum(len(sample) for sample in samples) - len(samples) <= 0:
        raise ValueError("差异检验的残差自由度不足")
    group_stats = [
        {
            "name": str(name),
            "n": int(len(sample)),
            "mean": _finite(sample.mean()),
            "std": _finite(sample.std(ddof=1)),
        }
        for name, sample in zip(names, samples)
    ]
    levene_stat, levene_p = scipy_stats.levene(*samples)
    levene_p_value = float(levene_p)

    if len(samples) == 2:
        equal_var = math.isfinite(levene_p_value) and levene_p_value > 0.05
        t_result = scipy_stats.ttest_ind(samples[0], samples[1], equal_var=equal_var)
        stat, p = t_result.statistic, t_result.pvalue
        # equal_var=True 时自由度为合并方差自由度 n1+n2-2（整数）；equal_var=False
        # 时 scipy 返回 Welch-Satterthwaite 自由度（通常为小数）——两者都必须取
        # scipy 结果对象自带的 .df，不能硬编码 n1+n2-2，否则 Welch 分支下报告
        # 正文里的 t(df) 与 scipy 实际使用的自由度不一致，是错误的 APA 陈述。
        df_value = t_result.df
        n1, n2 = len(samples[0]), len(samples[1])
        s1, s2 = samples[0].std(ddof=1), samples[1].std(ddof=1)
        denom = n1 + n2 - 2
        pooled_std = math.sqrt(((n1 - 1) * s1**2 + (n2 - 1) * s2**2) / denom) if denom > 0 else float("nan")
        if not math.isfinite(pooled_std):
            effect_size = float("nan")
        elif pooled_std == 0:
            # 两组标准差合并为 0（组内无波动）时，Cohen's d 只有在均值也相等时才是
            # 良定义的 0；均值不同则效应量未定义（分母为 0），不能报 0.0——那会与
            # 同一响应里可能极显著的 p 值自相矛盾（"差异显著" 却 "效应量为 0"）。
            effect_size = 0.0 if samples[0].mean() == samples[1].mean() else float("nan")
        else:
            effect_size = (samples[0].mean() - samples[1].mean()) / pooled_std
        return {
            "method": "t 检验",
            "levene_p": _finite(levene_p_value),
            "stat": _finite(stat),
            "p": _finite(p),
            "df": _finite(df_value),
            "effect_size": _finite(effect_size),
            "effect_name": "Cohen's d",
            "groups": group_stats,
        }

    stat, p = scipy_stats.f_oneway(*samples)
    grand_mean = data[dv].mean()
    ss_between = sum(len(s) * (s.mean() - grand_mean) ** 2 for s in samples)
    ss_total = float(((data[dv] - grand_mean) ** 2).sum())
    eta_sq = ss_between / ss_total if ss_total else None
    return {
        "method": "ANOVA",
        "levene_p": _finite(levene_p_value),
        "stat": _finite(stat),
        "p": _finite(p),
        "effect_size": None if eta_sq is None else _finite(eta_sq),
        "effect_name": "eta²",
        "groups": group_stats,
    }


def correlations(df: pd.DataFrame, cols: list[str]) -> list[dict]:
    """两两 pearsonr。"""
    result = []
    for i in range(len(cols)):
        for j in range(i + 1, len(cols)):
            x, y = cols[i], cols[j]
            pair = df[[x, y]].replace([np.inf, -np.inf], np.nan).dropna()
            if len(pair) < 2 or pair[x].nunique() < 2 or pair[y].nunique() < 2:
                result.append({"x": x, "y": y, "r": None, "p": None})
                continue
            try:
                r, p = scipy_stats.pearsonr(pair[x], pair[y])
            except Exception:  # noqa: BLE001 - 单个无效 pair 不得中断其他相关结果
                logger.exception("相关分析变量对计算失败: %s / %s", x, y)
                result.append({"x": x, "y": y, "r": None, "p": None})
                continue
            result.append({"x": x, "y": y, "r": _finite(r), "p": _finite(p)})
    return result


def ols_regression(df: pd.DataFrame, dv: str, ivs: list[str]) -> dict:
    """statsmodels OLS（含常数项），附 VIF；单自变量时 VIF 记 1.0。"""
    data = df[[dv, *ivs]].dropna()
    x = sm.add_constant(data[ivs])
    y = data[dv]
    model = sm.OLS(y, x).fit()

    if len(ivs) > 1:
        vifs = {
            name: float(variance_inflation_factor(x.values, idx))
            for idx, name in enumerate(x.columns)
            if name != "const"
        }
    else:
        vifs = {ivs[0]: 1.0}

    coefs = [
        {
            "name": name,
            "coef": _finite(model.params[name]),
            "se": _finite(model.bse[name]),
            "t": _finite(model.tvalues[name]),
            "p": _finite(model.pvalues[name]),
            "vif": None if name == "const" else _finite(vifs.get(name, 1.0)),
        }
        for name in x.columns
    ]

    return {
        "n": int(model.nobs),
        "r2": _finite(model.rsquared),
        "adj_r2": _finite(model.rsquared_adj),
        "f_p": _finite(model.f_pvalue),
        "coefs": coefs,
    }
