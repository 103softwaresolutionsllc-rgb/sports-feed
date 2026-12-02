"""dataset_eligibility.py — the dataset eligibility gate.

Reads data/intelligence/dataset_eligibility.json (on the data
branch) and answers one question for a consumer: may this
sport + season be handed to an experiment as eligible input?

The record exists so eligibility is a checked fact, not something
developers remember: Wave 1 (Dec 1, 2026) found prior-season NBA/NHL
team-stamp corruption (6,694 and 14,422 fixture-mismatched entries)
in stores whose current seasons are 100% clean. Wave 2 backtests
consume this gate; a blocked or restricted season handed over as
eligible input fails here, loudly, before it can contaminate an
evaluation.

Semantics:
  * eligible   -> passes.
  * restricted -> refused by this gate. Restricted means "a separate
                  explicit decision is required"; this gate cannot
                  grant it.
  * blocked    -> refused.
  * no entry   -> refused. An unrecorded dataset is not eligible.

Library use:
  from dataset_eligibility import assert_eligible, EligibilityError
  assert_eligible(record_path, "NBA", "2026-2027")   # passes
  assert_eligible(record_path, "NBA", "2025-2026")   # raises

CLI use (exit 0 = eligible, 1 = refused, 2 = record unreadable):
  python3 dataset_eligibility.py \
      --record <path-to-dataset_eligibility.json> \
      --sport NBA --season 2026-2027
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

STATUSES = ("eligible", "restricted", "blocked")


class EligibilityError(Exception):
    """A dataset was refused as eligible input."""


def load_record(path) -> dict:
    record = json.loads(Path(path).read_text())
    if not isinstance(record.get("datasets"), list):
        raise EligibilityError(
            f"{path}: not a dataset eligibility record "
            "(no 'datasets' list)")
    return record


def find_entry(record: dict, sport: str, season) -> dict | None:
    for entry in record.get("datasets") or []:
        if entry.get("sport") == sport \
                and str(entry.get("season")) == str(season):
            return entry
    return None


def check_eligible(record: dict, sport: str, season) -> dict:
    """Return the entry iff the dataset is eligible; else raise."""
    entry = find_entry(record, sport, season)
    if entry is None:
        raise EligibilityError(
            f"{sport} {season}: no eligibility record — an "
            "unrecorded dataset is not eligible input")
    status = entry.get("status")
    if status not in STATUSES:
        raise EligibilityError(
            f"{sport} {season}: record carries unknown status "
            f"{status!r} — refusing")
    if status != "eligible":
        raise EligibilityError(
            f"{sport} {season}: status is {status} — "
            f"{entry.get('reason', 'no reason recorded')}")
    return entry


def assert_eligible(record_path, sport: str, season) -> dict:
    """Load the record at `record_path` and assert eligibility."""
    return check_eligible(load_record(record_path), sport, season)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--record", required=True,
                        help="path to dataset_eligibility.json")
    parser.add_argument("--sport", required=True)
    parser.add_argument("--season", required=True)
    args = parser.parse_args(argv)
    try:
        record = load_record(args.record)
    except (OSError, json.JSONDecodeError, EligibilityError) as exc:
        print(json.dumps({"sport": args.sport, "season": args.season,
                          "eligible": False,
                          "error": f"record unreadable: {exc}"}))
        return 2
    try:
        entry = check_eligible(record, args.sport, args.season)
    except EligibilityError as exc:
        print(json.dumps({"sport": args.sport, "season": args.season,
                          "eligible": False, "error": str(exc)}))
        return 1
    print(json.dumps({"sport": args.sport, "season": args.season,
                      "eligible": True, "status": entry["status"],
                      "validation_run_id": entry.get(
                          "validation_run_id"),
                      "validated_at": entry.get("validated_at")}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
