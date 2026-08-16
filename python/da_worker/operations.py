from __future__ import annotations

from .capabilities.acquisition.contracts import CrawlParams
from .capabilities.acquisition.service import run_crawl, run_http_table
from .capabilities.econometrics.contracts import DidParams, IvParams, PanelParams, TimeSeriesParams
from .capabilities.econometrics.service import (
    run_did_operation,
    run_iv_operation,
    run_panel_operation,
    run_timeseries_operation,
)
from .capabilities.quality.contracts import QualityCleanParameters, QualityProfileParameters
from .capabilities.quality.service import run_clean, run_profile
from .capabilities.statistics.contracts import (
    CorrelationParams,
    DescriptiveParams,
    FactorDiagnosticsParams,
    GroupCompareParams,
    RegressionParams,
)
from .capabilities.statistics.service import (
    SurveyParameters,
    run_correlation,
    run_descriptive,
    run_factor_diagnostics,
    run_group_compare,
    run_regression,
    run_survey,
)
from .registry import OperationDefinition, OperationRegistry


def create_default_registry() -> OperationRegistry:
    registry = OperationRegistry()
    for operation, handler in [
        ("acquisition.crawl", run_crawl),
        ("acquisition.http_table", run_http_table),
    ]:
        registry.register(
            OperationDefinition(
                capability="acquisition",
                operation=operation,
                parameter_model=CrawlParams,
                input_media_types=(),
                output_media_types=(
                    "application/vnd.da.acquisition-records+json",
                    "application/vnd.da.acquisition-sources+json",
                    "text/html",
                ),
                required_skills=("web-scraping",),
                default_risks=("external_code", "network", "read", "write"),
                handler=handler,
            )
        )
    for operation, parameters, handler, outputs, risks in [
        (
            "quality.clean",
            QualityCleanParameters,
            run_clean,
            ("text/csv", "application/x-ndjson"),
            ("destructive", "read", "write"),
        ),
        (
            "quality.profile",
            QualityProfileParameters,
            run_profile,
            ("application/vnd.da.quality-report+json",),
            ("read", "write"),
        ),
    ]:
        registry.register(
            OperationDefinition(
                capability="quality",
                operation=operation,
                parameter_model=parameters,
                input_media_types=(
                    "application/vnd.ms-excel",
                    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    "text/csv",
                ),
                output_media_types=outputs,
                required_skills=("data-quality-provenance",),
                default_risks=risks,
                handler=handler,
            )
        )
    tabular_inputs = (
        "application/vnd.ms-excel",
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "text/csv",
    )
    for operation, parameters, handler in [
        ("statistics.correlation", CorrelationParams, run_correlation),
        ("statistics.descriptive", DescriptiveParams, run_descriptive),
        ("statistics.factor_diagnostics", FactorDiagnosticsParams, run_factor_diagnostics),
        ("statistics.group_compare", GroupCompareParams, run_group_compare),
        ("statistics.regression", RegressionParams, run_regression),
    ]:
        registry.register(
            OperationDefinition(
                capability="statistics",
                operation=operation,
                parameter_model=parameters,
                input_media_types=tabular_inputs,
                output_media_types=("application/vnd.da.statistics+json",),
                required_skills=("statistical-analysis",),
                default_risks=("external_code", "read", "write"),
                handler=handler,
            )
        )
    for operation in ["statistics.survey.analyze", "survey.analyze"]:
        registry.register(
            OperationDefinition(
                capability="statistics",
                operation=operation,
                parameter_model=SurveyParameters,
                input_media_types=tabular_inputs,
                output_media_types=(
                    "application/json",
                    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                ),
                required_skills=("statistical-analysis",),
                default_risks=("external_code", "read", "write"),
                handler=run_survey,
            )
        )
    for operation, parameters, handler in [
        ("econometrics.did", DidParams, run_did_operation),
        ("econometrics.iv", IvParams, run_iv_operation),
        ("econometrics.panel", PanelParams, run_panel_operation),
        ("econometrics.timeseries", TimeSeriesParams, run_timeseries_operation),
    ]:
        registry.register(
            OperationDefinition(
                capability="econometrics",
                operation=operation,
                parameter_model=parameters,
                input_media_types=tabular_inputs,
                output_media_types=("application/vnd.da.econometrics+json",),
                required_skills=("econometrics-analysis",),
                default_risks=("external_code", "read", "write"),
                handler=handler,
            )
        )
    return registry
