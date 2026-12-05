# Anomaly model

Since Milestone 5, every delivery gets an anomaly score from 0 to 1 (SPEC section 7.5). A score at or above the `anomaly.flag_threshold` setting raises a medium flag, "Unusual delivery, please check", with the reasons. It never blocks anything. The code is in [services/ml](../services/ml), and the worker that scores deliveries is in [anomaly.ts](../apps/api/src/anomaly.ts).

**The model is only trained on made-up data so far.** Its numbers say how well it finds made-up problems. Check it on pilot data before relying on it ([retraining](#retraining-on-pilot-data)).

## What it looks at

The API works out these numbers for each delivery, as they were when it was delivered, and sends nothing else. They don't say who the farmer or clerk is.

| Feature                | What it is                                                                                           |
| ---------------------- | ---------------------------------------------------------------------------------------------------- |
| `weightKg`             | The delivery's weight                                                                                |
| `weightVsFarmerMedian` | The weight divided by the median of the farmer's earlier deliveries of the crop this season. Needs 3 |
| `deliveryKgPerHa`      | The weight divided by the area of the farmer's mapped plots for the crop. Empty for points only      |
| `hourOfDay`            | The time in Kenya, in hours. The model sees it as a point on a 24-hour circle                        |
| `clerkDeliveriesToday` | How many deliveries the clerk had already recorded that day in Kenya                                 |
| `weightVsPointMedian`  | The weight divided by the median at the collection point over the previous 30 days. Needs 5          |

Missing values take the median from training. Weights and ratios are compared on a log scale, so a twentieth of the usual stands out as much as twenty times the usual.

## The model

- **Method:** scikit-learn's Isolation Forest, with 200 trees of 512 deliveries each and a fixed random seed. The score is the anomaly score from the Isolation Forest paper: ordinary deliveries score about 0.4 to 0.5, and higher is more unusual.
- **Reasons:** an Isolation Forest doesn't say why it scored something. So each reason comes from a separate, simple rule: a feature outside the range seen in training, between the 1st and 99th percentiles, is named, furthest out first, up to three. For example: "It was delivered at 02:30, outside the usual hours (06:00 to 15:35)." Reasons help a person check a delivery. They aren't a proof.
- **Version:** `iforest-<data>-<hash>`, where the hash covers the training data, the settings and the scikit-learn version. The same data always gives the same version. Each score is saved with the version that made it.

## The synthetic data

[synthetic.py](../services/ml/app/synthetic.py) makes a season of deliveries from placeholder assumptions: 300 farmers at 8 collection points, plots of about 0.6 ha, about 3,000 kg of cherry per hectare, 12 to 36 deliveries each, and deliveries between 06:00 and 18:00. **None of these numbers are measurements.** `TODO(confirm-with-partner)`: replace them with pilot data.

It can turn some deliveries into four kinds of outlier, in equal numbers:

| Kind           | What changes                                                  |
| -------------- | ------------------------------------------------------------- |
| `weight_spike` | 4 to 10 times the usual weight                                |
| `night`        | Delivered between 20:00 and 04:00                             |
| `clerk_burst`  | The clerk had already recorded 150 to 400 deliveries that day |
| `tiny`         | 2% to 8% of the usual weight                                  |

**Training:** the default model is trained on one season with 3% of these outliers mixed in, as real data will have some. The model never sees which deliveries are outliers. An Isolation Forest learns where the unusual deliveries are from the ones it sees: trained on ordinary deliveries alone, it could only tell that something was beyond the ordinary range, not how far.

## How well it finds them

Measured on a test season the model never saw, made with other seeds, at the threshold 0.55. [test_model.py](../services/ml/tests/test_model.py) checks these numbers.

| Measure                            | Result |
| ---------------------------------- | ------ |
| Precision: flags that are outliers | 0.73   |
| Recall: outliers that are flagged  | 0.85   |
| Ordinary deliveries flagged        | 1.0%   |
| Recall for `tiny`                  | 1.00   |
| Recall for `night`                 | 0.85   |
| Recall for `weight_spike`          | 0.85   |
| Recall for `clerk_burst`           | 0.69   |

Over five more test seasons, precision was 0.69 to 0.77, recall 0.77 to 0.85, and 0.8% to 1.1% of ordinary deliveries were flagged. A higher threshold finds fewer outliers but is wrong less often: 0.56 gave precision 0.80 and recall 0.75, and 0.60 gave 0.94 and 0.45.

`anomaly.flag_threshold` starts at 0.55, because a flag only asks someone to check. `TODO(confirm-with-partner)`: choose it with pilot data, and with how many flags staff can check.

## What it doesn't do

- **Too much per hectare.** A delivery much heavier than a farmer's plots could produce is something an Isolation Forest finds hard, because only one feature is far out. In a test, it found about one in five. The yield ceiling rule (SPEC section 7.4, rule 3) checks it exactly, so it isn't one of the outlier kinds above.
- **Fraud on its own.** A high score says a delivery is unusual, not that anyone did something wrong. Staff decide, and explain or resolve the flag with a written reason.
- **Learning by itself.** The model only changes when someone retrains it.

## Retraining on pilot data

Every score is saved with the exact features that were sent, so pilot deliveries can train a new model. From the repository root, with Docker Compose:

1. Export the features of the deliveries scored so far:

   ```sh
   docker compose exec db psql -U asili -d asili_trace -c "\copy (SELECT features->>'weightKg' AS \"weightKg\", features->>'weightVsFarmerMedian' AS \"weightVsFarmerMedian\", features->>'deliveryKgPerHa' AS \"deliveryKgPerHa\", features->>'hourOfDay' AS \"hourOfDay\", features->>'clerkDeliveriesToday' AS \"clerkDeliveriesToday\", features->>'weightVsPointMedian' AS \"weightVsPointMedian\" FROM anomaly_score) TO STDOUT WITH CSV HEADER" > pilot.csv
   ```

2. Train a model on it, in `services/ml`, with a label that says what the data is. At least 512 deliveries are needed:

   ```sh
   uv run python -m app.cli train --data pilot.csv --label pilot-2027-03 --out model-pilot-2027-03
   ```

3. Check it. If some deliveries are known to be wrong, add a `label` column (1 for wrong) to a copy of the CSV, and run `uv run python -m app.cli evaluate --data labelled.csv --model model-pilot-2027-03`.
4. Mount the model folder in the `ml` container and set `MODEL_DIR` to it. `GET /anomaly/model` on the ML service shows which model is in use.

Only load models this project built: model files can run code when they're loaded.

## Endpoints

The ML service isn't published outside Docker Compose's network, except on `localhost:8100` for testing.

| Endpoint              | What it does                                               |
| --------------------- | ---------------------------------------------------------- |
| `POST /anomaly/score` | Scores one delivery's features. Unknown fields are refused |
| `GET /anomaly/model`  | The model in use: its version, training data, settings     |
| `GET /health`         | Liveness                                                   |
