"""Tests for provenance hoisting (player_game_logs, Dec 5, 2026):
the collected layer's per-game provenance blocks are stored hoisted
to document level on disk and expanded back on load, exactly
reversibly, with conservative fallbacks for any player whose blocks
are not uniform.
"""

import copy
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from player_game_logs import (
    GAME_PROVENANCE_KEY, GameLogStore, expand_game_provenance,
    hoist_game_provenance)


def _prov(url, **overrides):
    block = {
        "origin": "collected",
        "source_name": "MLB Stats API",
        "source_url": url,
        "fetched_at": "2026-12-05T10:26:39+00:00",
        "collector": "gapfill_stats_mlb",
        "classification": "Historical",
        "expires_at": "2026-12-06T22:26:39+00:00",
        "supersedes": None,
    }
    block.update(overrides)
    return block


def _game(game_id, url, **prov_overrides):
    return {"game_id": game_id, "date": "2026-03-26",
            "season": "2026", "team": "Cincinnati Reds",
            "stats": {"hits": 2.0}, "collected": True,
            "provenance": _prov(url, **prov_overrides)}


URL_A = "https://example.test/people/1/stats?group=hitting"
URL_B = "https://example.test/people/2/stats?group=pitching"
URL_B2 = "https://example.test/people/2/stats?group=hitting"


def _doc():
    return {
        "kind": "collected-game-logs", "league": "MLB",
        "season": "2026", "classification": "Historical",
        "collected": True,
        "players": {
            "plyr-a": {"mlb_id": 1, "full_name": "A", "games": [
                _game("g1", URL_A), _game("g2", URL_A)]},
            "plyr-b": {"mlb_id": 2, "full_name": "B", "games": [
                _game("g3", URL_B)]},
            "plyr-empty": {"mlb_id": 3, "full_name": "C",
                           "games": []},
        },
        "counts": {"games_published": 3},
    }


class HoistExpandTests(unittest.TestCase):

    def test_round_trip_is_identity_and_input_untouched(self):
        doc = _doc()
        reference = copy.deepcopy(doc)
        hoisted = hoist_game_provenance(doc)
        self.assertEqual(doc, reference)
        self.assertEqual(expand_game_provenance(hoisted), reference)

    def test_hoisted_shape(self):
        hoisted = hoist_game_provenance(_doc())
        block = hoisted[GAME_PROVENANCE_KEY]
        self.assertEqual(block["shared"]["origin"], "collected")
        self.assertEqual(block["shared"]["collector"],
                         "gapfill_stats_mlb")
        self.assertNotIn("source_url", block["shared"])
        self.assertEqual(block["by_player"]["plyr-a"],
                         {"source_url": URL_A})
        self.assertEqual(block["by_player"]["plyr-b"],
                         {"source_url": URL_B})
        self.assertNotIn("plyr-empty", block["by_player"])
        for rec in hoisted["players"].values():
            for game in rec["games"]:
                self.assertNotIn("provenance", game)
        # Non-provenance content rides along untouched.
        self.assertEqual(hoisted["counts"], {"games_published": 3})
        self.assertEqual(hoisted["players"]["plyr-a"]["full_name"],
                         "A")

    def test_differing_remainder_player_is_not_hoisted(self):
        doc = _doc()
        doc["players"]["plyr-b"]["games"].append(
            _game("g4", URL_B2))
        hoisted = hoist_game_provenance(doc)
        block = hoisted[GAME_PROVENANCE_KEY]
        self.assertIn("plyr-a", block["by_player"])
        self.assertNotIn("plyr-b", block["by_player"])
        for game in hoisted["players"]["plyr-b"]["games"]:
            self.assertIn("provenance", game)
        self.assertEqual(expand_game_provenance(hoisted), doc)

    def test_player_with_a_blockless_game_is_not_hoisted(self):
        doc = _doc()
        bare = _game("g9", URL_A)
        del bare["provenance"]
        doc["players"]["plyr-a"]["games"].append(bare)
        hoisted = hoist_game_provenance(doc)
        self.assertNotIn("plyr-a",
                         hoisted[GAME_PROVENANCE_KEY]["by_player"])
        self.assertEqual(expand_game_provenance(hoisted), doc)

    def test_extra_field_rides_in_the_remainder(self):
        doc = _doc()
        for game in doc["players"]["plyr-a"]["games"]:
            game["provenance"]["source_urls"] = [URL_A, URL_B]
        hoisted = hoist_game_provenance(doc)
        self.assertEqual(
            hoisted[GAME_PROVENANCE_KEY]["by_player"]["plyr-a"],
            {"source_url": URL_A, "source_urls": [URL_A, URL_B]})
        self.assertEqual(expand_game_provenance(hoisted), doc)

    def test_no_provenance_anywhere_is_a_no_op(self):
        doc = {"version": 1, "league": "NBA", "players": {
            "p": {"games": [{"game_id": 1, "stats": {}}]}}}
        hoisted = hoist_game_provenance(doc)
        self.assertNotIn(GAME_PROVENANCE_KEY, hoisted)
        self.assertEqual(hoisted, doc)
        self.assertEqual(expand_game_provenance(doc), doc)

    def test_expand_keeps_a_per_game_override_verbatim(self):
        hoisted = hoist_game_provenance(_doc())
        override = _prov(URL_B, collector="someone_else")
        hoisted["players"]["plyr-a"]["games"][0]["provenance"] = \
            override
        expanded = expand_game_provenance(hoisted)
        self.assertEqual(
            expanded["players"]["plyr-a"]["games"][0]["provenance"],
            override)
        self.assertEqual(
            expanded["players"]["plyr-a"]["games"][1]["provenance"],
            _prov(URL_A))

    def test_hoist_is_idempotent(self):
        once = hoist_game_provenance(_doc())
        twice = hoist_game_provenance(copy.deepcopy(once))
        self.assertEqual(twice, once)


class StorePersistenceTests(unittest.TestCase):

    def _store_doc(self):
        doc = _doc()
        # GameLogStore documents carry the standard store keys.
        return {"version": 1, "classification": "Historical",
                "league": "MLB",
                "coverage": {"season": "2026", "seasons": ["2026"]},
                "players": doc["players"]}

    def test_save_split_writes_hoisted_and_load_restores(self):
        doc = self._store_doc()
        with tempfile.TemporaryDirectory() as tmp:
            store = GameLogStore(copy.deepcopy(doc))
            written = store.save_split(tmp)
            # Season file only: the plain-name alias is NBA-only
            # (restored Dec 18, 2026; scoped by Isaac's ruling,
            # Dec 19, 2026 — the app fetches only game_logs_NBA.json).
            self.assertEqual(len(written), 1)
            season_file = next(p for p in written
                               if p.name == "game_logs_MLB_2026.json")
            on_disk = json.loads(season_file.read_text())
            self.assertIn(GAME_PROVENANCE_KEY, on_disk)
            for rec in on_disk["players"].values():
                for game in rec["games"]:
                    self.assertNotIn("provenance", game)
            loaded = GameLogStore.load_split(tmp, "MLB")
            self.assertEqual(loaded.document, doc)
            # The byte-identical discipline survives the hoist: a
            # load -> save cycle writes nothing.
            self.assertEqual(loaded.save_split(tmp), [])

    def test_single_file_save_load_round_trip(self):
        doc = self._store_doc()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "one.json"
            GameLogStore(copy.deepcopy(doc)).save(path)
            on_disk = json.loads(path.read_text())
            self.assertIn(GAME_PROVENANCE_KEY, on_disk)
            self.assertEqual(GameLogStore.load(path).document, doc)


if __name__ == "__main__":
    unittest.main()
