# Architecture

This page separates what exists today (Milestone 5) from what [SPEC.md](../SPEC.md) plans. Update it with every milestone.

## What exists today

Docker Compose runs four services. A fifth, `migrate`, applies database migrations and then exits. The API only starts if the migrations succeed.

| Service   | Technology              | What it does now                                                                                                          | Port on your computer |
| --------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------- | --------------------- |
| `api`     | Node.js 24, Fastify     | The REST API, the SMS, anchoring and anomaly-scoring workers, and Africa's Talking's callbacks                            | 4000                  |
| `migrate` | Prisma 7                | Applies database migrations, then exits                                                                                   | None                  |
| `web`     | Next.js App Router      | Public pages that check records against Hedera in the browser, and the QR origin page                                     | 3000                  |
| `ml`      | Python 3.12, FastAPI    | Scores deliveries with the anomaly model, and runs the compliance agent, which checks plots with Whisp and signs verdicts | 8100                  |
| `db`      | PostgreSQL 16 + PostGIS | Stores the API's data, calculates plot areas and checks for overlaps                                                      | 5440                  |

Only the API and `migrate` use the database. The web app reads public records from the API through its own server. The API calls the ML service to score deliveries and check plots. The ML service has no database and doesn't call the API. With `WHISP_MODE=package`, it sends plot geometries to Google Earth Engine (see [Compliance checks](#compliance-checks-and-exports)). The API talks to two outside services: Africa's Talking, for SMS and USSD (see [SMS and USSD](#sms-and-ussd)), and Hedera, where it anchors events (see [Anchoring on Hedera](#anchoring-on-hedera)). Visitors' browsers also read Hedera's public mirror node directly.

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

| Endpoint                                                                             | Who can use it                                                                                |
| ------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| `GET /health`, `GET /ready`                                                          | Anyone                                                                                        |
| `POST /auth/login`, `/auth/device-login`, `/auth/refresh`, `/auth/logout`            | Anyone, with a lower rate limit                                                               |
| `GET`, `POST /organisations`                                                         | Admins                                                                                        |
| `GET`, `POST /users`; `POST /users/:id/deactivate`                                   | Admins; managers for clerks in their cooperative                                              |
| `GET`, `POST /devices`; `POST /devices/:id/revoke`                                   | Admins; managers in their cooperative                                                         |
| `GET /farmers`, `GET /farmers/:id`                                                   | The cooperative's staff and admins                                                            |
| `POST /farmers`, `PATCH /farmers/:id`                                                | The cooperative's staff                                                                       |
| `POST /farmers/:id/consents`, `/farmers/:id/consents/withdraw`                       | The cooperative's staff                                                                       |
| `GET /farmers/:id/plots`, `/farmers/:id/deliveries`, `/plots/:id`, `/deliveries/:id` | The cooperative's staff and admins                                                            |
| `POST /farmers/:id/plots`, `POST /deliveries`                                        | The cooperative's staff                                                                       |
| `GET /plots` (no exact locations), `GET /consent-texts`                              | The cooperative's staff and admins                                                            |
| `GET /me`                                                                            | Anyone signed in                                                                              |
| `GET /lots`, `/lots/:id`, `/lots/:id/epcis`, `/dispatches`, `/flags`, `/config`      | Managers, processors, exporters and admins                                                    |
| `POST /lots`, `/lots/:id/inputs`, `/lots/:id/close`, `/lots/:id/dispatch`            | Managers, processors and exporters                                                            |
| `POST /transformations`, `/dispatches/:id/receive`                                   | Managers, processors and exporters                                                            |
| `POST /flags/:id/explain`, `/flags/:id/resolve`                                      | Managers, processors and exporters                                                            |
| `PUT /config/:key`                                                                   | Admins                                                                                        |
| `POST /webhooks/africastalking/:secret/ussd`, `.../sms-delivery`                     | Africa's Talking, with the secret in the address                                              |
| `GET /verify/:id`, `/verify/lot/:lot`, `/origin/:lot`                                | Anyone, without signing in                                                                    |
| `GET /anchoring/status`                                                              | Managers, processors, exporters and admins                                                    |
| `POST`, `GET /deliveries/:id/quality-tests`                                          | The cooperative's staff; admins can also read                                                 |
| `POST`, `GET /lots/:id/quality-tests`                                                | Managers, processors and exporters with the lot; admins can also read                         |
| `POST /plots/:id/compliance-checks`                                                  | The plot's cooperative manager                                                                |
| `GET /plots/:id/compliance-checks`                                                   | The cooperative's staff and admins                                                            |
| `POST /lots/:id/compliance-checks`                                                   | Auditors the lot is shared with; managers whose cooperative owns every plot in it             |
| `GET /lots/:id/eudr-geojson`, `/lots/:id/evidence-pack`                              | Admins, auditors the lot is shared with, and managers whose cooperative owns every plot in it |
| `GET /deliveries`, `GET /plots/map` (exact locations)                                | The cooperative's staff and admins                                                            |
| `POST /payments`, `POST /payments/import`                                            | The farmer's cooperative manager                                                              |
| `GET /payments`, `/payments/:id`, `/farmers/:id/payments`                            | The cooperative's manager, and admins                                                         |
| `GET /metrics`, `/metrics.csv`                                                       | Managers, processors, exporters (their organisation) and admins                               |
| `POST /webhooks/mpesa/:secret/transaction-status/result`, `.../timeout`              | Daraja, with the secret in the address                                                        |

"Staff" means clerks and managers. Managers can list all the users in their cooperative, but can only add or deactivate clerks. Most lists accept `limit` (up to 100) and `after` (the last ID on the previous page). A farmer's plots are returned in one list.

Lots, flags and dispatches are limited to the user's organisation in the same way. A lot can be seen by the organisation that made it, the one holding it, and any organisation it was dispatched to. Only the holder can change it. "Managers" here means cooperative managers. Clerks only record deliveries. [data-model.md](data-model.md#lots-processing-and-dispatch) describes the rules for lots, and [epcis-mapping.md](epcis-mapping.md) describes the EPCIS export.

`POST /farmers` saves the farmer and their consent together. The POST endpoints the field app uses accept an `Idempotency-Key` header and IDs chosen by the phone (see [data-model.md](data-model.md#records-from-the-field-app)). Every error looks like `{"error":{"code":"...","message":"..."}}`. Input errors also include `issues`.

### SMS and USSD

Both use [Africa's Talking](https://developers.africastalking.com/), starting with its sandbox. Without the settings below, the API still works, but sends no SMS and has no USSD menu.

| Setting              | What it's for                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------------- |
| `AT_USERNAME`        | `sandbox` for the sandbox. Any other name uses the live service                                            |
| `AT_API_KEY`         | Sending SMS. Without it, receipts wait in the queue                                                        |
| `AT_SENDER_ID`       | Optional. The sender name, if Africa's Talking has approved one                                            |
| `AT_USSD_CODE`       | The code farmers dial, such as `*384*123#`. It's in every receipt, so receipts are only queued if it's set |
| `AT_CALLBACK_SECRET` | 32 random bytes in the callback addresses. Without it, the callback endpoints don't exist                  |

- **Receipts:** saving a delivery also queues its receipt SMS in the `sms_message` table, in the same transaction, if the farmer has a phone number. The text is in the farmer's preferred language and fits one 160-character GSM-7 message.
- **Sending:** a worker inside the API checks the queue every 15 seconds (`SMS_WORKER_INTERVAL_SECONDS`). It claims messages with `FOR UPDATE SKIP LOCKED`, so two API processes never send the same one. A message is tried at most 4 times, waiting 1, 2 and then 4 minutes. Messages stuck in sending for 5 minutes, for example after a crash, are tried again. The worker checks consent again just before sending.
- **Withdrawing consent** cancels the farmer's queued messages.
- **Callbacks:** Africa's Talking doesn't sign its callbacks, so each address contains `AT_CALLBACK_SECRET` (base64url). A wrong secret gets a 404 error, and logs replace the secret with `[secret]`. Delivery reports update each message's status. A failed delivery is tried again, within the same 4 attempts.
- **USSD menu:** the farmer enters their member number. The API finds farmers whose phone number HMAC matches the caller, then compares the digits of the member number. The menu then offers their last 5 deliveries, the season total, the last payment (none until Milestone 7), reporting a wrong delivery by its receipt code, and viewing or withdrawing consent.

The README explains [how to try both in the Africa's Talking simulator](../README.md#try-sms-and-ussd-in-the-africas-talking-simulator).

### Anchoring on Hedera

Every event's hash goes into a Merkle tree, and each tree's root is posted to Hedera's Consensus Service (SPEC section 7.2). Only roots and non-personal batch details go on the network. [verification.md](verification.md) explains the tree, the message and how anyone can check a record.

| Setting                   | What it's for                                                                                          |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| `HEDERA_NETWORK`          | `testnet` (the default) or `mainnet`. Switching creates new topics. Mainnet needs the owner's approval |
| `HEDERA_OPERATOR_ID`      | The account that pays for topics and messages. The web pages also use it                               |
| `HEDERA_OPERATOR_KEY`     | Its DER-encoded private key, which is also every topic's submit key. Nothing is anchored without both  |
| `HEDERA_MIRROR_URL`       | Optional. A mirror node's REST API. Hedera's public one for the network by default                     |
| `ANCHOR_INTERVAL_SECONDS` | How often new events are batched. 300 by default                                                       |

- **Topics:** one per organisation and network, made the first time the organisation has events to anchor, and one for platform events such as adding an admin. Each topic's submit key is the operator's key, and it has no admin key, so nobody can delete it or change who may post. Making a topic is itself an event.
- **Batches:** every `ANCHOR_INTERVAL_SECONDS`, the worker takes each owner's events that are at least 30 seconds old, oldest first, up to 2,000 per batch. In one transaction it saves the batch, links the events to it and saves each event's proof. `FOR UPDATE SKIP LOCKED` means two API processes never put an event in two batches.
- **Posting:** the worker posts each batch's message with the Hiero SDK and waits for Hedera's receipt, which gives the message's sequence number. A failure is tried again after 30 seconds, then twice as long each time, up to 30 minutes.
- **Confirming:** the worker reads the message back from the mirror node, checks that it's exactly ours and that our account paid for it, and saves its consensus time.
- **Alerts:** a batch still not confirmed 30 minutes after it was made gets one `error` log entry with `alert: "anchor_batch_unconfirmed"`. Events not yet in a batch after 30 minutes are logged too. `GET /anchoring/status` lists them for the dashboard banner.
- **Hedera calls** happen outside database transactions, because transactions are limited to 5 seconds.

### Public verification

The web app's `/verify/:id`, `/verify/lot/:lot` and `/o/:lot` pages need no account. The browser reads a record and its proof from our API, then checks them itself: it hashes the record, follows the proof to the root, and reads the root from Hedera's public mirror node, not from our API. It also checks that the message was paid for by `HEDERA_OPERATOR_ID`, which the web server reads from its own settings. So a dishonest or hacked API can't make a changed record pass. See [verification.md](verification.md).

### Anomaly scoring

The API sends each new delivery to the ML service for an anomaly score (SPEC section 7.5). [anomaly-model.md](anomaly-model.md) explains the model, its training data and how well it does.

| Setting                           | What it's for                                                                              |
| --------------------------------- | ------------------------------------------------------------------------------------------ |
| `ML_URL`                          | The ML service. Without it, deliveries aren't scored. Docker Compose uses its `ml` service |
| `ANOMALY_WORKER_INTERVAL_SECONDS` | How often the API checks for deliveries to score. 30 by default                            |

- **When:** a worker in the API checks for deliveries without a score, oldest first, up to 25 at a time. Recording a delivery never waits for the ML service.
- **What it sends:** numbers worked out as they were when the delivery was made, such as the weight compared with the farmer's usual delivery and the hour in Kenya. Nothing that says who the farmer or clerk is.
- **What it saves:** the score, the model's version, its reasons and the features, in `anomaly_score`, and a `delivery.scored` event. A score at or above the `anomaly.flag_threshold` setting raises a medium `anomaly` flag for staff to check. It never blocks anything.
- **Failures:** if the ML service doesn't answer, the run stops and the deliveries are scored on a later one. Two API processes never score a delivery twice.

The ML service has no sign-in. Docker Compose only publishes it on `localhost`, and it must never be reachable from the internet.

### Compliance checks and exports

The ML service's compliance agent checks plots' deforestation risk with Whisp, and signs a verdict for each (SPEC section 7.6). The API can export an export lot's plots as an EUDR GeoJSON file, alone or in an evidence pack (SPEC section 7.7). [compliance.md](compliance.md) explains both.

| Setting                    | Where | What it's for                                                                          |
| -------------------------- | ----- | -------------------------------------------------------------------------------------- |
| `WHISP_MODE`               | ml    | `mock` (made-up test results, the default) or `package` (Whisp on Google Earth Engine) |
| `GEE_PROJECT_ID`           | ml    | Earth Engine's Google Cloud project                                                    |
| `GEE_SERVICE_ACCOUNT_FILE` | ml    | A service account key file inside the container, optional                              |
| `AGENT_SIGNING_KEY`        | ml    | The agent's Ed25519 key. It checks nothing without one                                 |
| `WHISP_INSTALL`            | build | `1` builds the `ml` image with Whisp                                                   |
| `PUBLIC_WEB_URL`           | api   | The web app's address, for links in evidence packs                                     |

- **What the API sends:** plot IDs, crops and geometries, exactly as the GeoJSON export writes them. No names.
- **What it checks:** each verdict's plot, geometry hash, verdict hash and Ed25519 signature, before saving it in `compliance_check` with a `compliance_check.recorded` event. A high risk or "more information needed" result raises a flag. Nothing is blocked.
- **Failures:** a plot that couldn't be checked is returned as "not run", with the reason, and nothing is saved.
- **Wording:** pages and files call a result a risk assessment, never "EUDR compliant".

### Payments, dashboard and metrics

- **Payments:** managers record payments made in M-Pesa, by hand or from the M-Pesa statement. Each is matched to deliveries, texted to the farmer, and, with Daraja set up, confirmed by a worker through M-Pesa's Transaction Status API. The platform never moves money. See [payments.md](payments.md).
- **Dashboard:** staff sign in to the web app. Its server keeps the API's tokens in httpOnly cookies and passes requests on with them. See [dashboard.md](dashboard.md).
- **Metrics:** `GET /metrics` counts directly from the database, for one organisation or the whole platform, with a CSV export. The API also counts requests for the public verify and origin pages, with nothing about who made them.

| Setting                           | What it's for                                                                       |
| --------------------------------- | ----------------------------------------------------------------------------------- |
| `MPESA_*`                         | Daraja, to confirm payments. All or none ([payments.md](payments.md#setting-it-up)) |
| `PAYMENT_WORKER_INTERVAL_SECONDS` | How often the API asks Daraja about unconfirmed payments. 60 by default             |

### Health, builds and tests

- **Health and readiness:** `/health` only means that a service can answer requests. The API's `/ready` also checks the database, PostGIS and a migrated table. It's kept separate so a database problem doesn't make the API look as if it has crashed.
- **Shared code:** `packages/shared` holds the request schemas, RFC 8785 code, hashing, Merkle trees, the verification checks, verdict signature checks and the EUDR GeoJSON format and validator, so the API and the browser use the same code. It's compiled before the API uses it. Tests use its source directly, so they don't need a build.
- **Prisma client:** created from `schema.prisma` before builds, type checks and tests. It isn't committed. Prisma isn't used for locations or row locks, which use parameterised SQL.
- **Configuration:** the API checks its environment variables when it starts. If any are invalid, it stops and names them without showing their values. It also refuses to use the same key for two purposes.
- **Containers:** base images are pinned by digest. Every container, including the database, runs as a non-root user. The Node.js images don't include npm, Corepack or Yarn. All published ports are limited to localhost. [Decisions](decisions.md#docker-images-2-december-2026) lists the image scan results and the findings that remain.
- **Tests:** unit tests don't need a database. Integration tests call the real API with a real PostGIS database, and fail if there isn't one. They apply every migration, check that the database matches `schema.prisma`, and test simultaneous requests.
- **CI:** the TypeScript job runs all unit, integration and browser tests, with the same PostGIS image as Docker Compose. The ML job runs the Python checks. The Compose job starts the whole stack, creates an admin, signs in and calls a protected endpoint.

Docker Compose is the local development, CI and pilot setup. For the pilot it needs an https proxy in front ([runbook](runbook.md#deploying)). Rate limits are kept in memory, so each API process counts requests separately. Running more than one needs a shared store.

## Operations

The [runbook](runbook.md) covers deploying, health checks, error reports, backups and restores. The [security review](security.md) lists what the platform does for each OWASP ASVS level 1 requirement, and its known limits.

| Setting            | What it's for                                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------------------------------- |
| `ERROR_REPORT_URL` | Error log entries are also posted here, with only safe fields ([runbook](runbook.md#being-told-about-errors)) |
| `DEPLOYMENT_NAME`  | Names this installation in error reports                                                                      |

- **Web security headers:** `apps/web/proxy.ts` sets a Content Security Policy with a new nonce for every page, and the other headers in [security.md](security.md#http-security-chapter-14--3-13).
- **Backups:** `node infra/backup.mjs` backs up, restores into a new database, and tests a restore. CI runs the restore test after the demo fills the database.
- **Demo:** `apps/api/src/cli/demo.ts` runs the [5-minute demo](demo.md) through the API.

## Rules for every milestone

- Personal data never goes on the blockchain. Only Merkle roots and non-personal batch details do.
- The server enforces permissions on every request, limited to the user's organisation.
- A change and the event that records it are saved in the same database transaction.
- Public verification must not rely on our API being honest.
- The platform supplies evidence for due diligence. It never claims that a product is "EUDR compliant".
