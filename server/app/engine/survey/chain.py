"""问卷分析链路：读取上传数据 → 依序执行统计步骤 → 生成 Word 报告 → 落 DeliverableVersion。

单步统计异常不中断整条链路（记入 result["warnings"]），但文件缺失/列名不存在这类
参数级错误会在开始执行任何统计步骤前直接抛 ValueError，由路由层转换为 422。
"""

import logging
import math
import os
from io import BytesIO
from pathlib import Path, PurePosixPath
from threading import Lock
from urllib.parse import unquote, urlsplit
from uuid import uuid4
from xml.etree.ElementTree import fromstring, iterparse
from zipfile import ZipFile

import pandas as pd
from openpyxl.utils.cell import coordinate_to_tuple, range_boundaries
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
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
_DELIVERABLE_KIND = "report_docx"
_MAX_VERSION_RESERVATION_ATTEMPTS = 8
_GENERIC_INTERNAL_ERROR = "服务器内部错误，请稍后重试"
_GENERIC_UNAVAILABLE_ERROR = "服务暂时不可用，请稍后重试"

# XLSX 是 ZIP 容器；这些限制在 openpyxl/pandas 物化工作簿前执行，防止压缩炸弹、
# 极端工作表维度或超大稀疏表消耗不受控的内存/CPU。
_MAX_XLSX_ZIP_ENTRIES = 10_000
_MAX_XLSX_EXPANDED_BYTES = 100 * 1024 * 1024
_MAX_XLSX_COMPRESSION_RATIO = 200.0
_MAX_XLSX_WORKSHEETS = 100
_MAX_XLSX_ROWS = 100_000
_MAX_XLSX_COLUMNS = 1_000
_MAX_XLSX_DIMENSION_CELLS = 2_000_000
_MAX_XLSX_CELLS = 2_000_000
_XLSX_LIMIT_MESSAGE = "Excel 文件过大或结构过于复杂"
_XLSX_WORKBOOK_PART = "xl/workbook.xml"
_XLSX_WORKBOOK_RELS_PART = "xl/_rels/workbook.xml.rels"

_allocation_locks_guard = Lock()
_allocation_locks: dict[tuple[int, str], Lock] = {}


class SurveyInputError(ValueError):
    """用户输入、文件格式或数据解析错误，稳定映射为中文 422。"""


class SurveyInternalError(RuntimeError):
    """问卷链路内部故障；底层异常只允许进入服务端日志。"""


class SurveyUnavailableError(SurveyInternalError):
    """资源竞争等可重试故障。"""


def _allocation_lock(project_id: int, kind: str) -> Lock:
    key = (project_id, kind)
    with _allocation_locks_guard:
        return _allocation_locks.setdefault(key, Lock())


def _reserve_deliverable(db: Session, project_id: int) -> DeliverableVersion:
    """先提交唯一版本行作为跨进程预约；唯一冲突时回滚并重新取最大版本。"""
    with _allocation_lock(project_id, _DELIVERABLE_KIND):
        for _attempt in range(_MAX_VERSION_RESERVATION_ATTEMPTS):
            try:
                current = (
                    db.query(func.max(DeliverableVersion.version))
                    .filter_by(project_id=project_id, kind=_DELIVERABLE_KIND)
                    .scalar()
                    or 0
                )
                version = current + 1
                row = DeliverableVersion(
                    project_id=project_id,
                    kind=_DELIVERABLE_KIND,
                    filename=f"问卷分析报告_v{version}.docx",
                    version=version,
                )
                db.add(row)
                db.commit()
                return row
            except IntegrityError:
                db.rollback()
                continue
            except Exception as exc:  # noqa: BLE001
                db.rollback()
                logger.exception("预约问卷报告版本失败")
                raise SurveyInternalError(_GENERIC_INTERNAL_ERROR) from exc
    logger.error(
        "预约问卷报告版本连续发生唯一冲突: project_id=%s, attempts=%s",
        project_id,
        _MAX_VERSION_RESERVATION_ATTEMPTS,
    )
    raise SurveyUnavailableError(_GENERIC_UNAVAILABLE_ERROR)


