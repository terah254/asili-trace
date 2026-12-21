# Runbook

How to run, watch, back up and restore Asili Trace for the pilot. Commands run from the repository root, with Docker Compose. On Windows, use PowerShell or Git Bash. Each command is the same.

**Before real farmers use it,** work through the [data processing register](data-processing-register.md#before-using-real-farmer-data) and the open items in the [security review](security.md).

## Deploying

Docker Compose runs everything on one machine. For the pilot, that machine also needs:

- **https.** Compose only publishes ports on localhost. Put a reverse proxy, such as Caddy or nginx, in front of the web app (port 3000) and the API's callback paths (`/webhooks/...` on port 4000), with a certificate. Set `TRUSTED_PROXIES` to the proxy's address, so rate limits see the visitor's address.
- **Public addresses.** Set `PUBLIC_WEB_URL` to the site's https address. If Daraja is used, set `MPESA_CALLBACK_URL` to the API's.
- **Nothing else reachable.** Only the proxy should be open to the internet. Never the database, the API's other paths or the ML service, which has no sign-in.
- **Keys kept somewhere safe,** apart from the backups (see [Keys](#keys)).

First start:

```sh
node infra/init-env.mjs        # creates .env with new random keys
docker compose up --build --detach --wait
echo 'a long admin password' | docker compose exec -T api node dist/cli/create-admin.js admin@example.org
```

Then sign in at `/login` as the admin, and create the organisations and their managers.

## Updating

1. [Back up](#backups) first.
2. Get the new code, then run `docker compose up --build --detach --wait`. The `migrate` service applies new database migrations before the API starts. If a migration fails, the API doesn't start, and the database is unchanged.
3. Check `/health` and `/ready` (below), and sign in to the dashboard.

## Is it working?

| Check                               | Healthy answer                                            |
| ----------------------------------- | --------------------------------------------------------- |
| `curl http://127.0.0.1:4000/health` | `{"status":"ok","service":"api"}`                         |
| `curl http://127.0.0.1:4000/ready`  | The same. It also checks the database and PostGIS         |
| `curl http://127.0.0.1:8100/health` | `{"status":"ok","service":"ml"}`                          |
| `docker compose ps`                 | Every service `running (healthy)`, `migrate` `exited (0)` |
| The dashboard's overview            | No anchoring banner, and few records waiting              |

The API logs JSON lines: `docker compose logs --follow api`. Look for `"level":50` (error) and `"level":60` (fatal).

### Being told about errors

Set `ERROR_REPORT_URL` to an https webhook, such as a chat channel's incoming webhook or an error tracker's ingest address. Each error log entry is posted as JSON. A report holds only:

- the log's fixed message;
- codes and record IDs;
- the request ID;
- `DEPLOYMENT_NAME`;
- the time.

It never holds request bodies, error messages or personal data. Reports are capped at 30 a minute. They follow `LOG_LEVEL`: with `fatal` or `silent`, errors aren't reported.

## Common problems

| Sign                                           | Likely cause and what to do                                                                                                                                                                           |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Banner: batches not confirmed after 30 minutes | Hedera is down, or the operator account is out of HBAR. Logs show `anchor_batch_unconfirmed` and the error code, such as `INSUFFICIENT_PAYER_BALANCE`. Top up the account. Batches retry on their own |
| Records waiting for a batch for a long time    | `HEDERA_OPERATOR_ID` or `HEDERA_OPERATOR_KEY` isn't set, or the anchoring worker is failing (`anchoring failed` in the logs)                                                                          |
| SMS receipts stay `queued`                     | `AT_API_KEY` isn't set, or Africa's Talking refuses them. See `SMS worker failed` in the logs                                                                                                         |
| Deliveries aren't scored                       | The ML service is down: `docker compose ps ml`. Scoring catches up when it's back                                                                                                                     |
| Risk checks say "not run"                      | The reason says why: no signing key, Whisp not installed, or Earth Engine refused the sign-in ([compliance.md](compliance.md#modes))                                                                  |
| Payments stay `unverified`                     | Daraja isn't set up (every `MPESA_` setting is needed), or the callback address isn't reachable from the internet ([payments.md](payments.md#checking-payments-with-m-pesa-daraja))                   |
| A user is locked out                           | 5 failed sign-ins lock an account for 15 minutes. It unlocks on its own                                                                                                                               |
| A clerk's phone is lost                        | A manager revokes it (`POST /devices/:id/revoke`). Its sessions end at once. Its unsent records are lost                                                                                              |
| `429 rate_limited`                             | More than 300 requests a minute from one address, or 10 for sign-in and heavy requests. Behind a proxy, check `TRUSTED_PROXIES`                                                                       |
| `503 busy`                                     | A database lock waited too long. Clients retry. If it keeps happening, check for long-running queries                                                                                                 |

## Backups

`infra/backup.mjs` backs up the database with `pg_dump`, through the `db` container:

```sh
node infra/backup.mjs backup                  # writes backups/asili_trace-<time>.dump and .sha256
```

- **When:** at least daily, and before every update. For example, a scheduled task that runs the command above.
- **Where:** copy each file somewhere else, encrypted. A backup holds farmers' encrypted personal data, HMACs, exact plot locations and everything else in the database. It's no use to anyone without the keys, but it is still personal data.
- **How long:** `TODO(confirm-with-partner)`, with the data processing register's retention periods.

### Keys

**A backup can't be read without the keys in `.env`:**

- `APP_ENCRYPTION_KEY` (and any `APP_ENCRYPTION_OLD_KEYS`);
- `APP_HMAC_SECRET`.

They are never in a backup. Keep a copy of `.env` in a password manager or secrets store, apart from the backups. Losing `APP_ENCRYPTION_KEY` loses every farmer's name and phone number. Losing `APP_HMAC_SECRET` breaks USSD sign-in and duplicate checks.

The other keys can be replaced:

- `JWT_SECRET` (everyone signs in again);
- the callback secrets (update Africa's Talking and Daraja);
- `AGENT_SIGNING_KEY` (old verdicts keep their own public key);
- `HEDERA_OPERATOR_KEY`.

### Restoring

A restore always goes into a **new** database, so it can't damage the live one:

```sh
node infra/backup.mjs restore backups/asili_trace-20261221T020000Z.dump
```

It checks the file against its `.sha256`, then restores it in one transaction into a database named `asili_trace_restore_<time>`. If anything fails, that database stays empty.

To switch to it:

1. `docker compose stop api web`
2. Rename the databases. For example, keep the old one as `asili_trace_old`:

   ```sh
   docker compose exec -T db psql -U asili -d postgres -c 'ALTER DATABASE asili_trace RENAME TO asili_trace_old'
   docker compose exec -T db psql -U asili -d postgres -c 'ALTER DATABASE asili_trace_restore_20261221t020000z RENAME TO asili_trace'
   ```

3. Make sure `.env` has the same keys as when the backup was made.
4. `docker compose up --detach --wait`. The `migrate` service brings the restored database up to date.
5. Sign in, and check a lot's verify page. Records anchored on Hedera still show ✓.

Records made after the backup are lost. Their events may already be anchored on Hedera, which is fine. Hedera only holds Merkle roots, and the verify page only checks records that exist.

### The restore test

```sh
node infra/backup.mjs test
```

This:

1. backs up the live database;
2. restores it into a new one;
3. checks that every table has the same rows;
4. checks that event hashes and plot shapes match, and that the append-only triggers still refuse changes;
5. drops the copy.

CI runs it on every change, after the scripted demo has filled the database. Run it after each update too, and every month on a real backup with `--keep`, then sign in to the copy to look around.

## Keys and secrets

| When                          | Do                                                                                                                                                     |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A staff member leaves         | Deactivate them on the dashboard or with `POST /users/:id/deactivate`. Their sessions end at once                                                      |
| `JWT_SECRET` may have leaked  | Replace it and restart. Everyone signs in again                                                                                                        |
| `APP_ENCRYPTION_KEY` rotation | Add the old key to `APP_ENCRYPTION_OLD_KEYS` with its ID, and set a new key and ID ([data-model.md](data-model.md#encryption)). Old records still read |
| Hedera key may have leaked    | Make a new key on the account, update `HEDERA_OPERATOR_KEY`, and change each topic's submit key with Hedera's tools                                    |

## The demo

[demo.md](demo.md) explains the scripted 5-minute demo, which also seeds a stack with made-up data.
