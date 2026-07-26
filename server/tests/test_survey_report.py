import numpy as np
import pandas as pd
from docx import Document

from app.engine.survey import stats
from app.engine.survey.report import _group_test_sentence, _xml_safe, add_three_line_table, build_survey_report

_HEADING_STYLES = {"Title", "Heading 1"}


def _sample_df() -> pd.DataFrame:
    rng = np.random.default_rng(0)
    n = 60
    latent = rng.normal(50, 10, n)
    return pd.DataFrame(
        {
            "q1": latent + rng.normal(0, 0.5, n),
            "q2": latent + rng.normal(0, 0.5, n),
            "q3": latent + rng.normal(0, 0.5, n),
            "score": 2 * latent + rng.normal(0, 5, n),
            "gender": (["男"] * (n // 2)) + (["女"] * (n // 2)),
        }
    )


def _full_result() -> dict:
    df = _sample_df()
    items = df[["q1", "q2", "q3"]]
    return {
        "profile": stats.profile(df),
        "alpha": stats.cronbach_alpha(items),
        "descriptives": stats.descriptives(df, ["q1", "q2", "q3", "score"]),
        "group_tests": [{"label": "gender", **stats.group_test(df, "score", "gender")}],
        "correlations": stats.correlations(df, ["q1", "q2", "score"]),
        "regression": stats.ols_regression(df, "score", ["q1", "q2"]),
    }


def _headings(doc: Document) -> list[str]:
    return [p.text for p in doc.paragraphs if p.style.name in _HEADING_STYLES]


def test_add_three_line_table_headers_and_float_precision(tmp_path):
    doc = Document()
    add_three_line_table(doc, ["名称", "数值"], [["x", 1.23456], ["y", None]], title="示例表")

    out = tmp_path / "table.docx"
    doc.save(str(out))
    reopened = Document(str(out))

    assert len(reopened.tables) == 1
    table = reopened.tables[0]
    assert [c.text for c in table.rows[0].cells] == ["名称", "数值"]
    assert table.rows[1].cells[1].text == "1.235"
    assert table.rows[2].cells[1].text == ""
    assert reopened.paragraphs[0].text == "示例表"


def test_build_survey_report_all_sections_have_correct_tables_and_headers(tmp_path):
    result = _full_result()
    out = tmp_path / "report.docx"

    build_survey_report(result, out, title="问卷分析报告")

    assert out.exists()
    doc = Document(str(out))

    # 六个小节里只有“信度分析”只输出文字判断、不含表格 -> 5 张三线表
    assert len(doc.tables) == 5
    assert _headings(doc) == [
        "问卷分析报告",
        "1. 样本概况",
        "2. 信度分析",
        "3. 描述性统计",
        "4. 差异检验",
        "5. 相关分析",
        "6. 回归分析",
    ]

    profile_table, desc_table, group_table, corr_table, reg_table = doc.tables
    assert [c.text for c in profile_table.rows[0].cells] == ["列名", "数据类型", "缺失值数"]
    assert [c.text for c in desc_table.rows[0].cells] == [
        "变量",
        "N",
        "均值",
        "标准差",
        "最小值",
        "最大值",
        "偏度",
        "峰度",
    ]
    assert [c.text for c in group_table.rows[0].cells] == ["分组", "N", "均值", "标准差"]
    assert [c.text for c in corr_table.rows[0].cells] == ["变量1", "变量2", "r", "p"]
    assert [c.text for c in reg_table.rows[0].cells] == ["变量", "系数", "标准误", "t值", "p值", "VIF"]

    # 描述性统计首行应为 q1（result 中传入的第一个列）
    assert desc_table.rows[1].cells[0].text == "q1"


def test_float_cells_in_descriptives_table_keep_three_decimal_places(tmp_path):
    result = _full_result()
    out = tmp_path / "report.docx"
    build_survey_report(result, out, title="t")
    doc = Document(str(out))

    desc_table = doc.tables[1]
    mean_cell = desc_table.rows[1].cells[2].text  # q1 均值
    assert "." in mean_cell
    assert len(mean_cell.split(".")[1]) == 3


def test_missing_keys_are_skipped_without_error(tmp_path):
    out = tmp_path / "partial.docx"
    build_survey_report({"profile": stats.profile(_sample_df())}, out, title="t")

    doc = Document(str(out))
    assert len(doc.tables) == 1
    assert _headings(doc) == ["t", "1. 样本概况"]


def test_empty_result_produces_only_title_and_no_tables(tmp_path):
    out = tmp_path / "empty.docx"
    build_survey_report({}, out, title="空报告")

    doc = Document(str(out))
    assert len(doc.tables) == 0
    assert _headings(doc) == ["空报告"]


def test_alpha_judgment_text_by_threshold(tmp_path):
    cases = {0.85: "良好", 0.75: "可接受", 0.5: "偏低"}
    for alpha, expected in cases.items():
        out = tmp_path / f"alpha_{alpha}.docx"
        build_survey_report({"alpha": alpha}, out, title="t")
        doc = Document(str(out))
        texts = " ".join(p.text for p in doc.paragraphs)
        assert expected in texts
        assert f"{alpha:.3f}" in texts


def test_alpha_nan_does_not_render_nan_or_judgment_text(tmp_path):
    # cronbach_alpha 理论上不应产出 NaN，但 report 层不能信任上游一定已归一——
    # 直接喂 NaN 验证 _add_alpha_section 自身有防御：不出现 "nan" 字样，
    # 也不输出依赖具体数值的"良好/可接受/偏低"判断语。
    out = tmp_path / "alpha_nan.docx"
    build_survey_report({"alpha": float("nan")}, out, title="t")
    doc = Document(str(out))
    texts = " ".join(p.text for p in doc.paragraphs)

    assert "nan" not in texts.lower()
    assert "良好" not in texts
    assert "可接受" not in texts
    assert "偏低" not in texts
    assert _headings(doc) == ["t", "1. 信度分析"]


def test_p_value_below_threshold_rendered_as_less_than_with_stars(tmp_path):
    result = {
        "correlations": [
            {"x": "a", "y": "b", "r": 0.99, "p": 0.00001},
            {"x": "a", "y": "c", "r": 0.2, "p": 0.5},
        ]
    }
    out = tmp_path / "corr.docx"
    build_survey_report(result, out, title="t")
    doc = Document(str(out))
    table = doc.tables[0]

    assert table.rows[1].cells[2].text == "0.990***"
    assert table.rows[1].cells[3].text == "<0.001"
    assert table.rows[2].cells[2].text == "0.200"
    assert table.rows[2].cells[3].text == "0.500"


def test_group_test_none_values_render_as_empty_not_crash(tmp_path):
    # 单人分组场景下 std/effect_size 会被 stats.group_test 归一为 None
    result = {
        "group_tests": [
            {
                "label": "grp",
                "method": "t 检验",
                "levene_p": None,
                "stat": None,
                "p": None,
                "effect_size": None,
                "effect_name": "Cohen's d",
                "groups": [
                    {"name": "A", "n": 3, "mean": 2.0, "std": 1.0},
                    {"name": "B", "n": 1, "mean": 9.0, "std": None},
                ],
            }
        ]
    }
    out = tmp_path / "group.docx"
    build_survey_report(result, out, title="t")
    doc = Document(str(out))

    table = doc.tables[0]
    assert table.rows[2].cells[3].text == ""  # B 组 std 为 None


def test_group_test_sentence_uses_welch_df_when_variances_unequal():
    """方差不齐场景（levene_p<=0.05）下，stats.group_test 已随 t 检验一并返回
    Welch 实际自由度（非整数）；报告结论句必须原样使用该值，而不是重新按
    合并方差公式 n1+n2-2 计算——否则句子里的 df 与检验本身用的 df 对不上，
    是错误的 APA 陈述。"""
    rng = np.random.default_rng(42)
    n = 30
    a = rng.normal(0, 1, n)
    b = rng.normal(0, 20, n)
    df_in = pd.DataFrame({"score": np.concatenate([a, b]), "grp": ["A"] * n + ["B"] * n})

    gt = stats.group_test(df_in, "score", "grp")
    assert gt["levene_p"] <= 0.05  # 确认走 Welch 分支
    assert gt["df"] != n + n - 2  # Welch df 不是合并方差自由度

    sentence = _group_test_sentence({"label": "grp", **gt})

    assert f"t({n + n - 2})" not in sentence  # 不能仍然写出错误的合并方差自由度
    assert f"t({gt['df']:.2f})" in sentence


def test_group_test_sentence_falls_back_to_pooled_df_when_df_key_absent():
    """向后兼容：手工构造、不含 df 键的旧结构 group_test 结果（如既有的
    test_group_test_none_values_render_as_empty_not_crash 用例）仍应退回
    合并方差自由度 n1+n2-2，而不是报错或输出空自由度。"""
    gt = {
        "method": "t 检验",
        "stat": 1.5,
        "p": 0.1,
        "effect_size": 0.3,
        "effect_name": "Cohen's d",
        "groups": [{"name": "A", "n": 30, "mean": 1.0, "std": 1.0}, {"name": "B", "n": 30, "mean": 2.0, "std": 1.0}],
    }

    sentence = _group_test_sentence(gt)

    assert "t(58)" in sentence


def test_section_numbering_is_contiguous_when_optional_sections_missing(tmp_path):
    """result 只含 profile/descriptives/correlations（跳过 alpha、group_tests、regression）时，
    分节序号必须连续为 1/2/3，不能因为各 _add_*_section 内部硬编码原始顺序号
    （1/3/5）而在最终文档里断号。"""
    df = _sample_df()
    result = {
        "profile": stats.profile(df),
        "descriptives": stats.descriptives(df, ["q1", "q2", "q3", "score"]),
        "correlations": stats.correlations(df, ["q1", "q2", "score"]),
    }
    out = tmp_path / "partial_gap.docx"
    build_survey_report(result, out, title="t")
    doc = Document(str(out))

    assert _headings(doc) == [
        "t",
        "1. 样本概况",
        "2. 描述性统计",
        "3. 相关分析",
    ]


def test_xml_safe_strips_noncharacters_and_lone_surrogates():
    """_xml_safe 必须按 XML 1.0 合法字符正向白名单过滤，而不是黑名单枚举——
    黑名单枚举在这条链路上已经漏过：control chars（已修）、0xFFFE/0xFFFF 非
    字符、0xD800-0xDFFF 孤立代理区（UnicodeEncodeError 是 ValueError 子类，
    同样会被路由层 str(exc) 泄漏英文）。正向白名单一次性覆盖三类问题字符。"""
    # 非字符 U+FFFE / U+FFFF：合法 UTF-8 字节序列，能正常通过 CSV 读取/后缀
    # 白名单/缺失列检查，只有写入 XML 时才会暴露问题。用 chr() 显式构造，
    # 避免源文件里出现不可见的非字符字面量。
    assert _xml_safe(f"好{chr(0xFFFE)}的{chr(0xFFFF)}结果") == "好的结果"

    # 孤立代理 U+D83D：浏览器 JSON.stringify 对半个 emoji 按 ES2019 规则转义
    # 发出后，Python 端 json.loads 会还原出这样一个孤立代理码点。
    assert _xml_safe("\ud83d满意度报告") == "满意度报告"
    # 整个代理区 D800-DFFF 逐一验证，避免只测边界值漏掉中段。
    for cp in (0xD800, 0xD9AB, 0xDBFF, 0xDC00, 0xDEAD, 0xDFFF):
        assert _xml_safe(chr(cp)) == ""

    # 0x00-0x1F 控制字符（tab/LF/CR 除外）——既有黑名单实现覆盖的场景，正向
    # 白名单必须继续覆盖，不能因为改写而回归。
    assert _xml_safe("报告\x0b标题\x0c含\x01控制字符\x1f") == "报告标题含控制字符"
    assert _xml_safe("\x00") == ""

    # 必须保留：tab/LF/CR 是 XML 合法字符。
    assert _xml_safe("a\tb\nc\rd") == "a\tb\nc\rd"
    # 必须保留：中文、边界值 U+D7FF（代理区下界前一个码点）、
    # U+E000（代理区上界后一个码点）、U+FFFD（替换字符，非字符区间下界前一个）。
    assert _xml_safe("中文") == "中文"
    assert _xml_safe(chr(0xD7FF)) == chr(0xD7FF)
    assert _xml_safe(chr(0xE000)) == chr(0xE000)
    assert _xml_safe(chr(0xFFFD)) == chr(0xFFFD)
    # 必须保留：完整 emoji（增补平面 U+1F600），在 Python 中是单个码点，
    # 不同于 JS 的 UTF-16 代理对拆分表示。
    assert _xml_safe("\U0001F600") == "\U0001F600"
    assert _xml_safe(chr(0x10FFFF)) == chr(0x10FFFF)


def test_control_characters_in_title_and_table_do_not_raise_and_are_stripped(tmp_path):
    """python-docx/lxml 遇到 XML 不合法的控制字符（0x01-0x08、0x0B、0x0C、
    0x0E-0x1F）会抛 ValueError（"All strings must be XML compatible: ..."）。
    这类字符可能来自请求体 title、数据列名、分组取值等外部可控文本，
    report.py 必须在写入文档前清洗掉它们，而不是让异常冒泡到路由层，
    被误判为 422 参数错误、把英文库内部消息泄漏给前端。"""
    control_title = "报告\x0b标题\x0c含\x01控制字符"
    result = {
        "profile": {
            "n_rows": 1,
            "n_cols": 1,
            "columns": [{"name": "列\x0b名", "dtype": "float64", "missing": 0}],
        },
        "group_tests": [
            {
                "label": "分组\x0c列",
                "method": "t 检验",
                "stat": 1.0,
                "p": 0.5,
                "effect_size": 0.1,
                "effect_name": "Cohen's d",
                "groups": [
                    {"name": "组\x01A", "n": 3, "mean": 2.0, "std": 1.0},
                    {"name": "组B", "n": 3, "mean": 3.0, "std": 1.0},
                ],
            }
        ],
    }
    out = tmp_path / "control_chars.docx"

    build_survey_report(result, out, title=control_title)

    assert out.exists()
    doc = Document(str(out))  # 必须可被 python-docx 重新打开

    all_text = "\n".join(p.text for p in doc.paragraphs)
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                all_text += cell.text

    for cp in (0x01, 0x0B, 0x0C):
        assert chr(cp) not in all_text


def test_regression_section_reports_r2(tmp_path):
    result = {
        "regression": {
            "n": 100,
            "r2": 0.812345,
            "adj_r2": 0.805,
            "f_p": 0.0000001,
            "coefs": [
                {"name": "const", "coef": 1.0, "se": 0.1, "t": 10.0, "p": 0.0001, "vif": None},
                {"name": "x", "coef": 2.0, "se": 0.2, "t": 10.0, "p": 0.0001, "vif": 1.0},
            ],
        }
    }
    out = tmp_path / "reg.docx"
    build_survey_report(result, out, title="t")
    doc = Document(str(out))

    texts = " ".join(p.text for p in doc.paragraphs)
    assert "0.812" in texts
    assert "0.805" in texts

    table = doc.tables[0]
    assert table.rows[1].cells[4].text == "<0.001"  # const 的 p 值
