"""Unit tests for gapfill_injuries_nba — the Sage Gap-Filler's first
collector (NBA official injury report).

The parser tests run against a REAL recorded report (Phase 0
fixture discipline from the Nov 16 spec): the word coordinates of
the league's actual 2026-11-21 12:45 AM report, frozen under
test_fixtures/. Everything else (keying, expiry, provenance) uses
small hand-built inputs — formula checks only, never a validation
basis.
"""

import json
import unittest
from datetime import datetime, timezone
from pathlib import Path

import gapfill_injuries_nba as gf

FIXTURE = (Path(__file__).parent / "test_fixtures"
           / "nba_injury_report_2026-11-21_0045_words.json")


def _fixture_rows():
    words = json.loads(FIXTURE.read_text())["words"]
    rows, stats = gf.parse_report(words)
    return rows, stats


class FixtureParseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.rows, cls.stats = _fixture_rows()
        cls.by_name = {}
        for r in cls.rows:
            cls.by_name.setdefault(
                gf.report_name_to_display(r["player_name"]), r)

    def test_report_is_substantial(self):
        # The frozen report holds exactly 51 player rows (the
        # fixture's own status-word count); every one must parse.
        self.assertEqual(len(self.rows), 51)
        self.assertEqual(self.stats["anchors"], 51)
        self.assertEqual(self.stats["dropped_no_status"], 0)

    def test_simple_row(self):
        r = self.by_name["Ousmane Dieng"]
        self.assertEqual(r["status"], "Out")
        self.assertEqual(r["team"], "Milwaukee Bucks")
        self.assertEqual(r["matchup"], "MIL@PHI")
        self.assertEqual(r["game_date"], "11/21/2026")
        self.assertEqual(r["reason"],
                         "Injury/Illness - Left Finger Fracture")

    def test_wrapped_reason_reassembled(self):
        # The reason cell wraps and is vertically centered: its
        # first line prints ABOVE the player row, its last BELOW.
        r = self.by_name["Dominick Barlow"]
        self.assertEqual(r["status"], "Probable")
        self.assertEqual(r["reason"],
                         "Injury/Illness - Low Back Stress Reaction")
        r2 = self.by_name["Ariel Hukporti"]
        self.assertEqual(
            r2["reason"],
            "Injury/Illness - Right Achilles Tendon Rupture / Tear")

    def test_carry_forward_context(self):
        r = self.by_name["Deni Avdija"]
        self.assertEqual(r["team"], "Portland Trail Blazers")
        self.assertEqual(r["matchup"], "POR@NYK")
        self.assertEqual(r["game_date"], "11/21/2026")
        self.assertEqual(r["game_time"], "07:30 (ET)")

    def test_all_statuses_in_vocabulary(self):
        for r in self.rows:
            self.assertIn(r["status"], gf.STATUSES)


def _w(p, y, x, t):
    return {"p": p, "y": y, "x": x, "t": t}


# Header row calibrating the Player column edge at x=425 — the
# Nov 30, 2026 layout, under which the footer's page number
# (x=417.9) falls INSIDE the Team cell.
_HEADER_425 = [
    _w(0, 50.0, 23.1, "Game"), _w(0, 50.0, 60.0, "Date"),
    _w(0, 50.0, 119.6, "Game"), _w(0, 50.0, 160.0, "Time"),
    _w(0, 50.0, 200.0, "Matchup"), _w(0, 50.0, 264.2, "Team"),
    _w(0, 50.0, 425.0, "Player"), _w(0, 50.0, 470.0, "Name"),
    _w(0, 50.0, 585.7, "Current"), _w(0, 50.0, 630.0, "Status"),
    _w(0, 50.0, 666.1, "Reason"),
]


