# Decisions

Choices made where the spec was unclear, or where current tools and the spec didn't match. Newest milestone first.

## Milestone 8 (21 December 2026)

### Security review

1. **ASVS level 1, as a self-review.** [security.md](security.md) checks each relevant requirement against the code, with the evidence. It isn't a penetration test. Someone independent should test the deployed pilot.
2. **The web app now sends security headers.** Before this, the pages had none. A new nonce on every request lets only the page's own scripts run, with no `unsafe-inline`, following the Next.js 16 guide for `proxy.ts`. `connect-src` allows only the site and the configured mirror node. HSTS and `upgrade-insecure-requests` are only sent over https, so local http keeps working.
3. **Every page now renders per request,** because a page built in advance can't carry the nonce. The site is small, and most pages already rendered per request.
4. **No multi-factor sign-in yet.** ASVS level 1 doesn't require it. It's recommended for admins before the pilot.

### Dependencies

5. **Audits run in CI.** `pnpm audit --audit-level high` and `pip-audit` 2.10.1, as the spec asks. Moderate npm findings don't fail CI, but [security.md](security.md#dependency-audit-21-december-2026) lists each one and why it stays.
6. **protobufjs is overridden to 8.8.1**, the same major version, because the Hedera SDK 2.91.0 pins 8.6.6, which has three advisories. The Hedera tests still pass.
7. **minimatch and css-what stay.** They're in the field app's build tools and SVG library, and their fixes are in major versions that Expo and react-native-svg don't accept. Neither reads input from outside the app.

### Monitoring and rate limits

8. **Error reports come from the logs.** Everything that needs attention was already logged at error level: failed requests and workers, and unconfirmed anchor batches. A pino `logMethod` hook posts those entries to `ERROR_REPORT_URL`, with only an allow-list of codes and IDs, so no error tracker's SDK is added and nothing personal is sent. Reports follow `LOG_LEVEL`, and are capped at 30 a minute.
9. **Heavy requests get 10 a minute per address:** statement imports, evidence packs, GeoJSON files, risk checks and the metrics CSV. Everything else keeps 300, and sign-in 10.
10. **Limits stay in memory.** One API process is enough for the pilot. More would need Redis.

### Backups

11. **`pg_dump`'s custom format, through the `db` container,** so the backup tools match the database's version, and nothing needs installing on the host. A SHA-256 file is written next to each backup, and `pg_restore --list` reads each new backup back.
12. **Restores always go into a new database,** in one transaction. Switching to it is a deliberate step in the runbook, so a restore can't damage the live database.
13. **The restore test compares more than row counts:** event hashes, plot shapes, PostGIS, the triggers, and that the append-only rule still refuses a change. CI runs it after the demo fills the database.
14. **Keys are never in a backup.** Without `APP_ENCRYPTION_KEY` and `APP_HMAC_SECRET` a backup can't be read, so the runbook says to keep `.env` safe, apart from the backups.

### Demo

15. **The demo uses the real API over HTTP,** as staff would, from inside the API container. It checks the result against the public mirror node with the same code the verify page uses. Seed data and demo are one script: `--no-hedera` only seeds, for CI.
16. **Demo users get random passwords that are never shown.** The presenter uses the admin account on the dashboard, which sees everything.
17. **Demo farmers have no phone numbers,** so the demo never sends an SMS to a real phone.
18. **`infra/init-env.mjs` now generates `AGENT_SIGNING_KEY`,** since any 32 random bytes are an Ed25519 key. A new stack signs mock risk checks without extra setup.

### Docs

19. **The clerk's guide uses the app's own button names,** in English and Swahili, so it matches the screens. The Swahili needs a native speaker's check, like the app's (`TODO(confirm-with-partner)`).

## Milestone 7 (9 December 2026)

### Payments

1. **The platform never moves money.** It records payments made in M-Pesa. Daraja is only used through Transaction Status, which reads.
2. **Matched deliveries are a table, `payment_delivery`,** not the spec's `matched_delivery_ids` array. A unique index means a delivery can only be paid once, and the database checks every reference.
3. **How payments match deliveries:**
   - the deliveries the manager chose; or
   - delivery receipt codes in the statement's account reference or details; or
   - every unpaid delivery up to the payment's time.

   There are no prices in the platform, so amounts aren't compared with weights. `TODO(confirm-with-partner)`: how the cooperative pays (once per period, advances, part payments).

4. **Payments can't be changed or deleted.** A trigger only lets the M-Pesa check change. A mistake is explained on a flag, as for other records.
5. **Amounts are whole cents in an `integer`**, as the spec asks. That allows up to about 21 million shillings per payment.
6. **The receipt code is HMAC'd in events.** It identifies a person's M-Pesa transaction. The `payment` table keeps it, for the cooperative and for Daraja.
7. **Payments to farmers who withdrew consent are still recorded.** The cooperative owes them for earlier deliveries. They get no SMS.
8. **Managers record payments, admins read them.** Admins don't record data (Milestone 1).

### The M-Pesa statement

9. **The format is from third-party tools.** Safaricom doesn't publish the business portal's CSV format. The column names come from several reconciliation tools, which agree. Headers are matched loosely, and lines before the header row are skipped. `TODO(confirm-with-partner)`: test with an anonymised export.
10. **Farmers are found by phone number**, through its HMAC, as for USSD. When several farmers share a phone, the member number in A/C No. picks one, or the row is skipped. Hidden numbers are skipped.
11. **Names in the statement are never stored or returned.** The import reads the whole file in memory, and its answer only has line numbers, reasons, amounts and farmer IDs.
12. **Each row is saved on its own,** so one bad row doesn't stop the rest. The dashboard shows a check of the file before anything is saved.
13. **A CSV parser of our own** (about 40 lines, with tests), instead of a new package. Statements are small and simple.

### Daraja

14. **Requests follow Safaricom's pages for Authorization and Transaction Status**, read on 9 December 2026. The unit tests check every field.
15. **`MPESA_SECURITY_CREDENTIAL` is the encrypted credential itself**, as Daraja's portal makes it. The API doesn't hold the initiator's password or M-Pesa's certificate.
16. **All the M-Pesa settings, or none.** Some but not all is refused at start-up, as for the Hedera account.
17. **Callbacks have a secret in their address**, as for Africa's Talking, because Daraja doesn't sign them. A result must also match a conversation ID the API is waiting for.
18. **Verified means confirmed exactly:** completed, with the same receipt and amount. Anything else fails, with a high flag.
19. **Up to 3 tries, an hour apart.** After that, a payment stays `pending` or `unverified`, and a person can check it on the M-Pesa portal.
20. **Names in Daraja's answer are dropped** before it's stored.
21. **Not tested against Daraja's sandbox.** That needs a Daraja account and a public https address for callbacks.

