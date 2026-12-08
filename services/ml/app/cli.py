"""Command line for the anomaly model. Run from services/ml:

  python -m app.cli generate --out DIR
      Writes train.csv and test.csv from the synthetic seasons.
  python -m app.cli train --data FILE --label LABEL --out DIR
      Trains a model on a CSV of deliveries, such as pilot data, and saves it in DIR.
  python -m app.cli evaluate --data FILE [--model DIR] [--threshold 0.55]
      Precision and recall on a labelled CSV (label 1 marks an outlier).
  python -m app.cli build-default --out DIR
      Saves the default synthetic model. The Docker image does this when it's built.
  python -m app.cli agent-key
      Prints a new Ed25519 signing key for the compliance agent, and its public key.

A CSV has one column per feature (see app/features.py) plus hourOfDay. An empty cell is a missing
value. `label` and `kind` columns are optional, and training ignores them.
"""

from __future__ import annotations

import argparse
import csv
import json
import sys
from pathlib import Path
from typing import Any

from app import synthetic
from app.features import FEATURE_NAMES
from app.model import evaluate, load, save, train
from app.signing import AgentKey

COLUMNS = (*FEATURE_NAMES, "hourOfDay")
DEFAULT_THRESHOLD = 0.55
"""The placeholder flag threshold. The API's anomaly.flag_threshold setting is what counts."""


def write_csv(rows: list[dict[str, Any]], path: Path) -> None:
    fields = [*COLUMNS, "label", "kind"]
    with path.open("w", newline="", encoding="utf-8") as file:
        writer = csv.DictWriter(file, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({k: "" if row.get(k) is None else row.get(k) for k in fields})


def read_csv(path: Path) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    with path.open(newline="", encoding="utf-8") as file:
        for line in csv.DictReader(file):
            missing = [name for name in ("weightKg", "hourOfDay") if not line.get(name)]
            if missing:
                raise ValueError(f"Row {len(rows) + 2} has no {', '.join(missing)}")
            row: dict[str, Any] = {
                name: float(line[name]) if line.get(name) else None for name in COLUMNS
            }
            row["clerkDeliveriesToday"] = int(float(line.get("clerkDeliveriesToday") or 0))
            row["label"] = int(line["label"]) if line.get("label") else 0
            row["kind"] = line.get("kind") or ("outlier" if row["label"] else "ordinary")
            rows.append(row)
    return rows


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m app.cli", description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    generate = commands.add_parser("generate")
    generate.add_argument("--out", type=Path, required=True)
    fit = commands.add_parser("train")
    fit.add_argument("--data", type=Path, required=True)
    fit.add_argument("--label", required=True, help="What the data is, such as pilot-2027-03")
    fit.add_argument("--out", type=Path, required=True)
    check = commands.add_parser("evaluate")
    check.add_argument("--data", type=Path, required=True)
    check.add_argument("--model", type=Path, help="A saved model. The default model if left out")
    check.add_argument("--threshold", type=float, default=DEFAULT_THRESHOLD)
    build = commands.add_parser("build-default")
    build.add_argument("--out", type=Path, required=True)
    commands.add_parser("agent-key")
    args = parser.parse_args(argv)

    if args.command == "agent-key":
        key = AgentKey.generate()
        print("# Put the first line in the ML service's .env. Keep it secret.")
        print(f"AGENT_SIGNING_KEY={key.private_base64()}")
        print(f"# Public key, to check the agent's signatures: {key.public_base64()}")
        return 0

    if args.command == "generate":
        args.out.mkdir(parents=True, exist_ok=True)
        write_csv(synthetic.training_rows(), args.out / "train.csv")
        write_csv(synthetic.test_rows(), args.out / "test.csv")
        print(f"Wrote train.csv and test.csv to {args.out}")
    elif args.command == "train":
        model = train(read_csv(args.data), args.label)
        save(model, args.out)
        print(f"Saved {model.version} to {args.out}")
    elif args.command == "evaluate":
        model = (
            load(args.model)
            if args.model
            else train(synthetic.training_rows(), synthetic.DATA_LABEL)
        )
        print(json.dumps(evaluate(model, read_csv(args.data), args.threshold), indent=2))
    else:
        model = train(synthetic.training_rows(), synthetic.DATA_LABEL)
        save(model, args.out)
        print(f"Saved {model.version} to {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
