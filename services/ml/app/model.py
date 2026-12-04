"""The anomaly model: an Isolation Forest over delivery features (SPEC section 7.5).

The score is the anomaly score from the Isolation Forest paper, between 0 and 1: values near 1
are unusual, and ordinary deliveries score around 0.4 to 0.5. scikit-learn's `score_samples`
returns its negative. An Isolation Forest doesn't say why, so the reasons come from a separate,
simple rule: a feature outside the range seen in training (1st to 99th percentile) is named, the
furthest out first. They help a person check the delivery. They're not a proof.
"""

from __future__ import annotations

import hashlib
import json
import math
from dataclasses import dataclass, field
from pathlib import Path
from statistics import median
from typing import Any

import joblib
import numpy as np
import sklearn
from sklearn.ensemble import IsolationForest

from app.features import COLUMNS, FEATURES, DeliveryFeatures, Feature, matrix

# Fixed, so the same data always gives the same model.
MODEL_PARAMS: dict[str, Any] = {
    "n_estimators": 200,
    # More than the usual 256, so each tree sees enough of the rare unusual deliveries.
    "max_samples": 512,
    "contamination": "auto",
    "random_state": 42,
}
LOW_PERCENTILE = 1
HIGH_PERCENTILE = 99
MAX_REASONS = 3


@dataclass(frozen=True)
class Reason:
    feature: str
    direction: str
    """high, low, or time for the hour of day."""
    value: float
    usualLow: float
    usualHigh: float
    text: str


@dataclass
class AnomalyModel:
    forest: IsolationForest
    version: str
    medians: dict[str, float]
    """Medians of the raw values, used for missing values."""
    low: dict[str, float]
    high: dict[str, float]
    usual_hours: tuple[float, float]
    metadata: dict[str, Any] = field(default_factory=dict)


def _percentile(values: list[float], q: float) -> float:
    return float(np.percentile(np.asarray(values, dtype=np.float64), q))


def train(rows: list[dict[str, Any]], data_label: str) -> AnomalyModel:
    """Fits a model to ordinary deliveries. `data_label` says what the data was, such as
    "synthetic-1" or "pilot-2027-03", and becomes part of the version."""
    if len(rows) < MODEL_PARAMS["max_samples"]:
        raise ValueError(f"Training needs at least {MODEL_PARAMS['max_samples']} deliveries")
    present = {
        f.name: [float(r[f.name]) for r in rows if r.get(f.name) is not None] for f in FEATURES
    }
    medians = {name: median(values) if values else 1.0 for name, values in present.items()}
    data = matrix(rows, medians)
    forest = IsolationForest(**MODEL_PARAMS).fit(data)

    digest = hashlib.sha256()
    digest.update(np.ascontiguousarray(data).tobytes())
    digest.update(json.dumps(MODEL_PARAMS, sort_keys=True).encode())
    digest.update(sklearn.__version__.encode())
    version = f"iforest-{data_label}-{digest.hexdigest()[:12]}"

    hours = [float(r["hourOfDay"]) for r in rows]
    model = AnomalyModel(
        forest=forest,
        version=version,
        medians=medians,
        low={n: _percentile(v, LOW_PERCENTILE) for n, v in present.items() if v},
        high={n: _percentile(v, HIGH_PERCENTILE) for n, v in present.items() if v},
        usual_hours=(_percentile(hours, LOW_PERCENTILE), _percentile(hours, HIGH_PERCENTILE)),
    )
    model.metadata = {
        "version": version,
        "data": data_label,
        "rows": len(rows),
        "columns": list(COLUMNS),
        "params": MODEL_PARAMS,
        "scikitLearn": sklearn.__version__,
        "numpy": np.__version__,
    }
    return model


def _number(value: float) -> str:
    if abs(value) >= 100:
        return f"{value:,.0f}"
    if abs(value) >= 1:
        return f"{value:.1f}"
    return f"{value:.2f}"


def _clock(hour: float) -> str:
    minutes = round(hour * 60) % (24 * 60)
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


