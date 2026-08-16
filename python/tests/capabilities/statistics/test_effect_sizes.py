from __future__ import annotations

import numpy as np
import pytest

from da_worker.capabilities.statistics.effect_sizes import (
    cohen_d,
    eta_squared,
    rank_biserial,
)


def test_effect_sizes_match_direct_formulas() -> None:
    left = np.array([1.0, 2.0, 3.0, 4.0])
    right = np.array([3.0, 4.0, 5.0, 6.0])
    pooled = np.sqrt(((len(left) - 1) * left.var(ddof=1) + (len(right) - 1) * right.var(ddof=1)) / 6)

    assert cohen_d(left, right) == pytest.approx((left.mean() - right.mean()) / pooled)
    assert rank_biserial(0.0, len(left), len(right)) == pytest.approx(-1.0)
    combined = np.concatenate([left, right])
    between = len(left) * (left.mean() - combined.mean()) ** 2 + len(right) * (right.mean() - combined.mean()) ** 2
    assert eta_squared([left, right]) == pytest.approx(between / ((combined - combined.mean()) ** 2).sum())