### Dashboard

22. **The web server keeps the session.** The API's tokens are in httpOnly, SameSite=Strict cookies, and the server adds them to requests it passes on. Requests that change something also need the `x-asili-request` header, which other sites can't send. This uses the API's existing sign-in, so the API didn't change.
23. **Pages are client components that call this site's `/api`**, like the verify pages. The browser tests can then stand in for the API.
24. **The plot map has no background map,** so plot locations aren't sent to a tile service. `TODO(confirm-with-partner)`: whether the pilot needs one.
25. **Forms take IDs** for lots, organisations and farmers. The dashboard is for staff and the pilot, not a finished design.
26. **Auditors can read lots shared with their organisation** (`LOT_VIEWERS`), as the spec's roles say. They still can't see flags or settings.
27. **Lists can be newest first** with `order=desc`. `GET /deliveries` and `GET /plots/map` are new, for the dashboard.

### Metrics

28. **Every metric is a direct count,** for one organisation or the whole platform. The tests compare each one with a separate Prisma count for a new cooperative, because test files share one database.
29. **"Kg traced" is kilograms delivered,** per crop. "Plots mapped" leaves out rejected plots.
30. **Verify page views are counted by the API,** per day and page, with nothing about the visitor. They count requests, so "Check again" counts again. They belong to no organisation, so they're always for the whole platform.
31. **Metrics need a sign-in.** They're for the grant application, so they're shared as the CSV, not on a public page.

## Milestone 6 (8 December 2026)

### Packages and tools

1. **`cryptography` 51.0.1 and `rfc8785` 0.1.4** sign verdicts in the ML service. `rfc8785` is Trail of Bits' small, pure-Python RFC 8785 library, and its last release was in September 2024. Python and TypeScript tests share one signed test vector, so a difference between the two canonical forms would fail both.
2. **`openforis-whisp` 3.0.0a25 is a pre-release**, the newest version on PyPI. It's pinned in `uv.lock` as the optional `whisp` extra, which adds about 70 packages to the lock file. Only `WHISP_INSTALL=1` builds install it, and that image is about 1.2 GB. Whisp's raster library needs the `libexpat1` system package, which the slim Python image leaves out, so those builds install it.
3. **`fflate` 0.8.3, not 0.8.4.** 0.8.4 came out on 7 December, so it's inside pnpm's one-day release-age rule. 0.8.3 builds the ZIP files.
4. **`pdf-lib` 1.17.1** draws the one-page PDF. Its last release was in 2021, but it's widely used, MIT-licensed, has no install scripts, and needs no native code. It brings `pako` 1.0.11, `tslib` 1.14.1 and two `@pdf-lib` packages.
5. **Ed25519 signatures are checked with WebCrypto**, which browsers and Node.js 24 both have, so `packages/shared` needs no new library.

### The compliance agent

6. **The API sends the geometries to the agent.** The spec says the agent "reads their geometries from the API". The ML service has no database and no account, and giving it one would let it read every plot's location. Sending only the plots being checked keeps the ML service without access, and calls only go one way.
7. **The agent checks the exact shape that's exported.** It gets each plot's geometry as the EUDR GeoJSON file writes it, so a verdict covers the same shape the importer receives, and the tests check that.
8. **The geometry hash is salted.** Verdicts are in public events. A point rounded to 6 decimal places, in a known county, is few enough guesses to hash them all. So `input_geometry_hash` is the SHA-256 of `{"geometry", "salt"}`, with 16 random bytes of salt. The salt is only in the database and the evidence pack, where the importer can check it.
9. **The API checks each verdict before saving it**: the plot, the geometry hash, the verdict hash and the signature. It saves the public key used with each check. It trusts the key the agent reports, because the agent and the API are deployed together. Milestone 8's security review should decide whether to fix the key in the API's settings.
10. **Whisp's column is `risk_pcrop`**, in lower case, not `Risk_PCrop` as the spec has it. This is confirmed in the installed package's `risk.py`. Its values are `low`, `more_info_needed` and `high`, which match the spec's risk levels.
11. **Macadamia also uses the perennial-crop risk**, because it's a tree crop. `TODO(confirm-with-partner)`.
12. **Whisp runs with its defaults:** its standard thresholds and processing mode, and no national datasets, because 3.0.0a25 has none for Kenya. Its "local" mode, which sends Earth Engine less, isn't used. `TODO(confirm-with-partner)`: confirm the settings with the Whisp team before real use.
13. **"Not run" is never saved.** A missing or invalid key, an unknown mode, Whisp not being installed, a missing Earth Engine project, a failed sign-in, a Whisp error or a missing result each give the plot a "not run" status with a reason. Nothing is saved, so a check in the database is always a real result.
14. **Mock mode is labelled everywhere.** Its tool is `whisp-mock`, its result says it's made up, and the verify page says "Test result".
15. **High risk raises a high flag, and "more information needed" a medium one.** The spec doesn't ask for flags, but they put risky plots in front of staff and into the evidence pack with their explanations. Nothing is blocked. `TODO(confirm-with-partner)`: decide whether a high-risk plot should keep its crop out of export lots.
16. **Checks run while the request waits**, up to 200 plots per request and 50 per call to the agent, with a five-minute limit. A lot's plots are only checked again when asked. A queue can come later if lots are much larger.
17. **Who checks:** a cooperative's manager for its plots, and auditors for lots shared with them. Admins can't, because they don't record data (Milestone 1).
18. **`source` is always `whisp`.** The spec's `manual` source is in the database for later.

### The EUDR GeoJSON file

19. **Coordinates are written with exactly 6 decimal places**, such as `36.500000`. The spec asks for at least 6, and the EUDR system cuts them to 6, so sending more would be wasted and could make a valid shape invalid. Positions that rounding makes the same are removed.
20. **Holes are dropped.** The EUDR system refuses them. The outer boundary covers more land than the plot, which is the cautious direction, and `plots.csv` says so. Splitting into two half-doughnuts, as the EC suggests, could come later.
21. **A polygon that rounding spoils becomes a point**, with its area, if it's 4 ha or less. A larger one can't be exported, and the API says it needs mapping again.
22. **Polygons are kept for small plots.** The EC asks for data that is as detailed as possible, and only suggests points for small plots to save space. If a file would be over 25 MB, the API refuses it rather than changing shapes. 25 MB is read as 25,000,000 bytes, the stricter reading.
23. **Properties:**
    - `ProducerCountry` is `KE`.
    - `ProductionPlace` is the plot ID.
    - `Area` is only set for points that stand in for a polygon. A point plot's area isn't known, so the EUDR system assumes 4 ha.
    - `ProducerName` is left out, because it's a person's name and is optional.
