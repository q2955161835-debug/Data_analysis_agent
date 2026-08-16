from __future__ import annotations

import numpy as np
import pandas as pd
import statsmodels.api as sm
from linearmodels.iv import IV2SLS

from .contracts import IvParams
from .diagnostics import (
    coefficient_records,
    finite,
    numeric_analysis_frame,
    result_contract,
    software_versions,
    warning,
)


def run_iv(frame: pd.DataFrame, params: IvParams) -> dict[str, object]:
    columns = [params.dependent, *params.exogenous, *params.endogenous, *params.instruments]
    data, dropped_rows = numeric_analysis_frame(frame, columns)
    if len(data) < max(30, len(columns) * 5):
        raise ValueError("ECON_SAMPLE_INSUFFICIENT: IV estimation requires more usable rows")
    exogenous = sm.add_constant(data[params.exogenous], has_constant="add")
    try:
        fitted = IV2SLS(
            data[params.dependent],
            exogenous,
            data[params.endogenous],
            data[params.instruments],
        ).fit(cov_type=params.covariance)
    except (ValueError, np.linalg.LinAlgError) as exc:
        raise ValueError("IV_IDENTIFICATION_FAILED: model matrices are rank deficient or unidentified") from exc

    first_stage = []
    warnings: list[dict[str, object]] = []
    for endogenous, row in fitted.first_stage.diagnostics.iterrows():
        f_statistic = finite(row["f.stat"])
        record = {
            "endogenous": str(endogenous),
            "rSquared": finite(row["rsquared"]),
            "partialRSquared": finite(row["partial.rsquared"]),
            "sheaRSquared": finite(row["shea.rsquared"]),
            "fStatistic": f_statistic,
            "fPValue": finite(row["f.pval"]),
            "distribution": str(row["f.dist"]),
        }
        first_stage.append(record)
        if f_statistic is None or float(f_statistic) < 10:
            warnings.append(warning("IV_WEAK_INSTRUMENT", f"First-stage strength for {endogenous} is below the conventional threshold of 10"))
    if dropped_rows:
        warnings.append(warning("ECON_ROWS_DROPPED", f"Dropped {dropped_rows} rows with missing or non-finite model values"))

    overidentification: dict[str, object]
    if len(params.instruments) > len(params.endogenous) and finite(fitted.sargan.stat) is not None:
        overidentification = {
            "status": "available",
            "statistic": finite(fitted.sargan.stat),
            "pValue": finite(fitted.sargan.pval),
            "distribution": str(fitted.sargan.dist_name),
        }
    else:
        overidentification = {"status": "not-applicable", "statistic": None, "pValue": None}

    return result_contract(
        specification={
            "model": "2SLS",
            "dependent": params.dependent,
            "exogenous": params.exogenous,
            "endogenous": params.endogenous,
            "instruments": params.instruments,
            "covariance": params.covariance,
            "formula": f"{params.dependent} ~ 1 + {' + '.join(params.exogenous)} + [{' + '.join(params.endogenous)} ~ {' + '.join(params.instruments)}]",
        },
        assumptions={
            "relevance": {"status": "diagnosed", "testable": True},
            "exclusionRestriction": {"status": "not-testable", "testable": False},
            "instrumentIndependence": {"status": "not-testable", "testable": False},
            "monotonicity": {"status": "not-assessed", "testable": "design-dependent"},
        },
        diagnostics={
            "firstStage": first_stage,
            "overidentification": overidentification,
            "nObs": int(fitted.nobs),
        },
        estimates={
            "coefficients": coefficient_records(fitted),
            "rSquared": finite(fitted.rsquared),
            "nObs": int(fitted.nobs),
        },
        warnings=warnings,
        reproducibility={
            "software": software_versions(),
            "rowsUsed": int(fitted.nobs),
            "rowsDropped": dropped_rows,
            "weakInstrumentThreshold": 10,
        },
    )
