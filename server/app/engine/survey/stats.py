"""问卷统计核心：纯函数集合，输入 pandas 对象，输出 dict/DataFrame，不做任何 IO。"""

import math

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy import stats as scipy_stats
from statsmodels.stats.outliers_influence import variance_inflation_factor


def cronbach_alpha(items: pd.DataFrame) -> float:
    data = items.dropna()
    k = data.shape[1]
    if k < 2 or len(data) < 3:
        raise ValueError("信度分析至少需要 2 个条目和 3 条有效记录")
    total_var = data.sum(axis=1).var(ddof=1)
    if total_var == 0:
        return 0.0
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
    return {"stat": float(stat), "p": float(p), "normal": bool(p > 0.05)}


def group_test(df: pd.DataFrame, dv: str, group: str) -> dict:
    """两组用 t 检验（levene 决定 equal_var），多组用单因素方差分析。"""
    data = df[[dv, group]].dropna()
    grouped = data.groupby(group)[dv]
    names = list(grouped.groups.keys())
    samples = [grouped.get_group(name).to_numpy(dtype=float) for name in names]
    group_stats = [
        {
            "name": str(name),
            "n": int(len(sample)),
            "mean": float(sample.mean()),
            "std": float(sample.std(ddof=1)),
        }
        for name, sample in zip(names, samples)
    ]
    levene_stat, levene_p = scipy_stats.levene(*samples)

    if len(samples) == 2:
        equal_var = levene_p > 0.05
        stat, p = scipy_stats.ttest_ind(samples[0], samples[1], equal_var=equal_var)
        n1, n2 = len(samples[0]), len(samples[1])
        s1, s2 = samples[0].std(ddof=1), samples[1].std(ddof=1)
        pooled_std = math.sqrt(((n1 - 1) * s1**2 + (n2 - 1) * s2**2) / (n1 + n2 - 2))
        effect_size = (samples[0].mean() - samples[1].mean()) / pooled_std if pooled_std else 0.0
        return {
            "method": "t 检验",
            "levene_p": float(levene_p),
            "stat": float(stat),
            "p": float(p),
            "effect_size": float(effect_size),
            "effect_name": "Cohen's d",
            "groups": group_stats,
        }

    stat, p = scipy_stats.f_oneway(*samples)
    grand_mean = data[dv].mean()
    ss_between = sum(len(s) * (s.mean() - grand_mean) ** 2 for s in samples)
    ss_total = float(((data[dv] - grand_mean) ** 2).sum())
    eta_sq = ss_between / ss_total if ss_total else 0.0
    return {
        "method": "ANOVA",
        "levene_p": float(levene_p),
        "stat": float(stat),
        "p": float(p),
        "effect_size": float(eta_sq),
        "effect_name": "eta²",
        "groups": group_stats,
    }


def correlations(df: pd.DataFrame, cols: list[str]) -> list[dict]:
    """两两 pearsonr。"""
    result = []
    for i in range(len(cols)):
        for j in range(i + 1, len(cols)):
            x, y = cols[i], cols[j]
            pair = df[[x, y]].dropna()
            r, p = scipy_stats.pearsonr(pair[x], pair[y])
            result.append({"x": x, "y": y, "r": float(r), "p": float(p)})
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
            "coef": float(model.params[name]),
            "se": float(model.bse[name]),
            "t": float(model.tvalues[name]),
            "p": float(model.pvalues[name]),
            "vif": None if name == "const" else float(vifs.get(name, 1.0)),
        }
        for name in x.columns
    ]

    return {
        "n": int(model.nobs),
        "r2": float(model.rsquared),
        "adj_r2": float(model.rsquared_adj),
        "f_p": float(model.f_pvalue),
        "coefs": coefs,
    }