def _cleanup_failed_delivery(
    db: Session,
    row: DeliverableVersion,
    temp_path: Path,
    final_path: Path,
) -> None:
    db.rollback()

    try:
        temp_path.unlink(missing_ok=True)
    except OSError:
        logger.exception("清理失败的问卷报告临时文件失败: %s", temp_path)

    try:
        final_path.unlink(missing_ok=True)
    except OSError:
        # 最终文件仍可能属于当前失败请求；只要无法确认它已经清理，就必须保留
        # 数据库预约，阻止其他进程复用同一版本/文件名。
        logger.exception("清理失败的问卷报告最终文件失败: %s", final_path)
        return

    try:
        db.query(DeliverableVersion).filter_by(id=row.id).delete(synchronize_session=False)
        db.commit()
    except Exception:  # noqa: BLE001 - 清理失败也只能留在日志
        db.rollback()
        logger.exception("清理失败的问卷报告预约行失败: deliverable_id=%s", row.id)


def _check_xlsx_dimension(reference: str) -> None:
    min_col, min_row, max_col, max_row = range_boundaries(reference)
    if (
        max_row > _MAX_XLSX_ROWS
        or max_col > _MAX_XLSX_COLUMNS
        or (max_row - min_row + 1) * (max_col - min_col + 1)
        > _MAX_XLSX_DIMENSION_CELLS
    ):
        raise SurveyInputError(_XLSX_LIMIT_MESSAGE)


def _normalize_xlsx_relationship_target(target: str) -> str:
    if not target or "\\" in target:
        raise ValueError("非法工作表关系目标")
    parsed = urlsplit(target)
    if parsed.scheme or parsed.netloc or parsed.query or parsed.fragment:
        raise ValueError("外部或非法工作表关系目标")

    parts = [] if parsed.path.startswith("/") else ["xl"]
    for raw_part in parsed.path.split("/"):
        if not raw_part:
            continue
        index = 0
        while index < len(raw_part):
            if raw_part[index] == "%":
                if (
                    index + 2 >= len(raw_part)
                    or not all(char in "0123456789abcdefABCDEF" for char in raw_part[index + 1:index + 3])
                ):
                    raise ValueError("非法工作表关系目标编码")
                index += 3
            else:
                index += 1
        part = unquote(raw_part)
        if "/" in part or "\\" in part or "\x00" in part:
            raise ValueError("非法工作表关系目标分段")
        if part == ".":
            continue
        if part == "..":
            if not parts:
                raise ValueError("工作表关系目标越出包根目录")
            parts.pop()
            continue
        if not part:
            raise ValueError("空工作表关系目标分段")
        parts.append(part)

    if not parts:
        raise ValueError("空工作表关系目标")
    return str(PurePosixPath(*parts))


def _resolved_xlsx_worksheets(archive: ZipFile):
    workbook = fromstring(archive.read(_XLSX_WORKBOOK_PART))
    relationships_root = fromstring(archive.read(_XLSX_WORKBOOK_RELS_PART))

    relationships: dict[str, object] = {}
    for relationship in relationships_root.iter():
        if relationship.tag.rsplit("}", 1)[-1] != "Relationship":
            continue
        relationship_id = relationship.get("Id")
        if not relationship_id or relationship_id in relationships:
            raise ValueError("工作簿关系 ID 非法")
        relationships[relationship_id] = relationship

    worksheet_parts = []
    for sheet in workbook.iter():
        if sheet.tag.rsplit("}", 1)[-1] != "sheet":
            continue
        relationship_id = next(
            (
                value
                for name, value in sheet.attrib.items()
                if name.rsplit("}", 1)[-1] == "id"
            ),
            None,
        )
        if not relationship_id or relationship_id not in relationships:
            raise ValueError("工作表缺少有效关系")
        relationship = relationships[relationship_id]
        if not relationship.get("Type", "").endswith("/worksheet"):
            raise ValueError("不支持的工作表关系类型")
        if relationship.get("TargetMode", "Internal").lower() != "internal":
            raise ValueError("不支持外部工作表关系")
        member_name = _normalize_xlsx_relationship_target(
            relationship.get("Target", "")
        )
        worksheet_parts.append(archive.getinfo(member_name))
    return worksheet_parts


