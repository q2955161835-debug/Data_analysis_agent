from __future__ import annotations

import numpy as np
import pytest
from scipy import stats

from da_worker.capabilities.statistics.assumptions import assess_group_assumptions


def test_group_assumptions_match_scipy_and_explain_normality_and_variance() -> None:
    samples = [np.array([10, 11, 9, 10, 12, 8, 11, 9]), np.array([14, 15, 13, 14, 16, 12, 15, 13])]

    result = assess_group_assumptions(samples, alpha=0.05)

    expected_levene = stats.levene(*samples)
    assert result["variance"]["statistic"] == pytest.approx(expected_levene.statistic)
    assert result["variance"]["pValue"] == pytest.approx(expected_levene.pvalue)
    assert result["variance"]["equal"] is True
    assert len(result["normality"]) == 2
    assert all("reason" in item for item in result["normality"])
