"""三线表 Word 报告生成器：按 result 字典中存在的键动态生成分节，缺键跳过。"""

import math
from pathlib import Path

import pandas as pd
from docx import Document
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

# XML 1.0 合法字符集是正向定义的（见 W3C XML 1.0 Char 产生式），本函数按该
# 定义正向白名单过滤，而不是黑名单枚举“已知会出问题的字符”——黑名单枚举在
# 这条链路上已经漏过三次：0x00-0x1F 控制字符（不含 tab/LF/CR）之外，还有
# 0xFFFE/0xFFFF 这两个 XML 同样禁止的非字符，以及 0xD800-0xDFFF 孤立代理区
# （UnicodeEncodeError 是 ValueError 子类，同样会被路由层 str(exc) 泄漏英文）。
# 正向白名单一次性覆盖这三类问题字符，且未来任何新出现的脏字符都自动落在
# 黑名单之外而被过滤，不需要再补枚举。
#
# 这些字符可能来自请求体 title、数据列名、被引用的列名、分组列取值等外部可控
# 文本，report 层必须在写入文档前统一清洗，而不是让异常冒泡到路由层被误判为
# 参数错误（422）。
def _is_xml_char(cp: int) -> bool:
    """单个 Unicode 码点是否是 XML 1.0 合法字符。"""
    return (
        cp in (0x09, 0x0A, 0x0D)  # tab / LF / CR
        or 0x20 <= cp <= 0xD7FF  # 不含 0x00-0x1F 控制字符（tab/LF/CR 已单列）
        or 0xE000 <= cp <= 0xFFFD  # 不含 0xD800-0xDFFF 代理区、0xFFFE/0xFFFF 非字符
        or 0x10000 <= cp <= 0x10FFFF  # 增补平面（含完整 emoji 等）
    )


def _xml_safe(text) -> str:
    """按 XML 1.0 合法字符正向白名单清洗文本，保证 python-docx/lxml 写入与
    doc.save() 序列化阶段不会因非法字符抛出 ValueError/UnicodeEncodeError。
    报告文本量不大，逐字符过滤性能可接受。"""
    return "".join(ch for ch in str(text) if _is_xml_char(ord(ch)))


def _safe_paragraph(doc, text: str = ""):
    """统一的段落写入入口：所有写入 doc 的正文文本都必须经过这里，
    保证 report.py 内没有任何一处绕过 _xml_safe 直接写入。"""
    return doc.add_paragraph(_xml_safe(text))


def _safe_heading(doc, text: str, level: int):
    """统一的标题写入入口，语义同 _safe_paragraph。"""
    return doc.add_heading(_xml_safe(text), level=level)


def _safe_cell_text(cell, text: str) -> None:
    """统一的表格单元格文本写入入口，语义同 _safe_paragraph。"""
    cell.text = _xml_safe(text)


def _three_line_borders(table, heavy: int = 12, light: int = 6) -> None:
    tbl_pr = table._tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "bottom"):
        e = OxmlElement(f"w:{edge}")
        e.set(qn("w:val"), "single")
        e.set(qn("w:sz"), str(heavy))
        e.set(qn("w:color"), "000000")
        borders.append(e)
    for edge in ("left", "right", "insideH", "insideV"):
        e = OxmlElement(f"w:{edge}")
        e.set(qn("w:val"), "none")
        borders.append(e)
    tbl_pr.append(borders)
    for cell in table.rows[0].cells:
        tc_pr = cell._tc.get_or_add_tcPr()
        cb = OxmlElement("w:tcBorders")
        e = OxmlElement("w:bottom")
        e.set(qn("w:val"), "single")
        e.set(qn("w:sz"), str(light))
        e.set(qn("w:color"), "000000")
        cb.append(e)
        tc_pr.append(cb)