def _distance(value: float, bound: float, feature: Feature) -> float:
    """How far outside the usual range, on the scale the model uses."""
    if feature.log:
        return abs(math.log1p(value) - math.log1p(bound))
    return abs(value - bound)


def explain(model: AnomalyModel, features: DeliveryFeatures) -> list[Reason]:
    found: list[tuple[float, Reason]] = []
    for feature in FEATURES:
        value = getattr(features, feature.name)
        if value is None or feature.name not in model.low:
            continue
        low, high = model.low[feature.name], model.high[feature.name]
        if low <= value <= high:
            continue
        direction = "high" if value > high else "low"
        unit = f" {feature.unit}" if feature.unit else ""
        text = (
            f"{feature.label[0].upper()}{feature.label[1:]} is {_number(value)}{unit}, "
            f"{'higher' if direction == 'high' else 'lower'} than usual "
            f"({_number(low)} to {_number(high)}{unit})."
        )
        distance = _distance(value, high if direction == "high" else low, feature)
        found.append((distance, Reason(feature.name, direction, float(value), low, high, text)))

    first, last = model.usual_hours
    hour = features.hourOfDay
    if not first <= hour <= last:
        text = (
            f"It was delivered at {_clock(hour)}, outside the usual hours "
            f"({_clock(first)} to {_clock(last)})."
        )
        # Hours wrap around midnight, so the distance is to the nearer edge.
        distance = min((first - hour) % 24, (hour - last) % 24) / 24 * 4
        found.append((distance, Reason("hourOfDay", "time", hour, first, last, text)))

    found.sort(key=lambda item: item[0], reverse=True)
    return [reason for _, reason in found[:MAX_REASONS]]


def score(model: AnomalyModel, features: DeliveryFeatures) -> tuple[float, list[Reason]]:
    """The delivery's anomaly score, from 0 to 1, and the reasons it may be unusual."""
    data = matrix([features.model_dump()], model.medians)
    value = float(-model.forest.score_samples(data)[0])
    return round(min(max(value, 0.0), 1.0), 4), explain(model, features)


def scores(model: AnomalyModel, rows: list[dict[str, Any]]) -> np.ndarray:
    """Scores for many deliveries at once, for evaluation."""
    return -model.forest.score_samples(matrix(rows, model.medians))


def evaluate(model: AnomalyModel, rows: list[dict[str, Any]], threshold: float) -> dict[str, Any]:
    """Precision and recall for labelled rows, where label 1 marks an injected outlier."""
    flagged = scores(model, rows) >= threshold
    labels = np.asarray([int(r["label"]) for r in rows]) == 1
    true_positives = int(np.sum(flagged & labels))
    precision = true_positives / max(int(np.sum(flagged)), 1)
    recall = true_positives / max(int(np.sum(labels)), 1)
    kinds = sorted({str(r["kind"]) for r in rows if r["label"] == 1})
    by_kind = {
        kind: float(np.mean([f for f, r in zip(flagged, rows, strict=True) if r["kind"] == kind]))
        for kind in kinds
    }
    false_positive_rate = int(np.sum(flagged & ~labels)) / max(int(np.sum(~labels)), 1)
    return {
        "threshold": threshold,
        "precision": round(precision, 4),
        "recall": round(recall, 4),
        "falsePositiveRate": round(false_positive_rate, 4),
        "recallByKind": {kind: round(value, 4) for kind, value in by_kind.items()},
        "outliers": int(np.sum(labels)),
        "ordinary": int(np.sum(~labels)),
    }


def save(model: AnomalyModel, directory: Path) -> None:
    directory.mkdir(parents=True, exist_ok=True)
    joblib.dump(model, directory / "model.joblib")
    (directory / "metadata.json").write_text(
        json.dumps(model.metadata, indent=2) + "\n", encoding="utf-8"
    )


def load(directory: Path) -> AnomalyModel:
    """Loads a saved model. joblib files can run code when they're loaded, so only load models
    this project built."""
    model = joblib.load(directory / "model.joblib")  # noqa: S301
    if not isinstance(model, AnomalyModel):
        raise TypeError("The file is not an Asili Trace anomaly model")
    return model
