from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from da_worker.capabilities.econometrics.contracts import IvParams
from da_worker.capabilities.econometrics.iv import run_iv


def _iv_frame(first_stage_strength: float = 0.9) -> pd.DataFrame:
    rng = np.random.default_rng(7)
    rows = 600
    instrument = rng.normal(size=rows)
    exogenous = rng.normal(size=rows)
    confounder = rng.normal(size=rows)
    endogenous = first_stage_strength * instrument + 0.4 * exogenous + confounder + rng.normal(scale=0.8, size=rows)
    outcome = 2.2 * endogenous + 0.6 * exogenous + confounder + rng.normal(scale=0.8, size=rows)
    return pd.DataFrame({"y": outcome, "x": exogenous, "endog": endogenous, "z": instrument})


def test_iv_recovers_structural_effect_and_reports_first_stage() -> None:
    result = run_iv(
        _iv_frame(),
        IvParams(dependent="y", exogenous=["x"], endogenous=["endog"], instruments=["z"], covariance="robust"),
    )

    coefficient = next(item for item in result["estimates"]["coefficients"] if item["name"] == "endog")
    assert coefficient["estimate"] == pytest.approx(2.2, abs=0.16)
    assert result["diagnostics"]["firstStage"][0]["fStatistic"] > 10
    assert not any(item["code"] == "IV_WEAK_INSTRUMENT" for item in result["warnings"])
    assert result["assumptions"]["exclusionRestriction"]["status"] == "not-testable"


def test_iv_warns_when_instrument_is_weak() -> None:
    result = run_iv(
        _iv_frame(first_stage_strength=0.03),
        IvParams(dependent="y", exogenous=["x"], endogenous=["endog"], instruments=["z"]),
    )

    assert any(item["code"] == "IV_WEAK_INSTRUMENT" for item in result["warnings"])
    assert result["diagnostics"]["firstStage"][0]["fStatistic"] < 10
