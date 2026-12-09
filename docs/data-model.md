# Data model

This page describes the database as of Milestone 5. The tables are defined in [schema.prisma](../apps/api/prisma/schema.prisma). Rules that Prisma can't describe are in the [SQL migrations](../apps/api/prisma/migrations).

## Conventions

- **IDs:** every ID is a UUIDv7 created by the API, because PostgreSQL 16 can't create them. `config` and `consent_text` use a text key instead.
- **Times:** every table has `created_at` and `updated_at`. Times are stored in UTC, to the millisecond. Apps will display them in Africa/Nairobi time.
- **Weights:** kilograms, stored as `numeric(12,3)`. The API sends and receives them as strings, so they never become floating-point numbers.
- **Locations:** stored as `geometry(Geometry,4326)`, with longitude before latitude. Only raw SQL reads or writes them, and it's always parameterised.
- **Deleting:** foreign keys stop a record from being deleted while other records use it. The API has no delete endpoints.

## Tables

| Table              | What it holds                                                                                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `organisation`     | Cooperatives, processors, exporters and importers                                                                                                                                            |
| `user`             | Staff accounts and roles. Clerks have a PIN hash. Everyone else has an email and password hash                                                                                               |
| `device`           | A clerk's registered phone, with a hash of its secret                                                                                                                                        |
| `session`          | One sign-in, with a fixed end date                                                                                                                                                           |
| `refresh_token`    | Refresh token hashes, and when each one was used                                                                                                                                             |
| `farmer`           | Encrypted name, phone and national ID. Phone and ID also have HMACs, for finding duplicates. Preferred language for SMS                                                                      |
| `consent_text`     | The exact wording of each consent version. Append-only                                                                                                                                       |
| `consent`          | Each time a farmer gave consent, and any withdrawal                                                                                                                                          |
| `plot`             | Location, area calculated by PostGIS, how it was captured, status and flags                                                                                                                  |
| `delivery`         | A farmer's crop handed to a clerk, with an 8-digit receipt code and the status of its receipt SMS                                                                                            |
| `lot`              | Product kept together, such as a day's coffee cherry. Made by one organisation and held by one at a time                                                                                     |
| `lot_input`        | What went into a lot: a whole delivery, or a weight taken from another lot                                                                                                                   |
| `transformation`   | Processing, such as pulping or cracking, with its input and output lots (`transformation_input`, `transformation_output`)                                                                    |
| `dispatch`         | A lot sent to another organisation, and what arrived                                                                                                                                         |
| `sms_message`      | SMS waiting to be sent or already sent, with Africa's Talking's message ID and status                                                                                                        |
| `flag`             | Problems found by the checks. Staff with access to a lot can explain or resolve its flags                                                                                                    |
| `event`            | The payload and hash for each change. Append-only, except that it joins one anchoring batch, once                                                                                            |
| `anchor_topic`     | One Hedera topic per organisation and network, and one for platform events. Never changes                                                                                                    |
| `anchor_batch`     | A batch of events: its Merkle root, the message posted to Hedera, and Hedera's transaction, sequence number and time                                                                         |
| `event_proof`      | Each anchored event's position in its batch's Merkle tree, and its proof. Append-only                                                                                                        |
| `audit_log`        | Who did what and when, with hashes of the record before and after. Append-only, with no foreign keys that could block it                                                                     |
| `config`           | Settings a partner must confirm. Every value is currently a placeholder                                                                                                                      |
| `idempotency_key`  | Keys the field app used to make retries safe, and the record each one created. Never the response itself                                                                                     |
| `quality_test`     | A quality test on a delivery or a lot, whether it passed, and the pass mark used. Append-only                                                                                                |
| `anomaly_score`    | A delivery's anomaly score, the model version that made it, its reasons and the features it was given. One per delivery                                                                      |
| `compliance_check` | A plot's deforestation risk check: the tool's output, the risk level, the checked geometry and salt, and the agent's signed verdict. Append-only ([compliance.md](compliance.md))            |
| `payment`          | A payment to a farmer: amount in cents, M-Pesa receipt code, time, how its deliveries were matched, and M-Pesa's confirmation. Only the confirmation can change ([payments.md](payments.md)) |
| `payment_delivery` | The deliveries each payment was for. A delivery is paid once at most. Append-only                                                                                                            |
| `page_view_count`  | Requests for the public verify and origin pages, per day and page. Counts only                                                                                                               |