24. **The GeoJSON file is refused if it would leave a plot out.** The evidence pack is still made, and says what's missing.

### Access and the evidence pack

25. **Who can see the plots' locations through a lot:** admins, auditors of an organisation the lot is shared with, and a cooperative's manager when every plot is their cooperative's. Processors and exporters can't, as SPEC section 6 says. An importer gets access by having an auditor account, and the exporter dispatching the lot to it. `TODO(confirm-with-partner)`: exporters often prepare this information, so decide whether they should have access.
26. **The genealogy is in two forms:** a plain `genealogy.json` and the EPCIS document. Deliveries in them name plots, never farmers.
27. **Flags on lots, deliveries and plots are included.** Flags on farmers, such as duplicate phone numbers, are about people, so they're left out.
28. **The PDF is A4 in Helvetica**, so it only uses plain ASCII text.
29. **Links use `PUBLIC_WEB_URL`.** Docker Compose sets it to the local web app. Without it, links are paths.

### Tests

30. **The acceptance checks:**
    - **GeoJSON validates:** the integration tests run `validateEudrGeoJson` on every export and ask PostGIS whether each geometry is valid. They also check 6 decimal places and polygons for plots over 4 ha.
    - **The signature verifies with the public key:** tested in Python, in TypeScript, in the API, in the evidence pack and in the browser.
    - **Mock mode runs in CI:** the Python tests run the agent in mock mode.
31. **The API tests use a fake agent that signs real verdicts**, so every check the API makes runs for real. Changed signatures, shapes, plots, results and hashes are all refused.
32. **Whisp itself is tested with a stand-in module**, because a real run needs a Google Cloud project. A build with Whisp installed was run without credentials, and the agent reported "Could not sign in to Google Earth Engine", as it should.

## Milestone 5 (5 December 2026)

### Packages and tools

1. **scikit-learn 1.9.1 and numpy 2.5.5.** scikit-learn 1.9 also brings scipy 1.18.1, joblib, threadpoolctl and `narwhals`, all pinned in `uv.lock`.
2. **No pandas yet.** The spec lists it for the ML service, but numpy and Python's `csv` module are enough here. Whisp brings it in Milestone 6, but only in images built with Whisp.

### Anomaly model

3. **Six features, none of them identities.** The spec's inputs are farmer history, plot area, weight, time of day, clerk and collection point. An Isolation Forest can't use IDs, so the clerk and collection point are used as context: how many deliveries the clerk had already recorded that day, and the weight compared with the point's usual delivery. Plot area becomes this delivery's weight per hectare. See [anomaly-model.md](anomaly-model.md).
4. **Features are as of the delivery's own time.** Only earlier deliveries count, so a score never changes because of later ones, and a delivery synced late from the field app is judged on what was known when it happened.
5. **The model is trained on data with outliers in it.** Trained on ordinary deliveries alone, it found only about a third of the test outliers, at precision 0.5. An Isolation Forest can only tell that something is beyond the range it saw, not how far beyond. Mixing in 3% outliers, without labels, as real data will have, gave precision 0.73 and recall 0.85.
6. **Too much per hectare is left to the yield rule.** The model found only about one in five such outliers, because only one feature is far out. Rule 3 checks it exactly, so it isn't one of the test outliers.
7. **The threshold starts at 0.55.** On the test season, it flags 1% of ordinary deliveries and finds 85% of the outliers, with precision 0.73. A flag only asks someone to check. `TODO(confirm-with-partner)`: choose it with pilot data and with how many flags staff can check.
8. **Reasons come from a separate rule.** An Isolation Forest doesn't explain its scores, so reasons name the features outside the range seen in training. The docs say so, rather than presenting them as the model's own reasoning.
9. **A model's version is a hash** of its training data, settings and scikit-learn version, so the same data gives the same version everywhere. The tests and the Docker image both give `iforest-synthetic-1-168dd1f3f3bc`.
10. **The default model is built into the Docker image**, from the synthetic data, so no model file is kept in Git. A retrained model is mounted with `MODEL_DIR`. Model files can run code when they're loaded, so only load ones this project built.
11. **A worker scores deliveries after they're saved**, never inside the clerk's request, and a score never blocks anything, as the spec asks. If the ML service is down, deliveries are scored later.
12. **Each score is an event**, `delivery.scored`, so the model version used for each delivery is anchored on Hedera. The event names the reasons' features, and the full reasons stay in `anomaly_score`.
13. **Each score keeps the features it was given**, so pilot data can retrain the model. They're numbers about the delivery, with no personal data.
14. **One score per delivery.** A retrained model scores new deliveries. Old scores stay as they were, with the version that made them.
15. **The ML service has no sign-in.** It must only be reachable from the API. Docker Compose publishes it on `localhost` for testing. Milestone 8's security review should check this for the pilot.

### Quality tests and maturity

16. **Pass marks are settings**, per crop and test, each with a unit and a minimum, a maximum or both. If there's a pass mark, it decides whether a test passed, and the test must use its unit. Otherwise, such as for `other`, the tester decides. Every pass mark is a placeholder. `TODO(confirm-with-partner)`.
17. **`maturity_float` is the share of a kernel sample that floats in water**, with a minimum to pass. `TODO(confirm-with-partner)`: confirm the method, what's measured and the pass mark.
18. **"Kernel export lot" means any kernel lot.** Cracking into kernel, and adding to a kernel lot, both check the inputs' whole history, back to the deliveries.
19. **The manager's override is explaining or resolving the maturity flag**, which needs a written reason. It uses Milestone 3's flag review, so processors and exporters can do it for their own lots too (Milestone 3, decision 7).
20. **Only failed maturity tests raise flags.** Other failed tests are recorded, but the spec only asks for maturity. `TODO(confirm-with-partner)`: decide whether wet coffee or low kernel recovery should be flagged too.
21. **Tests can't be changed.** A correction is a new test.
22. **The field app doesn't record quality tests yet.** The spec's field app screens include it, but Milestone 5 only adds the API. It's a follow-up.
23. **Closure windows were done in Milestone 3** (decision 13 there). Milestone 5's acceptance check for them is the existing test in `rules.test.ts`.

### Tests

24. **The Python tests check the documented numbers** on a test season the model never saw. Five more seasons are in the docs.
25. **The API tests use a fake scorer**, and limit scoring to their own deliveries, because test files share one database.

## Milestone 4 (4 December 2026)

### Packages and tools

