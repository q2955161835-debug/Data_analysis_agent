"""问卷分析链路：读取上传数据 → 依序执行统计步骤 → 生成 Word 报告 → 落 DeliverableVersion。

单步统计异常不中断整条链路（记入 result["warnings"]），但文件缺失/列名不存在这类
参数级错误会在开始执行任何统计步骤前直接抛 ValueError，由路由层转换为 422。
"""

import logging
import math
from pathlib import Path

import pandas as pd
from sqlalchemy.orm import Session

from app.engine.survey import stats
from app.engine.survey.report import build_survey_report
from app.models.deliverable import DeliverableVersion
from app.models.project import Project
from app.models.user import User
from app.schemas import SurveyAnalysisIn
from app.services import audit
from app.services.projects_fs import project_workdir, safe_name

logger = logging.getLogger(__name__)


_SUPPORTED_SUFFIXES = {".xlsx", ".csv"}


def _load_dataframe(path: Path) -> pd.DataFrame:
    # 仅支持计划声明的 .xlsx（openpyxl）与 .csv；显式后缀白名单拒绝其余一切后缀
    # （包括 .xls —— 该格式需要 xlrd，项目依赖（pyproject Tech Stack）未声明也未
    # 安装该包），确定性地落中文 ValueError（422），不依赖“大概率解析失败”这种
    # 押注在 pd.read_csv 对任意二进制内容行为上的不确定路径。
    suffix = path.suffix.lower()
    if suffix not in _SUPPORTED_SUFFIXES:
        raise ValueError("仅支持 .xlsx 与 .csv 文件")
    try:
        if suffix == ".xlsx":
            return pd.read_excel(path)
        try:
            return pd.read_csv(path, encoding="utf-8-sig")
        except UnicodeDecodeError:
            return pd.read_csv(path, encoding="gbk")
    except Exception as exc:  # noqa: BLE001 - 故意收口为 except Exception，不再
        # 枚举 pandas/openpyxl 内部异常子类：真正读取阶段可能抛出的异常类型面
        # 很宽，既有 ValueError 子类（UnicodeDecodeError/ParserError/
        # EmptyDataError），也有裸 ValueError（例如 pd.read_excel 对空字节流或
        # 非 Excel 内容抛出的 "Excel file format cannot be determined, you must
        # specify an engine manually."），还有非 ValueError（如损坏 xlsx 触发的
        # zipfile.BadZipFile）。枚举子类的白名单式过滤天然会漏未列举到的类型，
        # 一旦漏网就会绕过这里的中文翻译，直接经 routers/analyses.py 的
        # detail=str(exc) 把英文库内部消息暴露给前端（历史教训：上一轮就只枚举
        # 了三个子类，漏掉了 pd.read_excel 对空/非法内容抛出的裸 ValueError）。
        # 收口为 except Exception 后，本函数对外只可能抛出自己策划的三句中文
        # （"文件不存在"、"仅支持 .xlsx 与 .csv 文件"、"无法解析数据文件"），与
        # 触发的具体底层异常类型无关，调用方无需再做任何异常类型判断。
        # utf-8-sig 解码失败回退 gbk 后若仍解码失败，同样落在这个 try 内，一并
        # 覆盖。
        # 收口翻译成中文 ValueError 后线上无法区分具体是 BadZipFile /
        # EmptyDataError / UnicodeDecodeError 等哪一种底层故障；__cause__ 虽然
        # 保留，但 routers/analyses.py 转 HTTPException 时链路断开，故此处记一条
        # 日志留痕，仅此一处，不做全项目日志改造。
        logger.warning("解析数据文件失败: %s: %s", type(exc).__name__, exc)
        raise ValueError("无法解析数据文件") from exc


def _referenced_columns(params: SurveyAnalysisIn) -> list[str]:
    cols = list(params.likert_items) + list(params.ivs) + list(params.group_cols)
    if params.dv:
        cols.append(params.dv)
    seen: list[str] = []
    for c in cols:
        if c not in seen:
            seen.append(c)
    return seen


def _safe_float(v) -> float | None:
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _descriptives_to_records(desc: pd.DataFrame) -> list[dict]:
    records = []
    for name, row in desc.iterrows():
        count = row["count"]
        records.append(
            {
                "variable": str(name),
                "count": int(count) if pd.notna(count) else 0,
                "mean": _safe_float(row["mean"]),
                "std": _safe_float(row["std"]),
                "min": _safe_float(row["min"]),
                "max": _safe_float(row["max"]),
                "skew": _safe_float(row["skew"]),
                "kurtosis": _safe_float(row["kurtosis"]),
            }
        )
    return records