def _preflight_xlsx(source: bytes) -> None:
    """流式检查 XLSX ZIP/XML 预算，不创建 openpyxl 工作簿对象。"""
    try:
        with ZipFile(BytesIO(source)) as archive:
            entries = archive.infolist()
            if len(entries) > _MAX_XLSX_ZIP_ENTRIES:
                raise SurveyInputError(_XLSX_LIMIT_MESSAGE)

            expanded_size = sum(item.file_size for item in entries)
            compressed_size = sum(item.compress_size for item in entries)
            if expanded_size > _MAX_XLSX_EXPANDED_BYTES:
                raise SurveyInputError(_XLSX_LIMIT_MESSAGE)
            if (
                expanded_size / max(compressed_size, 1) > _MAX_XLSX_COMPRESSION_RATIO
                or any(
                    item.file_size / max(item.compress_size, 1)
                    > _MAX_XLSX_COMPRESSION_RATIO
                    for item in entries
                )
            ):
                raise SurveyInputError(_XLSX_LIMIT_MESSAGE)

            worksheets = _resolved_xlsx_worksheets(archive)
            if len(worksheets) > _MAX_XLSX_WORKSHEETS:
                raise SurveyInputError(_XLSX_LIMIT_MESSAGE)

            materialized_cells = 0
            for worksheet in worksheets:
                with archive.open(worksheet) as stream:
                    for _event, element in iterparse(stream, events=("start",)):
                        local_name = element.tag.rsplit("}", 1)[-1]
                        if local_name == "dimension" and element.get("ref"):
                            _check_xlsx_dimension(element.get("ref"))
                        elif local_name == "c":
                            materialized_cells += 1
                            if materialized_cells > _MAX_XLSX_CELLS:
                                raise SurveyInputError(_XLSX_LIMIT_MESSAGE)
                            coordinate = element.get("r")
                            if coordinate:
                                row, column = coordinate_to_tuple(coordinate)
                                if row > _MAX_XLSX_ROWS or column > _MAX_XLSX_COLUMNS:
                                    raise SurveyInputError(_XLSX_LIMIT_MESSAGE)
                        element.clear()
    except SurveyInputError:
        raise
    except (MemoryError, OSError):
        raise
    except Exception as exc:  # noqa: BLE001 - 非法 ZIP/XML 是稳定的用户格式错误
        logger.warning("XLSX 预检解析失败: %s: %s", type(exc).__name__, exc)
        raise SurveyInputError("无法解析数据文件") from exc


