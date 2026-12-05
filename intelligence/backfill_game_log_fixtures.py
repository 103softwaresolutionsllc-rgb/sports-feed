"""backfill_game_log_fixtures.py — Wave 1 U1 (Dec 1, 2026): stamp
opponent + home onto existing game-log entries from verified
fixture sources.

The props game-log stores were built without fixture identity:
entries carry {game_id, date, season, team, stats} and nothing
about the other team or the venue. The collectors now stamp both
fields at collection time (ESPN gamelog meta; MLB isHome + the
collected layer's opponent; NHL home_road + opponent). This tool
backfills the EXISTING stores, league by league, from the fixture
source that attests each league's games:

  NBA / NFL — ESPN team schedules (site.api.espn.com), the same
    service whose gamelogs the entries came from; team names are
    canonicalized through ESPN_NAME_ALIASES, the harvest's own map.
  MLB — the MLB Stats API schedule (statsapi.mlb.com), gameType R:
    gamePk -> home/away team names. (The collected layer's own
    opponent field agrees with this schedule on every entry —
    verified Dec 1, 2026 — but the schedule is the attesting
    source for both fields, including home, which the layer did
    not carry when it was built.)
  NHL — two sources, by season. 20262027: the collected layer
    itself (gapfill_stats_nhl), matched per (player_id, game_id)
    — it carries the opponent abbreviation and home_road for the
    player's own game. 20252026: the NHL club-schedule-season
    endpoint (api-web.nhle.com), game_id -> home/away
    abbreviations, resolved to full names through the collected
    layer's abbreviation map. The layer no longer retains
    20252026 (it is a current-season snapshot), which is why the
    second source exists.

Stamping rule (binding): an entry is stamped ONLY when its own
team stamp names one of the fixture's two teams; opponent is the
other team, home is (team == home team). An entry whose team
matches neither side is NOT stamped — its team stamp disagrees
with the fixture, and deriving fixture fields from a wrong team
would compound the error. Those entries are counted and reported
(team_mismatch), never repaired by this tool. Entries already
carrying opponent/home are verified against the fixture: agreement
counts as already_stamped; disagreement counts as a conflict and
is left untouched. Unresolvable game_ids count as no_fixture.

Nothing else about an entry is touched: stats, dates, seasons and
team stamps are preserved byte-for-byte in value (the store is
rewritten through GameLogStore.save, its own serializer).

CLI:
  python3 backfill_game_log_fixtures.py --data-root <path>
      [--league NBA|NFL|MLB|NHL|ALL] [--dry-run]
Prints a per-league JSON report.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from intelligence_harvest import (  # noqa: E402
    ESPN_NAME_ALIASES, urllib_transport)
from intelligence_espn_players import (  # noqa: E402
    ESPN_PLAYER_SPORTS, espn_team_ids)
from player_game_logs import (  # noqa: E402
    GameLogStore, discover_game_log_seasons, game_log_path)

ESPN_SCHEDULE = ("https://site.api.espn.com/apis/site/v2/sports/"
                 "{path}/teams/{tid}/schedule?season={season}")
MLB_SCHEDULE = ("https://statsapi.mlb.com/api/v1/schedule?sportId=1"
                "&startDate={start}&endDate={end}&gameType=R")
NHL_CLUB_SCHEDULE = ("https://api-web.nhle.com/v1/"
                     "club-schedule-season/{abbrev}/{season}")

ESPN_LEAGUES = {
    "NBA": ("basketball", ["2025-2026", "2026-2027"]),
    "NFL": ("american-football", ["2025", "2026"]),
}


def _get(url: str) -> dict:
    req = urllib.request.Request(url, headers={"User-Agent":
                                               "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.load(resp)


def _canon(name: str) -> str:
    return ESPN_NAME_ALIASES.get(name, name)


def espn_fixtures(sport: str, seasons: list[str]) -> dict:
    """game_id (str) -> {home_team, away_team} from ESPN schedules."""
    path = ESPN_PLAYER_SPORTS[sport]["path"]
    fixtures: dict[str, dict] = {}
    for season in seasons:
        sched_season = season.split("-")[-1]
        for _name, tid in espn_team_ids(sport, urllib_transport).items():
            doc = _get(ESPN_SCHEDULE.format(
                path=path, tid=tid, season=sched_season))
            for ev in doc.get("events") or []:
                comps = (ev.get("competitions") or [{}])[0] \
                    .get("competitors") or []
                names = {c.get("homeAway"):
                         (c.get("team") or {}).get("displayName")
                         for c in comps}
                home = names.get("home")
                away = names.get("away")
                if ev.get("id") and home and away:
                    fixtures[str(ev["id"])] = {
                        "home_team": _canon(home),
                        "away_team": _canon(away)}
            time.sleep(0.05)
    return fixtures


def mlb_fixtures() -> dict:
    """gamePk (str) -> {home_team, away_team}, 2026 regular season."""
    fixtures: dict[str, dict] = {}
    for start, end in [("2026-03-01", "2026-04-30"),
                       ("2026-05-01", "2026-06-30"),
                       ("2026-07-01", "2026-08-31"),
                       ("2026-09-01", "2026-09-30")]:
        doc = _get(MLB_SCHEDULE.format(start=start, end=end))
        for day in doc.get("dates") or []:
            for gm in day.get("games") or []:
                fixtures[str(gm["gamePk"])] = {
                    "home_team": gm["teams"]["home"]["team"]["name"],
                    "away_team": gm["teams"]["away"]["team"]["name"]}
    return fixtures


def nhl_layer_index(data_root: Path) -> tuple[dict, dict]:
    """(player_id, game_id) -> {opponent, home} from the collected
    layer, plus the layer's abbreviation -> full-name map."""
    collected_dir = data_root / "collected"
    layers = [json.loads(game_log_path(
        collected_dir, "NHL", season).read_text())
        for season in discover_game_log_seasons(collected_dir, "NHL")]
    abbrev_to_name: dict[str, str] = {}
    for layer in layers:
        for rec in (layer.get("players") or {}).values():
            for game in rec.get("games") or []:
                if game.get("team_abbrev") and game.get("team"):
                    abbrev_to_name[game["team_abbrev"]] = game["team"]
    index: dict[tuple[str, str], dict] = {}
    for layer in layers:
        for rec in (layer.get("players") or {}).values():
            for game in rec.get("games") or []:
                pid = game.get("player_id") or rec.get("player_id")
                opp = abbrev_to_name.get(game.get("opponent") or "")
                home = {"H": True, "R": False}.get(game.get("home_road"))
                if pid and game.get("game_id") is not None \
                        and opp and home is not None:
                    index[(pid, str(game["game_id"]))] = {
                        "opponent": opp, "home": home}
    return index, abbrev_to_name


