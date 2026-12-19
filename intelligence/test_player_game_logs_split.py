"""Tests for the split-by-season game-log layout (player_game_logs,
Dec 5, 2026): partition/merge conservation, the home-season rule for
season-less records, staging exclusion in discovery, and the
changed-only write discipline of save_split.
"""

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from player_game_logs import (
    GameLogStore, discover_game_log_seasons, game_log_path,
    merge_documents, split_document)


def _entry(game_id, date, season, points=10):
    return {"game_id": game_id, "date": date, "season": season,
            "team": "Boston Celtics", "stats": {"points": points}}


def _doc():
    return {
        "version": 1, "classification": "Historical", "league": "NBA",
        "coverage": {"season": "2026-2027",
                     "seasons": ["2025-2026", "2026-2027"],
                     "source": "espn-fallback", "as_of": "2026-12-05"},
        "players": {
            "plyr-0001": {"games": [
                _entry(1, "2025-11-01", "2025-2026"),
                _entry(2, "2026-11-01", "2026-2027"),
                _entry(3, "2026-11-03", "2026-2027", points=22),
            ]},
            "plyr-0002": {"games": [
                _entry(4, "2025-12-01", "2025-2026"),
            ]},
            # A rostered slot with no games: no season signal.
            "plyr-0003": {"games": []},
        },
    }


class SplitDocumentTests(unittest.TestCase):
    def test_partition_conserves_every_game_exactly_once(self):
        parts = split_document(_doc())
        self.assertEqual(sorted(parts), ["2025-2026", "2026-2027"])
        total = sum(len(rec["games"])
                    for part in parts.values()
                    for rec in part["players"].values())
        self.assertEqual(total, 4)
        p1_old = parts["2025-2026"]["players"]["plyr-0001"]["games"]
        self.assertEqual([g["game_id"] for g in p1_old], [1])
        p1_new = parts["2026-2027"]["players"]["plyr-0001"]["games"]
        self.assertEqual([g["game_id"] for g in p1_new], [2, 3])
        # Records are partitioned, never altered.
        self.assertEqual(p1_new[1], _entry(3, "2026-11-03",
                                           "2026-2027", points=22))

    def test_zero_game_player_filed_under_home_season(self):
        parts = split_document(_doc())
        self.assertIn("plyr-0003", parts["2026-2027"]["players"])
        self.assertNotIn("plyr-0003", parts["2025-2026"]["players"])

    def test_coverage_narrowed_per_file(self):
        parts = split_document(_doc())
        cov = parts["2025-2026"]["coverage"]
        self.assertEqual(cov["season"], "2025-2026")
        self.assertEqual(cov["seasons"], ["2025-2026"])
        self.assertEqual(cov["source"], "espn-fallback")

    def test_merge_restores_the_store(self):
        doc = _doc()
        merged = merge_documents(
            [split_document(doc)[s] for s in ("2025-2026",
                                              "2026-2027")])
        self.assertEqual(merged["players"], doc["players"])
        self.assertEqual(merged["coverage"]["seasons"],
                         ["2025-2026", "2026-2027"])
        self.assertEqual(merged["coverage"]["season"], "2026-2027")
        self.assertEqual(merged["coverage"]["as_of"], "2026-12-05")

    def test_empty_store_with_coverage_season_still_files(self):
        # The fanout driver's coverage stamp must survive even when
        # no game has landed yet.
        doc = {"version": 1, "classification": "Historical",
               "league": "NBA", "players": {},
               "coverage": {"season": "2026-2027"}}
        parts = split_document(doc)
        self.assertEqual(sorted(parts), ["2026-2027"])
        self.assertEqual(parts["2026-2027"]["players"], {})


class SplitPersistenceTests(unittest.TestCase):
    def test_round_trip_and_changed_only_writes(self):
        store = GameLogStore(_doc())
        with tempfile.TemporaryDirectory() as tmp:
            props = Path(tmp)
            written = store.save_split(props)
            self.assertEqual(
                sorted(p.name for p in written),
                ["game_logs_NBA.json",
                 "game_logs_NBA_2025-2026.json",
                 "game_logs_NBA_2026-2027.json"])
            # Nothing changed: a second save writes nothing.
            self.assertEqual(store.save_split(props), [])
            loaded = GameLogStore.load_split(props, "NBA")
            self.assertEqual(loaded.document["players"],
                             store.document["players"])
            self.assertEqual(loaded.games_count("plyr-0001"), 3)
            # One new game in one season rewrites that season's file
            # plus the plain-name alias (the merged document changed).
            store.append_game("plyr-0002",
                              _entry(5, "2026-11-05", "2026-2027"))
            written = store.save_split(props)
            self.assertEqual(sorted(p.name for p in written),
                             ["game_logs_NBA.json",
                              "game_logs_NBA_2026-2027.json"])

    def test_discovery_excludes_staging(self):
        with tempfile.TemporaryDirectory() as tmp:
            d = Path(tmp)
            (d / "game_logs_NHL_20262027.json").write_text("{}")
            (d / "game_logs_NHL_20252026.json").write_text("{}")
            (d / "game_logs_NHL_staging.json").write_text("{}")
            (d / "game_logs_NBA_2026-2027.json").write_text("{}")
            self.assertEqual(discover_game_log_seasons(d, "NHL"),
                             ["20252026", "20262027"])
            self.assertEqual(
                game_log_path(d, "NHL", "20262027").name,
                "game_logs_NHL_20262027.json")

    def test_load_split_missing_store_raises(self):
        with tempfile.TemporaryDirectory() as tmp:
            with self.assertRaises(FileNotFoundError):
                GameLogStore.load_split(Path(tmp), "NBA")
            store = GameLogStore.load_split_or_empty(Path(tmp), "NBA")
            self.assertEqual(store.document["players"], {})


if __name__ == "__main__":
    unittest.main()
