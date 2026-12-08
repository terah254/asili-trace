import base64
import json
import sys
import types
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app import main
from app.cli import main as cli_main
from app.compliance import (
    Agent,
    CheckRequest,
    agent_from_env,
    geometry_hash,
    mock_runner,
    whisp_runner,
)
from app.signing import AgentKey, canonical, verify

# A fixed key and verdict. The same vector is in packages/shared/test/compliance.test.ts, so both
# languages must produce the same bytes, hash and signature. Ed25519 signatures are deterministic.
VECTOR_KEY = base64.b64encode(bytes(range(32))).decode()
VECTOR_PUBLIC = "A6EHv/POEL4dcN0Y50vAmWfk1jCbpQ1fHdyGZBJVMbg="
VECTOR_GEOMETRY = {
    "type": "Polygon",
    "coordinates": [
        [
            [36.950001, -0.420001],
            [36.952001, -0.420001],
            [36.952001, -0.418001],
            [36.950001, -0.418001],
            [36.950001, -0.420001],
        ]
    ],
}
VECTOR_SALT = "00112233445566778899aabbccddeeff"
VECTOR_GEOMETRY_HASH = "ca7b2732ccbd237a244184a39d94551976be225b121f3d008a191e015a604af0"
VECTOR_VERDICT = {
    "plot_id": "0190a0b0-0000-7000-8000-000000000001",
    "tool": "whisp-mock",
    "tool_version": "1",
    "risk_level": "low",
    "checked_at": "2026-12-08T09:00:00.000Z",
    "input_geometry_hash": VECTOR_GEOMETRY_HASH,
}
VECTOR_CANONICAL = (
    '{"checked_at":"2026-12-08T09:00:00.000Z","input_geometry_hash":'
    '"ca7b2732ccbd237a244184a39d94551976be225b121f3d008a191e015a604af0",'
    '"plot_id":"0190a0b0-0000-7000-8000-000000000001","risk_level":"low",'
    '"tool":"whisp-mock","tool_version":"1"}'
)
VECTOR_HASH = "c706072bf24e4fca53f468613765e5c18f2095a83423ef3443230de37f42dafb"
VECTOR_SIGNATURE = (
    "uN8ULn4U7wP5KDxf729NVrVCtPKEyV/R0bNyIP47CDJKBMM/otOIDppYd8MbuluXBUYYlBGxyIMfV4MUlX23AA=="
)

POINT = {"type": "Point", "coordinates": [37.0001, -0.4001]}


def plot(number: int, geometry: dict[str, Any] = VECTOR_GEOMETRY) -> dict[str, Any]:
    return {
        "plotId": f"0190a0b0-0000-7000-8000-{number:012d}",
        "crop": "coffee",
        "geometry": geometry,
    }


@pytest.fixture
def client(monkeypatch: pytest.MonkeyPatch) -> Iterator[TestClient]:
    monkeypatch.setenv("WHISP_MODE", "mock")
    monkeypatch.setenv("AGENT_SIGNING_KEY", AgentKey.generate().private_base64())
    with TestClient(main.app) as test_client:
        yield test_client


def test_matches_the_shared_test_vector() -> None:
    key = AgentKey.from_base64(VECTOR_KEY)
    assert key.public_base64() == VECTOR_PUBLIC
    assert geometry_hash(VECTOR_GEOMETRY, VECTOR_SALT) == VECTOR_GEOMETRY_HASH
    assert canonical(VECTOR_VERDICT).decode() == VECTOR_CANONICAL
    assert key.sign(VECTOR_VERDICT) == (VECTOR_HASH, VECTOR_SIGNATURE)
    assert verify(VECTOR_VERDICT, VECTOR_SIGNATURE, VECTOR_PUBLIC)