def add_three_line_table(doc, headers: list[str], rows: list[list], title: str = "") -> None:
    if title:
        _safe_paragraph(doc, title)
    table = doc.add_table(rows=1 + len(rows), cols=len(headers))
    for j, h in enumerate(headers):
        _safe_cell_text(table.rows[0].cells[j], h)
    for i, row in enumerate(rows, start=1):
        for j, v in enumerate(row):
            text = "" if v is None else (f"{v:.3f}" if isinstance(v, float) else str(v))
            _safe_cell_text(table.rows[i].cells[j], text)
    _three_line_borders(table)


def _clean_float(v) -> float | None:
    """把 NaN/inf/None 归一为 None，避免退化输入下的非有限值泄漏进报告文本。"""
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return f if math.isfinite(f) else None


def _fmt_p_cell(p: float | None) -> str:
    """表格内 p 值单元格文本：<0.001 时不写四舍五入后的 0.000，否则保留 3 位。"""
    p = _clean_float(p)
    if p is None:
        return ""
    if p < 0.001:
        return "<0.001"
    return f"{p:.3f}"


def _p_clause(p: float | None) -> str:
    """APA 正文中的 p 值小句。"""
    p = _clean_float(p)
    if p is None:
        return "p 未知"
    if p < 0.001:
        return "p < 0.001"
    return f"p = {p:.3f}"


def _stars(p: float | None) -> str:
    p = _clean_float(p)
    if p is None:
        return ""
    if p < 0.001:
        return "***"
    if p < 0.01:
        return "**"
    if p < 0.05:
        return "*"
    return ""


def _add_profile_section(doc, profile: dict, index: int) -> None:
    _safe_heading(doc, f"{index}. 样本概况", level=1)
    _safe_paragraph(doc, f"样本量：{profile['n_rows']} 行 × {profile['n_cols']} 列。")
    rows = [[c["name"], c["dtype"], c["missing"]] for c in profile.get("columns", [])]
    add_three_line_table(doc, ["列名", "数据类型", "缺失值数"], rows)


def _add_alpha_section(doc, alpha: float | None, index: int) -> None:
    _safe_heading(doc, f"{index}. 信度分析", level=1)
    # alpha 可能是 None（chain.py 已用 _safe_float 归一 NaN/inf），也可能是
    # 直接构造 result 字典传入的裸 NaN（如手工构造的调用方）——report 层不能
    # 信任上游一定已归一，此处再做一次防御，避免"信度{偏低/可接受/良好}"这类
    # 依赖具体数值大小的判断语建立在无意义的 NaN 之上，也避免正文出现 "α = nan"。
    alpha = _clean_float(alpha)
    if alpha is None:
        # 不臆测具体成因（样本量不足/方差退化/含 inf 等均可能触发），只陈述结果。
        _safe_paragraph(doc, "Cronbach's α 无法计算（数据不满足计算条件）。")
        return
    if alpha >= 0.8:
        judgment = "良好"
    elif alpha >= 0.7:
        judgment = "可接受"
    else:
        judgment = "偏低"
    _safe_paragraph(doc, f"Cronbach's α = {alpha:.3f}，信度{judgment}。")


def _add_descriptives_section(doc, descriptives, index: int) -> None:
    _safe_heading(doc, f"{index}. 描述性统计", level=1)
    df = descriptives if isinstance(descriptives, pd.DataFrame) else pd.DataFrame(descriptives)
    rows = []
    for idx, row in df.iterrows():
        count = row["count"]
        rows.append(
            [
                str(idx),
                int(count) if pd.notna(count) else None,
                _clean_float(row["mean"]),
                _clean_float(row["std"]),
                _clean_float(row["min"]),
                _clean_float(row["max"]),
                _clean_float(row["skew"]),
                _clean_float(row["kurtosis"]),
            ]
        )
    add_three_line_table(doc, ["变量", "N", "均值", "标准差", "最小值", "最大值", "偏度", "峰度"], rows)


