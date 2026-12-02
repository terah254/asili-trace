# Architecture

This page separates what exists today (Milestone 2) from what [SPEC.md](../SPEC.md) plans. Update it with every milestone.

## What exists today

Docker Compose runs four services. A fifth, `migrate`, applies database migrations and then exits. The API only starts if the migrations succeed.

| Service   | Technology              | What it does now                                                                     | Port on your computer |
| --------- | ----------------------- | ------------------------------------------------------------------------------------ | --------------------- |
| `api`     | Node.js 24, Fastify     | Sign-in, organisations, users, devices, farmers, consent, plots and basic deliveries | 4000                  |
| `migrate` | Prisma 7                | Applies database migrations, then exits                                              | None                  |
| `web`     | Next.js App Router      | Static home page                                                                     | 3000                  |
| `ml`      | Python 3.12, FastAPI    | `GET /health`                                                                        | 8100                  |
| `db`      | PostgreSQL 16 + PostGIS | Stores the API's data, calculates plot areas and checks for overlaps                 | 5440                  |

Only the API and `migrate` use the database. The web app and ML service don't call the API yet.

The **field app** (`apps/field`) is an Android app for clerks, built with Expo SDK 58. It isn't part of Docker Compose. It works offline, keeps an encrypted copy of what clerks need, and sends their work to the API when the phone has a connection. See [its README](../apps/field/README.md). The tables, event format and checks are described in [data-model.md](data-model.md), and personal data is described in [data-processing-register.md](data-processing-register.md).

### How a request is handled

1. **Protection for every request:** security headers, the list of allowed websites (CORS) and rate limits. Rate limits also cover failed sign-ins and paths that don't exist.
2. **Access, before the body is read:** every route must say who can use it, or the API won't start. The API checks the signed token, then loads the session, user and phone from the database. Changes to a user's role, account or phone therefore take effect on the next request.
3. **Input:** Zod schemas from `packages/shared` refuse unknown fields. Errors don't repeat the values that were sent.
4. **Organisation:** every query is limited to the user's cooperative. Another cooperative's record gives the same 404 error as one that doesn't exist. Admins can read every cooperative's records but can't add farmers, consent, plots or deliveries.
5. **Saving:** one database transaction checks consent, runs the other checks, and saves the change, flags, events and audit entries. If any step fails, nothing is saved.

Unexpected errors return a general message. Database errors are only logged by type and code, because their messages can include personal data.

### Signing in

| Who         | How                                                                                       |
| ----------- | ----------------------------------------------------------------------------------------- |
| Clerks      | `POST /auth/device-login`, with their registered phone's ID and secret, and a 6-digit PIN |
| Other staff | `POST /auth/login`, with an email and password of at least 12 characters                  |
| First admin | Created on the command line, but only if no admin is active                               |

- **Phones:** a manager or admin registers each phone to one clerk. The phone's 32-byte secret is only shown once.
- **Access tokens** are signed JWTs (HS256) that last 15 minutes by default. They only identify the user and session.
- **Refresh tokens** are random and stored as hashes. Each one works once. If a used token is sent again, the whole session ends, in case it was stolen.
- **Sessions** end after 14 days by default, and refreshing doesn't extend them. They also end when the user signs out, their account is deactivated or their phone is revoked.
- **Wrong passwords and PINs:** five in a row lock the account for 15 minutes. PIN attempts only count if the phone's secret is right, so nobody else can lock a clerk out.

### Endpoints

