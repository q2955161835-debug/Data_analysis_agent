"""问卷分析链路：读取上传数据 → 依序执行统计步骤 → 生成 Word 报告 → 落 DeliverableVersion。

单步统计异常不中断整条链路（记入 result["warnings"]），但文件缺失/列名不存在这类
参数级错误会在开始执行任何统计步骤前直接抛 ValueError，由路由层转换为 422。
"""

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
    except (UnicodeDecodeError, pd.errors.ParserError, pd.errors.EmptyDataError) as exc:
        # UnicodeDecodeError / ParserError / EmptyDataError 均是 ValueError 的
        # 子类（pandas 内部如此设计），若不在此处拦截，会被 run_survey_analysis
        # 的 `except ValueError: raise` 原样放行，绕过下面 `except Exception ->
        # ValueError("无法解析数据文件")` 的中文翻译，把英文库内部消息经
        # routers/analyses.py 的 detail=str(exc) 直接暴露给前端。utf-8-sig 解码
        # 失败回退 gbk 后若仍解码失败，同样落在这个 try 内，一并覆盖。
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

    try:
        df = _load_dataframe(path)
    except ValueError:
        raise
    except Exception as exc:  # noqa: BLE001 - 已通过后缀白名单的 .xlsx/.csv 仍可能
        # 因内容本身损坏而在真正读取时抛出非 ValueError 异常（例如损坏 xlsx 触发
        # 的 zipfile.BadZipFile、非法内容触发的 pandas/openpyxl 内部异常）；统一
        # 转成中文 ValueError，保证文件级错误恒定落 422 而不是未处理的 500。
        raise ValueError("无法解析数据文件") from exc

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
            alpha = _safe_float(stats.cronbach_alpha(df[params.likert_items]))
            result["alpha"] = alpha
            summary["alpha"] = alpha
        except Exception as exc:  # noqa: BLE001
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
    build_survey_report(result, workdir / "outputs" / out_filename, title=params.title)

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
