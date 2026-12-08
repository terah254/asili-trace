"""FastAPI application for the Asili Trace ML service."""

import logging
import os
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from functools import cache
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, Request
from pydantic import BaseModel

from app import synthetic
from app.compliance import Agent, CheckRequest, CheckResponse, agent_from_env
from app.features import DeliveryFeatures
from app.model import AnomalyModel, load, score, train

log = logging.getLogger("asili.ml")


@cache
def default_model() -> AnomalyModel:
    """The model trained on the synthetic season. The same data always gives the same model."""
    return train(synthetic.training_rows(), synthetic.DATA_LABEL)


def load_model() -> AnomalyModel:
    """The model in MODEL_DIR, such as one retrained on pilot data, or else the default one."""
    directory = os.environ.get("MODEL_DIR")
    if directory and (Path(directory) / "model.joblib").exists():
        return load(Path(directory))
    return default_model()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    app.state.model = load_model()
    app.state.agent = agent_from_env()
    if app.state.agent.problem:
        log.warning("compliance agent not ready: %s", app.state.agent.problem)
    log.info("anomaly model %s loaded", app.state.model.version)
    yield


app = FastAPI(title="Asili Trace ML service", lifespan=lifespan)


class HealthResponse(BaseModel):
    """Mirrors `healthResponseSchema` in packages/shared."""

    status: Literal["ok"]
    service: Literal["ml"]


@app.get("/health")
async def health() -> HealthResponse:
    """Liveness only: reports that the process can serve requests."""
    return HealthResponse(status="ok", service="ml")


class ReasonResponse(BaseModel):
    feature: str
    direction: Literal["high", "low", "time"]
    value: float
    usualLow: float
    usualHigh: float
    text: str


class ScoreResponse(BaseModel):
    score: float
    """From 0 to 1. Higher is more unusual."""
    modelVersion: str
    reasons: list[ReasonResponse]


@app.post("/anomaly/score")
def anomaly_score(features: DeliveryFeatures, request: Request) -> ScoreResponse:
    """Scores one delivery (SPEC section 7.5). The request holds numbers about the delivery,
    never who the farmer or clerk is."""
    model: AnomalyModel = request.app.state.model
    value, reasons = score(model, features)
    return ScoreResponse(
        score=value,
        modelVersion=model.version,
        reasons=[ReasonResponse(**vars(reason)) for reason in reasons],
    )


@app.get("/anomaly/model")
def anomaly_model(request: Request) -> dict[str, Any]:
    """Which model is in use, and how it was trained."""
    model: AnomalyModel = request.app.state.model
    return model.metadata


@app.post("/compliance/check")
def compliance_check(body: CheckRequest, request: Request) -> CheckResponse:
    """Checks plots' deforestation risk and signs a verdict for each (SPEC section 7.6). A plot
    that couldn't be checked gets a `not_run` status with the reason, and no verdict."""
    agent: Agent = request.app.state.agent
    return agent.check(body)


@app.get("/compliance/agent")
def compliance_agent(request: Request) -> dict[str, Any]:
    """The agent's mode and public key, to check its signatures with."""
    agent: Agent = request.app.state.agent
    return {
        "mode": agent.mode,
        "publicKey": agent.key.public_base64() if agent.key else None,
        "ready": agent.problem is None,
        "problem": agent.problem,
    }
