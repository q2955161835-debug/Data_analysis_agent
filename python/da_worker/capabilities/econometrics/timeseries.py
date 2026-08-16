from __future__ import annotations

import numpy as np
import pandas as pd
from pandas.tseries.frequencies import to_offset
from scipy import stats
from statsmodels.stats.diagnostic import acorr_ljungbox
from statsmodels.tsa.arima.model import ARIMA
from statsmodels.tsa.holtwinters import ExponentialSmoothing
from statsmodels.tsa.stattools import acf, adfuller, pacf

from .contracts import TimeSeriesParams
from .diagnostics import finite, result_contract, software_versions, warning


def _diagnostics(series: pd.Series, residuals: np.ndarray) -> dict[str, object]:
    adf_statistic, adf_p_value, used_lag, observations, critical, _ = adfuller(series.to_numpy(dtype=float), autolag="AIC")
    nlags = min(10, max(1, len(series) // 4), len(series) // 2 - 1)
    autocorrelation = [finite(value) for value in acf(series, nlags=nlags, fft=False)]
    partial_autocorrelation = [finite(value) for value in pacf(series, nlags=nlags, method="ywm")]
    ljung_lag = min(10, max(1, len(residuals) // 5))
    ljung = acorr_ljungbox(residuals, lags=[ljung_lag], return_df=True).iloc[0]
    return {
        "adf": {
            "statistic": finite(adf_statistic),
            "pValue": finite(adf_p_value),
            "usedLag": int(used_lag),
            "observations": int(observations),
            "criticalValues": {key: finite(value) for key, value in critical.items()},
        },
        "acf": autocorrelation,
        "pacf": partial_autocorrelation,
        "ljungBox": {"lag": ljung_lag, "statistic": finite(ljung["lb_stat"]), "pValue": finite(ljung["lb_pvalue"])},
    }


def run_timeseries(frame: pd.DataFrame, params: TimeSeriesParams) -> dict[str, object]:
    missing = [column for column in (params.time, params.value) if column not in frame.columns]
    if missing:
        raise ValueError(f"ECON_COLUMN_MISSING: {', '.join(missing)}")
    data = frame[[params.time, params.value]].copy()
    data[params.time] = pd.to_datetime(data[params.time], errors="coerce")
    data[params.value] = pd.to_numeric(data[params.value], errors="coerce").replace([np.inf, -np.inf], np.nan)
    original_rows = len(data)
    data = data.dropna().sort_values(params.time)
    dropped_rows = original_rows - len(data)
    if len(data) < 24:
        raise ValueError("ECON_SAMPLE_INSUFFICIENT: time-series analysis requires at least 24 regular observations")
    if data[params.time].duplicated().any():
        raise ValueError("ECON_TIME_DUPLICATE: time values must be unique")
    frequency = pd.infer_freq(pd.DatetimeIndex(data[params.time]))
    if frequency is None:
        raise ValueError("ECON_TIME_FREQUENCY_IRREGULAR: a regular frequency could not be inferred")
    time_index = pd.DatetimeIndex(data[params.time], freq=frequency)
    series = pd.Series(data[params.value].to_numpy(dtype=float), index=time_index, name=params.value)
    if series.nunique() < 2:
        raise ValueError("ECON_SERIES_CONSTANT: time-series values require variation")

    try:
        if params.method == "arima":
            fitted = ARIMA(series, order=params.arima_order).fit()
            prediction = fitted.get_forecast(steps=params.forecast_periods).summary_frame(alpha=0.05)
            estimates = prediction["mean"].to_numpy(dtype=float)
            lower = prediction["mean_ci_lower"].to_numpy(dtype=float)
            upper = prediction["mean_ci_upper"].to_numpy(dtype=float)
            residuals = np.asarray(fitted.resid, dtype=float)
            model_details: dict[str, object] = {"arimaOrder": list(params.arima_order or ())}
            warnings: list[dict[str, object]] = []
        else:
            fitted = ExponentialSmoothing(series, trend="add", initialization_method="estimated").fit(optimized=True)
            estimates = np.asarray(fitted.forecast(params.forecast_periods), dtype=float)
            residuals = np.asarray(fitted.resid, dtype=float)
            standard_error = float(np.std(residuals, ddof=max(1, len(fitted.params))))
            multiplier = stats.norm.ppf(0.975)
            horizon_scale = np.sqrt(np.arange(1, params.forecast_periods + 1, dtype=float))
            lower = estimates - multiplier * standard_error * horizon_scale
            upper = estimates + multiplier * standard_error * horizon_scale
            model_details = {"trend": "additive"}
            warnings = [
                warning(
                    "TS_INTERVAL_APPROXIMATE",
                    "ETS forecast intervals use a transparent residual-normal approximation rather than a simulated state-space interval",
                )
            ]
    except (ValueError, np.linalg.LinAlgError) as exc:
        raise ValueError("TS_ESTIMATION_FAILED: time-series model could not be fitted with the supplied specification") from exc

    diagnostics = _diagnostics(series, residuals)
    if diagnostics["adf"]["pValue"] is not None and float(diagnostics["adf"]["pValue"]) >= 0.05:
        warnings.append(warning("TS_NONSTATIONARY_EVIDENCE", "ADF does not reject a unit root at alpha 0.05"))
    if diagnostics["ljungBox"]["pValue"] is not None and float(diagnostics["ljungBox"]["pValue"]) < 0.05:
        warnings.append(warning("TS_RESIDUAL_AUTOCORRELATION", "Ljung-Box indicates residual autocorrelation"))
    if dropped_rows:
        warnings.append(warning("ECON_ROWS_DROPPED", f"Dropped {dropped_rows} rows with missing or non-finite values"))

    offset = to_offset(frequency)
    last_time = series.index[-1]
    forecast = [
        {
            "time": (last_time + offset * (index + 1)).isoformat(),
            "estimate": finite(estimates[index]),
            "lower": finite(lower[index]),
            "upper": finite(upper[index]),
        }
        for index in range(params.forecast_periods)
    ]
    return result_contract(
        specification={
            "model": params.method,
            "value": params.value,
            "time": params.time,
            "frequency": frequency,
            "forecastPeriods": params.forecast_periods,
            **model_details,
        },
        assumptions={
            "regularFrequency": {"status": "pass", "testable": True},
            "stationarity": {"status": "diagnosed", "testable": True},
            "stableDynamics": {"status": "not-established", "testable": "partially"},
        },
        diagnostics=diagnostics,
        estimates={"forecast": forecast, "nObs": len(series)},
        warnings=warnings,
        reproducibility={
            "software": software_versions(),
            "rowsUsed": len(series),
            "rowsDropped": dropped_rows,
            "timeRange": {"start": series.index[0].isoformat(), "end": series.index[-1].isoformat()},
        },
    )
