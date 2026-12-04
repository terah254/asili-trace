"""Synthetic deliveries for training and testing the anomaly model (SPEC section 7.5).

Everything here is made up. The numbers in Assumptions are placeholders chosen to look like small
coffee farms delivering cherry to a cooperative, and are not measurements.
TODO(confirm-with-partner): replace them with real pilot data, then retrain (docs/anomaly-model.md).

The same seed always gives the same data, so the default model is reproducible.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from statistics import median

import numpy as np

from app.features import FEATURE_NAMES

Row = dict[str, float | int | str | None]


@dataclass(frozen=True)
class Assumptions:
    """Placeholder numbers. None of them come from a partner or a published source."""

    farmers: int = 300
    collection_points: int = 8
    clerks_per_point: int = 2
    season_days: int = 120
    # Mapped plot area in hectares: log-normal around the median.
    plot_area_median_ha: float = 0.6
    plot_area_spread: float = 0.6
    # Farmers whose plots are all points, so there's no area.
    point_only_share: float = 0.2
    # Season yield in kg of cherry per hectare: log-normal around the median.
    yield_median_kg_per_ha: float = 3_000
    yield_spread: float = 0.35
    deliveries_min: int = 12
    deliveries_max: int = 36
    # How much one delivery varies around the farmer's typical delivery (log scale).
    weight_spread: float = 0.3
    # How much typical deliveries differ between collection points (log scale).
    point_scale_spread: float = 0.15
    # Deliveries happen in the daytime, local time.
    hour_mean: float = 10.5
    hour_sd: float = 2.0
    first_hour: float = 6.0
    last_hour: float = 18.0


@dataclass(frozen=True)
class _Delivery:
    farmer: int
    point: int
    clerk: int
    day: int
    hour: float
    weight: float
    area: float | None


def _deliveries(rng: np.random.Generator, a: Assumptions) -> list[_Delivery]:
    point_scale = rng.lognormal(0.0, a.point_scale_spread, a.collection_points)
    deliveries: list[_Delivery] = []
    for farmer in range(a.farmers):
        point = int(rng.integers(a.collection_points))
        area = float(rng.lognormal(math.log(a.plot_area_median_ha), a.plot_area_spread))
        has_area = rng.random() >= a.point_only_share
        season_total = (
            area
            * float(rng.lognormal(math.log(a.yield_median_kg_per_ha), a.yield_spread))
            * float(point_scale[point])
        )
        count = int(rng.integers(a.deliveries_min, a.deliveries_max + 1))
        typical = season_total / count
        days = rng.integers(0, a.season_days, count)
        hours = np.clip(rng.normal(a.hour_mean, a.hour_sd, count), a.first_hour, a.last_hour)
        weights = typical * rng.lognormal(0.0, a.weight_spread, count)
        clerks = point * a.clerks_per_point + rng.integers(0, a.clerks_per_point, count)
        for day, hour, weight, clerk in zip(days, hours, weights, clerks, strict=True):
            deliveries.append(
                _Delivery(
                    farmer=farmer,
                    point=point,
                    clerk=int(clerk),
                    day=int(day),
                    hour=round(float(hour), 2),
                    weight=round(float(weight), 3),
                    area=area if has_area else None,
                )
            )
    deliveries.sort(key=lambda d: (d.day, d.hour, d.farmer))
    return deliveries


def generate(seed: int, assumptions: Assumptions | None = None) -> list[Row]:
    """One season of ordinary deliveries, with each delivery's features worked out in time order,
    the way the API works them out."""
    a = assumptions or Assumptions()
    rng = np.random.default_rng(seed)
    farmer_weights: dict[int, list[float]] = {}
    point_weights: dict[int, list[float]] = {}
    clerk_day: dict[tuple[int, int], int] = {}

    rows: list[Row] = []
    for d in _deliveries(rng, a):
        previous = farmer_weights.setdefault(d.farmer, [])
        at_point = point_weights.setdefault(d.point, [])
        rows.append(
            {
                "weightKg": d.weight,
                "weightVsFarmerMedian": d.weight / median(previous) if len(previous) >= 3 else None,
                "deliveryKgPerHa": d.weight / d.area if d.area else None,
                "hourOfDay": d.hour,
                "clerkDeliveriesToday": clerk_day.get((d.clerk, d.day), 0),
                "weightVsPointMedian": d.weight / median(at_point) if len(at_point) >= 5 else None,
                "label": 0,
                "kind": "ordinary",
            }
        )
        previous.append(d.weight)
        at_point.append(d.weight)
        clerk_day[(d.clerk, d.day)] = clerk_day.get((d.clerk, d.day), 0) + 1
    return rows


OUTLIER_KINDS = ("weight_spike", "night", "clerk_burst", "tiny")


def _times(value: float | int | str | None, factor: float) -> float | None:
    return None if value is None else float(value) * factor


def inject_outliers(rows: list[Row], seed: int, share: float = 0.03) -> list[Row]:
    """A copy of the rows with some turned into labelled outliers, an equal number of each kind.
    More weight per hectare than a farmer's plots can produce isn't one of them: the yield ceiling
    rule (SPEC section 7.4, rule 3) checks that exactly (docs/anomaly-model.md):
    - weight_spike: 4 to 10 times the farmer's usual weight.
    - night: delivered between 20:00 and 04:00.
    - clerk_burst: the clerk had already recorded 150 to 400 deliveries that day.
    - tiny: 2% to 8% of the usual weight.
    """
    rng = np.random.default_rng(seed)
    result = [dict(row) for row in rows]
    count = max(len(OUTLIER_KINDS), round(len(rows) * share))
    chosen = sorted(int(i) for i in rng.choice(len(rows), size=count, replace=False))
    for n, index in enumerate(chosen):
        row = result[index]
        kind = OUTLIER_KINDS[n % len(OUTLIER_KINDS)]
        if kind in ("weight_spike", "tiny"):
            factor = float(
                rng.uniform(4, 10) if kind == "weight_spike" else rng.uniform(0.02, 0.08)
            )
            row["weightKg"] = float(row["weightKg"]) * factor  # type: ignore[arg-type]
            row["weightVsFarmerMedian"] = _times(row["weightVsFarmerMedian"], factor) or factor
            row["weightVsPointMedian"] = _times(row["weightVsPointMedian"], factor) or factor
            row["deliveryKgPerHa"] = _times(row["deliveryKgPerHa"], factor)
        elif kind == "night":
            row["hourOfDay"] = round(float(rng.uniform(20, 28)) % 24, 2)
        else:  # clerk_burst
            row["clerkDeliveriesToday"] = int(rng.integers(150, 401))
        row["label"] = 1
        row["kind"] = kind
    return result


DATA_LABEL = "synthetic-1"
"""Part of the default model's version. Change it whenever the generator changes."""

TRAINING_SEED = 2026
"""The training season. The test season uses other seeds, so it's never seen in training."""


def training_rows() -> list[Row]:
    """A season with 3% outliers mixed in, as real data will have some. The model never sees the
    labels. An Isolation Forest learns where unusual deliveries lie from the ones it sees."""
    return inject_outliers(generate(TRAINING_SEED), seed=TRAINING_SEED + 10)


def test_rows() -> list[Row]:
    return inject_outliers(generate(TRAINING_SEED + 1), seed=TRAINING_SEED + 11)


def features_only(rows: list[Row]) -> list[dict[str, float | None]]:
    """The fields the API sends, without the labels."""
    return [
        {name: row[name] for name in (*FEATURE_NAMES, "hourOfDay")}  # type: ignore[misc]
        for row in rows
    ]
