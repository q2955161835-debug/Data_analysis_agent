from __future__ import annotations

from html import escape
import os
from pathlib import Path

from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.cidfonts import UnicodeCIDFont
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import Image, KeepTogether, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle

from ...security.text import xml_safe
from .contracts import DeliveryMaterial
from .formatting import field_label, format_value


def _safe_markup(value: object) -> str:
    return escape(xml_safe(value))


def _font(language: str) -> str:
    if language == "zh-CN":
        windows = Path(os.environ.get("WINDIR", "C:/Windows"))
        candidates = (
            windows / "Fonts" / "msyh.ttc",
            windows / "Fonts" / "simhei.ttf",
            Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
            Path("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc"),
            Path("/System/Library/Fonts/PingFang.ttc"),
        )
        for path in candidates:
            if not path.is_file():
                continue
            try:
                name = "DAUnicodeCJK"
                pdfmetrics.getFont(name)
            except KeyError:
                try:
                    pdfmetrics.registerFont(TTFont(name, str(path), subfontIndex=0))
                    pdfmetrics.registerFontFamily(name, normal=name, bold=name, italic=name, boldItalic=name)
                except Exception:
                    continue
            return name
        name = "STSong-Light"
        try:
            pdfmetrics.getFont(name)
        except KeyError:
            pdfmetrics.registerFont(UnicodeCIDFont(name))
        return name
    return "Helvetica"


def _table(material: DeliveryMaterial, font_name: str, language: str) -> Table:
    fields = [str(field) for field in material.frame.columns]
    rows: list[list[str]] = [
        [_safe_markup(field_label(field, material.units.get(field))) for field in fields]
    ]
    rows.extend(
        [
            _safe_markup(format_value(row[field], unit=material.units.get(field), field=field, language=language))
            for field in fields
        ]
        for _, row in material.frame.iterrows()
    )
    widths = [6.5 * inch / len(fields)] * len(fields)
    table = Table(rows, colWidths=widths, repeatRows=1, hAlign="LEFT")
    style = [
        ("FONTNAME", (0, 0), (-1, -1), font_name),
        ("FONTSIZE", (0, 0), (-1, -1), 9),
        ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#F2F4F7")),
        ("TEXTCOLOR", (0, 0), (-1, 0), colors.HexColor("#0B2545")),
        ("FONTNAME", (0, 0), (-1, 0), font_name),
        ("LINEABOVE", (0, 0), (-1, 0), 0.8, colors.black),
        ("LINEBELOW", (0, 0), (-1, 0), 0.5, colors.black),
        ("LINEBELOW", (0, -1), (-1, -1), 0.8, colors.black),
        ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
        ("LEFTPADDING", (0, 0), (-1, -1), 6),
        ("RIGHTPADDING", (0, 0), (-1, -1), 6),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
    ]
    for column_index, field in enumerate(fields):
        if material.frame[field].map(lambda value: isinstance(value, (int, float)) and not isinstance(value, bool)).all():
            style.append(("ALIGN", (column_index, 1), (column_index, -1), "RIGHT"))
    table.setStyle(TableStyle(style))
    return table


def build_pdf_report(
    materials: list[DeliveryMaterial],
    out_path: Path,
    *,
    title: str,
    language: str,
    chart_paths: dict[int, tuple[Path, str]],
    include_reproducibility: bool = True,
) -> None:
    font_name = _font(language)
    styles = getSampleStyleSheet()
    body = ParagraphStyle(
        "DeliveryBody",
        parent=styles["BodyText"],
        fontName=font_name,
        fontSize=10.5,
        leading=14,
        spaceAfter=6,
        alignment=TA_LEFT,
    )
    heading = ParagraphStyle(
        "DeliveryHeading",
        parent=styles["Heading1"],
        fontName=font_name,
        fontSize=16,
        leading=20,
        textColor=colors.HexColor("#2E74B5"),
        spaceBefore=14,
        spaceAfter=8,
    )
    title_style = ParagraphStyle(
        "DeliveryTitle",
        parent=styles["Title"],
        fontName=font_name,
        fontSize=23,
        leading=28,
        textColor=colors.HexColor("#0B2545"),
        alignment=TA_LEFT,
        spaceAfter=16,
    )
    source_style = ParagraphStyle(
        "DeliverySource",
        parent=body,
        fontName=font_name,
        fontSize=8.5,
        leading=11,
        textColor=colors.HexColor("#6B7280"),
        spaceBefore=4,
        spaceAfter=4,
    )

    document = SimpleDocTemplate(
        str(out_path),
        pagesize=letter,
        rightMargin=inch,
        leftMargin=inch,
        topMargin=inch,
        bottomMargin=inch,
        title=xml_safe(title),
        author="Data Analysis Agent",
    )
    story: list[object] = [
        Paragraph(_safe_markup("数据分析候选交付" if language == "zh-CN" else "DATA ANALYSIS CANDIDATE"), source_style),
        Paragraph(_safe_markup(title), title_style),
    ]
    for index, material in enumerate(materials):
        story.append(Paragraph(_safe_markup(material.title), heading))
        if material.kind == "narrative":
            for label, value in material.narrative:
                story.append(Paragraph(f"<b>{_safe_markup(label)}:</b> {_safe_markup(value)}", body))
        elif material.kind in {"table", "appendix"}:
            story.append(_table(material, font_name, language))
        elif material.kind == "chart":
            chart_path, alt_text = chart_paths[index]
            image = Image(str(chart_path), width=5.5 * inch, height=3.09375 * inch)
            story.append(KeepTogether([image, Paragraph(_safe_markup(alt_text), source_style)]))
        prefix = "来源：" if language == "zh-CN" else "Source: "
        story.append(Paragraph(_safe_markup(prefix + ", ".join(material.source_artifacts)), source_style))
        story.append(Spacer(1, 6))

    if include_reproducibility:
        sources = sorted({source for material in materials for source in material.source_artifacts})
        label = "复现信息" if language == "zh-CN" else "Reproducibility"
        text = "本候选交付仅由已声明来源生成：" if language == "zh-CN" else "Generated only from declared sources: "
        story.append(Paragraph(f"<b>{_safe_markup(label)}:</b> {_safe_markup(text + ', '.join(sources))}", body))

    def page(canvas, doc) -> None:
        canvas.saveState()
        canvas.setTitle(xml_safe(title))
        canvas.setAuthor("Data Analysis Agent")
        canvas.setFont(font_name, 8.5)
        canvas.setFillColor(colors.HexColor("#6B7280"))
        header = "候选分析报告" if language == "zh-CN" else "Candidate Analysis Report"
        canvas.drawString(inch, letter[1] - 0.55 * inch, header)
        footer = f"第 {doc.page} 页" if language == "zh-CN" else f"Page {doc.page}"
        canvas.drawRightString(letter[0] - inch, 0.5 * inch, footer)
        canvas.restoreState()

    document.build(story, onFirstPage=page, onLaterPages=page)