class PageFurnitureTests(unittest.TestCase):
    def test_page_footer_does_not_poison_team(self):
        # Regression (Nov 30, 2026 report): the "Page 2 of 10"
        # footer updated the carry-forward team to "Page 2" and
        # every later row of the block inherited it (24 published
        # records, incl. Wembanyama's team block on a later page).
        words = list(_HEADER_425) + [
            _w(0, 100.0, 23.1, "11/30/2026"),
            _w(0, 100.0, 119.6, "07:30"), _w(0, 100.0, 150.0, "(ET)"),
            _w(0, 100.0, 200.0, "SAS@MIL"),
            _w(0, 100.0, 264.2, "San"), _w(0, 100.0, 290.0, "Antonio"),
            _w(0, 100.0, 340.0, "Spurs"),
            _w(0, 100.0, 425.0, "Wembanyama,"),
            _w(0, 100.0, 500.0, "Victor"),
            _w(0, 100.0, 585.7, "Out"),
            _w(0, 100.0, 666.1, "Injury/Illness"),
            # page footer, exactly as pdftotext places it
            _w(0, 112.0, 396.0, "Page"), _w(0, 112.0, 417.9, "2"),
            _w(0, 112.0, 425.2, "of"), _w(0, 112.0, 435.8, "10"),
            # next page: continuation row, team carried forward
            _w(1, 100.0, 425.0, "Harper,"), _w(1, 100.0, 480.0, "Dylan"),
            _w(1, 100.0, 585.7, "Out"),
            _w(1, 100.0, 666.1, "Injury/Illness"),
        ]
        rows, stats = gf.parse_report(words)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["team"], "San Antonio Spurs")
        self.assertEqual(rows[1]["team"], "San Antonio Spurs")
        self.assertEqual(stats["dropped_no_status"], 0)

    def test_la_clippers_normalized_to_registry_name(self):
        # The report prints "LA Clippers"; the registry's canonical
        # name is "Los Angeles Clippers".
        words = list(_HEADER_425) + [
            _w(0, 100.0, 119.6, "09:00"), _w(0, 100.0, 150.0, "(ET)"),
            _w(0, 100.0, 200.0, "LAC@PHX"),
            _w(0, 100.0, 264.2, "LA"), _w(0, 100.0, 278.0, "Clippers"),
            _w(0, 100.0, 425.0, "Beal,"), _w(0, 100.0, 450.0, "Bradley"),
            _w(0, 100.0, 585.7, "Out"),
            _w(0, 100.0, 666.1, "Injury/Illness"),
        ]
        rows, _ = gf.parse_report(words)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["team"], "Los Angeles Clippers")


class KeyingTests(unittest.TestCase):
    def setUp(self):
        self.index = {
            "nikola jokic": [{"player_id": "plyr-0001",
                              "full_name": "Nikola Jokic",
                              "current_team": "Denver Nuggets"}],
            "sam smith": [
                {"player_id": "plyr-0002", "full_name": "Sam Smith",
                 "current_team": "Miami Heat"},
                {"player_id": "plyr-0003", "full_name": "Sam Smith",
                 "current_team": "Denver Nuggets"}],
        }

    def test_unique_name_keys(self):
        rec, reason = gf.key_row(
            {"player_name": "Jokic, Nikola", "team": "Denver Nuggets"},
            self.index)
        self.assertEqual(rec["player_id"], "plyr-0001")
        self.assertIsNone(reason)

    def test_team_disambiguates(self):
        rec, _ = gf.key_row(
            {"player_name": "Smith, Sam", "team": "Miami Heat"},
            self.index)
        self.assertEqual(rec["player_id"], "plyr-0002")

    def test_unknown_staged(self):
        rec, reason = gf.key_row(
            {"player_name": "Ghost, Gary", "team": "Nowhere"},
            self.index)
        self.assertIsNone(rec)
        self.assertEqual(reason, "no_registry_match")

    def test_alias_full_first_name_keys(self):
        # The report prints "Christopher Cenac Jr."; the registry holds
        # the diminutive "Chris Cenac Jr." (plyr-0016). The explicit
        # alias in normalize_name keys the report row to him.
        index = dict(self.index)
        index["chris cenac"] = [{"player_id": "plyr-0016",
                                 "full_name": "Chris Cenac Jr.",
                                 "current_team": "Boston Celtics"}]
        rec, reason = gf.key_row(
            {"player_name": "Cenac Jr., Christopher",
             "team": "Boston Celtics"}, index)
        self.assertEqual(rec["player_id"], "plyr-0016")
        self.assertIsNone(reason)

    def test_alias_registry_form_still_keys(self):
        index = dict(self.index)
        index["chris cenac"] = [{"player_id": "plyr-0016",
                                 "full_name": "Chris Cenac Jr.",
                                 "current_team": "Boston Celtics"}]
        rec, _ = gf.key_row(
            {"player_name": "Cenac Jr., Chris", "team": "Boston Celtics"},
            index)
        self.assertEqual(rec["player_id"], "plyr-0016")

    def test_alias_is_exact_not_fuzzy(self):
        # Another Christopher must not be swept into the Cenac alias.
        rec, reason = gf.key_row(
            {"player_name": "Paul, Christopher", "team": "Boston Celtics"},
            self.index)
        self.assertIsNone(rec)
        self.assertEqual(reason, "no_registry_match")