def run_survey_analysis(db: Session, user: User, project: Project, params: SurveyAnalysisIn) -> dict:
    workdir = project_workdir(project.id)
    try:
        name = safe_name(params.filename)
    except ValueError:
        raise ValueError("文件不存在")
    path = workdir / "uploads" / name
    if not path.is_file():
        raise ValueError("文件不存在")

    # _load_dataframe 内部已把读取阶段的一切异常（无论是 ValueError 子类还是
    # 非 ValueError，如损坏 xlsx 触发的 zipfile.BadZipFile）统一收口为中文
    # ValueError，此处无需再包一层 try/except 兜底转换。
    df = _load_dataframe(path)

    missing = [c for c in _referenced_columns(params) if c not in df.columns]
    if missing:
        raise ValueError(f"以下列在数据中不存在：{', '.join(missing)}")

    # result：喂给 build_survey_report 的内部结构（descriptives 保留为 DataFrame，
    # 与 report.py 的分节生成器期望的形状一致）。
    result: dict = {}
    # summary：随 API 响应返回的 JSON 安全版本（descriptives 转成 records 列表）。
    summary: dict = {}
    warnings: list[str] = []

    try:
        prof = stats.profile(df)
        result["profile"] = prof
        summary["profile"] = prof
    except Exception as exc:  # noqa: BLE001 - 单步异常不中断链路，记录后继续
        warnings.append(f"样本概况：{exc}")

    if len(params.likert_items) >= 2:
        try:
            raw_alpha = stats.cronbach_alpha(df[params.likert_items])
            alpha = _safe_float(raw_alpha)
            result["alpha"] = alpha
            summary["alpha"] = alpha
            if alpha is None:
                # cronbach_alpha 未抛异常，但结果本身是 NaN/inf（例如 Likert 列
                # 含 inf，方差运算静默产出 NaN），_safe_float 把它归一为 None。
                # 归一不等于"这一步没出问题"：若不额外记一条 warning，前端只能
                # 看到 alpha=null 却没有任何解释，与 cronbach_alpha 直接抛异常
                # 时（下面 except 分支会记 "信度分析：..."）体验不一致。
                warnings.append("信度分析：Cronbach's α 无法计算（数据不满足计算条件）")
        except Exception as exc:  # noqa: BLE001
            # 与 alpha 静默归一为 None 的分支（上方 if alpha is None）保持报告表现
            # 一致：无论是 cronbach_alpha 抛异常（记录不足/方差退化）还是未抛异常
            # 但结果非有限（含 inf），report.py 的 _add_alpha_section 都应能看到
            # alpha 键存在（值为 None）从而输出"信度分析"分节及"无法计算"说明，
            # 而不是让整节从报告里消失、只有 API JSON 的 warnings 里能看到。
            result["alpha"] = None
            warnings.append(f"信度分析：{exc}")

    numeric_cols = df.select_dtypes(include="number").columns.tolist()
    if numeric_cols:
        try:
            desc = stats.descriptives(df, numeric_cols)
            result["descriptives"] = desc
            summary["descriptives"] = _descriptives_to_records(desc)
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"描述性统计：{exc}")

    if params.dv:
        group_tests = []
        for group_col in params.group_cols:
            try:
                gt = stats.group_test(df, params.dv, group_col)
                group_tests.append({"label": group_col, **gt})
            except Exception as exc:  # noqa: BLE001
                warnings.append(f"差异检验[{group_col}]：{exc}")
        if group_tests:
            result["group_tests"] = group_tests
            summary["group_tests"] = group_tests

    corr_cols: list[str] = []
    for c in list(params.ivs) + ([params.dv] if params.dv else []):
        if c in numeric_cols and c not in corr_cols:
            corr_cols.append(c)
    if len(corr_cols) >= 2:
        try:
            corr = stats.correlations(df, corr_cols)
            result["correlations"] = corr
            summary["correlations"] = corr
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"相关分析：{exc}")

    if params.dv and params.ivs:
        try:
            reg = stats.ols_regression(df, params.dv, params.ivs)
            result["regression"] = reg
            summary["regression"] = reg
        except Exception as exc:  # noqa: BLE001
            warnings.append(f"回归分析：{exc}")

    version = (
        db.query(DeliverableVersion).filter_by(project_id=project.id, kind="report_docx").count() + 1
    )
    out_filename = f"问卷分析报告_v{version}.docx"
    try:
        build_survey_report(result, workdir / "outputs" / out_filename, title=params.title)
    except Exception as exc:  # noqa: BLE001 - 与 _load_dataframe 同款收口：报告生成
        # 阶段的异常面同样宽——既有 ValueError 系（report.py 内部防御被绕过时的
        # 遗留风险），也有非 ValueError（如 doc.save 触碰磁盘时的 OSError）。不
        # 收口的话，前者会被 routers/analyses.py 的 except ValueError 捕获后
        # detail=str(exc) 把英文库内部消息泄漏给前端，后者则直接变成未处理的
        # 500。统一翻译为中文 ValueError，与 _load_dataframe 的收口策略对等。
        logger.warning("生成分析报告失败: %s: %s", type(exc).__name__, exc)
        raise ValueError("生成分析报告失败") from exc

    row = DeliverableVersion(
        project_id=project.id,
        kind="report_docx",
        filename=out_filename,
        version=version,
    )
    db.add(row)
    db.commit()
    db.refresh(row)

    audit.record(
        db,
        "analysis.survey",
        user_id=user.id,
        detail={"project_id": project.id, "deliverable_id": row.id, "filename": out_filename},
    )

    return {
        "summary": summary,
        "warnings": warnings,
        "deliverable": {
            "id": row.id,
            "project_id": row.project_id,
            "kind": row.kind,
            "filename": row.filename,
            "version": row.version,
            "note": row.note,
            "created_at": row.created_at,
        },
    }
