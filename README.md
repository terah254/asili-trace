# Asili Trace

Asili Trace is an open-source platform that will prove where a lot of Kenyan coffee or macadamia came from, from farmer delivery to export. The full plan is in [SPEC.md](SPEC.md).

**Status: Milestone 8 (hardening and pilot readiness): every milestone in SPEC.md is built.** The API can register farmers with their consent, map and check plots, and record deliveries. The Android field app lets clerks do this offline and syncs each record exactly once. Cooperatives, processors and exporters can group deliveries into lots, record processing and send lots to each other, with weight checks and flags. Farmers get an SMS receipt for each delivery, and can check their records by USSD. Each lot's history can be exported as GS1 EPCIS 2.0. The API creates a hashed event for each change and anchors the hashes on Hedera testnet in Merkle batches. Anyone can check a record, or a lot's whole history, on the web app: the browser checks it against Hedera itself. Each lot also has a public origin page for its QR code. An anomaly model, trained on made-up data so far, scores every delivery, and unusual ones are flagged for staff to check. Cooperatives and processors record quality tests, and macadamia that fails a maturity test stays out of kernel lots until a manager explains why it can go in. A compliance agent checks plots' deforestation risk with Whisp and signs each result, and an export lot's plots can be downloaded as an EUDR GeoJSON file or in an evidence pack for the importer. These are risk assessments for due diligence, never a claim that anything is "EUDR compliant". Managers record M-Pesa payments by hand or from the M-Pesa statement, matched to deliveries and texted to farmers, and M-Pesa can confirm each one; the platform never moves money. Staff sign in to a web dashboard, and a metrics page counts farmers, plots, deliveries, anchored records, flags and payments, with a CSV export. A security review, tested backups, error reports, a runbook, a clerk's guide in English and Swahili, and a scripted 5-minute demo prepare it for the pilot.

**Don't use it with real farmers.** The consent text and every rule limit are placeholders, and the [data processing register](docs/data-processing-register.md) lists what still needs to be decided.

## What's in this repository

| Folder            | Contents                                                                                                               |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `apps/api`        | API (TypeScript, Fastify, Prisma) and database migrations                                                              |
| `apps/web`        | Web app (Next.js)                                                                                                      |
| `apps/field`      | Android field app for clerks (Expo). See [its README](apps/field/README.md)                                            |
| `services/ml`     | ML service (Python 3.12, FastAPI)                                                                                      |
| `packages/shared` | Request schemas, RFC 8785 JSON, hashing, verdict checks and the EUDR GeoJSON format, shared by the TypeScript packages |
| `infra`           | Docker Compose services, Dockerfiles and the `.env` setup script                                                       |
| `docs`            | Documentation, listed below                                                                                            |

