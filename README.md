# Asili Trace

Asili Trace is an open-source platform that will prove where a lot of Kenyan coffee or macadamia came from, from farmer delivery to export. The full plan is in [SPEC.md](SPEC.md).

**Status: Milestone 0 (foundations).** The services start and report their health. There are no farmer, traceability or Hedera features yet, so don't use it with real data.

## What's in this repository

| Folder            | Contents                                                                |
| ----------------- | ----------------------------------------------------------------------- |
| `apps/api`        | API (TypeScript, Fastify)                                               |
| `apps/web`        | Web app (Next.js)                                                       |
| `apps/field`      | Placeholder for the field app, planned for Milestone 2                  |
| `services/ml`     | ML service (Python 3.12, FastAPI)                                       |
| `packages/shared` | Types and Zod schemas shared by the TypeScript packages                 |
| `infra`           | Docker Compose services and Dockerfiles                                 |
| `docs`            | [Architecture](docs/architecture.md) and [decisions](docs/decisions.md) |

## Run everything with Docker

You need Docker with Compose v2.20 or newer.

1. Copy `.env.example` to `.env`. The placeholder values work for local testing, but change `POSTGRES_PASSWORD` before using the database for anything else. The password is set only when the database is first created.
2. From the repository root, run:

   ```sh
   docker compose up --build
   ```

3. Check the services:

   | Service  | Address                        | Expected result                   |
   | -------- | ------------------------------ | --------------------------------- |
   | API      | <http://localhost:4000/health> | `{"status":"ok","service":"api"}` |
   | ML       | <http://localhost:8100/health> | `{"status":"ok","service":"ml"}`  |
   | Web      | <http://localhost:3000>        | The Asili Trace home page         |
   | Database | `localhost:5440`               | PostgreSQL 16 with PostGIS        |

The ports are only reachable from your own computer. If one is already in use, change its `*_HOST_PORT` value in `.env`.

Run `docker compose down` to stop everything. Your database is kept in a Docker volume. Adding `--volumes` **permanently deletes it**.

## Develop and test

### TypeScript

You need Node.js 24 and the pnpm version set in `package.json`. To make `pnpm` available, run `corepack enable`. On Windows, this may need a terminal opened as administrator.

```sh
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
npm test
pnpm build
```

The web end-to-end test needs a build first, then a browser. Install Playwright's browser once:

```sh
pnpm --filter @asili-trace/web exec playwright install chromium
pnpm test:e2e
```

You can use an installed browser instead by setting `PLAYWRIGHT_CHANNEL` to `chrome` or `msedge`. To test a site that's already running, set `E2E_BASE_URL`.

For development, build the shared package with `pnpm --filter @asili-trace/shared build`, then start the API with `pnpm --filter @asili-trace/api dev` or the web app with `pnpm --filter @asili-trace/web dev`. Rebuild the shared package after changing it. The API reads environment variables but doesn't load `.env` itself.

### Python

With [uv](https://docs.astral.sh/uv/) 0.13.11 installed, run these from `services/ml`:

```sh
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked pytest
```

If you don't have Python 3.12 or uv, this runs the same checks in Docker from the repository root. Docker may reuse an earlier passing result if nothing has changed:

```sh
docker build -f infra/docker/ml.Dockerfile --target test .
```

## Security and privacy

- Never commit `.env`, keys or real farmer data. `.env.example` must only contain placeholders.
- Personal data must never be written to the blockchain. See [SPEC.md section 6](SPEC.md#6-privacy-and-security-requirements).
- Use Hedera testnet only, unless the project owner approves mainnet.

## License

[Apache License 2.0](LICENSE)