Every event and audit entry that belongs to an organisation stores its ID. Admins don't have to belong to an organisation. If an admin doesn't, events about that admin's account don't either.

Every table in SPEC section 5 now exists. `payment.matched_delivery_ids` is the `payment_delivery` table instead, so the database checks each reference and that a delivery is paid once.

## Records from the field app

The field app works offline, so it names new farmers, plots and deliveries itself, with UUIDv7 IDs. A plot or delivery recorded offline can then refer to a farmer who isn't synced yet. The API only accepts UUIDv7 IDs. An ID that's already used gets a 409 error, and nothing is saved.

Every request from the app has an `Idempotency-Key` header:

- **First use:** the key is saved with the user, the operation and a hash of the request, in the same transaction as the change.
- **Same key again:** the API returns the record it already saved, with `Idempotent-Replayed: true`, and changes nothing.
- **Same key at the same time:** if a request with that key is still in progress, PostgreSQL makes the second one wait for it.
- **Same key, different request:** a key used for a different operation or different data gets a 422 error.
- **Failed requests:** if the first request failed, nothing was saved, so the same key can be used again.
- **What's stored:** only the record's ID, not the response, because responses can contain personal data. A replay returns the record as it is now, which may have changed since.
- **Access:** replays still go through the access checks.

Keys are never deleted yet. Milestone 8 should remove old ones.

## Rules enforced by the database

The API checks these rules first and returns clear errors. The database is the backstop.

- **Consent:** triggers refuse a plot or delivery if the farmer has no active consent. They lock the consent record, so a withdrawal either waits for the new record or prevents it. A farmer can only have one active consent.
- **Append-only:** triggers refuse updates, deletes and truncation on `audit_log`, `consent_text`, `event`, `anchor_topic`, `event_proof`, `quality_test`, `anomaly_score`, `compliance_check` and `payment_delivery`. A trigger on `payment` only lets its M-Pesa confirmation change. The only exception is adding an event to its anchoring batch, once, and only a batch on its own organisation's topic.
- **Anchor batches:** a batch's contents (root, size, times, message and topic) never change, and once it's confirmed nothing does. When the transaction that makes it commits, it must hold exactly its number of events, each with a proof.
- **Accounts:** everyone except admins must belong to an organisation. Clerks have a PIN and no email or password. Everyone else has an email and password and no PIN. Emails are always lowercase.
- **Plots:** the location must be valid and match how it was captured: a point with no area, or a polygon with an area. A plot with a mocked location must have the status `rejected`.
- **Deliveries:** the weight must be more than zero. Receipt codes are unique and exactly 8 digits.
- **Lots:** each lot input has exactly one source, a delivery or another lot, and never the lot itself. A delivery can only go into one lot. Every weight is more than zero.
- **Dispatches:** a lot can't be sent to the organisation that holds it, and only one dispatch of a lot can be waiting to be received. The received weight, time and person are recorded together or not at all.

The triggers protect against bugs in the API, but not against a database administrator. The database owner can turn them off. Milestone 8 should give the API a separate database account with fewer permissions. Since Milestone 4, anchoring makes later changes detectable: a changed event no longer matches the Merkle root on Hedera.

## Personal data

### Encryption

Farmers' names, phone numbers and national IDs are encrypted by the API with AES-256-GCM. Each value is stored as:

```text
v1.<key id>.<iv>.<ciphertext and tag>
```

- **Key changes:** the key ID shows which key encrypted the value. To change keys, use a new ID and keep the old key in `APP_ENCRYPTION_OLD_KEYS`. New values use the new key, and old values can still be read. Nothing re-encrypts old values yet, so keep old keys.
- **Moved values:** each value is tied to its record and field. If it's copied to another record or field, it can't be decrypted.

Staff names and emails aren't encrypted. Member numbers, gender and plot locations aren't encrypted either, but the API only shows them to the farmer's own cooperative and admins.

### HMACs

`HMAC-SHA256(APP_HMAC_SECRET, value)` replaces personal values in events and is used to find duplicates. The same value always gives the same HMAC, so values are put into one form first. Phone numbers must look like `+254700000000`. National IDs are trimmed and changed to capital letters.