- [Architecture](docs/architecture.md): services, sign-in and API endpoints
- [Data model](docs/data-model.md): tables, encryption, events, hashing, plot checks, lots and rules
- [EPCIS mapping](docs/epcis-mapping.md): how a lot's history becomes GS1 EPCIS 2.0 events
- [Verification](docs/verification.md): what's anchored on Hedera, and how anyone can check a record
- [Anomaly model](docs/anomaly-model.md): how deliveries are scored, how well it works on made-up data, and how to retrain it
- [Payments](docs/payments.md): recording and importing M-Pesa payments, matching them to deliveries, and confirming them with Daraja
- [Dashboard and metrics](docs/dashboard.md): signing in, the pages for each role, and what each metric counts
- [Compliance](docs/compliance.md): deforestation risk checks with Whisp, signed verdicts, the EUDR GeoJSON export and evidence packs
- [Data processing register](docs/data-processing-register.md): personal data, and what to decide before using real data
- [Runbook](docs/runbook.md): deploying, checking, backing up and restoring, and what to do when something goes wrong
- [Security review](docs/security.md): the OWASP ASVS level 1 checklist, the dependency audit, and known limits
- [Clerk's guide](docs/pilot-guide.md): one page for clerks, in English and Swahili
- [Demo](docs/demo.md): the scripted 5-minute demo on Hedera testnet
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

   | Service  | Address                        | Expected result                                                                                             |
   | -------- | ------------------------------ | ----------------------------------------------------------------------------------------------------------- |
   | API      | <http://localhost:4000/health> | `{"status":"ok","service":"api"}`                                                                           |
   | API      | <http://localhost:4000/ready>  | The same result, which also means the database is ready                                                     |
   | ML       | <http://localhost:8100/health> | `{"status":"ok","service":"ml"}`                                                                            |
   | Web      | <http://localhost:3000>        | The Asili Trace home page. `/verify/<event ID>`, `/verify/lot/<lot code>` and `/o/<lot code>` check records |
   | Database | `localhost:5440`               | PostgreSQL 16 with PostGIS                                                                                  |

4. Create the first admin. In another terminal, run this and enter a password of at least 12 characters:

   ```sh
   docker compose exec api node dist/cli/create-admin.js admin@example.org
   ```

   This only works if no admin is active. The admin can then sign in with `POST /auth/login`, create a cooperative and add its manager. [Architecture](docs/architecture.md#endpoints) lists the endpoints.

The ports are only reachable from your own computer. If one is already in use, change its `*_HOST_PORT` value in `.env`. If you change `DB_HOST_PORT`, also change the port in `DATABASE_URL` and `TEST_DATABASE_URL`.

Run `docker compose down` to stop everything. Your database is kept in a Docker volume. Adding `--volumes` **permanently deletes it**.

### Try SMS and USSD in the Africa's Talking simulator

The tests send requests shaped like Africa's Talking's, so they don't need an account. To try the real sandbox, you need a free [Africa's Talking](https://account.africastalking.com/) account and a tunnel that gives your computer a public HTTPS address, such as [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/) or [ngrok](https://ngrok.com/). The sandbox never sends real SMS. Menu names below may differ slightly in Africa's Talking's dashboard.

1. **Get a sandbox API key.** In Africa's Talking, open the sandbox app, then generate an API key in its settings. Put it in `.env` as `AT_API_KEY`, and keep `AT_USERNAME=sandbox`. **Don't commit or share the key.**
2. **Start a tunnel** to the API on port 4000 (or your `API_HOST_PORT`), and note its HTTPS address, for example `https://example.trycloudflare.com`.
3. **Work out the callback addresses.** `node infra/init-env.mjs` already created `AT_CALLBACK_SECRET`. This prints it in the form the addresses need:

   ```sh
   node --env-file=.env -e "console.log(Buffer.from(process.env.AT_CALLBACK_SECRET, 'base64').toString('base64url'))"
   ```

   The addresses are `<tunnel address>/webhooks/africastalking/<printed value>/ussd` and `.../sms-delivery`. **Treat them like passwords**, because anyone who has them can send requests as Africa's Talking.

4. **Create a USSD channel** in the sandbox, with the `/ussd` address as its callback. For the channel, choose any number that isn't taken, such as `4821`. The code to dial is then `*384*4821#`. Put it in `.env` as `AT_USSD_CODE`, in double quotes, for example `AT_USSD_CODE="*384*4821#"`. Without the quotes, `pnpm dev` reads the `#` as the start of a comment.
5. **Add the delivery reports address**, ending in `/sms-delivery`, in the sandbox's SMS callback settings.
6. **Restart the API** so it reads the new settings, for example with `docker compose up --build --detach api`.
7. **Open the simulator** at <https://developers.africastalking.com/simulator>. The older address on port 1517 no longer responds. Keep the Kenya flag, enter a made-up phone number such as `711000001`, and press Connect.
8. **Register a test farmer** with that phone number and a member number with digits, such as `TEST/001`, then record a delivery for them. Use made-up details only. Within about 15 seconds, the API sends the receipt SMS, and it appears in the sandbox's SMS outbox as `Sent`. In our check on 4 December 2026, the sandbox accepted every receipt but didn't show any in the simulator, even when they were sent from a sandbox short code. So a missing SMS in the simulator doesn't necessarily mean your setup is wrong.
9. **Dial the USSD code** in the simulator. Enter the member number's digits (`001`), then try each menu option. Option 4 asks for the receipt code, which is in the SMS and in the API's response to the delivery (`receiptCode`).

If a dial keeps loading and the API's log shows no request, reload the simulator page and connect again. Otherwise, check the API's log. A callback with the wrong secret gets a 404 error, and the log shows `[secret]` instead of the secret. A farmer who isn't found gets "Member number not found".

### Try anchoring on Hedera testnet

Without a Hedera account, everything else works, but nothing is anchored. To anchor on Hedera's testnet, which is free:

1. **Get a testnet account** from [Hedera's developer portal](https://portal.hedera.com). New accounts come with test HBAR. Put the account ID in `.env` as `HEDERA_OPERATOR_ID`, such as `0.0.12345`, and the **DER-encoded private key** (it starts with `30`) as `HEDERA_OPERATOR_KEY`. Keep `HEDERA_NETWORK=testnet`. **Don't commit or share the key.**
2. To see results sooner, set `ANCHOR_INTERVAL_SECONDS=30`. The default is 300.
3. **Restart the API and web app**, for example with `docker compose up --build --detach api web`. The API's log says `anchoring events on Hedera`.
4. **Record something**, such as a farmer. Events are batched once they're 30 seconds old. When the log says `confirmed an anchor batch on the mirror node`, the batch is on Hedera.
5. **Check a record** at `http://localhost:3000/verify/<event ID>`. To find recent event IDs:

   ```sh
   docker compose exec db psql -U asili -d asili_trace -c "SELECT id, type FROM event ORDER BY created_at DESC LIMIT 5"
   ```

   For a lot, open `/verify/lot/<lot code>` or its origin page, `/o/<lot code>`.

Each organisation gets its own topic the first time it has events, which costs a little test HBAR. If a batch can't be posted, the API tries again and logs an alert after 30 minutes ([architecture](docs/architecture.md#anchoring-on-hedera)). Hedera can reset its testnet, which deletes old topics, so testnet anchors are only for testing.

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

The tests train the default anomaly model and check its precision and recall on made-up data. `uv run python -m app.cli` generates that data, retrains the model on pilot data and evaluates it ([anomaly model](docs/anomaly-model.md#retraining-on-pilot-data)). The compliance agent's tests run in its `mock` mode, and `uv run python -m app.cli agent-key` makes its signing key ([compliance](docs/compliance.md#set-up-the-signing-key)).

## Security and privacy

- Never commit `.env`, keys or real farmer data. `.env.example` must only contain placeholders, and test data must be made up.
- Never write personal data to the blockchain. See [SPEC.md section 6](SPEC.md#6-privacy-and-security-requirements).
- Use Hedera testnet only, unless the project owner approves mainnet.

## License

[Apache License 2.0](LICENSE)