def _group_test_sentence(gt: dict) -> str:
    groups = gt.get("groups", [])
    ns = [g["n"] for g in groups]
    stat = _clean_float(gt.get("stat"))
    p = gt.get("p")
    effect = _clean_float(gt.get("effect_size"))
    effect_name = gt.get("effect_name", "")
    stat_str = f"{stat:.3f}" if stat is not None else "N/A"
    effect_str = f"{effect:.3f}" if effect is not None else "N/A"
    if gt.get("method") == "t 检验":
        # stats.group_test 在 Welch 检验（方差不齐）时自由度并非 n1+n2-2，而是
        # scipy 给出的 Welch-Satterthwaite 值（通常为小数）；APA 规范要求 Welch t
        # 报告其自身自由度。优先取条目自带的 df，仅在缺失时（如手工构造的旧结构
        # 测试数据）退回合并方差自由度 n1+n2-2 以保持向后兼容。
        df = _clean_float(gt.get("df"))
        if df is None:
            df = sum(ns) - 2
        df_str = f"{df:.2f}" if not float(df).is_integer() else str(int(df))
        return f"独立样本 t 检验：t({df_str}) = {stat_str}，{_p_clause(p)}，{effect_name} = {effect_str}。"
    k = len(ns)
    n_total = sum(ns)
    df1, df2 = k - 1, n_total - k
    return f"单因素方差分析：F({df1}, {df2}) = {stat_str}，{_p_clause(p)}，{effect_name} = {effect_str}。"


def _add_group_tests_section(doc, group_tests: list[dict], index: int) -> None:
    _safe_heading(doc, f"{index}. 差异检验", level=1)
    for entry in group_tests:
        label = entry.get("label", "")
        method = entry.get("method", "")
        rows = [[g["name"], g["n"], _clean_float(g["mean"]), _clean_float(g["std"])] for g in entry.get("groups", [])]
        add_three_line_table(
            doc,
            ["分组", "N", "均值", "标准差"],
            rows,
            title=f"分组变量：{label}（{method}）" if label else method,
        )
        _safe_paragraph(doc, _group_test_sentence(entry))


def _add_correlations_section(doc, correlations: list[dict], index: int) -> None:
    _safe_heading(doc, f"{index}. 相关分析", level=1)
    rows = []
    for item in correlations:
        r = _clean_float(item.get("r"))
        p = item.get("p")
        r_text = f"{r:.3f}{_stars(p)}" if r is not None else ""
        rows.append([item.get("x"), item.get("y"), r_text, _fmt_p_cell(p)])
    add_three_line_table(doc, ["变量1", "变量2", "r", "p"], rows)
    _safe_paragraph(doc, "注：* p<0.05，** p<0.01，*** p<0.001。")


def _add_regression_section(doc, regression: dict, index: int) -> None:
    _safe_heading(doc, f"{index}. 回归分析", level=1)
    rows = [
        [c["name"], _clean_float(c["coef"]), _clean_float(c["se"]), _clean_float(c["t"]), _fmt_p_cell(c["p"]), _clean_float(c["vif"])]
        for c in regression.get("coefs", [])
    ]
    add_three_line_table(doc, ["变量", "系数", "标准误", "t值", "p值", "VIF"], rows)
    r2 = _clean_float(regression.get("r2"))
    adj_r2 = _clean_float(regression.get("adj_r2"))
    f_p = regression.get("f_p")
    r2_text = f"{r2:.3f}" if r2 is not None else "N/A"
    adj_r2_text = f"{adj_r2:.3f}" if adj_r2 is not None else "N/A"
    _safe_paragraph(doc, f"模型 R² = {r2_text}，调整后 R² = {adj_r2_text}，F 检验 {_p_clause(f_p)}。")


_SECTION_BUILDERS = (
    ("profile", _add_profile_section),
    ("alpha", _add_alpha_section),
    ("descriptives", _add_descriptives_section),
    ("group_tests", _add_group_tests_section),
    ("correlations", _add_correlations_section),
    ("regression", _add_regression_section),
)


def build_survey_report(result: dict, out_path: Path, title: str) -> None:
    doc = Document()
    _safe_heading(doc, title, level=0)

    index = 1
    for key, builder in _SECTION_BUILDERS:
        if key in result:
            builder(doc, result[key], index)
            index += 1

    doc.save(str(out_path))