1. **`@hiero-ledger/sdk` 2.91.0.** The spec says the SDK is moving from `@hashgraph/sdk` to `@hiero-ledger/sdk`. The new name is current: `@hashgraph/sdk` hasn't had a release since 2.81.0 in March 2026. The classes are the same.
2. **Three fixes for the SDK's dependencies**, in `pnpm-workspace.yaml`:
   - `protobufjs` 7.6.6, which comes with `@grpc/grpc-js`, has an install script. It stays blocked: it only prints a warning about version numbers.
   - The SDK's `ethers` 6.16.0 pins `ws` 8.17.1, which has two high advisories ([GHSA-96hv-2xvq-fx4p](https://github.com/advisories/GHSA-96hv-2xvq-fx4p), [GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr)) and a moderate one ([GHSA-58qx-3vcg-4xpx](https://github.com/advisories/GHSA-58qx-3vcg-4xpx)). It's moved to 8.23.1, the same major version.
   - The SDK's crypto package lists `expo-crypto` as an optional peer, for React Native. pnpm linked the field app's copy, which would have put Expo and React Native into the API. The link is removed.
3. **`crypto-js` 4.2.0 is deprecated.** The SDK depends on it, and it's no longer maintained. It has no known advisories. Replace it when the SDK drops it.

### Anchoring

4. **Topics have their own table.** The spec puts the topic ID on the organisation. `anchor_topic` has one topic per organisation and network instead, so switching to mainnet adds topics without losing the testnet ones, and it has room for platform events.
5. **Platform events get a platform topic.** Events with no organisation, such as adding an admin or changing a setting, are anchored too.
6. **Topics are made by the worker**, the first time an organisation has events to anchor, not in the request that adds the organisation. A Hedera call takes seconds and can fail, and it would make that request slow or fail. Making a topic is an event.
7. **One key.** The operator's key pays for everything and is every topic's submit key. Topics have no admin key, so nobody, including us, can delete one or change who may post. If the key leaked, new topics would be needed. `TODO(confirm-with-partner)`: decide before mainnet whether a separate submit key, kept apart from the paying account's key, is worth it.
8. **Events wait 30 seconds** before they're batched, because a transaction that's still running can commit an event with an earlier time. A batch holds up to 2,000 events.
9. **A batch is tried until it's posted.** Its events can't move to another batch, because the database only lets an event's batch be set once. The delay starts at 30 seconds and doubles, up to 30 minutes.
10. **The alert is a log entry and an endpoint.** There's no dashboard until Milestone 7, so a batch still not confirmed after 30 minutes gets one `error` log entry with `alert: "anchor_batch_unconfirmed"`, and `GET /anchoring/status` lists it. Milestone 7's banner will use that endpoint.
11. **A batch can be posted twice**, if the API stops after Hedera accepts it but before the receipt is saved. Both messages have the same root, so verification still works. Only the stored sequence number is used.
12. **Confirming checks the message itself.** The mirror node's message must be exactly what we posted, at the receipt's sequence number, paid for by our account. Otherwise the batch is posted again and an error is logged.
13. **Errors are stored as codes**, such as `ReceiptStatusError:INSUFFICIENT_PAYER_BALANCE`, never as messages, in case one ever contains a secret.

### Public verification

14. **The verifier checks who paid for the message.** A dishonest API could point to its own topic, with its own root. Only our operator account pays for our messages, and the web server reads that account from its own settings, not from the API. Changing the operator account later would mean accepting the old one too, which isn't built.
15. **The browser reads our API through the web server**, which only passes on `GET` requests for the public paths. It reads Hedera's mirror node directly, which allows any website (`Access-Control-Allow-Origin: *`).
16. **The web server reads its settings when a page is requested**, not when it's built, so one Docker image works with any network or account.
17. **A lot's public history** has its deliveries, the lots it came from (made, filled and closed), processing, dispatches and receipts. Flags aren't included: they're for staff to review, and publishing them wasn't asked for.
18. **The origin page's steps** are processing, dispatch and receipt. Making a lot is bookkeeping, so it isn't a step. The page shows no weights.
19. **Lots are found by their printed code or their ID.** Codes have 40 random bits, so guessing them isn't practical within the rate limits, and the pages show no personal data.
20. **Public payloads include two free-text fields**, a delivery's `grade` and `collectionPoint`, and each delivery's time, weight and farmer and plot IDs. Milestone 1 said to check this before making events public. Personal fields are HMACs, but a clerk could type a name in those two fields, and someone local might link a delivery's time and weight to a person. `TODO(confirm-with-partner)`: confirm this is acceptable, or choose collection points from a fixed list.
21. **Completeness can't be proved.** Each record in a lot's history is checked, but the list comes from our API, which could leave records out.
22. **No QR images yet.** The page a QR code would open exists at `/o/<lot code>`. Printing labels is for a later milestone.
23. **The public pages are in English.** Swahili can be added with the field app's translations.

### Tests

