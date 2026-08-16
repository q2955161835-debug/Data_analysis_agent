from __future__ import annotations

import numpy as np
import pandas as pd
import pytest

from da_worker.capabilities.econometrics.contracts import PanelParams
from da_worker.capabilities.econometrics.panel import run_panel


def _panel_frame() -> pd.DataFrame:
    rng = np.random.default_rng(20260816)
    entities = np.repeat(np.arange(18), 8)
    periods = np.tile(np.arange(8), 18)
    x = rng.normal(size=len(entities))
    entity_effect = np.repeat(rng.normal(scale=1.5, size=18), 8)
    y = 1.8 * x + entity_effect + 0.15 * periods + rng.normal(scale=0.15, size=len(entities))
    return pd.DataFrame({"entity": entities, "time": periods, "x": x, "y": y})


def test_entity_fixed_effects_recover_slope_with_clustered_standard_errors() -> None:
    result = run_panel(
        _panel_frame(),
        PanelParams(
            dependent="y",
            predictors=["x"],
            entity="entity",
            time="time",
            effects="entity",
            covariance="cluster-entity",
        ),
    )

    coefficient = next(item for item in result["estimates"]["coefficients"] if item["name"] == "x")
    assert coefficient["estimate"] == pytest.approx(1.8, abs=0.08)
    assert coefficient["stdError"] > 0
    assert result["specification"]["effects"] == "entity"
    assert result["specification"]["covariance"] == "cluster-entity"
    assert result["diagnostics"]["balancedPanel"] is True
    assert result["reproducibility"]["software"]["linearmodels"].split(".")[0] == "7"
    assert set(result) == {"specification", "assumptions", "diagnostics", "estimates", "warnings", "reproducibility"}


def test_panel_rejects_duplicate_entity_time_rows() -> None:
    frame = _panel_frame()
    frame = pd.concat([frame, frame.iloc[[0]]], ignore_index=True)

    with pytest.raises(ValueError, match="ECON_PANEL_INDEX_DUPLICATE"):
        run_panel(
            frame,
            PanelParams(
                dependent="y",
                predictors=["x"],
                entity="entity",
                time="time",
                effects="two-way",
                covariance="robust",
            ),
        )
