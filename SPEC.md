# SPEC — "Asili Trace": Origin-Proof Platform for Kenyan Coffee & Macadamia

> Save this file as `SPEC.md` in an empty project folder. Then tell Claude Code:
> **"Read SPEC.md. Build Milestone 0 only. Stop when its acceptance checks pass and summarise what you did."**
> Do one milestone per session. Review, run the tests and commit before asking for the next one.
> ("Asili Trace" is a working name — rename freely.)

---

## 1. Your role and working rules (read first)

You are the lead engineer on an open-source (Apache-2.0) platform that proves where a lot of coffee or macadamia came from, from farmer delivery to export. It will be piloted with one Kenyan coffee cooperative and one macadamia processor, then used in a Hedera grant application. Reviewers will read the code, so quality and honesty matter more than speed.

Rules:

1. **Work one milestone at a time** (section 9). Do not start the next milestone until the current one's acceptance checks pass. At the end, summarise what you built, what you did not finish, and any decision I need to make.
2. **Never invent an API.** Before using any external SDK or API (Hedera/Hiero SDK, Hedera mirror node, Africa's Talking, M-Pesa Daraja, Whisp, Expo modules, EU GeoJSON format), read its current official documentation or installed type definitions and follow them. If docs and this spec disagree, follow the docs and tell me.
3. **Check package names and versions at install time** (`npm view <pkg>`, `pip index versions <pkg>`). Pin exact versions in lockfiles.
4. **No secrets in code or Git.** Read all keys from environment variables. Commit a `.env.example` with placeholder values only. Add `.env` to `.gitignore` before the first commit.
5. **Hedera testnet only** unless I explicitly say "switch to mainnet". Mainnet must be a config switch, not a code change.
6. **No personal data on the blockchain, ever** (section 6).
7. **No crypto payments.** Farmers are paid in Kenyan shillings via M-Pesa. Hedera fees are paid by the platform operator's account.
8. **Do not hard-code agronomic numbers** (yields, conversion ratios, maturity thresholds, closure dates). They are configuration values that the pilot partner confirms. Seed them with clearly labelled placeholders and a `TODO(confirm-with-partner)` comment.
9. **Write tests with every feature.** TypeScript: Vitest. Python: pytest. Web end-to-end: Playwright. Keep `npm test` and `pytest` green.
10. Use small, conventional commits (`feat:`, `fix:`, `test:`, `docs:`). Keep `README.md` and `docs/` up to date as you go.
11. If something is ambiguous, choose the simplest option that keeps data correct and auditable, note it in `docs/decisions.md`, and tell me in your summary.

---

## 2. Problem and goal

- From **30 December 2026**, coffee placed on the EU market by large and medium operators needs plot-level geolocation and a due diligence statement under the EU Deforestation Regulation (EUDR). Micro and small operators follow on **30 June 2027**. The **EU importer** submits the due diligence statement to the EU Information System; our job is to hand them clean geolocation (GeoJSON) and an evidence pack.
- Macadamia is **not** covered by the EUDR. Its problems are immature nuts harvested early, theft, and weak proof of origin and quality. Kenya's Agriculture and Food Authority sets harvest-closure windows and controls when in-shell nuts may be exported.
- Existing platforms (for example TraceX) already cover exporter-side EUDR paperwork. This platform must **also** deliver:
  1. Farmer-facing SMS receipts and USSD self-lookup.
  2. Mass-balance and yield-ceiling fraud checks, plus an ML anomaly model.
  3. A macadamia quality, maturity and closure-window module.
  4. Public verification of every record against Hedera, with no account needed.
  5. Open-source code; cooperative-owned data; consent records; data export.
  6. M-Pesa payment references matched to deliveries (shillings only).
  7. GPS anti-spoofing checks on farm mapping.
  8. An AI compliance agent that runs FAO's Whisp deforestation-risk analysis and anchors signed verdicts on Hedera.

---

## 3. Users and roles

| Role | Can do |
| --- | --- |
| `farmer` (no login; USSD/SMS only) | Receive receipts; look up own deliveries, payments and consent; withdraw consent |
| `clerk` | Register farmers (with consent), map plots, record deliveries and quality tests — via the field app |
| `coop_manager` | Everything a clerk can do for their cooperative; create and close lots; resolve flags; view dashboards |
| `processor` | Receive lots; record transformations (milling, cracking) and quality |
| `exporter` | Build export lots from received lots; download GeoJSON + evidence pack |
| `auditor` | Read-only access to the lots shared with them, including exact geolocation |
| `admin` | Manage cooperatives, users, configuration |
| public | Verify page + QR origin page (no personal data shown) |

Authorisation is enforced on the server for every request and scoped by organisation. Write tests that prove a user cannot read another cooperative's data.

---

## 4. Tech stack

Monorepo with pnpm workspaces:

```
/apps/api        TypeScript, Node.js LTS, Fastify, Prisma, Zod
/apps/web        Next.js (App Router), TypeScript — dashboards, verify page, QR origin page
/apps/field      React Native with Expo, TypeScript, expo-sqlite, expo-location
/services/ml     Python 3.12, FastAPI, scikit-learn, pandas, openforis-whisp
/packages/shared Shared types, Zod schemas, canonical JSON + hashing + Merkle code
/infra           docker-compose.yml, Dockerfiles, backup scripts
/docs            architecture.md, data-model.md, decisions.md, runbook.md, pilot-guide.md
```

- Database: PostgreSQL 16 with PostGIS. Prisma for normal tables; raw SQL (in migrations and repository functions) for geometry columns and spatial queries.
- Hedera: the Hiero JavaScript SDK. The npm namespace is moving from `@hashgraph/sdk` to `@hiero-ledger/sdk`. Check which is current and use it; the classes (`Client`, `TopicCreateTransaction`, `TopicMessageSubmitTransaction`, `PrivateKey`) are the same.
- SMS + USSD: Africa's Talking (sandbox first).
- Payments proof: Safaricom M-Pesa Daraja (sandbox first) behind an adapter.
- Auth: email + password for web users (argon2id hashing), PIN + device registration for clerks; short-lived JWT access tokens and rotating refresh tokens.
- Background jobs: a Postgres-backed queue (for example `pg-boss`) — no extra infrastructure.
- Logging: structured JSON logs (pino). Every write action also goes to an append-only `audit_log` table.

---

## 5. Data model (minimum)

Use UUIDv7 primary keys and `created_at`/`updated_at` timestamps everywhere. All weights in **kilograms** as `numeric(12,3)`. All money in **KES** as integer cents. All timestamps in UTC; display in Africa/Nairobi.

- `organisation` (type: cooperative | processor | exporter | importer; name; county)
- `user` (organisation, role, name, email/phone, password hash or PIN hash, active)
- `farmer` (cooperative, member number, **encrypted** full name, **encrypted** phone, **encrypted** national ID (optional), gender (optional), created_by)
- `consent` (farmer, consent text version, channel: in_person | ussd, given_at, withdrawn_at, recorded_by)
- `plot` (farmer, crop: coffee | macadamia, geometry `geometry(Geometry, 4326)`, area_ha (computed by PostGIS on a geography cast), capture_method: point | walked_polygon | drawn_polygon, gps_accuracy_m, mocked_location boolean, capture_device_id, captured_at, status: ok | flagged | rejected, flags jsonb)
- `delivery` (farmer, plot, crop, weight_kg, grade, moisture_pct (optional), delivered_at, collection_point, clerk, receipt_sms_status)
- `lot` (organisation, crop, product_form: cherry | parchment | green | nuts_in_shell | kernel, status: open | closed | dispatched | received, created_at)
- `lot_input` (lot, source_delivery or source_lot, weight_kg) — the genealogy
- `transformation` (input lot(s), output lot(s), process: pulping | drying | milling | cracking | sorting, weight_in_kg, weight_out_kg, performed_at)
- `dispatch` (lot, from_org, to_org, dispatched_at, received_at, received_weight_kg)
- `quality_test` (delivery or lot, type: moisture | maturity_float | kernel_recovery | cup_score | other, value, unit, passed, tested_at, tester)
- `payment` (farmer, amount_kes_cents, mpesa_receipt_code, paid_at, matched_delivery_ids, verification_status)
- `compliance_check` (plot, source: whisp | manual, model_or_tool_version, result jsonb, risk_level: low | more_info_needed | high, checked_at, verdict_hash, signature)
- `flag` (entity type + id, rule, severity, message, status: open | explained | resolved, resolved_by, explanation)
- `event` (type, entity refs, canonical_payload jsonb, event_hash, created_at, anchor_batch_id nullable)
- `anchor_batch` (topic_id, merkle_root, event_count, first/last event time, hedera_tx_id, consensus_timestamp, sequence_number, status: pending | submitted | confirmed | failed)
- `event_proof` (event, anchor_batch, leaf_index, proof jsonb)
- `config` (key, value jsonb, description, confirmed_by_partner boolean)
- `audit_log` (actor, action, entity, before/after hashes, at) — append-only

---

## 6. Privacy and security requirements

- **On chain:** only Merkle roots plus non-personal batch metadata (batch ID, event count, time range, schema version). Never names, phone numbers, ID numbers, exact coordinates or raw event payloads.
- **Personal fields** are encrypted at rest (application-level AES-256-GCM, key from env, key ID stored with the ciphertext to allow rotation).
- **Before hashing an event,** replace each personal field with `HMAC-SHA256(server_secret, value)`, so hashes cannot be reversed by guessing phone numbers.
- **Consent first:** the API refuses to create plots or deliveries for a farmer without active consent.
- **Consent withdrawal:** stop processing new data and SMS for that farmer; keep records needed for legal traceability; record the withdrawal as an event.
- **Data export:** a cooperative manager can export all of their cooperative's data (CSV + GeoJSON) at any time.
- **Exact plot coordinates** are visible only to the farmer's cooperative, admins, and auditors or importers for lots shared with them. Public pages show the county/region only.
- Rate limiting, input validation (Zod / Pydantic), CORS allow-list, security headers, and parameterised SQL only.
- Kenya's Data Protection Act 2019 applies: record the lawful basis, keep a processing register in `docs/`, support access and correction requests.

---

## 7. Core logic specifications

### 7.1 Events, canonical JSON and hashing
- Every state change creates an `event` row in the **same database transaction** as the change.
- `canonical_payload` = the event's non-personal fields + HMACs of personal fields, serialised with **RFC 8785 JSON Canonicalization Scheme** (use a maintained JCS library; add test vectors).
- `event_hash = SHA-256(canonical bytes)`, stored as lowercase hex.
- Also export each event as **EPCIS 2.0-compatible JSON** (ObjectEvent for deliveries, TransformationEvent for processing, ObjectEvent with shipping/receiving business steps for dispatch). Put the mapping in `docs/epcis-mapping.md` and validate the output against the EPCIS 2.0 JSON schema in tests.

### 7.2 Merkle batching and Hedera anchoring
- A job runs every `ANCHOR_INTERVAL_SECONDS` (default 300). It takes un-anchored events per cooperative, in `created_at` order.
- Merkle tree (RFC 6962 style, to prevent second-preimage attacks): `leaf = SHA-256(0x00 || event_hash_bytes)`, `node = SHA-256(0x01 || left || right)`. If a level has an odd count, promote the last node unchanged. Write the algorithm once in `/packages/shared`, with test vectors, and use the same code in the verifier.
- Submit one message to the cooperative's HCS topic: compact JSON, **under 1,024 bytes**, e.g. `{"v":1,"batch":"<uuid>","root":"<hex>","n":123,"from":"<iso>","to":"<iso>"}`. Each topic has a **submit key** held by the platform, so only we can post to it.
- Store the transaction ID; then confirm via the **Hedera mirror node REST API** (topic messages endpoint) and save the consensus timestamp and sequence number. Retry with exponential backoff; alert (log + dashboard banner) if a batch stays unconfirmed for more than 30 minutes.
- Store each event's Merkle proof in `event_proof`.
- Create one topic per cooperative at onboarding; store the topic ID on the organisation.

### 7.3 Public verification
- `GET /verify/:eventId` and `GET /verify/lot/:lotId` return the event hash(es), proof(s), batch root, topic ID, sequence number and consensus timestamp.
- The web verify page **recomputes everything in the browser**: hashes the canonical payload it is given (personal fields already HMAC'd), walks the proof, fetches the message **directly from the public mirror node** (not from our API), and shows ✓ or ✗ with a plain-language explanation. It must still work if our API is lying — test this by tampering with a payload in a test.
- A lot's verify page shows its full genealogy (deliveries → lots → transformations → dispatches), each with its proof status.

### 7.4 Fraud and quality rules (server-side, run on every relevant write)
1. **Mass balance:** for every lot and transformation, `sum(outputs) ≤ sum(inputs) × max_conversion_ratio(process, crop) × (1 + tolerance)`. Ratios and tolerance come from `config`. A breach creates a `high` flag and blocks closing or dispatching the lot until a manager writes an explanation.
2. **Received weight check:** `received_weight_kg` cannot exceed dispatched weight + tolerance.
3. **Yield ceiling:** a farmer's season total for a crop cannot exceed `sum(plot area_ha) × max_yield_kg_per_ha(crop, region)` from `config`. Breach → `high` flag.
4. **Plot checks (PostGIS):** overlapping plots between different farmers (> configurable %), plots with area 0 or implausibly large (config), plots inside protected-area polygons (loadable layer; optional for MVP), duplicate farmers (same HMAC'd phone or ID).
5. **GPS anti-spoofing:** reject or flag a capture when `mocked_location` is true (Android reports mock locations through expo-location — verify the field name in the docs), when accuracy is worse than `max_gps_accuracy_m`, or when a walked polygon's implied walking speed between points is impossible.
6. **Macadamia closure window:** a delivery dated inside any admin-configured closure window → `high` flag. Store the windows as config entries with the source notice reference typed in by the admin.
7. **Maturity:** a macadamia delivery or lot with a failed maturity test is flagged and cannot enter a kernel export lot unless a manager overrides it with a reason.

Every flag and resolution is itself an event (so it is anchored).

### 7.5 ML anomaly service (`/services/ml`)
- `POST /anomaly/score` takes delivery features (farmer history, plot area, delivery weight, time of day, clerk, collection point) and returns a 0–1 anomaly score plus the top reasons.
- Start with an Isolation Forest trained on a **synthetic dataset** generated by a script in the repo (document the assumptions). Version every model; store `model_version` on each score. Provide a retraining script for real pilot data.
- Scores above a configurable threshold create a `medium` flag ("unusual delivery — please check"), never an automatic block.

### 7.6 AI compliance agent (`/services/ml`)
- `POST /compliance/check` takes plot IDs; reads their geometries from the API; runs **Whisp** through the `openforis-whisp` Python package (needs a Google Earth Engine cloud project — config via env), or, if unavailable, returns a clear "not run" status. Also implement a `mock` mode for tests and CI.
- For coffee, use Whisp's perennial-crop risk output (`Risk_PCrop`; confirm the column name against the installed version's docs). Store the full Whisp output in `result`, and map it to `risk_level`.
- Build a verdict object `{plot_id, tool, tool_version, risk_level, checked_at, input_geometry_hash}`; canonicalise it; sign it with an Ed25519 agent key (from env); store `verdict_hash` and `signature`; emit it as an event so it gets anchored.
- The agent never claims "EUDR compliant". It reports a risk assessment input; the importer remains responsible for due diligence. Show this wording in the UI.

### 7.7 EUDR GeoJSON export and evidence pack
- For an export lot, collect every contributing plot through the genealogy.
- Produce a GeoJSON `FeatureCollection` in **WGS 84 (EPSG:4326)**, longitude-latitude order, coordinates with **at least 6 decimal places**. Use a **Polygon** for plots over 4 ha (required) and a Point or Polygon for plots of 4 ha or less. Follow the European Commission's current "EUDR GeoJSON File Description" for property names and limits. Read it before coding, and validate the output in tests (valid rings, closed polygons, no self-intersections, correct winding).
- Evidence pack (ZIP): the GeoJSON; a CSV of plots with area and capture method; the lot genealogy; compliance-check results; flags and their resolutions; and verification links. Add a one-page PDF summary.

### 7.8 SMS and USSD (Africa's Talking)
- **Delivery receipt SMS** (English or Swahili per farmer preference): cooperative name, date, crop, kg, grade, a short receipt code, and the line "Dispute? Dial <USSD code>". Under 160 GSM-7 characters per language; test the length.
- **USSD menu** (callback endpoint returns text beginning `CON` to continue or `END` to finish): 1) Last 5 deliveries 2) Season total 3) Last payment 4) Report a wrong record 5) Consent: view / withdraw. Identify farmers by phone number (HMAC lookup) plus member number confirmation.
- Store delivery reports (callbacks) and retry failed SMS up to 3 times.