class RecordTests(unittest.TestCase):
    def test_expiry_is_game_start_plus_two_hours(self):
        # The report prints no meridiem; NBA tips are PM. 7:30 PM ET on
        # 11/21 (EST, UTC-5) is 00:30 UTC on 11/22. (This test previously
        # asserted the AM reading, 12:30 UTC — it encoded the bug that
        # expired game-day records ~12 hours early.)
        start = gf.game_start_utc("11/21/2026", "07:30 (ET)")
        self.assertEqual(start, datetime(2026, 11, 22, 0, 30,
                                         tzinfo=timezone.utc))

    def test_bare_times_read_as_pm(self):
        # Afternoon tip: 3:30 PM ET = 20:30 UTC.
        self.assertEqual(
            gf.game_start_utc("11/22/2026", "03:30 (ET)"),
            datetime(2026, 11, 22, 20, 30, tzinfo=timezone.utc))
        # Noon tip: 12:30 PM ET = 17:30 UTC.
        self.assertEqual(
            gf.game_start_utc("11/22/2026", "12:30 (ET)"),
            datetime(2026, 11, 22, 17, 30, tzinfo=timezone.utc))

    def test_provenance_complete(self):
        rows = [{"game_date": "11/21/2026", "game_time": "07:30 (ET)",
                 "matchup": "DEN@MIA", "team": "Denver Nuggets",
                 "player_name": "Jokic, Nikola", "status": "Out",
                 "reason": "Injury/Illness - Rest"}]
        index = {"nikola jokic": [{"player_id": "plyr-0001",
                                   "full_name": "Nikola Jokic",
                                   "current_team": "Denver Nuggets"}]}
        published, staged = gf.build_records(
            rows, index, "https://ak-static.cms.nba.com/x.pdf",
            datetime(2026, 11, 21, 0, 0, tzinfo=timezone.utc), None)
        self.assertEqual(len(published), 1)
        self.assertEqual(staged, [])
        prov = published[0]["provenance"]
        for field in ("origin", "source_name", "source_url",
                      "fetched_at", "collector", "classification",
                      "expires_at", "supersedes"):
            self.assertIn(field, prov)
        self.assertEqual(prov["origin"], "collected")
        self.assertEqual(prov["classification"], "Historical")
        self.assertTrue(published[0]["collected"])
        self.assertEqual(published[0]["reason_category"],
                         "Injury/Illness")

    def test_latest_url_wins(self):
        html = ('<a href="https://ak-static.cms.nba.com/referee/injury/'
                'Injury-Report_2026-11-21_12_15AM.pdf">a</a>'
                '<a href="https://ak-static.cms.nba.com/referee/injury/'
                'Injury-Report_2026-11-21_12_45AM.pdf">b</a>'
                '<a href="https://ak-static.cms.nba.com/referee/injury/'
                'Injury-Report_2026-11-20_11_30PM.pdf">c</a>')
        self.assertTrue(gf.find_latest_report_url(html)
                        .endswith("12_45AM.pdf"))


if __name__ == "__main__":
    unittest.main()


class NotYetSubmittedTests(unittest.TestCase):
    # Regression (2026-12-24 12:15 AM report): the Christmas Day
    # slate listed all 10 teams as NOT YET SUBMITTED with no player
    # rows. The collector reported a parse failure and left the
    # previous (expired) layer in place. A not-yet-submitted team
    # is a legitimate, explicit state -- never a failure, and
    # never "no injuries".
    def _not_yet(self, y, team_words):
        words = [_w(0, y, 264.2 + 30 * i, t)
                 for i, t in enumerate(team_words)]
        words += [_w(0, y, 667.1, "NOT"), _w(0, y, 687.3, "YET"),
                  _w(0, y, 704.2, "SUBMITTED")]
        return words

    def test_all_teams_not_yet_submitted(self):
        words = list(_HEADER_425) + [
            _w(0, 100.0, 23.1, "12/25/2026"),
            _w(0, 100.0, 119.6, "12:00"), _w(0, 100.0, 150.0, "(ET)"),
            _w(0, 100.0, 200.0, "SAS@NYK"),
        ] + self._not_yet(100.0, ["San", "Antonio", "Spurs"]) \
          + self._not_yet(123.0, ["New", "York", "Knicks"])
        rows, stats = gf.parse_report(words)
        self.assertEqual(rows, [])
        self.assertEqual(
            [t["team"] for t in stats["not_yet_submitted"]],
            ["San Antonio Spurs", "New York Knicks"])
        self.assertEqual(stats["not_yet_submitted"][0]["matchup"],
                         "SAS@NYK")
        self.assertEqual(stats["dropped_no_status"], 0)

    def test_mixed_submitted_and_not_yet(self):
        words = list(_HEADER_425) + [
            _w(0, 100.0, 23.1, "12/25/2026"),
            _w(0, 100.0, 119.6, "12:00"), _w(0, 100.0, 150.0, "(ET)"),
            _w(0, 100.0, 200.0, "SAS@NYK"),
            _w(0, 100.0, 264.2, "San"), _w(0, 100.0, 290.0, "Antonio"),
            _w(0, 100.0, 340.0, "Spurs"),
            _w(0, 100.0, 425.0, "Wembanyama,"),
            _w(0, 100.0, 500.0, "Victor"),
            _w(0, 100.0, 585.7, "Out"),
            _w(0, 100.0, 666.1, "Injury/Illness"),
        ] + self._not_yet(123.0, ["New", "York", "Knicks"])
        rows, stats = gf.parse_report(words)
        self.assertEqual(len(rows), 1)
        self.assertEqual(
            [t["team"] for t in stats["not_yet_submitted"]],
            ["New York Knicks"])
