# The 5-minute demo

A script that tells the platform's story end to end with made-up data, then proves it against Hedera. Every step goes through the real API, as staff would, and the last step checks every record against Hedera's public mirror node, with the same code the verify page runs in the browser.

## What it does

| Step | What happens                                                                                                                                              |
| ---- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1    | Creates a cooperative, a mill, an exporter and an importer, each with a user                                                                              |
| 2    | Registers 3 farmers with consent, and maps their plots: 1 ha, 5.3 ha (over 4 ha, so it must be a polygon) and 0.5 ha                                      |
| 3    | Records 6 deliveries of coffee cherry                                                                                                                     |
| 4    | Puts them in a lot, closes it and sends it to the mill, which receives it                                                                                 |
| 5    | The mill pulps it into parchment and sends it to the exporter, which mills it into green coffee                                                           |
| 6    | The exporter ships the green coffee to the importer                                                                                                       |
| 7    | The importer's auditor checks the plots' deforestation risk and gets the EUDR GeoJSON file, which the script validates                                    |
| 8    | The cooperative records an M-Pesa payment to a farmer                                                                                                     |
| 9    | Waits until every record is anchored on Hedera, then checks each one against the mirror node: its hash, its Merkle proof, the message and who paid for it |

It finishes by printing the cooperative's metrics and the links to the lot's verify and origin pages.

Everything it makes is labelled "Demo" and is made up. The demo users get random passwords that are never shown. Use the admin account on the dashboard to look around. Farmers get no phone numbers, so no SMS are sent.

## Running it

You need a Docker Compose stack with a Hedera **testnet** account (`HEDERA_OPERATOR_ID` and `HEDERA_OPERATOR_KEY` in `.env`, see the [README](../README.md#try-anchoring-on-hedera-testnet)), and an admin.

For a 5-minute run, batch every 30 seconds instead of every 5 minutes. Set this in `.env` before starting:

```sh
ANCHOR_INTERVAL_SECONDS=30
```

Then:

```sh
docker compose up --build --detach --wait
echo 'the admin password' | docker compose exec -T api node dist/cli/demo.js admin@example.org
```

To present it live, run the command in a terminal next to the dashboard. Each line it prints has the elapsed time. When it finishes, open the printed `/verify/lot/...` link: the browser checks the same records against Hedera itself.

### Options

| Option                  | What it does                                                                         |
| ----------------------- | ------------------------------------------------------------------------------------ |
| `--no-hedera`           | Doesn't wait for anchoring. For seeding a stack without a Hedera account. CI uses it |
| `--timeout-seconds 420` | How long to wait for anchoring before failing. Seven minutes by default              |

The script exits with status 1, and says why, if any step fails or any record doesn't check out on Hedera.

### Risk checks

The `ml` service checks plots with a mock tool unless it's set up for Whisp. Each mock result says "test result". `infra/init-env.mjs` generates the signing key the checks need.

## Example output

A run on Hedera testnet on 21 December 2026, with `ANCHOR_INTERVAL_SECONDS=30`. The risk levels come from the mock tool, so they change from run to run.

```text
[0:01] Demo B312. Signed in as the platform admin.
[0:02] 1. Set up a cooperative, a mill, an exporter and an importer, each with a user.
[0:03] 2. Registered 3 farmers with consent, and mapped their plots (1 ha, 5.3 ha and 0.5 ha).
[0:04] 3. Recorded 6 deliveries of coffee cherry, 3408.25 kg in all.
[0:04] 4. Lot L-2N81GTBD closed and dispatched to the mill, which received it.
[0:05] 5. Pulped into parchment lot L-J9HP6BQ9, then milled by the exporter into green coffee lot L-QWCYF7WN (545.320 kg).
[0:05] 6. Lot L-QWCYF7WN dispatched to the importer.
[0:05] 7. Deforestation risk checks: 3 plots checked (low, low, low). A risk assessment, not a statement of EUDR compliance.
[0:06]    The EUDR GeoJSON file has 3 plots and passes every check from the EC file description.
[0:06] 8. Recorded an M-Pesa payment (DMC47E9099) for 2 deliveries. M-Pesa check: unverified.
[0:06] 9. Waiting for the records to be anchored on Hedera testnet and confirmed…
[1:09]    ✓ All 23 records in the lot's history match what Hedera recorded, in 3 batches, checked against testnet.mirrornode.hedera.com.
[1:09] Done. The cooperative's metrics: 3 farmers with consent, 3408.250 kg of coffee traced, 25 of its 38 records anchored so far.

Check it yourself:
  http://localhost:3000/verify/lot/L-QWCYF7WN
  http://localhost:3000/o/L-QWCYF7WN
```

The cooperative has more records than the lot's history, such as consents, plots, flags and the payment. The ones made in the last seconds are still waiting for their batch.