### 7.9 M-Pesa payment matching
- Managers record payments with the M-Pesa receipt code (manual entry or CSV import of the cooperative's M-Pesa statement).
- An adapter can verify a receipt code via the Daraja **Transaction Status** API when credentials exist (sandbox first); otherwise status = `unverified`.
- Payments are matched to deliveries; the farmer receives a payment SMS. Never move money from this system in the MVP.

### 7.10 Field app (Expo)
- Offline-first: every action is written to SQLite and an outbox queue, then synced with idempotency keys when online. Show sync status clearly.
- Screens: login (PIN), farmer list/search, register farmer + read consent text aloud checkbox + capture, map plot (point / walk the boundary / draw on map), record delivery (weight, grade, quality test), today's summary.
- Plot walking: record a point every few seconds with accuracy; show the polygon and area live; refuse to save if the polygon is invalid.
- Works on a low-cost Android phone; minimise battery and data use. Languages: English and Swahili (i18n files).

### 7.11 Web app (Next.js)
- Cooperative dashboard: deliveries, lots, flags (with resolve flow), farmers, plots on a map, anchoring status.
- Processor and exporter views: incoming dispatches, transformations, export lot builder, evidence pack download.
- Public: `/verify/...` and `/o/:lotCode` QR origin page (region, cooperative, harvest period, process steps, verification badge — no personal data).
- A **metrics page** for the grant application: farmers with consent, plots mapped, deliveries, kg traced per crop, events anchored, flags raised/resolved, verify-page views. Exportable as CSV.

---

## 8. Configuration (`.env.example`)

```
DATABASE_URL=postgresql://...
APP_ENCRYPTION_KEY=          # 32 bytes, base64
APP_HMAC_SECRET=             # 32 bytes, base64
JWT_SECRET=
HEDERA_NETWORK=testnet       # testnet | mainnet
HEDERA_OPERATOR_ID=
HEDERA_OPERATOR_KEY=
HEDERA_MIRROR_URL=           # e.g. the public testnet mirror node base URL from Hedera docs
ANCHOR_INTERVAL_SECONDS=300
AT_USERNAME=sandbox
AT_API_KEY=
AT_SENDER_ID=
AT_USSD_CODE=
MPESA_ENV=sandbox
MPESA_CONSUMER_KEY=
MPESA_CONSUMER_SECRET=
WHISP_MODE=mock              # mock | package
GEE_PROJECT_ID=
AGENT_SIGNING_KEY=           # Ed25519 private key, base64
```

---

## 9. Milestones and acceptance checks

**M0 — Foundations**
- Monorepo, pnpm workspaces, Docker Compose (Postgres+PostGIS, api, web, ml), ESLint/Prettier, Ruff, GitHub Actions CI running all tests, Apache-2.0 LICENSE, README with setup steps, `docs/architecture.md`.
- ✅ `docker compose up` starts everything; `/health` on api and ml returns OK; CI is green.

**M1 — Data model, auth, farmers, consent, plots**
- Prisma schema + PostGIS migrations; roles and organisation scoping; farmer registry with encryption; consent; plot API with area calculation and plot checks; audit log; event creation + canonical hashing.
- ✅ Tests prove: cross-cooperative access is denied; no plot or delivery without consent; area matches a known test polygon within 1%; event hashes are deterministic (JCS test vectors pass).

**M2 — Field app**
- Expo app with offline outbox, farmer registration, consent, point and walked-polygon plot capture with anti-spoofing, delivery capture, sync.
- ✅ Airplane-mode test: create 20 deliveries offline, reconnect, all sync exactly once; mocked location is rejected.

**M3 — Lots, processing, rules, SMS, USSD**
- Deliveries → lots → transformations → dispatch; mass-balance, received-weight, yield-ceiling and macadamia rules; flags and resolution; Africa's Talking SMS receipts and USSD menu (sandbox); EPCIS export.
- ✅ Tests: a lot whose output exceeds input × ratio is blocked; a resolved flag unblocks it; SMS text stays under 160 characters in both languages; the USSD flow works in the Africa's Talking simulator; EPCIS output validates against the schema.

**M4 — Hedera anchoring + public verification**
- Topic per cooperative with submit key; Merkle batching job; mirror node confirmation; proofs; verify API; browser-side verify page; QR origin page.
- ✅ On testnet: create events → batch anchored → verify page shows ✓ using data fetched from the mirror node in the browser; altering one byte of a payload shows ✗; a batch that fails to submit is retried and then alerts.

**M5 — ML anomaly service + macadamia module completion**
- Synthetic data generator, Isolation Forest, scoring endpoint, model versioning, flags; macadamia quality tests, maturity gating, closure-window config.
- ✅ The anomaly model flags injected outliers in the synthetic test set at a documented precision/recall; a delivery inside a closure window is flagged.

**M6 — AI compliance agent + EUDR GeoJSON + evidence pack**
- Whisp adapter (mock + package modes), signed verdicts anchored as events; GeoJSON export following the EC file description; evidence pack ZIP + PDF.
- ✅ GeoJSON validates (geometry validity, ≥ 6 decimals, polygons for plots > 4 ha); the verdict signature verifies with the public key; mock mode runs in CI.

**M7 — Payments proof + dashboards + metrics**
- M-Pesa receipt entry/CSV import, Daraja sandbox verification adapter, payment SMS; dashboards; metrics page with CSV export.
- ✅ Imported statement matches payments to deliveries; the metrics page numbers equal direct database counts in tests.

**M8 — Hardening and pilot readiness**
- Security review checklist (OWASP ASVS level 1 items), dependency audit, backups + restore test, rate limits, error monitoring hooks, `docs/runbook.md`, `docs/pilot-guide.md` (one-page clerk guide in English and Swahili), demo seed data, and a scripted 5-minute demo.
- ✅ Restore from backup works; `npm audit` / `pip-audit` show no high-severity issues; the demo script runs end to end on testnet.

---

## 10. Definition of done (every milestone)

- All acceptance checks pass and are covered by automated tests where possible.
- Lint and type checks pass; CI is green.
- README and docs updated; new config keys added to `.env.example`.
- No secrets, personal data or real farmer data committed (seed data is synthetic).
- A short summary for me: what was built, how to run it, open questions, and anything you were unsure about.