24. **Nothing in the tests uses a real network.** A fake Hedera and mirror node stand in. The anchoring job can be limited to some organisations, because test files share one database.
25. **The browser tests play our API and the mirror node**, so they can show ✓, then ✗ for a payload with one byte changed, and ✗ for a message someone else paid for.
26. **A Milestone 1 test moved.** It set random batch IDs on events, which the new foreign key refuses. It now anchors the event in a real batch.
27. **The testnet check passed.** On 4 December 2026, a test stack with made-up data anchored on Hedera testnet with the owner's account:
    - **Anchoring:** three topics were made (a cooperative's, a mill's and the platform's), and six batches were posted and confirmed through the mirror node, each on its first attempt.
    - **✓:** the verify page showed ✓ for a delivery, after the browser read message 1 of topic `0.0.11734245` from `testnet.mirrornode.hedera.com` itself. A lot's history of 10 records across two topics, and its QR origin page, showed ✓ too.
    - **✗:** when the API's answer in the browser had one byte of the delivery changed (weight `60.000` to `90.000`), the page showed ✗: the contents and batch checks failed, and the Hedera and publisher checks still passed.
    - **Retries and the alert** were tested with a fake Hedera (`anchoring.test.ts`), because making a real network fail on purpose for 30 minutes wasn't worth it.

## Milestone 3 (3 December 2026)

### Packages and tools

1. **New packages:** `@fastify/formbody` 9.0.2 reads Africa's Talking's form-encoded callbacks. `ajv` 8.20.0 and `ajv-formats` 3.0.1 are only used by tests, to check EPCIS documents. None of them asked to run an install script.
2. **No Africa's Talking SDK.** Sending an SMS is one documented form POST, so the API calls it with `fetch`. That avoids a dependency, and the tests check the request matches the documentation.
3. **GS1's schema isn't copied into the repository.** GS1 hasn't given permission. The test downloads it, checks its SHA-256 hash, and keeps it in a folder Git ignores.

### Lots and rules

4. **Lots have an owner and a holder.** The organisation that made a lot stays its owner. Dispatching and receiving moves the holder. Organisations that made, held or received a lot can see it, but only the holder can change it.
5. **A dispatch sends the whole lot.** Sending part of a lot means first moving that weight into a new lot. Only one dispatch of a lot can be waiting to be received.
6. **Mass balance is checked in two places.** A transformation's outputs are checked against the ratio for its crop and process, as SPEC section 7.4 rule 1 describes. Lots are also checked when weight is taken from them. A breach flags the lots made from it, because the problem is in what they contain.
7. **Processors and exporters can explain flags too.** The spec says "a manager writes an explanation", but processors and exporters don't have a manager role. Anyone who can change the lot can explain or resolve its flags. "Explained" means the record was right. "Resolved" means it was fixed. Both unblock the lot.
8. **Explanations aren't in events.** They're free text, which can contain personal details. The flag keeps the text, and the event has its HMAC.
9. **Too much received weight is refused, not flagged.** Rule 2 says it "cannot exceed", so it gets a 422 error. Receiving less is allowed: the lot then has less available.
10. **Flags never block deliveries.** The farmer has already handed over the crop, and refusing to record it would hide it. Yield and closure-window flags are for staff to check.
11. **The yield limit only counts polygon plots.** A point has no area. If a farmer only has points, their yield can't be checked. `TODO(confirm-with-partner)`: decide whether farmers need at least one walked plot.
12. **Yield limits are per crop and county, with a default.** The spec says "region". Cooperatives already have a county, so counties are the regions for now. The season starts on a set date for each crop, as a placeholder.
13. **Closure windows use the date in Kenya.** A delivery at 23:30 Kenyan time on the last day of a window is inside it, even though it's the next day in UTC. Admins enter each window with the notice it came from.
14. **Maturity tests wait for Milestone 5**, which adds quality tests (rule 7).
15. **Settings can be changed through the API.** `PUT /config/:key` is for admins only, checks the value with the rule's own schema, and records an event. Events can't hold decimals, so the value is stored as canonical JSON text. Settings have text keys, so their events use a UUIDv5 made from the key.

### SMS and USSD

16. **Receipt codes are 8 digits.** Farmers type them on a USSD keypad to report a wrong delivery, and keypads can't type letters. Existing deliveries got codes made from their IDs in the migration.
17. **Receipts are queued in the database.** The SMS is saved in the same transaction as the delivery, so it can't be lost or sent for a delivery that wasn't saved. A worker sends it later. This keeps Africa's Talking out of the clerk's request.
18. **A message is tried at most 4 times.** The waits are 1, 2 and 4 minutes. A message Africa's Talking accepted but couldn't deliver is tried again, within the same 4 attempts.
19. **Receipts fit one SMS.** They're limited to the GSM-7 alphabet, so one message holds 160 characters. Other characters are replaced, for example curly quotes and Kikuyu letters with tildes. A long cooperative name is shortened, and the grade is limited to 12 characters. `TODO(confirm-with-partner)`: Africa's Talking may add opt-out text to some messages, which could make them longer.
20. **Swahili is the default language.** Farmers who don't choose get Swahili receipts and menus. The Swahili text is a draft, marked `TODO(confirm-with-partner)` until a native speaker checks it.
21. **The USSD menu asks for the member number in both languages first.** Until we know who the farmer is, we don't know their language.
22. **Member numbers are matched by their digits.** USSD keypads can't type letters or slashes, so `KCS/0042` is entered as `0042`. If two farmers on one phone match, neither is shown.
23. **Callback addresses contain a secret.** Africa's Talking's documentation doesn't describe any signature for its callbacks. Without the secret, the endpoints don't exist. Logs replace it with `[secret]`.
24. **USSD replies are plain ASCII.** Africa's Talking advises against special characters in USSD menus.
25. **Errors still give an answer.** If the menu fails, the reply is a polite `END` message. An error status would end the session without telling the farmer anything.

### EPCIS

26. **Identifiers are `urn:uuid:` values.** Partners don't have GS1 company prefixes yet, so there are no GTINs or GLNs. EPCIS allows any URI.
27. **Each EPCIS event is one of our events.** Its `eventID` is the event's `urn:uuid`, so it can be matched to the event's hash and, from Milestone 4, its anchor. Events that don't move product, such as creating or closing a lot, are left out.

### Tests

28. **The USSD tests imitate the simulator.** They send the same form fields as Africa's Talking, including the growing `text` value. The spec's acceptance check says the USSD flow "works in the Africa's Talking simulator". That needs an account and a public address, so the README explains how to do it by hand.
29. **The simulator check passed for USSD, but SMS couldn't be shown.** On 4 December 2026, the owner dialled a sandbox channel in Africa's Talking's simulator, through a temporary tunnel to a test stack with made-up farmers.
    - **USSD:** the prompt in both languages, the member number, and options 1, 2 and 4 all worked in Swahili. Option 4 raised a medium `farmer_dispute` flag. The logs showed `[secret]` instead of the callback secret.
    - **SMS:** Africa's Talking accepted four receipts, and its outbox lists them as `Sent`. None appeared in the simulator, and no delivery report came back. We tried with and without `enqueue`, and from a sandbox short code. Our API did its part, and the spec's check is about USSD, so it counts as passed.
    - Receipts still need checking on real phones with a live account before the pilot.

## Milestone 2 (2 December 2026)

### Packages and tools

1. **Expo SDK 58.** It was the latest SDK, with React Native 0.88.1 and React 19.3.0. The field app's packages are pinned to the versions Expo recommends, and `expo install --check` reports no mismatches. The web app keeps React 19.3.1. pnpm gives each app its own copy, and the field app has only one React.
2. **pnpm stays strict.** Expo has supported pnpm's isolated installs since SDK 54, so we don't use `nodeLinker: hoisted`. The release-age rule and blocked install scripts still apply. None of the Expo packages asked to run an install script.
3. **Agent instructions from packages are denied.** pnpm 12 asks before a package can give instructions to AI coding agents ("skills"). `expo-sqlite` asked to. That would put third-party instructions in front of any AI assistant working on this repo, so `pnpm-workspace.yaml` denies it.
4. **A development build is needed.** Expo Go doesn't include SQLCipher, and the SDK 58 Expo Go app may not have reached the stores yet. The app needs a development build made with Android Studio, which also needs the NDK and CMake to compile SQLCipher.
5. **`isWellFormed` is no longer used in input checks.** Hermes, the app's JavaScript engine, may not support it. The shared schemas use a small function instead, and tests compare it with Node's version.

### Offline records and sync

6. **The phone chooses record IDs.** This lets records made offline refer to each other without the server translating IDs. The IDs must be UUIDv7, and an ID that's already used is refused.
7. **Retries use idempotency keys, sent one request at a time.** Each outbox entry's ID is its `Idempotency-Key`. The server saves the key in the same transaction as the change, so a key can't exist without its change, or the other way round. Requests are sent in the order they were made, and only one sync runs at a time.
8. **Only record IDs are kept for replays.** Responses can contain decrypted personal data, so they aren't stored. A replay returns the record as it is now.
9. **Refused requests don't block the rest.** If the server refuses a request, for example after a withdrawal, the phone marks it as failed and sends the rest. Requests that depend on it fail on the server too. Network errors and "busy" replies stop the sync, so it tries again later.
10. **Consent is still checked when records reach the server.** A delivery recorded offline before a withdrawal is refused if it arrives after it. The acceptance test shows this case clearly on the phone. It's still the open question from M1: a partner needs to decide.
11. **A lost refresh response means entering the PIN again.** Reusing a refresh token ends the session (M1 decision 29). If a refresh response is lost, the clerk has to enter their PIN again. Unsent records are kept.
12. **Downloads happen at most once an hour.** The app downloads the whole farmer and plot lists then, unless the clerk taps "Sync now". Only downloading what changed would save data, but needs change tracking on the server.

### Location and anti-spoofing

13. **A mocked location is refused on the phone.** It's never saved or sent, and one mocked point abandons a whole walk. The server still rejects any plot marked as mocked. Both depend on Android reporting mock locations, which a modified app could hide.
14. **Walking speed allows for GPS accuracy.** The API subtracts both points' accuracy from the distance before working out the speed. This avoids flagging normal GPS drift. Fast walks are flagged, not rejected. The 3 m/s limit is a placeholder.
15. **Walks can have at most 499 points.** The phone only records a new point once it has moved further than the GPS accuracy, and stops before the server's 500-position limit.
16. **No map drawing yet.** Plots can be a point or a walked boundary. The spec also mentions drawing on a map, but that needs map tiles, which use mobile data, and possibly an API key. The walk is shown as a simple shape without a map.
17. **Quality tests aren't recorded yet.** The spec lists them on the delivery screen, but the `quality_test` table and its rules belong to Milestones 3 and 5.

### Privacy on the phone

18. **The phone's database is encrypted.** It uses SQLCipher, with a random key in the Android Keystore through expo-secure-store. The app checks `PRAGMA cipher_version` and refuses to run without it, because `PRAGMA key` is silently ignored on a build without SQLCipher.
19. **Request contents are deleted after sending.** Android backups are turned off. The phone keeps no exact plot locations once they're sent.
20. **"Read aloud" is only checked on the phone.** The clerk must tick that they read the consent text aloud. The server doesn't record this yet. If partners want it as evidence, add it to the consent record.
21. **The Swahili text is a draft.** It's marked `TODO(confirm-with-partner)` until a native speaker checks it.

### Tests

22. **The acceptance test runs the real sync code against the real API.** It doesn't use a phone. The storage code runs on Node's built-in SQLite with the same SQL. "Airplane mode" and lost responses come from a network layer the test controls. A test on a real phone or emulator is still needed.
23. **The Android bundle is built in CI.** `pnpm build` now runs `expo export --platform android`. This checks that Metro and Hermes can build the app, without needing an Android SDK.
24. **Two moderate advisories are accepted for now.** They're in `minimatch` ([GHSA-g3hv-75wg-m249](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [GHSA-c859-jr93-m5j4](https://github.com/advisories/GHSA-c859-jr93-m5j4)). It's only used by `@expo/fingerprint`, a build tool that matches patterns against the project's own files, so no outside input reaches it. The fixes are in `minimatch` 11, a new major version. Forcing it could break Expo builds, so we'll wait for Expo to update. `pnpm audit` reports no high or critical issues.

## Docker images (2 December 2026)

Docker Scout found critical and high vulnerabilities in the Docker images after Milestone 1. The stack is for local development and CI, not production, but the images should be clean before a pilot. Nothing in the application changed.

Critical and high findings from `docker scout cves --only-severity critical,high` on 2 December 2026. "Before" is commit `91daca6`. The `api` and `web` counts rose from 8 to 24 during the day, because new advisories for npm's bundled `tar` were published.

| Image     | Before: critical, high | Before: with a fix | After: critical, high | After: with a fix |
| --------- | ---------------------- | ------------------ | --------------------- | ----------------- |
| `db`      | 6, 56                  | 58                 | 0, 4                  | 0                 |
| `api`     | 0, 24                  | 19                 | 0, 0                  | 0                 |
| `web`     | 0, 24                  | 19                 | 0, 0                  | 0                 |
| `migrate` | 0, 27                  | 19                 | 0, 0                  | 0                 |
| `ml`      | 0, 0                   | 0                  | 0, 0 (unchanged)      | 0                 |

1. **PostGIS 3.7 instead of 3.6.** The [postgis/postgis README](https://github.com/postgis/docker-postgis) says the `*-3.6` tags are no longer updated. `16-3.6` was last built on 26 October, with PostgreSQL 16.15. The `16-3.7` images are rebuilt every Monday and have PostgreSQL 16.16. Both use Debian 13 and the same glibc release (2.41), so text indexes in existing databases aren't affected. All tests pass on 3.7, and the most complex overlap check took about as long as on 3.6. Existing databases need `update-postgis.sh` once. PostGIS 3.7 no longer includes `postgis_tiger_geocoder`, which the old image installed but Asili Trace never used. [README](../README.md#databases-created-before-postgis-37) has the steps, which were tested on a copy of a 3.6 database.
2. **Debian, not Alpine.** The Alpine PostGIS image had more findings (4 critical, 39 high) than the Debian one (4 critical, 34 high). It also uses a different C library, which can change how text sorts and corrupt text indexes in existing databases.
3. **The database runs as the `postgres` user, without gosu.** The PostgreSQL image starts as root and uses `gosu` to switch users. gosu 1.20 is still built with Go 1.24.6, which accounts for 4 critical and 30 high findings. Its maintainer [considers most of them not applicable](https://github.com/tianon/gosu/blob/master/SECURITY.md), because gosu doesn't use the affected parts of Go. Starting as `postgres` means gosu is never needed, so `infra/docker/db.Dockerfile` removes it. Data folders on Docker volumes still work, including existing ones. A folder from your own computer must belong to the `postgres` user (ID 999).
4. **Removed files are left out of the images.** A file deleted in a later layer is still in the image's earlier layers. Docker Scout still reported gosu after it was deleted that way. The database and Node.js images therefore copy their cleaned files into an empty image. That means repeating the base image's settings, such as `PATH`, the entrypoint and PostgreSQL's stop signal. The database image's build stops if its PostgreSQL or PostGIS version setting doesn't match the installed package, because `update-postgis.sh` reads it.
5. **CI builds the same database image.** GitHub's service containers can only use published images, so the TypeScript job now starts the database with `docker compose up db`, as developers do. The image is no longer listed in two places.
6. **Node.js images use Debian 13.** The default `node:24-slim` tag is still Debian 12, which had high findings in util-linux, zlib, glibc and pam. `node:24-trixie-slim` has the same Node.js version (24.23.0) and none of them.
7. **No npm, Corepack or Yarn in the containers.** npm's bundled `tar` accounted for 17 high findings. Nothing in the containers uses these tools. Builds still use Corepack and pnpm in the build stage.
8. **A smaller `migrate` image.** It was the whole build stage, at 2 GB, and was slow to export and scan. It now holds only the API package with its dependencies, the migrations and Prisma's settings: 823 MB. It includes development dependencies, because that's where the Prisma command-line tool is.
9. **`migrate` keeps OpenSSL.** Prisma [requires](https://www.prisma.io/docs/orm/reference/system-requirements) OpenSSL 1.x or 3.x. Its schema engine for OpenSSL 3 uses Debian's OpenSSL library, including for TLS connections to the database. Without OpenSSL, migrations still ran, but Prisma guessed version 1.1 and used an engine with its own copy of OpenSSL 3.4.1, from February 2025. Debian can't update that copy and scanners don't see it, so removing OpenSSL would hide the problem, not fix it. The Debian 13 image already includes OpenSSL 3.5.9, with no high findings, so `migrate` doesn't install anything extra.
10. **Alternatives not chosen.** Google's distroless Node.js image had no findings, but it has no shell for debugging, uses a different user ID, and [lacks a library Prisma needs](https://www.prisma.io/docs/orm/reference/system-requirements). The Alpine Node.js image had 1 critical and 26 high findings. Installing PostGIS on the official `postgres:16` image ourselves would repeat what the PostGIS image does, and that image also includes gosu. Running `apt-get upgrade` in the builds would make them depend on the day they ran.
11. **Findings that remain, all in the `db` image, none with a fix:**

    | Package                   | Findings                                          | Exposed?                                                                                                                                                                                                   |
    | ------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
    | expat 2.9.0-1~deb13u1     | CVE-2026-137992, CVE-2026-118370, CVE-2026-117610 | No. It's only loaded with GDAL, which PostGIS only uses for the `postgis_raster` extension. Asili Trace doesn't install that. PostgreSQL and the PostGIS extensions we use don't load it, even indirectly. |
    | poppler 25.03.0-5+deb13u4 | CVE-2026-107705                                   | No. Only GDAL uses it, to read PDF files, for the same `postgis_raster` extension.                                                                                                                         |

    These were in the old image too. The database is also only reachable from the same computer, and only the API and `migrate` connect to it.

12. **Keeping images up to date.** Digests are pinned, so images only change when someone updates them. Before a pilot, and when updating digests, scan every image again with the command above. For the database, update the `postgis/postgis` tag and digest and the version settings in `infra/docker/db.Dockerfile` together. A new PostGIS minor version means running `update-postgis.sh` on existing databases.

## Milestone 1 (2 December 2026)

### Packages and tools

1. **Prisma 7.10.1, not 8.** npm's `latest` tag for `prisma` points to 8.0.0-rc.36, a release candidate whose API may still change. Its command-line tool also doesn't read `schema.prisma`. Prisma's [release status page](https://www.prisma.io/docs/orm/release-status) says to pin both `prisma` and `@prisma/client` to 7 to stay on that version. All Prisma packages here are pinned to 7.10.1. Run the pinned copy with `pnpm exec prisma`, because `npx prisma` outside this project installs version 8.
2. **Prisma install scripts stay blocked.** We reviewed both. The one in `@prisma/engines` prepares the schema engine, but Prisma also downloads it the first time it's needed. The one in `prisma` runs checks before installing. Prisma works without either. The Docker `migrate` image downloads the engine when it's built, not when it starts.
3. **`migrate diff` can fail without reporting an error.** If there's no database URL, it prints nothing and still reports success. The test that compares the database with the schema therefore also looks for "No difference detected".
4. **Other packages.**
   - `canonicalize` for RFC 8785. Its maintainer, Samuel Erdtman, co-wrote the RFC. It drops `undefined` and converts dates, so our code refuses anything that isn't plain JSON first.
   - `@noble/hashes` for SHA-256, because it also works in the browser (needed in M4).
   - `@node-rs/argon2` for password hashing. It includes ready-built binaries, so it doesn't need an install script. We use OWASP's minimum Argon2id settings: 19 MiB of memory, 2 passes and 1 thread.
   - `jose` for signed tokens, and `uuid` for UUIDv7 IDs.
   - Fastify's own plugins for security headers, CORS and rate limits. Rate limits are kept in memory, so running more than one API process needs a shared store.

5. **Security fix for `effect`.** Prisma 7.10.1's command-line tool uses `effect` 3.20.0, which has a high-severity advisory ([GHSA-7589-6fvf-x4pw](https://github.com/advisories/GHSA-7589-6fvf-x4pw)). It isn't in the API image and never handles user input, but it is in the `migrate` image. `pnpm-workspace.yaml` uses 3.22.5 for that tool instead, and migrations and the schema check pass with it. `pnpm audit` now finds nothing. Remove the override when Prisma updates.

### Data and privacy

6. **Locations are HMAC'd in events.** M4 makes event payloads public, and a plain hash could be matched by guessing coordinates. The downside is that only someone with the secret can check a location against its event. Consider this again for the M6 evidence pack.
7. **Gender is left out of events.** It has so few values that matching HMACs would group farmers by gender.
8. **Coordinates have 9 decimal places**, or about 0.1 mm. PostGIS's GeoJSON stops at 15 decimal places, and full-precision positions near the equator can need more. Without rounding, location HMACs would depend on how PostGIS rounds its output. The EUDR export needs at least 6.
9. **Encrypted values are tied to their record and field,** so a copied value can't be decrypted elsewhere. Their key ID is part of the stored text: `v1.<key id>.<iv>.<ciphertext and tag>`. Old keys can still decrypt, but nothing re-encrypts old values yet. Changing the HMAC secret isn't supported.
10. **`consent_text` table.** The spec only asks for a version number. This append-only table also keeps the exact wording, and consent events include its hash. The only text so far is a placeholder.
11. **Staff can only record in-person consent.** USSD consent will be recorded by M3's USSD endpoint, so staff can't enter it by hand. New consent must also be given after the last withdrawal, so an old form can't undo one.
12. **Consent is checked by the API and the database.** Both lock the consent record until the new plot or delivery is saved. Consent changes lock the farmer with `FOR NO KEY UPDATE`, because `FOR UPDATE` caused a deadlock with plot saves in our tests.
13. **Consent is checked when a record reaches the server.** A record captured before a withdrawal but uploaded after it is refused. This is the safest choice for now, but M2's offline app needs a partner decision.
14. **Corrections still work after consent is withdrawn,** so farmers' details can be put right.

### Plots and checks

15. **Plots with problems are saved and flagged**, so there's a record of the attempt. Only invalid boundaries are refused. Mocked locations are saved as `rejected` and can't be used for deliveries. Flagged plots still can, because M3 adds the rules for resolving flags.
16. **Overlap is a percentage of the smaller plot.** Otherwise, a small plot inside a large one might not be flagged.
17. **Overlap and duplicate checks cover all cooperatives.** This finds the same plot or farmer registered twice, as the spec asks. Flags don't name a record from another cooperative or give the size of an overlap. They still show that a match exists, so partners need to agree to this.
18. **Points have no area.** They aren't included in overlap checks, and only their GPS accuracy and mocked location are checked. M3's yield limit will need another way to handle them.
19. **GPS captures must include their accuracy.** Otherwise, leaving it out would avoid the check. Hand-drawn polygons don't have one. The server works out which phone was used, so the client can't choose it. Walking-speed checks need a time for each point, so they're part of M2. Protected areas are optional in the spec and no map layer has been chosen.
20. **Flags have their own table and events now,** because the spec says every flag must be an event. Explaining and resolving flags are part of M3.
21. **Settings have no fallback values.** If one is missing, plots can't be saved. Otherwise, a check could silently use a number nobody approved. Every value is a placeholder.
22. **Checks that compare records run one at a time.** A database lock makes sure that two overlapping plots, or duplicate farmers, saved at the same moment are compared. This may need changing when there's a lot of traffic.

23. **Polygons have a size limit and queries have a time limit.** A security review found that two comb-shaped polygons of about 2,400 positions each, which the API allowed, could keep an overlap check running for over 20 seconds. That check holds a lock shared by every cooperative, so one clerk could have blocked plot saves for all of them. Polygons are now limited to 500 positions, and the database stops queries after 4 seconds. These are safety limits, not agronomic ones. Many complex plots in one area could still make new saves there time out, so review this before the pilot.

### Access and sign-in

24. **Another cooperative's records return 404, not 403,** so a response never shows that a record exists.
25. **Admins can read but not add cooperative data.** They can read every cooperative's records, as the spec allows, but can't add farmers, consent, plots or deliveries. They don't have to belong to an organisation, because none of the spec's organisation types fits the platform operator.
26. **Auditors, processors and exporters can't see cooperative data yet.** The spec gives them access through shared lots, which arrive in M3.
27. **Each phone belongs to one clerk.** Clerks sign in with the phone's secret and a 6-digit PIN. If clerks need to share phones, this will have to change.
28. **The API checks sessions on every request.** This costs one database query, but role changes, deactivated accounts and revoked phones take effect on the next request.
29. **Reusing a refresh token ends the session,** because the token may have been stolen. If the connection drops before a new token arrives, the user has to sign in again. M2 needs to handle this in the field app.
30. **Five wrong passwords or PINs lock the account for 15 minutes.** Someone who knows a manager's email could keep locking their account. Clerks are safer, because wrong PINs only count if the phone's secret is right. Review this in M8.
31. **Refresh tokens are sent in the request and response body** so the field app can use them. Before the web app adds sign-in, decide whether it should use secure, HTTP-only cookies instead.
32. **The first admin is created on the command line,** and only when no admin is active. This also restores access if every admin has been deactivated. The password isn't passed as an argument, where other users could see it.
33. **Sign-in activity is audited but doesn't create events,** because it doesn't change traceability records. Sign-ins with an unknown email or phone, or the wrong phone secret, aren't audited, because the person isn't known.

### Setup and tests

34. **`infra/init-env.mjs` creates `.env`.** `.env.example` can't contain usable keys, but the API won't start without them. The script generates blank keys and never changes existing values.
35. **Integration tests never skip.** They fail if there's no database, so a missing one can't look like a pass. They delete everything in their database, so its name must end in `_test`.
36. **Migrations run in their own container,** and the API only starts if they succeed. The API image doesn't include the Prisma command-line tool.
37. **The database can't protect itself from its owner.** The API connects as the database owner, who can turn off the append-only triggers. M8 should give the API its own account with fewer permissions.
38. **PostGIS reads constraint text.** A check written as `ST_GeometryType("geometry") = 'ST_Point'` made the `geometry_columns` view list every plot as a point, which could hide polygons in GIS tools. The check now puts the value first, and a test covers this.

## Milestone 0 (1 December 2026)

1. **Milestone 0 came first.** Milestone 1 was requested, but the project only contained `SPEC.md`. The project owner chose to build Milestone 0 and stop, in line with rule 1.
2. **Compose file location.** The services are defined in `infra/docker-compose.yml`, as the spec asks. A small `compose.yaml` in the root includes that file, so `docker compose up` works from the root.
3. **Database password.** Compose won't start without `POSTGRES_PASSWORD`, so there's no hidden default. `.env.example` has a placeholder for local use.
4. **Ports.** The database uses port 5440 and the ML service uses 8100, avoiding the common 5432 and 8000. All ports are limited to localhost and can be changed in `.env`.
5. **What `/health` covers.** It only checks that the service is running. Checks for dependencies will be added once the services use them, starting with the database in Milestone 1.
6. **TypeScript 6.0.3, not 7.0.2.** `typescript-eslint` 8.74.0 only supports TypeScript below 6.1. Upgrade once it supports version 7.
7. **pnpm supply-chain checks.** pnpm refuses npm packages published less than a day ago, and strict mode stops it from adding its own exceptions. That's why Playwright is pinned to 1.65.1: version 1.65.2 was only hours old. This rule doesn't cover Python packages.
8. **Install scripts.** Dependency install scripts are blocked by default. esbuild's script stays blocked because `tsx` works without it.
9. **`httpx2` for Python tests.** Starlette 1.10 has deprecated `httpx` for its test client. `httpx2` is listed in Starlette's and FastAPI's own package metadata. It's only used in tests.
10. **uv for Python packages.** uv pins every Python package, including indirect ones, in `uv.lock`. The same checks can run in Docker without installing Python 3.12.
11. **No unused dependencies.** Prisma, scikit-learn, Whisp, the Hedera SDK, Expo and similar packages will be added in the milestone that first uses them, with versions checked then. `apps/field` is a placeholder until Milestone 2.
12. **Security middleware comes with the first data endpoints.** The API currently has only `/health`. Rate limiting, the CORS allow-list and security headers are needed in Milestone 1, before any endpoint handles data. Milestone 8 reviews and hardens them.
13. **Next.js standalone output is only for Docker.** It uses symlinks, which Windows can block for users without administrator rights. Local builds use the standard output.
