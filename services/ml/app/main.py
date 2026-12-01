"""FastAPI application for the Asili Trace ML service."""

from typing import Literal

from fastapi import FastAPI
from pydantic import BaseModel

app = FastAPI(title="Asili Trace ML service")


class HealthResponse(BaseModel):
    """Mirrors `healthResponseSchema` in packages/shared."""

    status: Literal["ok"]
    service: Literal["ml"]


@app.get("/health")
async def health() -> HealthResponse:
    """Liveness only: reports that the process can serve requests."""
    return HealthResponse(status="ok", service="ml")