def _load_dataframe(path: Path) -> pd.DataFrame:
    """先独立完成磁盘读取，再从内存解析，避免把 I/O/资源故障误判成 422。"""
    suffix = path.suffix.lower()
    if suffix not in _SUPPORTED_SUFFIXES:
        raise SurveyInputError("仅支持 .xlsx 与 .csv 文件")

    try:
        source = path.read_bytes()
    except MemoryError as exc:
        logger.exception("读取问卷数据文件时资源不足")
        raise SurveyUnavailableError(_GENERIC_UNAVAILABLE_ERROR) from exc
    except OSError as exc:
        logger.exception("读取问卷数据文件失败")
        raise SurveyInternalError(_GENERIC_INTERNAL_ERROR) from exc

    try:
        if suffix == ".xlsx":
            _preflight_xlsx(source)
            return pd.read_excel(BytesIO(source), engine="openpyxl")
        try:
            return pd.read_csv(BytesIO(source), encoding="utf-8-sig")
        except UnicodeDecodeError:
            return pd.read_csv(BytesIO(source), encoding="gbk")
    except SurveyInputError:
        raise
    except MemoryError as exc:
        logger.exception("解析问卷数据文件时资源不足")
        raise SurveyUnavailableError(_GENERIC_UNAVAILABLE_ERROR) from exc
    except OSError as exc:
        logger.exception("内存解析问卷数据文件时发生内部故障")
        raise SurveyInternalError(_GENERIC_INTERNAL_ERROR) from exc
    except Exception as exc:  # noqa: BLE001 - 纯内存解析阶段统一视为格式/解析失败
        logger.warning("解析数据文件失败: %s: %s", type(exc).__name__, exc)
        raise SurveyInputError("无法解析数据文件") from exc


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
        raise SurveyInputError("文件不存在")
    path = workdir / "uploads" / name
    if not path.is_file():
        raise SurveyInputError("文件不存在")

    # _load_dataframe 内部已把读取阶段的一切异常（无论是 ValueError 子类还是
    # 非 ValueError，如损坏 xlsx 触发的 zipfile.BadZipFile）统一收口为中文
    # ValueError，此处无需再包一层 try/except 兜底转换。
    df = _load_dataframe(path)

    missing = [c for c in _referenced_columns(params) if c not in df.columns]
    if missing:
        raise SurveyInputError(f"以下列在数据中不存在：{', '.join(missing)}")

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
    except Exception:  # noqa: BLE001 - 单步异常不中断链路，细节只进服务端日志
        logger.exception("问卷分析步骤失败: 样本概况")
        warnings.append("样本概况无法计算")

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
                warnings.append("信度分析无法计算")
        except Exception:  # noqa: BLE001
            # 与 alpha 静默归一为 None 的分支（上方 if alpha is None）保持报告表现
            # 一致：无论是 cronbach_alpha 抛异常（记录不足/方差退化）还是未抛异常
            # 但结果非有限（含 inf），report.py 的 _add_alpha_section 都应能看到
            # alpha 键存在（值为 None）从而输出"信度分析"分节及"无法计算"说明，
            # 而不是让整节从报告里消失、只有 API JSON 的 warnings 里能看到。
            result["alpha"] = None
            logger.exception("问卷分析步骤失败: 信度分析")
            warnings.append("信度分析无法计算")

    numeric_cols = df.select_dtypes(include="number").columns.tolist()
    if numeric_cols:
        try:
            desc = stats.descriptives(df, numeric_cols)
            result["descriptives"] = desc
            summary["descriptives"] = _descriptives_to_records(desc)
        except Exception:  # noqa: BLE001
            logger.exception("问卷分析步骤失败: 描述性统计")
            warnings.append("描述性统计无法计算")

    if params.dv:
        group_tests = []
        for group_col in params.group_cols:
            try:
                gt = stats.group_test(df, params.dv, group_col)
                group_tests.append({"label": group_col, **gt})
            except Exception:  # noqa: BLE001
                logger.exception("问卷分析步骤失败: 差异检验[%s]", group_col)
                warnings.append(f"差异检验[{group_col}]无法计算")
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
        except Exception:  # noqa: BLE001
            logger.exception("问卷分析步骤失败: 相关分析")
            warnings.append("相关分析无法计算")

    if params.dv and params.ivs:
        try:
            reg = stats.ols_regression(df, params.dv, params.ivs)
            result["regression"] = reg
            summary["regression"] = reg
        except Exception:  # noqa: BLE001
            logger.exception("问卷分析步骤失败: 回归分析")
            warnings.append("回归分析无法计算")

    row = _reserve_deliverable(db, project.id)
    out_filename = row.filename
    output_dir = workdir / "outputs"
    final_path = output_dir / out_filename
    temp_path = output_dir / f".{Path(out_filename).stem}.{uuid4().hex}.tmp.docx"
    try:
        build_survey_report(result, temp_path, title=params.title)
        os.replace(temp_path, final_path)
        audit.record(
            db,
            "analysis.survey",
            user_id=user.id,
            detail={"project_id": project.id, "deliverable_id": row.id, "filename": out_filename},
        )
    except Exception as exc:  # noqa: BLE001 - 内部细节只写日志，对外固定中文 500
        logger.exception("生成或发布问卷分析报告失败")
        _cleanup_failed_delivery(db, row, temp_path, final_path)
        raise SurveyInternalError(_GENERIC_INTERNAL_ERROR) from exc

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
