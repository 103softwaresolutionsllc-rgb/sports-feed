"""Tests for dataset_eligibility — the eligibility gate.

The fixture mirrors the statuses recorded in the real
data/intelligence/dataset_eligibility.json on Dec 1, 2026 (Wave 1
evidence): current-season NBA/NHL eligible, prior-season NBA/NHL
blocked for team-stamp corruption, NFL 2026 eligible after the U6
repair, NFL 2025 and MLB 2026 restricted. A second test class runs
the same assertions against the REAL record in the data worktree
when it is present in this checkout (skipped when absent), so the
shipped record itself is exercised, not just its mirror.
"""

import json
import tempfile
import unittest
from pathlib import Path

import dataset_eligibility as de

FIXTURE = {
    "schema": {"record": "dataset_eligibility", "version": 1},
    "datasets": [
        {"sport": "NBA", "season": "2026-2027", "status": "eligible",
         "reason": "fixture", "validation_run_id": "fixture",
         "validated_at": "2026-12-01"},
        {"sport": "NBA", "season": "2025-2026", "status": "blocked",
         "reason": "team-stamp corruption", "validation_run_id": "fixture",
         "validated_at": "2026-12-01"},
        {"sport": "NHL", "season": "20262027", "status": "eligible",
         "reason": "fixture", "validation_run_id": "fixture",
         "validated_at": "2026-12-01"},
        {"sport": "NHL", "season": "20252026", "status": "blocked",
         "reason": "team-stamp corruption", "validation_run_id": "fixture",
         "validated_at": "2026-12-01"},
        {"sport": "NFL", "season": "2026", "status": "eligible",
         "reason": "fixture", "validation_run_id": "fixture",
         "validated_at": "2026-12-01"},
        {"sport": "NFL", "season": "2025", "status": "restricted",
         "reason": "not independently validated",
         "validation_run_id": "fixture", "validated_at": "2026-12-01"},
        {"sport": "MLB", "season": "2026", "status": "restricted",
         "reason": "not independently validated",
         "validation_run_id": "fixture", "validated_at": "2026-12-01"},
    ],
}

REAL_RECORD = (Path.home() / "workspace" / "sports-feed-data-wt" /
               "data" / "intelligence" / "dataset_eligibility.json")


class GateSemantics:
    record = None

    def test_current_nba_accepted(self):
        entry = de.check_eligible(self.record, "NBA", "2026-2027")
        self.assertEqual(entry["status"], "eligible")

    def test_corrupt_prior_nba_refused(self):
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "NBA", "2025-2026")

    def test_corrupt_prior_nhl_refused(self):
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "NHL", "20252026")

    def test_restricted_refused_by_gate(self):
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "NFL", "2025")
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "MLB", "2026")

    def test_unrecorded_refused(self):
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "NBA", "2024-2025")
        with self.assertRaises(de.EligibilityError):
            de.check_eligible(self.record, "WNBA", "2026")


class TestGateOnFixture(GateSemantics, unittest.TestCase):
    record = FIXTURE


@unittest.skipUnless(REAL_RECORD.exists(),
                     "real eligibility record not in this checkout")
class TestGateOnRealRecord(GateSemantics, unittest.TestCase):
    record = de.load_record(REAL_RECORD) if REAL_RECORD.exists() \
        else None


class TestRecordLoading(unittest.TestCase):
    def test_assert_eligible_round_trip(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "dataset_eligibility.json"
            path.write_text(json.dumps(FIXTURE))
            entry = de.assert_eligible(path, "NFL", "2026")
            self.assertEqual(entry["sport"], "NFL")
            with self.assertRaises(de.EligibilityError):
                de.assert_eligible(path, "NBA", "2025-2026")

    def test_malformed_record_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "bad.json"
            path.write_text(json.dumps({"nope": True}))
            with self.assertRaises(de.EligibilityError):
                de.load_record(path)


if __name__ == "__main__":
    unittest.main()
