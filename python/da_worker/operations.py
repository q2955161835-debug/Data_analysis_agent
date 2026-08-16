from __future__ import annotations

from .capabilities.acquisition.contracts import CrawlParams
from .capabilities.acquisition.service import run_crawl, run_http_table
from .capabilities.statistics.service import SurveyParameters, run_survey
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
    registry.register(
        OperationDefinition(
            capability="statistics",
            operation="survey.analyze",
            parameter_model=SurveyParameters,
            input_media_types=(
                "application/vnd.ms-excel",
                "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                "text/csv",
            ),
            output_media_types=(
                "application/json",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            ),
            required_skills=("statistical-analysis",),
            default_risks=("external_code", "read", "write"),
            handler=run_survey,
        )
    )
    return registry
