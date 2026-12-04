"""The delivery features the anomaly model uses (SPEC section 7.5).

The API works them out from its database and sends only these numbers. They describe a delivery
and its context, never who the farmer or clerk is. Skewed values are compared on a log scale, so
"five times the usual" counts the same for a small farmer as for a large one.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass

import numpy as np
from pydantic import BaseModel, ConfigDict, Field


@dataclass(frozen=True)
class Feature:
    name: str
    """The field name in API requests."""
    label: str
    """Plain words for reasons, such as "the delivery's weight"."""
    unit: str
    log: bool
    """Compare on a log scale."""
    optional: bool = False
    """Missing values take the training median."""


FEATURES: tuple[Feature, ...] = (
    Feature("weightKg", "the delivery's weight", "kg", log=True),
    Feature(
        "weightVsFarmerMedian",
        "the weight compared with this farmer's usual delivery",
        "times",
        log=True,
        optional=True,
    ),
    Feature(
        "deliveryKgPerHa",
        "the weight per hectare of the farmer's mapped plots",
        "kg/ha",
        log=True,
        optional=True,
    ),
    Feature(
        "clerkDeliveriesToday",
        "the deliveries the clerk had already recorded that day",
        "",
        log=True,
    ),
    Feature(
        "weightVsPointMedian",
        "the weight compared with the usual delivery at this collection point",
        "times",
        log=True,
        optional=True,
    ),
)

FEATURE_NAMES = tuple(feature.name for feature in FEATURES)
"""The model also gets the time of day, as a point on a 24-hour circle (two columns)."""
COLUMNS = (*FEATURE_NAMES, "hourSin", "hourCos")


class DeliveryFeatures(BaseModel):
    """What the API sends for one delivery. Unknown fields are refused."""

    model_config = ConfigDict(extra="forbid")

    weightKg: float = Field(gt=0, le=100_000)
    weightVsFarmerMedian: float | None = Field(default=None, gt=0, le=10_000)
    deliveryKgPerHa: float | None = Field(default=None, gt=0, le=10_000_000)
    hourOfDay: float = Field(ge=0, lt=24, description="Local time in Kenya, in hours")
    clerkDeliveriesToday: int = Field(ge=0, le=100_000)
    weightVsPointMedian: float | None = Field(default=None, gt=0, le=10_000)


def transform(value: float, feature: Feature) -> float:
    """The value the model sees. Counts can be zero, so they use log(1 + x). Weights and ratios are
    always positive and use log(x), so a twentieth of the usual stands out as much as twenty times
    the usual."""
    if not feature.log:
        return value
    return math.log1p(value) if feature.name == "clerkDeliveriesToday" else math.log(value)


def matrix(rows: list[Mapping[str, float | None]], medians: Mapping[str, float]) -> np.ndarray:
    """One row per delivery, in COLUMNS order. Missing values take the training median."""
    data = np.empty((len(rows), len(COLUMNS)), dtype=np.float64)
    for i, row in enumerate(rows):
        for j, feature in enumerate(FEATURES):
            value = row.get(feature.name)
            raw = medians[feature.name] if value is None else float(value)
            data[i, j] = transform(raw, feature)
        hour = float(row["hourOfDay"])  # type: ignore[arg-type]
        angle = 2 * math.pi * hour / 24
        data[i, -2] = math.sin(angle)
        data[i, -1] = math.cos(angle)
    return data
