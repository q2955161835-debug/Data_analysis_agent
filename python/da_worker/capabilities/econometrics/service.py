from __future__ import annotations

from pydantic import BaseModel

from ...contracts import WorkerRequest, WorkerResponse
from ..tabular_json import run_tabular_json_operation
from .contracts import DidParams, IvParams, PanelParams, TimeSeriesParams
from .did import run_did
from .iv import run_iv
from .panel import run_panel
from .timeseries import run_timeseries


def _run(request: WorkerRequest, model: type[BaseModel], analyze) -> WorkerResponse:
    return run_tabular_json_operation(
        request,
        model,
        analyze,
        error_prefix="ECON",
        result_filename="econometrics-result.json",
        media_type="application/vnd.da.econometrics+json",
        transformation_prefix="econometrics",
    )


def run_panel_operation(request: WorkerRequest) -> WorkerResponse:
    return _run(request, PanelParams, run_panel)


def run_did_operation(request: WorkerRequest) -> WorkerResponse:
    return _run(request, DidParams, run_did)


def run_iv_operation(request: WorkerRequest) -> WorkerResponse:
    return _run(request, IvParams, run_iv)


def run_timeseries_operation(request: WorkerRequest) -> WorkerResponse:
    return _run(request, TimeSeriesParams, run_timeseries)