def nhl_prior_season_fixtures(abbrev_to_name: dict) -> dict:
    """game_id (str) -> {home_team, away_team} for 20252026 from the
    NHL club-schedule-season endpoint (regular season only)."""
    fixtures: dict[str, dict] = {}
    for abbrev in sorted(abbrev_to_name):
        doc = _get(NHL_CLUB_SCHEDULE.format(
            abbrev=abbrev, season="20252026"))
        for gm in doc.get("games") or []:
            if gm.get("gameType") != 2:
                continue
            home = abbrev_to_name.get(
                (gm.get("homeTeam") or {}).get("abbrev"))
            away = abbrev_to_name.get(
                (gm.get("awayTeam") or {}).get("abbrev"))
            if gm.get("id") and home and away:
                fixtures[str(gm["id"])] = {"home_team": home,
                                           "away_team": away}
        time.sleep(0.05)
    return fixtures


def merge_stamp(entry: dict, opponent: str, home: bool,
                counts: dict) -> None:
    """Stamp or verify against verified fixture values. A present
    field must agree — disagreement is a conflict and the entry is
    left untouched; missing fields are filled; full agreement counts
    as already_stamped."""
    has_opp = entry.get("opponent") is not None
    has_home = entry.get("home") is not None
    if has_opp or has_home:
        if (has_opp and entry["opponent"] != opponent) or \
                (has_home and entry["home"] != home):
            counts["conflict"] += 1
            return
        if has_opp and has_home:
            counts["already_stamped"] += 1
            return
    entry["opponent"] = opponent
    entry["home"] = home
    counts["stamped"] += 1


def stamp_from_fixture(entry: dict, fixture: dict | None,
                       counts: dict) -> None:
    """Apply the binding stamping rule to one entry, in place."""
    if fixture is None:
        counts["no_fixture"] += 1
        return
    team = entry.get("team")
    if team not in (fixture["home_team"], fixture["away_team"]):
        counts["team_mismatch"] += 1
        return
    opponent = fixture["away_team"] if team == fixture["home_team"] \
        else fixture["home_team"]
    home = team == fixture["home_team"]
    merge_stamp(entry, opponent, home, counts)


def new_counts() -> dict:
    return {"entries": 0, "stamped": 0, "already_stamped": 0,
            "no_fixture": 0, "team_mismatch": 0, "conflict": 0}


def backfill(data_root: Path, league: str, dry_run: bool) -> dict:
    props_dir = data_root / "props"
    store = GameLogStore.load_split(props_dir, league)
    counts = new_counts()
    if league in ESPN_LEAGUES:
        sport, seasons = ESPN_LEAGUES[league]
        fixtures = espn_fixtures(sport, seasons)
        for rec in store.document["players"].values():
            for entry in rec.get("games") or []:
                counts["entries"] += 1
                stamp_from_fixture(
                    entry, fixtures.get(str(entry.get("game_id"))),
                    counts)
    elif league == "MLB":
        fixtures = mlb_fixtures()
        for rec in store.document["players"].values():
            for entry in rec.get("games") or []:
                counts["entries"] += 1
                stamp_from_fixture(
                    entry, fixtures.get(str(entry.get("game_id"))),
                    counts)
    elif league == "NHL":
        layer_index, abbrev_to_name = nhl_layer_index(data_root)
        prior = nhl_prior_season_fixtures(abbrev_to_name)
        for pid, rec in store.document["players"].items():
            for entry in rec.get("games") or []:
                counts["entries"] += 1
                gid = str(entry.get("game_id"))
                direct = layer_index.get((pid, gid))
                if direct is not None:
                    merge_stamp(entry, direct["opponent"],
                                direct["home"], counts)
                    continue
                stamp_from_fixture(entry, prior.get(gid), counts)
    else:  # pragma: no cover — argparse constrains the choices
        raise ValueError(league)
    if not dry_run:
        store.save_split(props_dir)
    return {"league": league, "dry_run": dry_run, **counts}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default="data/intelligence")
    parser.add_argument("--league", default="ALL",
                        choices=["NBA", "NFL", "MLB", "NHL", "ALL"])
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    leagues = ["NBA", "NFL", "MLB", "NHL"] if args.league == "ALL" \
        else [args.league]
    reports = [backfill(Path(args.data_root), league, args.dry_run)
               for league in leagues]
    print(json.dumps(reports, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
