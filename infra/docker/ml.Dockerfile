# Build from the repository root: docker build -f infra/docker/ml.Dockerfile .
FROM ghcr.io/astral-sh/uv:0.13.11@sha256:1ea230654c80de5037be1cee4885211349a1cbae3606d4d69c9bd975783759e1 AS uv

FROM python:3.12-slim@sha256:5b5fe805d367f8f5a359ded6ab2652b7f9a206453ee6ee789c0045ba6ec15016 AS base
ENV PYTHONUNBUFFERED=1 UV_PYTHON_DOWNLOADS=never UV_LINK_MODE=copy
WORKDIR /srv/ml

FROM base AS deps
COPY --from=uv /uv /usr/local/bin/uv
COPY services/ml/pyproject.toml services/ml/uv.lock ./
# WHISP=1 adds openforis-whisp, for WHISP_MODE=package. It's large, so it's off by default.
ARG WHISP=0
RUN if [ "$WHISP" = 1 ]; then uv sync --locked --no-dev --extra whisp; \
  else uv sync --locked --no-dev; fi

# Lint and tests: docker build -f infra/docker/ml.Dockerfile --target test .
FROM deps AS test
RUN uv sync --locked
COPY services/ml/ ./
RUN uv run --locked ruff check . \
  && uv run --locked ruff format --check . \
  && uv run --locked pytest

FROM base AS runtime
ARG WHISP=0
# Whisp's raster library needs the expat XML library, which the slim image leaves out.
RUN if [ "$WHISP" = 1 ]; then apt-get update \
  && apt-get install -y --no-install-recommends libexpat1 \
  && rm -rf /var/lib/apt/lists/*; fi
RUN useradd --system --no-create-home app
COPY --from=deps /srv/ml/.venv ./.venv
COPY services/ml/app ./app
# The default anomaly model, trained on the synthetic data. The same data always gives the same
# model, so every build has the same model version. A retrained model can be mounted instead.
RUN .venv/bin/python -m app.cli build-default --out /srv/ml/model
ENV MODEL_DIR=/srv/ml/model
USER app
EXPOSE 8000
CMD [".venv/bin/uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
