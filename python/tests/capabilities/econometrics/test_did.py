from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from da_worker.capabilities.econometrics.contracts import DidParams
from da_worker.capabilities.econometrics.did import run_did


def _did_frame() -> pd.DataFrame:
    rng = np.random.default_rng(42)
    entities = np.repeat(np.arange(30), 8)
    periods = np.tile(np.arange(8), 30)
    treatment = (entities >= 15).astype(int)
    post = (periods >= 4).astype(int)
    entity_effect = np.repeat(rng.normal(scale=1.0, size=30), 8)
    outcome = entity_effect + 0.25 * periods + 3.0 * treatment * post + rng.normal(scale=0.2, size=len(entities))
    return pd.DataFrame(
        {"entity": entities, "time": periods, "treatment": treatment, "post": post, "outcome": outcome}
    )


def test_did_recovers_interaction_and_makes_parallel_trends_boundary_explicit() -> None:
    result = run_did(
        _did_frame(),
        DidParams(outcome="outcome", treatment="treatment", post="post", entity="entity", time="time"),
    )

    effect = result["estimates"]["treatmentEffect"]
    assert effect["estimate"] == pytest.approx(3.0, abs=0.12)
    assert effect["stdError"] > 0
    assert result["diagnostics"]["treatedPostRows"] > 0
    assert any(item["code"] == "DID_PARALLEL_TRENDS_NOT_ESTABLISHED" for item in result["warnings"])
    assert any(item["code"] == "DID_NO_ANTICIPATION_NOT_ESTABLISHED" for item in result["warnings"])
    assert result["assumptions"]["parallelTrends"]["status"] == "not-established"


def test_did_rejects_treatment_without_between_group_variation() -> None:
    frame = _did_frame().assign(treatment=1)

    with pytest.raises(ValueError, match="DID_TREATMENT_NO_VARIATION"):
        run_did(
            frame,
            DidParams(outcome="outcome", treatment="treatment", post="post", entity="entity", time="time"),
        )
