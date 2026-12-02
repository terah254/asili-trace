# Asili Trace

Asili Trace is an open-source platform that will prove where a lot of Kenyan coffee or macadamia came from, from farmer delivery to export. The full plan is in [SPEC.md](SPEC.md).

**Status: Milestone 2 (field app).** The API can register farmers with their consent, map and check plots, and record basic deliveries. It also creates a hashed event for each change. The Android field app lets clerks do this offline and syncs each record exactly once. There are no web dashboards or Hedera features yet.

**Don't use it with real farmers.** The consent text and plot limits are placeholders, and the [data processing register](docs/data-processing-register.md) lists what still needs to be decided.

## What's in this repository

| Folder            | Contents                                                                      |
| ----------------- | ----------------------------------------------------------------------------- |
| `apps/api`        | API (TypeScript, Fastify, Prisma) and database migrations                     |
| `apps/web`        | Web app (Next.js)                                                             |
| `apps/field`      | Android field app for clerks (Expo). See [its README](apps/field/README.md)   |
| `services/ml`     | ML service (Python 3.12, FastAPI)                                             |
| `packages/shared` | Request schemas, RFC 8785 JSON and hashing, shared by the TypeScript packages |
| `infra`           | Docker Compose services, Dockerfiles and the `.env` setup script              |
| `docs`            | Documentation, listed below                                                   |

- [Architecture](docs/architecture.md): services, sign-in and API endpoints
- [Data model](docs/data-model.md): tables, encryption, events, hashing and plot checks
- [Data processing register](docs/data-processing-register.md): personal data, and what to decide before using real data
- [Decisions](docs/decisions.md): choices made, and why

## Run everything with Docker

You need Node.js 24 and Docker with Compose v2.20 or newer. Run these commands from the repository root.

1. Create `.env` and generate its keys:

   ```sh
   node infra/init-env.mjs
   ```

   If you already have a `.env`, this only adds missing settings and fills in blank keys. It never changes existing values. The default database password is only for local testing. To use your own, change it in `.env` before the next step, because it's only set when the database is first created.

   **Back up the keys in `.env` securely.** Without `APP_ENCRYPTION_KEY`, encrypted personal data can't be read.

2. Start everything:

   ```sh
   docker compose up --build
   ```

   This also applies the database migrations. The API only starts if they succeed.

3. Check the services:

   | Service  | Address                        | Expected result                                         |
   | -------- | ------------------------------ | ------------------------------------------------------- |
   | API      | <http://localhost:4000/health> | `{"status":"ok","service":"api"}`                       |
   | API      | <http://localhost:4000/ready>  | The same result, which also means the database is ready |
   | ML       | <http://localhost:8100/health> | `{"status":"ok","service":"ml"}`                        |
   | Web      | <http://localhost:3000>        | The Asili Trace home page                               |
   | Database | `localhost:5440`               | PostgreSQL 16 with PostGIS                              |

4. Create the first admin. In another terminal, run this and enter a password of at least 12 characters:

   ```sh
   docker compose exec api node dist/cli/create-admin.js admin@example.org
   ```

   This only works if no admin is active. The admin can then sign in with `POST /auth/login`, create a cooperative and add its manager. [Architecture](docs/architecture.md#endpoints) lists the endpoints.

The ports are only reachable from your own computer. If one is already in use, change its `*_HOST_PORT` value in `.env`. If you change `DB_HOST_PORT`, also change the port in `DATABASE_URL` and `TEST_DATABASE_URL`.

Run `docker compose down` to stop everything. Your database is kept in a Docker volume. Adding `--volumes` **permanently deletes it**.

### Databases created before PostGIS 3.7

The database image moved from PostGIS 3.6 to 3.7 in December 2026 ([decisions](docs/decisions.md#docker-images-2-december-2026)). An existing database keeps working, but its PostGIS extension needs updating once. After `docker compose up --build`, run:

```sh
docker compose exec db update-postgis.sh
```

It warns that `postgis_tiger_geocoder` wasn't updated. PostGIS 3.7 no longer includes it, and Asili Trace doesn't use it. To remove it, and `fuzzystrmatch`, which was only installed for it:

```sh
docker compose exec db psql -U asili -d asili_trace -c "DROP EXTENSION postgis_tiger_geocoder" -c "DROP EXTENSION fuzzystrmatch"
docker compose exec db psql -U asili -d template_postgis -c "DROP EXTENSION postgis_tiger_geocoder" -c "DROP EXTENSION fuzzystrmatch"
```

## Develop and test

### TypeScript

You need Node.js 24 and the pnpm version set in `package.json`. To make `pnpm` available, run `corepack enable`. On Windows, this may need a terminal opened as administrator.

The integration tests need a real PostGIS database. Create `.env` as shown above, then start the local database with `docker compose up --detach --wait db`.

The tests use `TEST_DATABASE_URL` from your environment or `.env`. **They delete everything in that database each time they run**, so its name must end in `_test`. They create it if it doesn't exist, and never use the `asili_trace` database. If they can't connect, they fail. They're never skipped.

```sh
pnpm install --frozen-lockfile
pnpm format:check
pnpm lint
pnpm typecheck
npm test
pnpm build
```

Use `pnpm test:unit` for the tests that don't need a database. `pnpm build` also builds the field app's Android JavaScript bundle. To run the field app on a phone or emulator, see [its README](apps/field/README.md).

The web end-to-end test needs a build first, then a browser. Install Playwright's browser once:

```sh
pnpm --filter @asili-trace/web exec playwright install chromium
pnpm test:e2e
```

You can use an installed browser instead by setting `PLAYWRIGHT_CHANNEL` to `chrome` or `msedge`. To test a site that's already running, set `E2E_BASE_URL`.

To develop:

1. Run `docker compose run --build --rm migrate` to start the database and apply migrations to `asili_trace`.
2. Run `pnpm --filter @asili-trace/shared build` and `pnpm generate`. Repeat the first after changing the shared package, and the second after changing `schema.prisma`.
3. Run `pnpm --filter @asili-trace/api dev` for the API, which reads `.env`, or `pnpm --filter @asili-trace/web dev` for the web app. Before starting the API, stop its Docker container if it's running, because both use port 4000.

To add a migration, see [Changing the database](docs/data-model.md#changing-the-database). Use `pnpm exec prisma` from `apps/api`. Running `npx prisma` outside this project installs an incompatible version.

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

- Never commit `.env`, keys or real farmer data. `.env.example` must only contain placeholders, and test data must be made up.
- Never write personal data to the blockchain. See [SPEC.md section 6](SPEC.md#6-privacy-and-security-requirements).
- Use Hedera testnet only, unless the project owner approves mainnet.

## License

[Apache License 2.0](LICENSE)