**Changing the HMAC secret isn't supported yet.** New HMACs wouldn't match existing ones. Duplicate checks would miss existing farmers, and old event HMACs couldn't be checked against the original values.

## Events and hashes

`recordChange` in [changes.ts](../apps/api/src/changes.ts) saves the event and audit entry in the same database transaction as the change. If any of them can't be saved, none are. Sign-in activity only creates audit entries, because it doesn't change traceability records.

Each event hashes a payload like this:

```json
{
  "v": 1,
  "id": "<event id>",
  "type": "delivery.recorded",
  "at": "2026-12-01T09:30:00.000Z",
  "org": "<organisation id, or null>",
  "entity": { "type": "delivery", "id": "<record id>" },
  "actor": { "user": "<user id, or null>", "device": "<device id, or null>" },
  "data": { "weightKg": "12.500", "grade": "AA" }
}
```

This example only shows some of the `data` fields. The payload is checked, serialised with [RFC 8785](https://www.rfc-editor.org/rfc/rfc8785) (JCS) and encoded as UTF-8. `event_hash` is the SHA-256 of those bytes, in lowercase hex. The code is in [packages/shared](../packages/shared/src) and doesn't use any Node.js modules, so the browser verifier uses the same code.

Rules for event data:

- **Numbers** must be whole numbers that JavaScript can store exactly. Weights, areas and GPS accuracy are strings with a fixed number of decimal places. This keeps them unchanged in `jsonb`.
- **Plain JSON only:** the hashing code rejects values such as dates and `undefined`, instead of converting or dropping them.
- **Personal data** must never be readable. Member numbers, names, phone numbers, national IDs, emails and exact locations are replaced by HMACs.
- **Gender** is left out, not turned into an HMAC. It has so few values that matching HMACs would group farmers by gender.
- **Location HMACs** use the RFC 8785 form of the plot's GeoJSON, exactly as the API returns it.

Record IDs are included, so one farmer's events can be linked to each other.

Since Milestone 4, event payloads are public through `GET /verify` ([verification.md](verification.md)), because the browser must hash the exact payload. They were checked before that: personal fields, flag explanations and device labels are HMACs or left out. What anyone can see for a lot's history is each contributing delivery's farmer and plot IDs, time, weight, grade and collection point. `grade` and `collectionPoint` are free text, meant for grades and place names. `TODO(confirm-with-partner)`: confirm that clerks never type people's names in them, and that the delivery details are acceptable to publish. See [decisions](decisions.md#milestone-4-4-december-2026).

The tests use the sample object, sorting sample and expected bytes from the RFC, plus all the number samples in its Appendix B. They also check a hash calculated separately in Python, and recalculate hashes from data stored in the database.

## Anchoring

Events are anchored on Hedera in batches. [verification.md](verification.md) explains the Merkle tree, the message posted to Hedera and how a record is checked, and [architecture.md](architecture.md#anchoring-on-hedera) explains the worker.

- **Topics:** `anchor_topic` has one topic per organisation and network, and one per network for platform events (`organisation_id` is empty). Partial unique indexes allow only one of each. The spec puts the topic ID on the organisation. A separate table keeps the testnet topics when mainnet ones are added, and has room for the platform topic.
- **Batches:** each `anchor_batch` belongs to one topic. Its events are the owner's events saved at least 30 seconds earlier, oldest first, up to 2,000. Each event's `anchor_batch_id` points to it, and `event_proof` holds the event's leaf index and proof.
- **Statuses:** `pending` (made), `submitted` (Hedera accepted it), `confirmed` (the mirror node has it, exactly as posted) and `failed` (the last attempt failed and it will be tried again). `attempts`, `next_attempt_at` and `last_error` drive the retries. `last_error` only holds an error's name and Hedera status, never its message. `alerted_at` records the 30-minute alert.
- **Hedera's answer** is kept in full: `hedera_tx_id` and `sequence_number` from the receipt, and `consensus_timestamp` from the mirror node, as seconds and nanoseconds.

## Plot area and checks

PostGIS calculates a polygon's area in hectares with `ST_Area(geometry::geography) / 10000`. This measures on the WGS 84 ellipsoid, not in degrees. Points have no area. The client can't supply an area.

Coordinates are rounded to 9 decimal places (about 0.1 mm) before they're checked. Outer rings are stored anticlockwise.

Invalid boundaries, such as ones that cross themselves or have no area, are refused with a 422 error. Other problems are saved as flags:

| Rule                       | Checks for                                                          | Severity | Plot status |
| -------------------------- | ------------------------------------------------------------------- | -------- | ----------- |
| `mocked_location`          | The phone reported a mocked location. No other check is run         | High     | `rejected`  |
| `plot_overlap`             | Overlap with another farmer's polygon above the limit               | High     | `flagged`   |
| `area_too_large`           | Area above the maximum                                              | High     | `flagged`   |
| `area_too_small`           | Area below the minimum, or too small to show in four decimal places | Medium   | `flagged`   |
| `gps_accuracy`             | GPS accuracy worse than the limit                                   | Medium   | `flagged`   |
| `impossible_walking_speed` | A walked boundary needed a speed above the limit between two points | High     | `flagged`   |

Rejected plots can't be used for deliveries. Flagged plots still can, because Milestone 3 adds the rules for resolving flags.

**Overlap** is a percentage of the smaller plot, so a small plot inside a large one counts as 100%. Each new polygon is compared with other farmers' polygons in every cooperative, except rejected ones. The flag only lists matching plots from the same cooperative. For other cooperatives, it doesn't name the cooperative or plot, or give the size of the overlap. Points aren't compared.

**Duplicate farmers** are flagged when a phone number (medium) or national ID (high) matches another farmer in any cooperative. The message doesn't say which farmer or cooperative.

Plot overlap checks run one at a time across the whole platform, and so do duplicate checks. This makes sure that records saved at the same moment are compared, but it may need changing when there's a lot of traffic.

**Safety limits:** a polygon can have at most 500 positions, counting all its rings. Complex shapes can make overlap checks very slow, and saves share a lock. Any API query that takes more than 4 seconds, including time spent waiting for a lock, is stopped. The API then returns a 503 error and saves nothing. The field app stops a walk before it reaches the limit. Many complex plots in one area could still make new saves there time out, so review this before the pilot.

**Walked boundaries** include a `track` with the time and GPS accuracy of each point of the outer ring, except the closing point. Times must increase and can't be in the future. `gpsAccuracyM` must be the worst accuracy in the track. Before working out the speed between two points, the API subtracts both points' accuracy from the distance, so normal GPS drift doesn't look like movement. Fast walks are flagged, not rejected, because cheap phones' GPS can jump.

Not included yet: protected areas, which are optional in the spec. No map layer has been chosen.

## Lots, processing and dispatch

Product moves through the supply chain like this:

1. A cooperative manager creates an **open lot** for one crop and form, such as coffee cherry, and adds whole deliveries to it. A lot can also take a weight from another lot.
2. The manager **closes** the lot. Nothing more can be added.
3. The lot is **dispatched** to another organisation, such as a processor. All of what's left in it is sent.
4. The processor **receives** it, with the weight that arrived. The processor now holds the lot.
5. The processor records a **transformation**, such as pulping: some weight from one or more lots goes in, and new lots come out, such as parchment. The new lots belong to the processor. They start open, so they must be closed before they can be dispatched.
6. The same steps continue to the exporter.

A lot's **available weight** is its weight after it was last received (or the weight that went into it), minus what has been taken from it since. Lots are locked in ID order while their weight is checked, so two requests can't use the same weight.

### Rules and flags

| Rule                      | When it applies                                                                                                          | What happens                                                                                                                                  |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Mass balance (processing) | A transformation's outputs weigh more than its inputs × the maximum ratio for the crop and process, plus the tolerance   | A high flag on every output lot                                                                                                               |
| Mass balance (lots)       | More is taken from a lot than it has, plus the tolerance                                                                 | A high flag on the lot that received the extra weight                                                                                         |
| Received weight           | More arrives than was dispatched, plus the received tolerance                                                            | Refused with a 422 error                                                                                                                      |
| Yield ceiling             | A delivery takes the farmer's season total above their mapped plot area × the maximum yield for the cooperative's county | A high flag on the delivery. Point-only plots have no area, so aren't counted                                                                 |
| Closure window            | Macadamia delivered on a date (in Kenya) inside a closure window an admin entered                                        | A high flag on the delivery, naming the notice                                                                                                |
| Farmer dispute            | A farmer reports a delivery as wrong by USSD                                                                             | A medium flag on the delivery, once per delivery                                                                                              |
| Maturity (rule 7)         | A macadamia delivery or lot fails a `maturity_float` test                                                                | A high flag on it. Until it's explained or resolved, nothing with it in its history can be cracked into kernel or added to a kernel lot (409) |
| Anomaly                   | The anomaly model scores a delivery at or above `anomaly.flag_threshold` ([anomaly-model.md](anomaly-model.md))          | A medium flag on the delivery, with the model's reasons. Never blocks                                                                         |

A lot with an open **high** flag can't be closed or dispatched. A manager, processor or exporter with access to the lot unblocks it by **explaining** the flag (it was correct) or **resolving** it (it was fixed). Either way, they must write why. The flag keeps the text, and the event only has its HMAC, because free text can contain personal details. Flags never block deliveries: the farmer has already handed over the crop.

**Quality tests** are recorded on a delivery by its cooperative, or on a lot by the organisation holding it. If `quality.pass_marks` has a pass mark for the crop and test, it decides whether the test passed, and the test must use its unit. Tests without one, such as `other`, are decided by the tester. A correction is a new test.

## Settings

The rules' limits come from the `config` table. There are no fallback values in the code: if a setting is missing or invalid, anything that needs it is refused. Every value below is a **placeholder** marked `TODO(confirm-with-partner)` and `confirmed_by_partner = false`:

| Key                           | Placeholder                                                                                                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `plot.min_area_ha`            | 0.01                                                                                                                                                                              |
| `plot.max_area_ha`            | 20                                                                                                                                                                                |
| `plot.max_overlap_pct`        | 10                                                                                                                                                                                |
| `gps.max_accuracy_m`          | 20                                                                                                                                                                                |
| `gps.max_walking_speed_mps`   | 3                                                                                                                                                                                 |
| `mass_balance.max_ratio`      | Coffee: pulping 0.6, drying 0.6, milling 0.85, sorting 1. Macadamia: drying 0.9, cracking 0.4, sorting 1                                                                          |
| `mass_balance.tolerance`      | 0.02 (2%)                                                                                                                                                                         |
| `dispatch.received_tolerance` | 0.005 (0.5%)                                                                                                                                                                      |
| `yield.max_kg_per_ha`         | Coffee 8000, macadamia 5000, as `default`. Counties can have their own values                                                                                                     |
| `season.start`                | Coffee 1 October, macadamia 1 February (`MM-DD`)                                                                                                                                  |
| `macadamia.closure_windows`   | None. Each window has `from` and `to` dates and a `noticeReference`                                                                                                               |
| `anomaly.flag_threshold`      | 0.55. Scores at or above it raise a medium flag. Chosen from the synthetic data ([anomaly-model.md](anomaly-model.md))                                                            |
| `quality.pass_marks`          | Coffee: moisture at most 12 %, cup score at least 80 points. Macadamia: moisture at most 10 %, `maturity_float` (kernels that float) at least 75 %, kernel recovery at least 28 % |

Admins change a setting with `PUT /config/:key`. The value is checked with the same schema the rules use, and each change is saved as a `config.changed` event and audit entry. Set `confirmedByPartner` to `true` only when the partner has confirmed the value.

The consent text `draft-0-en` is also a placeholder. It can't be edited or deleted, and **must not be used with real farmers**. Approved English and Swahili text must be added as new versions with a migration. There's no endpoint for consent text.

## Changing the database

1. Edit `schema.prisma`, then add a new migration. Don't edit a migration once it has been released.
2. To see the SQL for a schema change, set `DATABASE_URL` to an up-to-date local database, then run this from `apps/api`:

   ```sh
   pnpm exec prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --script
   ```

3. Review the SQL, put it in a new folder in `prisma/migrations`, and add any extra rules by hand.
4. Run the tests. They apply every migration to an empty PostGIS database and check that the result matches `schema.prisma`.

If `DATABASE_URL` isn't set, `prisma migrate diff` in version 7.10.1 prints nothing and still reports success. Don't rely on its exit code alone. The test also looks for "No difference detected".
