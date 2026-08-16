from __future__ import annotations

import numpy as np
import pandas as pd
import pytest
from scipy import stats

from da_worker.capabilities.statistics.factor import kmo_bartlett


def test_kmo_bartlett_matches_direct_bartlett_formula_and_is_json_safe() -> None:
    rng = np.random.default_rng(42)
    latent = rng.normal(size=200)
    items = pd.DataFrame({
        "q1": latent + rng.normal(scale=0.4, size=200),
        "q2": latent + rng.normal(scale=0.5, size=200),
        "q3": latent + rng.normal(scale=0.6, size=200),
    })

    result = kmo_bartlett(items)

    correlation = items.corr().to_numpy()
    p = correlation.shape[0]
    expected_chi2 = -(len(items) - 1 - (2 * p + 5) / 6) * np.log(np.linalg.det(correlation))
    expected_p = stats.chi2.sf(expected_chi2, p * (p - 1) / 2)
    assert result["kmo"] > 0.5
    assert result["bartlett"]["chi2"] == pytest.approx(expected_chi2)
    assert result["bartlett"]["pValue"] == pytest.approx(expected_p)
