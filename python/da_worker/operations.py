from __future__ import annotations

from importlib import import_module

from .capabilities.acquisition.contracts import CrawlParams
from .capabilities.delivery.contracts import DeliverySpec
from .capabilities.econometrics.contracts import DidParams, IvParams, PanelParams, TimeSeriesParams
from .capabilities.enterprise.contracts import CohortParams, KpiParams, VarianceParams
from .capabilities.quality.contracts import QualityCleanParameters, QualityProfileParameters
from .capabilities.validation.contracts import ValidationParameters
from .capabilities.statistics.categorical_contracts import ContingencyParams, FrequencyParams, LogisticParams
from .capabilities.statistics.contracts import (
    CorrelationParams,
    DescriptiveParams,
    FactorDiagnosticsParams,
    GroupCompareParams,
    RegressionParams,
    SurveyParameters,
)
from .registry import OperationDefinition, OperationRegistry


def _lazy_handler(module_name: str, function_name: str):
    def handler(request):
        module = import_module(module_name)
        return getattr(module, function_name)(request)

    return handler


def create_default_registry() -> OperationRegistry:
    registry = OperationRegistry()
    for operation, handler in [
        ("acquisition.crawl", _lazy_handler("da_worker.capabilities.acquisition.service", "run_crawl")),
        ("acquisition.http_table", _lazy_handler("da_worker.capabilities.acquisition.service", "run_http_table")),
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
            _lazy_handler("da_worker.capabilities.quality.service", "run_clean"),
            ("text/csv", "application/x-ndjson"),
            ("destructive", "read", "write"),
        ),
        (
            "quality.profile",
            QualityProfileParameters,
            _lazy_handler("da_worker.capabilities.quality.service", "run_profile"),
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
        ("statistics.contingency", ContingencyParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_contingency")),
        ("statistics.correlation", CorrelationParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_correlation")),
        ("statistics.descriptive", DescriptiveParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_descriptive")),
        ("statistics.factor_diagnostics", FactorDiagnosticsParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_factor_diagnostics")),
        ("statistics.frequency", FrequencyParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_frequency")),
        ("statistics.group_compare", GroupCompareParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_group_compare")),
        ("statistics.logistic", LogisticParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_logistic")),
        ("statistics.regression", RegressionParams, _lazy_handler("da_worker.capabilities.statistics.service", "run_regression")),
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
                handler=_lazy_handler("da_worker.capabilities.statistics.service", "run_survey"),
            )
        )
    registry.register(
        OperationDefinition(
            capability="delivery",
            operation="delivery.package",
            parameter_model=DeliverySpec,
            input_media_types=(
                "application/json",
                "application/vnd.da.enterprise-analysis+json",
                "application/vnd.da.econometrics+json",
                "application/vnd.da.metric-contract+json",
                "application/vnd.da.quality-report+json",
                "application/vnd.da.statistics+json",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "text/csv",
            ),
            output_media_types=(
                "application/pdf",
                "application/vnd.da.candidate-manifest+json",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
                "image/png",
            ),
            required_skills=("deliverable-production", "anti-defensive-writing"),
            default_risks=("external_code", "read", "write"),
            handler=_lazy_handler("da_worker.capabilities.delivery.package", "run_delivery_package"),
        )
    )
    registry.register(
        OperationDefinition(
            capability="validation",
            operation="validation.verify",
            parameter_model=ValidationParameters,
            input_media_types=("application/vnd.da.candidate-manifest+json",),
            output_media_types=("application/vnd.da.validation+json",),
            required_skills=("delivery-validation",),
            default_risks=("external_code", "read", "write"),
            handler=_lazy_handler("da_worker.capabilities.validation.service", "validate_delivery"),
        )
    )
    for operation, parameters, handler in [
        ("econometrics.did", DidParams, _lazy_handler("da_worker.capabilities.econometrics.service", "run_did_operation")),
        ("econometrics.iv", IvParams, _lazy_handler("da_worker.capabilities.econometrics.service", "run_iv_operation")),
        ("econometrics.panel", PanelParams, _lazy_handler("da_worker.capabilities.econometrics.service", "run_panel_operation")),
        ("econometrics.timeseries", TimeSeriesParams, _lazy_handler("da_worker.capabilities.econometrics.service", "run_timeseries_operation")),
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
    for operation, parameters, handler in [
        ("enterprise.cohort", CohortParams, _lazy_handler("da_worker.capabilities.enterprise.service", "run_cohort")),
        ("enterprise.kpi", KpiParams, _lazy_handler("da_worker.capabilities.enterprise.service", "run_kpi")),
        ("enterprise.variance", VarianceParams, _lazy_handler("da_worker.capabilities.enterprise.service", "run_variance")),
    ]:
        registry.register(
            OperationDefinition(
                capability="enterprise",
                operation=operation,
                parameter_model=parameters,
                input_media_types=tabular_inputs,
                output_media_types=(
                    "application/vnd.da.metric-contract+json",
                    "text/csv",
                    "application/vnd.da.enterprise-analysis+json",
                ),
                required_skills=("enterprise-analysis",),
                default_risks=("read", "write"),
                handler=handler,
            )
        )
    return registry
