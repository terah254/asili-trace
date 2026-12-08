"""The AI compliance agent (SPEC section 7.6): a deforestation risk check of each plot with Whisp,
and a signed verdict for each result.

The API sends the plots' geometries, exactly as they go in the EUDR GeoJSON export, so a verdict
covers the same shape that an importer receives. The agent never says a plot is "EUDR compliant":
it gives a risk assessment, which is one input to the importer's own due diligence.

Modes (WHISP_MODE):
  mock     Made-up results for tests and CI, labelled as such. Never a real assessment.
  package  Runs Whisp with the openforis-whisp package and Google Earth Engine. If that can't
           run, every plot gets a clear "not run" status, and nothing is signed.
"""

from __future__ import annotations

import importlib.metadata
import json
import logging
import os
import secrets
import tempfile
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.signing import AgentKey, canonical, sha256_hex

log = logging.getLogger("asili.ml.compliance")

RiskLevel = Literal["low", "more_info_needed", "high"]
RISK_LEVELS: tuple[str, ...] = ("low", "more_info_needed", "high")

MOCK_TOOL = "whisp-mock"
MOCK_VERSION = "1"
WHISP_TOOL = "whisp"
WHISP_PACKAGE = "openforis-whisp"
# Whisp's perennial-crop risk, for coffee and macadamia trees. The spec calls it Risk_PCrop; in
# openforis-whisp 3.0.0a25 the column is lowercase (risk.py, add_risk_pcrop_col).
WHISP_RISK_COLUMN = "risk_pcrop"
# From the Whisp README: Earth Engine's high-volume endpoint, for automated requests.
EE_HIGH_VOLUME_URL = "https://earthengine-highvolume.googleapis.com"

MAX_PLOTS = 100
MAX_RING_POSITIONS = 2000

Longitude = Annotated[float, Field(ge=-180, le=180, allow_inf_nan=False)]
Latitude = Annotated[float, Field(ge=-90, le=90, allow_inf_nan=False)]
Position = tuple[Longitude, Latitude]


