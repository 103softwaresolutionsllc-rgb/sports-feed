"""Tests for props_nightly_enrollment's pure logic: season-window
resolution against the SHIPPED config, and the zero-advance
explanation check. The collection steps themselves are exercised by
the nightly run, not by unit tests (they fetch live sources).
"""

import json
import unittest
from datetime import date
from pathlib import Path

import props_nightly_enrollment as enr

CONFIG = enr.load_config(enr.DEFAULT_CONFIG)


class TestResolveMode(unittest.TestCase):
    def test_nfl_in_season_dec_2026(self):
        info = enr.resolve_mode(CONFIG["leagues"]["NFL"],
                                date(2026, 12, 1))
        self.assertEqual(info["mode"], "in_season")
        self.assertEqual(info["window"]["season"], "2026")

    def test_nfl_off_season_spring_2027(self):
        info = enr.resolve_mode(CONFIG["leagues"]["NFL"],
                                date(2027, 4, 1))
        self.assertEqual(info["mode"], "off_season")
        self.assertEqual(info["window"]["season"], "2026")
        self.assertEqual(info["next_window"]["season"], "2027")

    def test_nfl_window_boundaries(self):
        cfg = CONFIG["leagues"]["NFL"]
        self.assertEqual(
            enr.resolve_mode(cfg, date(2026, 9, 3))["mode"],
            "in_season")
        self.assertEqual(
            enr.resolve_mode(cfg, date(2027, 2, 15))["mode"],
            "in_season")
        self.assertEqual(
            enr.resolve_mode(cfg, date(2027, 2, 16))["mode"],
            "off_season")

    def test_mlb_off_season_dec_2026(self):
        info = enr.resolve_mode(CONFIG["leagues"]["MLB"],
                                date(2026, 12, 1))
        self.assertEqual(info["mode"], "off_season")
        self.assertEqual(info["window"]["season"], 2026)
        self.assertEqual(info["next_window"]["season"], 2027)

    def test_mlb_in_season_june_2026(self):
        info = enr.resolve_mode(CONFIG["leagues"]["MLB"],
                                date(2026, 6, 15))
        self.assertEqual(info["mode"], "in_season")
        self.assertEqual(info["window"]["season"], 2026)

    def test_unconfigured_period_fails_loud(self):
        with self.assertRaises(ValueError):
            enr.resolve_mode(CONFIG["leagues"]["MLB"],
                             date(2025, 6, 1))
        with self.assertRaises(ValueError):
            enr.resolve_mode({"windows": []}, date(2026, 12, 1))


class TestZeroAdvance(unittest.TestCase):
    def test_nfl_monday_newest_explains_wednesday_zero(self):
        explained, _ = enr.zero_advance_explained(
            "NFL", "2026-11-30", date(2026, 12, 2))
        self.assertTrue(explained)

    def test_nfl_stale_newest_unexplained(self):
        explained, why = enr.zero_advance_explained(
            "NFL", "2026-11-20", date(2026, 12, 1))
        self.assertFalse(explained)
        self.assertIn("freeze signature", why)

    def test_mlb_all_star_break_explained(self):
        explained, _ = enr.zero_advance_explained(
            "MLB", "2026-07-12", date(2026, 7, 17))
        self.assertTrue(explained)

    def test_no_games_at_all_unexplained(self):
        explained, _ = enr.zero_advance_explained(
            "NFL", None, date(2026, 12, 1))
        self.assertFalse(explained)


class TestLastJson(unittest.TestCase):
    def test_extracts_trailing_report(self):
        out = 'progress line\n{"a": 1}\n{"status": "ok", "n": 2}\n'
        self.assertEqual(enr._last_json(out),
                         {"status": "ok", "n": 2})

    def test_no_json(self):
        self.assertIsNone(enr._last_json("nothing here\n"))


if __name__ == "__main__":
    unittest.main()
