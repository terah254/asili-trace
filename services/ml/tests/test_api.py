from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.main import app, default_model, load_model
from app.model import save

ORDINARY: dict[str, Any] = {
    "weightKg": 75,
    "weightVsFarmerMedian": 1.05,
    "deliveryKgPerHa": 125,
    "hourOfDay": 10.5,
    "clerkDeliveriesToday": 3,
    "weightVsPointMedian": 1.0,
}


@pytest.fixture
def client() -> TestClient:
    with TestClient(app) as test_client:
        yield test_client


def test_scores_a_delivery(client: TestClient) -> None:
    response = client.post("/anomaly/score", json=ORDINARY)
    assert response.status_code == 200
    body = response.json()
    assert 0 <= body["score"] <= 1
    assert body["modelVersion"] == default_model().version
    assert body["reasons"] == []


def test_explains_an_unusual_delivery(client: TestClient) -> None:
    unusual = {**ORDINARY, "weightKg": 600, "weightVsFarmerMedian": 8, "hourOfDay": 2.5}
    body = client.post("/anomaly/score", json=unusual).json()
    ordinary = client.post("/anomaly/score", json=ORDINARY).json()
    assert body["score"] > ordinary["score"]
    assert {reason["feature"] for reason in body["reasons"]} >= {"weightVsFarmerMedian"}
    assert all(
        set(reason) == {"feature", "direction", "value", "usualLow", "usualHigh", "text"}
        for reason in body["reasons"]
    )


def test_missing_optional_values_are_allowed(client: TestClient) -> None:
    sparse = {
        "weightKg": 40,
        "hourOfDay": 9,
        "clerkDeliveriesToday": 0,
    }
    assert client.post("/anomaly/score", json=sparse).status_code == 200


@pytest.mark.parametrize(
    "change",
    [
        {"weightKg": -1},
        {"weightKg": 0},
        {"hourOfDay": 24},
        {"clerkDeliveriesToday": -3},
        {"weightVsFarmerMedian": 0},
        # Anything that could identify someone is refused, along with every other unknown field.
        {"farmerName": "Synthetic Farmer"},
        {"phone": "+254700000000"},
    ],
)
def test_refuses_bad_input(client: TestClient, change: dict[str, Any]) -> None:
    assert client.post("/anomaly/score", json={**ORDINARY, **change}).status_code == 422


def test_says_which_model_is_in_use(client: TestClient) -> None:
    body = client.get("/anomaly/model").json()
    assert body["version"] == default_model().version
    assert body["data"] == "synthetic-1"
    assert "hourSin" in body["columns"]


def test_loads_a_retrained_model_from_model_dir(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    save(default_model(), tmp_path)
    monkeypatch.setenv("MODEL_DIR", str(tmp_path))
    assert load_model().version == default_model().version
    monkeypatch.setenv("MODEL_DIR", str(tmp_path / "missing"))
    # Without a saved model there, the default one is used.
    assert load_model() is default_model()
