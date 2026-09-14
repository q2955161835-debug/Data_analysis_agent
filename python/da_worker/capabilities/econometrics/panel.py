from __future__ import annotations

import numpy as np
import pandas as pd
import statsmodels.api as sm
from linearmodels.panel import PanelOLS, PooledOLS
from statsmodels.stats.diagnostic import het_breuschpagan
from statsmodels.stats.stattools import durbin_watson

from .contracts import PanelParams
from .diagnostics import (
    coefficient_records,
    finite,
    normalize_time_column,
    numeric_analysis_frame,
    result_contract,
    software_versions,
    warning,
)


def _cross_sectional_dependence(residuals: pd.Series) -> dict[str, object]:
    try:
        wide = residuals.unstack(level=0)
        correlation = wide.corr(min_periods=3).to_numpy(dtype=float)
        upper = correlation[np.triu_indices_from(correlation, k=1)]
        upper = upper[np.isfinite(upper)]
        return {
            "meanPairwiseResidualCorrelation": finite(np.mean(np.abs(upper))) if upper.size else None,
            "status": "available" if upper.size else "insufficient",
        }
    except (TypeError, ValueError):
        return {"meanPairwiseResidualCorrelation": None, "status": "insufficient"}


def run_panel(frame: pd.DataFrame, params: PanelParams) -> dict[str, object]:
    data, dropped_rows = numeric_analysis_frame(
        frame,
        [params.dependent, *params.predictors],
        [params.entity, params.time],
    )
    if data.duplicated([params.entity, params.time]).any():
        raise ValueError("ECON_PANEL_INDEX_DUPLICATE: entity-time rows must be unique")
    if len(data) < max(12, len(params.predictors) + 5):
        raise ValueError("ECON_SAMPLE_INSUFFICIENT: panel estimation requires more usable rows")
    if data[params.entity].nunique() < 2 or data[params.time].nunique() < 2:
        raise ValueError("ECON_PANEL_DIMENSION_INSUFFICIENT: panel requires multiple entities and periods")

    normalize_time_column(data, params.time)
    data = data.sort_values([params.entity, params.time]).set_index([params.entity, params.time])
    dependent = data[params.dependent]
    exogenous = sm.add_constant(data[params.predictors], has_constant="add")
    covariance_options: dict[str, object] = {}
    if params.effects == "pooled":
        model = PooledOLS(dependent, exogenous, check_rank=True)
    else:
        model = PanelOLS(
            dependent,
            exogenous,
            entity_effects=params.effects in {"entity", "two-way"},
            time_effects=params.effects in {"time", "two-way"},
            drop_absorbed=True,
            check_rank=True,
        )
    covariance = "unadjusted" if params.covariance == "nonrobust" else params.covariance
    if covariance.startswith("cluster-"):
        covariance = "clustered"
        covariance_options[f"cluster_{params.covariance.removeprefix('cluster-')}"] = True
    try:
        result = model.fit(cov_type=covariance, **covariance_options)
    except (ValueError, np.linalg.LinAlgError) as exc:
        raise ValueError("PANEL_ESTIMATION_FAILED: panel model could not be identified from the supplied design") from exc

    residuals = result.resids
    residual_values = np.asarray(residuals, dtype=float)
    design = np.asarray(exogenous, dtype=float)
    try:
        bp_statistic, bp_p_value, _, _ = het_breuschpagan(residual_values, design)
    except (ValueError, np.linalg.LinAlgError):
        bp_statistic, bp_p_value = None, None
    dw = finite(durbin_watson(residual_values))
    group_sizes = data.groupby(level=0).size()
    periods = data.index.get_level_values(1).nunique()
    warnings: list[dict[str, object]] = []
    if dropped_rows:
        warnings.append(warning("ECON_ROWS_DROPPED", f"Dropped {dropped_rows} rows with missing or non-finite model values"))
    if dw is not None and not 1.5 <= float(dw) <= 2.5:
        warnings.append(warning("PANEL_RESIDUAL_AUTOCORRELATION", "Durbin-Watson indicates possible residual autocorrelation"))
    if bp_p_value is not None and bp_p_value < 0.05:
        warnings.append(warning("PANEL_HETEROSKEDASTICITY", "Breusch-Pagan rejects homoskedastic residuals"))

    return result_contract(
        specification={
            "model": "panel",
            "dependent": params.dependent,
            "predictors": params.predictors,
            "entity": params.entity,
            "time": params.time,
            "effects": params.effects,
            "covariance": params.covariance,
            "formula": f"{params.dependent} ~ 1 + {' + '.join(params.predictors)}",
        },
        assumptions={
            "uniqueEntityTime": {"status": "pass", "testable": True},
            "conditionalExogeneity": {"status": "not-testable", "testable": False},
            "errorStructure": {"status": "diagnosed", "testable": True},
        },
        diagnostics={
            "duplicateEntityTimeRows": 0,
            "nEntities": int(data.index.get_level_values(0).nunique()),
            "nPeriods": int(periods),
            "balancedPanel": bool(group_sizes.nunique() == 1 and int(group_sizes.iloc[0]) == periods),
            "durbinWatson": dw,
            "breuschPagan": {"statistic": finite(bp_statistic), "pValue": finite(bp_p_value)},
            "crossSectionalDependence": _cross_sectional_dependence(residuals),
        },
        estimates={
            "coefficients": coefficient_records(result),
            "rSquared": finite(result.rsquared),
            "nObs": int(result.nobs),
        },
        warnings=warnings,
        reproducibility={
            "software": software_versions(),
            "rowsUsed": int(result.nobs),
            "rowsDropped": dropped_rows,
            "sortedBy": [params.entity, params.time],
        },
    )
