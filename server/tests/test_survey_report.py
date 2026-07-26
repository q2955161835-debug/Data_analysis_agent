import numpy as np
import pandas as pd
from docx import Document

from app.engine.survey import stats
from app.engine.survey.report import add_three_line_table, build_survey_report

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