def test_mock_mode_signs_verdicts_that_verify_with_the_public_key(client: TestClient) -> None:
    agent = client.get("/compliance/agent").json()
    assert agent["mode"] == "mock"
    assert agent["ready"] is True

    response = client.post("/compliance/check", json={"plots": [plot(1), plot(2, POINT)]})
    assert response.status_code == 200
    body = response.json()
    assert body["publicKey"] == agent["publicKey"]
    assert [result["status"] for result in body["results"]] == ["checked", "checked"]

    for sent, result in zip((VECTOR_GEOMETRY, POINT), body["results"], strict=True):
        verdict = result["verdict"]
        assert set(verdict) == {
            "plot_id",
            "tool",
            "tool_version",
            "risk_level",
            "checked_at",
            "input_geometry_hash",
        }
        assert verdict["plot_id"] == result["plotId"]
        assert verdict["tool"] == "whisp-mock"
        assert verdict["risk_level"] == result["riskLevel"] == result["result"]["risk_pcrop"]
        assert result["result"]["mock"] is True
        assert verdict["input_geometry_hash"] == geometry_hash(sent, result["salt"])
        assert verify(verdict, result["signature"], body["publicKey"])

        changed = {**verdict, "risk_level": "high" if verdict["risk_level"] != "high" else "low"}
        assert not verify(changed, result["signature"], body["publicKey"])
        assert not verify(verdict, result["signature"], AgentKey.generate().public_base64())


def test_salts_differ_so_the_same_plot_gets_a_different_geometry_hash(client: TestClient) -> None:
    first, second = (
        client.post("/compliance/check", json={"plots": [plot(1)]}).json()["results"][0]
        for _ in range(2)
    )
    assert first["salt"] != second["salt"]
    assert first["verdict"]["input_geometry_hash"] != second["verdict"]["input_geometry_hash"]
    assert first["riskLevel"] == second["riskLevel"]  # mock results repeat for the same shape


def test_mock_mode_gives_every_risk_level() -> None:
    plots = CheckRequest.model_validate(
        {
            "plots": [
                plot(n, {"type": "Point", "coordinates": [37 + n / 1e4, -0.4]}) for n in range(60)
            ]
        }
    ).plots
    levels = {result.risk_level for result in mock_runner(plots).results.values()}
    assert levels == {"low", "more_info_needed", "high"}


@pytest.mark.parametrize(
    ("geometry", "problem"),
    [
        ({"type": "Polygon", "coordinates": [VECTOR_GEOMETRY["coordinates"][0][:-1]]}, "open"),
        (
            {"type": "Polygon", "coordinates": [*VECTOR_GEOMETRY["coordinates"]] * 2},
            "hole",
        ),
        ({"type": "Point", "coordinates": [181, 0]}, "longitude"),
        ({"type": "Point", "coordinates": [0, 91]}, "latitude"),
        ({"type": "LineString", "coordinates": [[0, 0], [1, 1]]}, "line"),
        ({"type": "Point", "coordinates": [0, 0], "extra": 1}, "unknown field"),
    ],
)
def test_refuses_geometries_the_eudr_file_description_rules_out(
    client: TestClient, geometry: dict[str, Any], problem: str
) -> None:
    response = client.post("/compliance/check", json={"plots": [plot(1, geometry)]})
    assert response.status_code == 422, problem


def test_refuses_a_plot_sent_twice_and_too_many_plots(client: TestClient) -> None:
    twice = client.post("/compliance/check", json={"plots": [plot(1), plot(1)]})
    assert twice.status_code == 422
    many = client.post("/compliance/check", json={"plots": [plot(n) for n in range(101)]})
    assert many.status_code == 422


def test_nothing_is_signed_without_a_key() -> None:
    agent = agent_from_env({"WHISP_MODE": "mock"})
    assert agent.problem and "AGENT_SIGNING_KEY" in agent.problem
    response = agent.check(CheckRequest.model_validate({"plots": [plot(1)]}))
    assert response.publicKey is None
    assert response.results[0].status == "not_run"
    assert "AGENT_SIGNING_KEY" in response.results[0].reason


def test_a_bad_key_or_mode_is_reported() -> None:
    assert "32 bytes" in (agent_from_env({"AGENT_SIGNING_KEY": "c2hvcnQ="}).problem or "")
    assert "base64" in (agent_from_env({"AGENT_SIGNING_KEY": "not base64!"}).problem or "")
    unknown = agent_from_env({"WHISP_MODE": "magic", "AGENT_SIGNING_KEY": VECTOR_KEY})
    assert "WHISP_MODE" in (unknown.problem or "")


def test_package_mode_says_not_run_when_whisp_isnt_installed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Whisp is an optional extra, which the test image doesn't install.
    monkeypatch.setitem(sys.modules, "openforis_whisp", None)
    agent = agent_from_env(
        {"WHISP_MODE": "package", "GEE_PROJECT_ID": "test-project", "AGENT_SIGNING_KEY": VECTOR_KEY}
    )
    response = agent.check(CheckRequest.model_validate({"plots": [plot(1), plot(2)]}))
    assert [result.status for result in response.results] == ["not_run", "not_run"]
    assert "isn't installed" in response.results[0].reason


