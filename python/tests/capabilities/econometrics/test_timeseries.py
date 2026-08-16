from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from da_worker.capabilities.econometrics.contracts import TimeSeriesParams
from da_worker.capabilities.econometrics.timeseries import run_timeseries


def _time_series(rows: int = 72) -> pd.DataFrame:
    rng = np.random.default_rng(99)
    values = [10.0]
    for _ in range(1, rows):
        values.append(2.0 + 0.75 * values[-1] + rng.normal(scale=0.45))
    return pd.DataFrame({"month": pd.date_range("2020-01-01", periods=rows, freq="MS"), "value": values})


@pytest.mark.parametrize("method", ["arima", "ets"])
def test_timeseries_reports_adf_acf_pacf_and_forecast_intervals(method: str) -> None:
    result = run_timeseries(
        _time_series(),
        TimeSeriesParams(
            value="value",
            time="month",
            method=method,
            arima_order=(1, 0, 0) if method == "arima" else None,
            forecast_periods=6,
        ),
    )

    assert len(result["estimates"]["forecast"]) == 6
    assert all(item["lower"] <= item["estimate"] <= item["upper"] for item in result["estimates"]["forecast"])
    assert result["diagnostics"]["adf"]["pValue"] is not None
    assert len(result["diagnostics"]["acf"]) >= 2
    assert len(result["diagnostics"]["pacf"]) >= 2
    assert result["specification"]["frequency"] == "MS"


def test_timeseries_rejects_irregular_frequency_and_small_samples() -> None:
    irregular = _time_series().drop(index=10).reset_index(drop=True)
    with pytest.raises(ValueError, match="ECON_TIME_FREQUENCY_IRREGULAR"):
        run_timeseries(
            irregular,
            TimeSeriesParams(value="value", time="month", method="arima", arima_order=(1, 0, 0), forecast_periods=3),
        )

    with pytest.raises(ValueError, match="ECON_SAMPLE_INSUFFICIENT"):
        run_timeseries(
            _time_series(10),
            TimeSeriesParams(value="value", time="month", method="ets", forecast_periods=3),
        )
