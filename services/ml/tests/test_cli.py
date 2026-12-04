import json
from pathlib import Path

import pytest

from app.cli import main, read_csv
from app.main import default_model
from app.model import load


def test_generates_trains_and_evaluates(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["generate", "--out", str(tmp_path)]) == 0
    train_rows = read_csv(tmp_path / "train.csv")
    assert len(train_rows) > 3000

    model_dir = tmp_path / "model"
    assert (
        main(
            [
                "train",
                "--data",
                str(tmp_path / "train.csv"),
                "--label",
                "csv-test",
                "--out",
                str(model_dir),
            ]
        )
        == 0
    )
    model = load(model_dir)
    assert model.version.startswith("iforest-csv-test-")
    # Reading the CSV back gives the same numbers, so the same model as the default one.
    assert model.version.split("-")[-1] == default_model().version.split("-")[-1]

    capsys.readouterr()
    assert main(["evaluate", "--data", str(tmp_path / "test.csv"), "--model", str(model_dir)]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["precision"] >= 0.70
    assert result["recall"] >= 0.80


def test_builds_the_default_model(tmp_path: Path) -> None:
    assert main(["build-default", "--out", str(tmp_path)]) == 0
    assert load(tmp_path).version == default_model().version


def test_rejects_rows_without_a_weight(tmp_path: Path) -> None:
    path = tmp_path / "bad.csv"
    path.write_text("weightKg,hourOfDay\n,10\n", encoding="utf-8")
    with pytest.raises(ValueError, match="Row 2 has no weightKg"):
        read_csv(path)
