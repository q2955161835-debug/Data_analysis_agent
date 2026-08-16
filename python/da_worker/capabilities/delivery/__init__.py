__all__ = ["build_delivery_docx", "build_survey_report"]


def build_delivery_docx(*args, **kwargs):
    from .docx_report import build_delivery_docx as implementation

    return implementation(*args, **kwargs)


def build_survey_report(*args, **kwargs):
    from .docx_report import build_survey_report as implementation

    return implementation(*args, **kwargs)