| Endpoint                                                                             | Who can use it                                   |
| ------------------------------------------------------------------------------------ | ------------------------------------------------ |
| `GET /health`, `GET /ready`                                                          | Anyone                                           |
| `POST /auth/login`, `/auth/device-login`, `/auth/refresh`, `/auth/logout`            | Anyone, with a lower rate limit                  |
| `GET`, `POST /organisations`                                                         | Admins                                           |
| `GET`, `POST /users`; `POST /users/:id/deactivate`                                   | Admins; managers for clerks in their cooperative |
| `GET`, `POST /devices`; `POST /devices/:id/revoke`                                   | Admins; managers in their cooperative            |
| `GET /farmers`, `GET /farmers/:id`                                                   | The cooperative's staff and admins               |
| `POST /farmers`, `PATCH /farmers/:id`                                                | The cooperative's staff                          |
| `POST /farmers/:id/consents`, `/farmers/:id/consents/withdraw`                       | The cooperative's staff                          |
| `GET /farmers/:id/plots`, `/farmers/:id/deliveries`, `/plots/:id`, `/deliveries/:id` | The cooperative's staff and admins               |
| `POST /farmers/:id/plots`, `POST /deliveries`                                        | The cooperative's staff                          |
| `GET /plots` (no exact locations), `GET /consent-texts`                              | The cooperative's staff and admins               |
| `GET /me`                                                                            | Anyone signed in                                 |

"Staff" means clerks and managers. Managers can list all the users in their cooperative, but can only add or deactivate clerks. Most lists accept `limit` (up to 100) and `after` (the last ID on the previous page). A farmer's plots are returned in one list.

`POST /farmers` saves the farmer and their consent together. The POST endpoints the field app uses accept an `Idempotency-Key` header and IDs chosen by the phone (see [data-model.md](data-model.md#records-from-the-field-app)). Every error looks like `{"error":{"code":"...","message":"..."}}`. Input errors also include `issues`.

### Health, builds and tests

- **Health and readiness:** `/health` only means that a service can answer requests. The API's `/ready` also checks the database, PostGIS and a migrated table. It's kept separate so a database problem doesn't make the API look as if it has crashed.
- **Shared code:** `packages/shared` holds the request schemas, RFC 8785 code and hashing. It's compiled before the API uses it. Tests use its source directly, so they don't need a build.
- **Prisma client:** created from `schema.prisma` before builds, type checks and tests. It isn't committed. Prisma isn't used for locations or row locks, which use parameterised SQL.
- **Configuration:** the API checks its environment variables when it starts. If any are invalid, it stops and names them without showing their values. It also refuses to use the same key for two purposes.
- **Containers:** base images are pinned by digest. Every container, including the database, runs as a non-root user. The Node.js images don't include npm, Corepack or Yarn. All published ports are limited to localhost. [Decisions](decisions.md#docker-images-2-december-2026) lists the image scan results and the findings that remain.
- **Tests:** unit tests don't need a database. Integration tests call the real API with a real PostGIS database, and fail if there isn't one. They apply every migration, check that the database matches `schema.prisma`, and test simultaneous requests.
- **CI:** the TypeScript job runs all unit, integration and browser tests, with the same PostGIS image as Docker Compose. The ML job runs the Python checks. The Compose job starts the whole stack, creates an admin, signs in and calls a protected endpoint.

This is a local development and CI setup, not a production deployment. Rate limits are kept in memory, so each API process counts requests separately. Running more than one needs a shared store.

## What's planned

| Milestone | Main additions                                                                    |
| --------- | --------------------------------------------------------------------------------- |
| M3        | Lots, processing, the remaining fraud rules, resolving flags, SMS, USSD and EPCIS |
| M4        | Merkle batches anchored on Hedera testnet, and public verification in the browser |
| M5        | Anomaly scoring and the macadamia quality module                                  |
| M6        | Whisp compliance agent, EUDR GeoJSON and evidence pack                            |
| M7        | M-Pesa payment matching, dashboards and metrics                                   |
| M8        | Security hardening, backups and pilot readiness                                   |

## Rules for every milestone

- Personal data never goes on the blockchain. Only Merkle roots and non-personal batch details do.
- The server enforces permissions on every request, limited to the user's organisation.
- A change and the event that records it are saved in the same database transaction.
- Public verification must not rely on our API being honest.
- The platform supplies evidence for due diligence. It never claims that a product is "EUDR compliant".
