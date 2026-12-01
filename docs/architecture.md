# Architecture

This page separates what exists today (Milestone 0) from what [SPEC.md](../SPEC.md) plans. Update it with every milestone.

## What exists today

Docker Compose starts four independent services. They don't call each other yet, and nothing reads from or writes to the database.

| Service | Technology              | What it does now                             | Port on your computer |
| ------- | ----------------------- | -------------------------------------------- | --------------------- |
| `api`   | Node.js 24, Fastify     | `GET /health`, with structured JSON logs     | 4000                  |
| `web`   | Next.js App Router      | Static home page                             | 3000                  |
| `ml`    | Python 3.12, FastAPI    | `GET /health`                                | 8100                  |
| `db`    | PostgreSQL 16 + PostGIS | Empty database with the PostGIS extension on | 5440                  |

- **Health checks:** `/health` means the process can answer requests, not that its dependencies are working. The API and ML service return the same fields. TypeScript defines them in `packages/shared`, and Python has a matching model. Tests check both. The database's own check runs a PostGIS query.
- **Shared code:** `packages/shared` is compiled before the API uses it. Unit tests use its source directly, so they don't need a build.
- **Configuration:** the API validates its environment variables at startup. If any are invalid, it stops and names them without showing their values.
- **Containers:** base images are pinned by digest. The API, web and ML containers run as non-root users. All published ports are limited to localhost.
- **CI:** three GitHub Actions jobs cover the TypeScript checks with the browser test, the ML checks, and starting the full Compose stack.

This is a local development and CI setup, not a production deployment.

## What's planned

| Milestone | Main additions                                                                       |
| --------- | ------------------------------------------------------------------------------------ |
| M1        | Prisma and PostGIS schema, sign-in, farmers, consent, plots, audit log, event hashes |
| M2        | Offline-first field app                                                              |
| M3        | Lots, processing, fraud rules, SMS, USSD and EPCIS export                            |
| M4        | Merkle batches anchored on Hedera testnet, and public verification in the browser    |
| M5        | Anomaly scoring and the macadamia quality module                                     |
| M6        | Whisp compliance agent, EUDR GeoJSON and evidence pack                               |
| M7        | M-Pesa payment matching, dashboards and metrics                                      |
| M8        | Security hardening, backups and pilot readiness                                      |

## Rules for every milestone

- Personal data never goes on the blockchain. Only Merkle roots and non-personal batch details do.
- The server enforces permissions on every request, limited to the user's organisation.
- A change and the event that records it are saved in the same database transaction.
- Public verification must not rely on our API being honest.
- The platform supplies evidence for due diligence. It never claims that a product is "EUDR compliant".