class FakeFrame:
    def __init__(self, rows: list[dict[str, Any]]) -> None:
        self.rows = rows

    def to_json(self, orient: str) -> str:
        assert orient == "records"
        return json.dumps(self.rows)


def fake_whisp(monkeypatch: pytest.MonkeyPatch, rows: list[dict[str, Any]] | Exception) -> dict:
    """Stands in for openforis_whisp and ee, which need Google Earth Engine."""
    calls: dict[str, Any] = {}
    ee = types.ModuleType("ee")
    ee.Initialize = lambda **kwargs: calls.setdefault("initialize", kwargs)  # type: ignore[attr-defined]
    whisp = types.ModuleType("openforis_whisp")
    whisp.__version__ = "3.0.0a25"  # type: ignore[attr-defined]

    def stats(**kwargs: Any) -> str:

        calls["stats"] = kwargs
        calls["input"] = json.loads(Path(kwargs["input_geojson_filepath"]).read_text("utf-8"))
        if isinstance(rows, Exception):
            raise rows
        return "stats"

    def risk(df: Any) -> FakeFrame:
        assert df == "stats"
        return FakeFrame(rows if isinstance(rows, list) else [])

    whisp.whisp_formatted_stats_geojson_to_df = stats  # type: ignore[attr-defined]
    whisp.whisp_risk = risk  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "ee", ee)
    monkeypatch.setitem(sys.modules, "openforis_whisp", whisp)
    return calls


def test_package_mode_runs_whisp_and_uses_its_perennial_crop_risk(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first, second, third = (plot(n) for n in (1, 2, 3))
    calls = fake_whisp(
        monkeypatch,
        [
            {"external_id": first["plotId"], "risk_pcrop": "high", "risk_acrop": "low", "x": None},
            {"external_id": second["plotId"], "risk_pcrop": "more_info_needed"},
            {"external_id": third["plotId"], "risk_pcrop": "unexpected"},
        ],
    )
    run = whisp_runner("test-project", None)
    agent = Agent(mode="package", runner=run, key=AgentKey.from_base64(VECTOR_KEY))
    response = agent.check(CheckRequest.model_validate({"plots": [first, second, third]}))

    assert calls["initialize"] == {
        "project": "test-project",
        "url": "https://earthengine-highvolume.googleapis.com",
    }
    assert calls["stats"]["external_id_column"] == "plot_id"
    assert [f["properties"]["plot_id"] for f in calls["input"]["features"]] == [
        first["plotId"],
        second["plotId"],
        third["plotId"],
    ]
    assert calls["input"]["features"][0]["geometry"] == VECTOR_GEOMETRY

    checked, more_info, unexpected = response.results
    assert checked.status == "checked" and checked.riskLevel == "high"
    assert checked.tool == "whisp" and checked.toolVersion == "3.0.0a25"
    assert checked.result["risk_acrop"] == "low"  # the full output is kept
    assert verify(checked.verdict.model_dump(), checked.signature, VECTOR_PUBLIC)
    assert more_info.status == "checked" and more_info.riskLevel == "more_info_needed"
    assert unexpected.status == "not_run"


def test_package_mode_says_not_run_when_whisp_fails(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_whisp(monkeypatch, RuntimeError("quota exceeded"))
    agent = Agent(
        mode="package",
        runner=whisp_runner("test-project", None),
        key=AgentKey.from_base64(VECTOR_KEY),
    )
    response = agent.check(CheckRequest.model_validate({"plots": [plot(1)]}))
    assert response.results[0].status == "not_run"
    assert response.results[0].reason == "Whisp failed (RuntimeError)."


def test_package_mode_needs_a_project(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_whisp(monkeypatch, [])
    agent = Agent(mode="package", runner=whisp_runner(None, None), key=AgentKey.generate())
    response = agent.check(CheckRequest.model_validate({"plots": [plot(1)]}))
    assert "GEE_PROJECT_ID" in response.results[0].reason


def test_cli_prints_a_new_key(capsys: pytest.CaptureFixture[str]) -> None:
    assert cli_main(["agent-key"]) == 0
    lines = capsys.readouterr().out.splitlines()
    private = next(line for line in lines if line.startswith("AGENT_SIGNING_KEY="))
    key = AgentKey.from_base64(private.split("=", 1)[1])
    assert key.public_base64() in lines[-1]
