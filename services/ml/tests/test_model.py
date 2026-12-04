from pathlib import Path

import pytest

from app import synthetic
from app.features import DeliveryFeatures
from app.main import default_model
from app.model import evaluate, load, save, score, train

# SPEC section 9, Milestone 5: the model flags injected outliers in the synthetic test set at a
# documented precision and recall. The numbers are in docs/anomaly-model.md. The test season is
# never seen in training, and the model never sees any labels.
THRESHOLD = 0.55


def test_flags_injected_outliers_at_the_documented_precision_and_recall() -> None:
    result = evaluate(default_model(), synthetic.test_rows(), THRESHOLD)

    # Measured: precision 0.73, recall 0.85, 1% of ordinary deliveries flagged.
    assert result["precision"] >= 0.70
    assert result["recall"] >= 0.80
    assert result["falsePositiveRate"] <= 0.015
    # Every kind of outlier is caught most of the time.
    assert min(result["recallByKind"].values()) >= 0.65
    assert set(result["recallByKind"]) == set(synthetic.OUTLIER_KINDS)


def test_the_same_data_always_gives_the_same_model() -> None:
    first = default_model()
    second = train(synthetic.training_rows(), synthetic.DATA_LABEL)
    assert second.version == first.version
    assert first.version.startswith("iforest-synthetic-1-")
    other = train(synthetic.training_rows(), "pilot-test")
    assert other.version.startswith("iforest-pilot-test-")
    assert other.version.split("-")[-1] == first.version.split("-")[-1]


def test_scores_are_between_0_and_1(ordinary: DeliveryFeatures) -> None:
    value, _ = score(default_model(), ordinary)
    assert 0 <= value <= 1


def test_ordinary_deliveries_score_lower_and_have_no_reasons(
    ordinary: DeliveryFeatures, night_spike: DeliveryFeatures
) -> None:
    model = default_model()
    normal_score, normal_reasons = score(model, ordinary)
    odd_score, odd_reasons = score(model, night_spike)
    assert normal_reasons == []
    assert odd_score > normal_score
    assert odd_score >= THRESHOLD


def test_reasons_say_what_is_unusual(night_spike: DeliveryFeatures) -> None:
    _, reasons = score(default_model(), night_spike)
    features = [reason.feature for reason in reasons]
    assert "weightVsFarmerMedian" in features
    assert "hourOfDay" in features
    assert len(reasons) <= 3
    night = next(reason for reason in reasons if reason.feature == "hourOfDay")
    assert night.direction == "time"
    assert "02:30" in night.text
    farmer = next(reason for reason in reasons if reason.feature == "weightVsFarmerMedian")
    assert farmer.direction == "high"
    assert "higher than usual" in farmer.text


def test_missing_values_use_the_training_median(ordinary: DeliveryFeatures) -> None:
    model = default_model()
    without = ordinary.model_copy(
        update={"weightVsFarmerMedian": None, "deliveryKgPerHa": None, "weightVsPointMedian": None}
    )
    value, reasons = score(model, without)
    assert 0 <= value < THRESHOLD
    assert reasons == []


def test_a_saved_model_scores_the_same_after_loading(
    tmp_path: Path, night_spike: DeliveryFeatures
) -> None:
    model = default_model()
    save(model, tmp_path)
    loaded = load(tmp_path)
    assert loaded.version == model.version
    assert score(loaded, night_spike) == score(model, night_spike)
    assert (tmp_path / "metadata.json").read_text(encoding="utf-8").count(model.version) == 1


def test_training_needs_enough_deliveries() -> None:
    with pytest.raises(ValueError, match="at least"):
        train(synthetic.training_rows()[:100], "too-small")


def test_loading_refuses_other_objects(tmp_path: Path) -> None:
    import joblib

    joblib.dump({"not": "a model"}, tmp_path / "model.joblib")
    with pytest.raises(TypeError, match="not an Asili Trace anomaly model"):
        load(tmp_path)