class Point(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["Point"]
    coordinates: Position


class Polygon(BaseModel):
    """One closed outer ring and no holes, as the EUDR GeoJSON file description requires."""

    model_config = ConfigDict(extra="forbid")
    type: Literal["Polygon"]
    coordinates: Annotated[
        list[Annotated[list[Position], Field(min_length=4, max_length=MAX_RING_POSITIONS)]],
        Field(min_length=1, max_length=1),
    ]

    @model_validator(mode="after")
    def closed(self) -> Polygon:
        ring = self.coordinates[0]
        if ring[0] != ring[-1]:
            raise ValueError("The ring must end where it starts")
        return self


class PlotIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plotId: UUID
    crop: Literal["coffee", "macadamia"]
    geometry: Annotated[Point | Polygon, Field(discriminator="type")]

    def geometry_json(self) -> dict[str, Any]:
        """The geometry as plain JSON (lists, not tuples), as the API sent it."""
        return json.loads(self.geometry.model_dump_json())


class CheckRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    plots: Annotated[list[PlotIn], Field(min_length=1, max_length=MAX_PLOTS)]

    @model_validator(mode="after")
    def distinct(self) -> CheckRequest:
        if len({plot.plotId for plot in self.plots}) != len(self.plots):
            raise ValueError("Each plot can only be sent once")
        return self


class Verdict(BaseModel):
    """What is signed (SPEC section 7.6). Field names are as the spec gives them."""

    plot_id: str
    tool: str
    tool_version: str
    risk_level: RiskLevel
    checked_at: str
    input_geometry_hash: str


class CheckedPlot(BaseModel):
    plotId: str
    status: Literal["checked"] = "checked"
    riskLevel: RiskLevel
    tool: str
    toolVersion: str
    result: dict[str, Any]
    """The tool's full output for the plot."""
    salt: str
    """Random, so the geometry hash can't be used to guess the plot's location."""
    verdict: Verdict
    verdictHash: str
    signature: str


class NotRunPlot(BaseModel):
    plotId: str
    status: Literal["not_run"] = "not_run"
    reason: str


class CheckResponse(BaseModel):
    mode: str
    publicKey: str | None
    results: list[CheckedPlot | NotRunPlot]


class NotRun(Exception):
    """The check couldn't run. The message is shown to people, so it never holds secrets."""


@dataclass(frozen=True)
class ToolResult:
    risk_level: str
    result: dict[str, Any]


@dataclass(frozen=True)
class ToolRun:
    tool: str
    version: str
    results: dict[str, ToolResult]
    """By plot ID. A plot without a result is reported as not run."""


Runner = Callable[[Sequence[PlotIn]], ToolRun]


def geometry_hash(geometry: dict[str, Any], salt: str) -> str:
    """SHA-256 of the canonical JSON of {"geometry": ..., "salt": ...}. With the salt, an importer
    can check that a verdict covers a plot in the GeoJSON. Without it, nobody can test guesses of
    where a plot is against a public event."""
    return sha256_hex(canonical({"geometry": geometry, "salt": salt}))


def now_iso() -> str:
    """Like JavaScript's toISOString: UTC, milliseconds, and Z."""
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def mock_runner(plots: Sequence[PlotIn]) -> ToolRun:
    """Made-up, repeatable results: the level comes from a hash of the geometry. For tests and CI
    only. The result says so, and the tool is "whisp-mock", so it can't pass for a real check."""
    results: dict[str, ToolResult] = {}
    for plot in plots:
        digest = sha256_hex(canonical(plot.geometry_json()))
        first = int(digest[:2], 16)
        level = "low" if first < 0xB0 else "more_info_needed" if first < 0xE0 else "high"
        results[str(plot.plotId)] = ToolResult(
            risk_level=level,
            result={
                "mock": True,
                "note": "Made up by the agent's mock mode for testing. Not a Whisp result.",
                "external_id": str(plot.plotId),
                "Geometry_type": plot.geometry.type,
                WHISP_RISK_COLUMN: level,
            },
        )
    return ToolRun(tool=MOCK_TOOL, version=MOCK_VERSION, results=results)


def whisp_runner(project: str | None, credentials_file: str | None) -> Runner:
    """Runs Whisp on Google Earth Engine, following the openforis-whisp README."""

    def run(plots: Sequence[PlotIn]) -> ToolRun:
        # Importing whisp otherwise signs in to Earth Engine with default credentials straight
        # away (openforis_whisp/__init__.py). It's done below, with this service's settings.
        os.environ["WHISP_SKIP_EE_INIT"] = "1"
        try:
            import ee
            import openforis_whisp as whisp
        except ImportError as error:
            raise NotRun(
                "Whisp isn't installed in this ML service. Build its image with the whisp extra."
            ) from error
        try:
            version = importlib.metadata.version(WHISP_PACKAGE)
        except importlib.metadata.PackageNotFoundError:
            version = str(getattr(whisp, "__version__", "unknown"))

        try:
            if credentials_file:
                whisp.initialize_ee(credentials_path=credentials_file, use_high_vol_endpoint=True)
            elif project:
                ee.Initialize(project=project, url=EE_HIGH_VOLUME_URL)
            else:
                raise NotRun("GEE_PROJECT_ID isn't set, so Google Earth Engine can't be used.")
        except NotRun:
            raise
        except Exception as error:
            log.warning("Earth Engine sign-in failed: %s", type(error).__name__)
            raise NotRun("Could not sign in to Google Earth Engine.") from error

        collection = {
            "type": "FeatureCollection",
            "features": [
                {
                    "type": "Feature",
                    "geometry": plot.geometry_json(),
                    "properties": {"plot_id": str(plot.plotId)},
                }
                for plot in plots
            ],
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "plots.geojson"
            path.write_text(json.dumps(collection), encoding="utf-8")
            try:
                stats = whisp.whisp_formatted_stats_geojson_to_df(
                    input_geojson_filepath=str(path), external_id_column="plot_id"
                )
                risk = whisp.whisp_risk(df=stats)
            except Exception as error:
                log.warning("Whisp failed: %s", type(error).__name__)
                raise NotRun(f"Whisp failed ({type(error).__name__}).") from error

        # to_json turns NaN into null and NumPy numbers into plain ones.
        rows: list[dict[str, Any]] = json.loads(risk.to_json(orient="records"))
        results: dict[str, ToolResult] = {}
        for row in rows:
            plot_id = str(row.get("external_id"))
            level = row.get(WHISP_RISK_COLUMN)
            if level in RISK_LEVELS:
                results[plot_id] = ToolResult(risk_level=level, result=row)
        return ToolRun(tool=WHISP_TOOL, version=version, results=results)

    return run


@dataclass(frozen=True)
class Agent:
    mode: str
    runner: Runner | None
    key: AgentKey | None
    problem: str | None = None
    """Why the agent can't check anything, if it can't."""

    def check(self, request: CheckRequest) -> CheckResponse:
        public_key = self.key.public_base64() if self.key else None
        try:
            if self.problem or not self.runner or not self.key:
                raise NotRun(self.problem or "The agent isn't set up.")
            run = self.runner(request.plots)
        except NotRun as error:
            return CheckResponse(
                mode=self.mode,
                publicKey=public_key,
                results=[
                    NotRunPlot(plotId=str(p.plotId), reason=str(error)) for p in request.plots
                ],
            )

        results: list[CheckedPlot | NotRunPlot] = []
        for plot in request.plots:
            plot_id = str(plot.plotId)
            found = run.results.get(plot_id)
            if not found:
                results.append(NotRunPlot(plotId=plot_id, reason="The tool gave no result for it."))
                continue
            salt = secrets.token_hex(16)
            verdict = Verdict(
                plot_id=plot_id,
                tool=run.tool,
                tool_version=run.version,
                risk_level=found.risk_level,
                checked_at=now_iso(),
                input_geometry_hash=geometry_hash(plot.geometry_json(), salt),
            )
            verdict_hash, signature = self.key.sign(verdict.model_dump())
            results.append(
                CheckedPlot(
                    plotId=plot_id,
                    riskLevel=verdict.risk_level,
                    tool=run.tool,
                    toolVersion=run.version,
                    result=found.result,
                    salt=salt,
                    verdict=verdict,
                    verdictHash=verdict_hash,
                    signature=signature,
                )
            )
        return CheckResponse(mode=self.mode, publicKey=public_key, results=results)


def agent_from_env(environ: dict[str, str] | None = None) -> Agent:
    """Reads WHISP_MODE, GEE_PROJECT_ID, GEE_SERVICE_ACCOUNT_FILE and AGENT_SIGNING_KEY."""
    env = os.environ if environ is None else environ
    mode = (env.get("WHISP_MODE") or "mock").strip()
    key: AgentKey | None = None
    problem: str | None = None
    raw_key = env.get("AGENT_SIGNING_KEY", "").strip()
    if raw_key:
        try:
            key = AgentKey.from_base64(raw_key)
        except ValueError as error:
            problem = str(error)
    else:
        problem = "AGENT_SIGNING_KEY isn't set, so the agent can't sign verdicts."

    runner: Runner | None
    if mode == "mock":
        runner = mock_runner
    elif mode == "package":
        runner = whisp_runner(
            env.get("GEE_PROJECT_ID", "").strip() or None,
            env.get("GEE_SERVICE_ACCOUNT_FILE", "").strip() or None,
        )
    else:
        runner = None
        problem = problem or "WHISP_MODE must be mock or package."
    return Agent(mode=mode, runner=runner, key=key, problem=problem)
