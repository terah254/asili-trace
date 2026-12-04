from collections import Counter

from app import synthetic


def test_the_same_seed_gives_the_same_season() -> None:
    assert synthetic.generate(7) == synthetic.generate(7)
    assert synthetic.generate(7) != synthetic.generate(8)


def test_ordinary_deliveries_follow_the_assumptions() -> None:
    rows = synthetic.generate(7)
    assumptions = synthetic.Assumptions()
    # 300 farmers with 12 to 36 deliveries each.
    assert 300 * 12 <= len(rows) <= 300 * 36
    assert all(row["label"] == 0 for row in rows)
    hours = [float(row["hourOfDay"]) for row in rows]  # type: ignore[arg-type]
    assert assumptions.first_hour <= min(hours) and max(hours) <= assumptions.last_hour
    assert all(float(row["weightKg"]) > 0 for row in rows)  # type: ignore[arg-type]
    # Point-only farmers have no weight per hectare, and new farmers have no usual weight yet.
    assert any(row["deliveryKgPerHa"] is None for row in rows)
    assert any(row["weightVsFarmerMedian"] is None for row in rows)


def test_outliers_are_labelled_and_evenly_spread() -> None:
    rows = synthetic.generate(7)
    mixed = synthetic.inject_outliers(rows, seed=1)
    outliers = [row for row in mixed if row["label"] == 1]
    assert abs(len(outliers) - 0.03 * len(rows)) <= 1
    counts = Counter(row["kind"] for row in outliers)
    assert set(counts) == set(synthetic.OUTLIER_KINDS)
    assert max(counts.values()) - min(counts.values()) <= 1
    # The original rows are left as they were.
    assert all(row["label"] == 0 for row in rows)


def test_each_kind_of_outlier_changes_what_it_says() -> None:
    rows = synthetic.generate(7)
    mixed = synthetic.inject_outliers(rows, seed=1)
    for before, after in zip(rows, mixed, strict=True):
        kind = after["kind"]
        if kind == "night":
            assert not 6 <= float(after["hourOfDay"]) <= 18  # type: ignore[arg-type]
        elif kind == "clerk_burst":
            assert 150 <= int(after["clerkDeliveriesToday"]) <= 400  # type: ignore[arg-type]
        elif kind == "weight_spike":
            ratio = float(after["weightKg"]) / float(before["weightKg"])  # type: ignore[arg-type]
            assert 4 <= ratio <= 10
        elif kind == "tiny":
            ratio = float(after["weightKg"]) / float(before["weightKg"])  # type: ignore[arg-type]
            assert 0.02 <= ratio <= 0.08


def test_training_and_test_seasons_differ() -> None:
    training = synthetic.training_rows()
    test = synthetic.test_rows()
    assert training != test
    assert all(set(row) >= {*synthetic.FEATURE_NAMES, "hourOfDay"} for row in test)
