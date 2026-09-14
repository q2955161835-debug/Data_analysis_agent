from __future__ import annotations

import numpy as np
import pandas as pd
import statsmodels.api as sm
from linearmodels.panel import PanelOLS

from .contracts import DidParams
from .diagnostics import (
    coefficient_records,
    finite,
    normalize_time_column,
    numeric_analysis_frame,
    result_contract,
    software_versions,
    warning,
)


def _binary(series: pd.Series, code: str) -> None:
    values = set(series.unique())
    if not values <= {0, 1}:
        raise ValueError(f"{code}: indicator must contain only 0 and 1")
    if len(values) < 2:
        raise ValueError(f"{code}: indicator requires both 0 and 1")


def run_did(frame: pd.DataFrame, params: DidParams) -> dict[str, object]:
    identities = [item for item in (params.entity, params.time) if item is not None]
    data, dropped_rows = numeric_analysis_frame(
        frame,
        [params.outcome, params.treatment, params.post, *params.covariates],
        identities,
    )
    if len(data) < 20:
        raise ValueError("ECON_SAMPLE_INSUFFICIENT: DID requires at least 20 usable rows")
    _binary(data[params.treatment], "DID_TREATMENT_NO_VARIATION")
    _binary(data[params.post], "DID_POST_NO_VARIATION")
    data = data.copy()
    interaction = "treatment_x_post"
    data[interaction] = data[params.treatment] * data[params.post]
    treated_post_rows = int((data[interaction] == 1).sum())
    if treated_post_rows == 0:
        raise ValueError("DID_TREATED_POST_MISSING: no treated post-period observations are available")

    if params.entity is not None and params.time is not None:
        normalize_time_column(data, params.time)
        if data.duplicated([params.entity, params.time]).any():
            raise ValueError("ECON_PANEL_INDEX_DUPLICATE: entity-time rows must be unique")
        if data.groupby(params.entity)[params.treatment].nunique().max() > 1:
            raise ValueError("DID_TREATMENT_GROUP_UNSTABLE: treatment-group membership changes within entity")
        if data.groupby(params.time)[params.post].nunique().max() > 1:
            raise ValueError("DID_POST_INCONSISTENT: post indicator is inconsistent within a period")
        data = data.sort_values([params.entity, params.time]).set_index([params.entity, params.time])
        exogenous = sm.add_constant(data[[interaction, *params.covariates]], has_constant="add")
        model = PanelOLS(
            data[params.outcome],
            exogenous,
            entity_effects=True,
            time_effects=True,
            drop_absorbed=True,
            check_rank=True,
        )
        try:
            fitted = model.fit(cov_type="clustered", cluster_entity=True)
        except (ValueError, np.linalg.LinAlgError) as exc:
            raise ValueError("DID_ESTIMATION_FAILED: DID model could not be identified from the supplied design") from exc
        covariance = "cluster-entity"
        fixed_effects = [params.entity, params.time]
    else:
        exogenous = sm.add_constant(data[[params.treatment, params.post, interaction, *params.covariates]], has_constant="add")
        try:
            fitted = sm.OLS(data[params.outcome], exogenous).fit(cov_type="HC1")
        except (ValueError, np.linalg.LinAlgError) as exc:
            raise ValueError("DID_ESTIMATION_FAILED: DID model could not be identified from the supplied design") from exc
        covariance = "HC1"
        fixed_effects = []

    coefficients = coefficient_records(fitted)
    effect = next(item for item in coefficients if item["name"] == interaction)
    warnings = [
        warning(
            "DID_PARALLEL_TRENDS_NOT_ESTABLISHED",
            "This specification does not by itself establish parallel pre-treatment trends or rule out concurrent shocks",
        ),
        warning(
            "DID_NO_ANTICIPATION_NOT_ESTABLISHED",
            "This specification does not establish that treated units did not respond before the designated post period",
        ),
    ]
    if dropped_rows:
        warnings.append(warning("ECON_ROWS_DROPPED", f"Dropped {dropped_rows} rows with missing or non-finite model values"))

    return result_contract(
        specification={
            "model": "difference-in-differences",
            "outcome": params.outcome,
            "treatment": params.treatment,
            "post": params.post,
            "covariates": params.covariates,
            "interaction": interaction,
            "fixedEffects": fixed_effects,
            "covariance": covariance,
            "formula": f"{params.outcome} ~ {params.treatment} * {params.post}",
        },
        assumptions={
            "parallelTrends": {"status": "not-established", "testable": "partially"},
            "noAnticipation": {"status": "not-established", "testable": "partially"},
            "noConcurrentDifferentialShock": {"status": "not-testable", "testable": False},
        },
        diagnostics={
            "treatedPostRows": treated_post_rows,
            "treatedPreRows": int(((data[params.treatment] == 1) & (data[params.post] == 0)).sum()),
            "controlPostRows": int(((data[params.treatment] == 0) & (data[params.post] == 1)).sum()),
            "nObs": int(fitted.nobs),
            "rSquared": finite(fitted.rsquared),
        },
        estimates={"treatmentEffect": effect, "coefficients": coefficients},
        warnings=warnings,
        reproducibility={
            "software": software_versions(),
            "rowsUsed": int(fitted.nobs),
            "rowsDropped": dropped_rows,
            "sortedBy": identities,
        },
    )
