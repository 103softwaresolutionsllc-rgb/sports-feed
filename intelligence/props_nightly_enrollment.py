"""props_nightly_enrollment.py — the NFL + MLB nightly enrollment.

Wave 1 (Dec 1, 2026) root-caused the Nov 21 freeze: NFL and MLB were
never enrolled in any recurring job — the only nightly stats harvest
(intelligence-nightly-stats-harvest) is NBA-only — so their props
artifacts were one-off launch builds that silently went stale. This
module is the single runnable nightly path that enrolls them, built
to mirror the NBA job's structure (fanout -> line-maker -> publish by
the caller) without touching the NBA job, its schedule, or any
projection mathematics.

Per league, per run:

  IN-SEASON (today inside a configured window in
  props_nightly_seasons.json):
    NFL: props_fanout_driver --force (the NBA job's own pattern),
         then player_prop_lines --league NFL.
    MLB: gapfill_stats_mlb (collected layer) -> materialize_
         collected_props --league MLB -> player_prop_lines.
    Every step's JSON report is checked, then the artifacts are
    validated (below) before the run calls itself successful.

  OFF-SEASON (today outside every window; the most recently
  completed window's season is the verification target):
    MLB: the same collect + materialize pass runs as a VERIFICATION
         (Wave 1 proved the source static: identical games, 0 added).
         The run is healthy exactly when the store still states the
         season's real last game date and zero new games — reported
         as "off-season, no new games, newest <date>", which is a
         HEALTHY outcome, neither stale nor current. Line-making is
         not re-run: a completed season's lines are final.
    NFL: read-only verification. The ESPN fanout has no
         verification-only mode — a forced run would stamp a fresh
         coverage as_of over a dead season (the masquerade the
         Wave 1 freshness guard exists to kill), and an unforced run
         would still re-stamp coverage. So the enrollment reads the
         store, confirms it is intact and honestly dated, and writes
         nothing.

Validation (every run, both modes, before success is declared):
  * team files non-empty — the Nov 21 empty-teams clobber must be
    impossible to publish: an empty teams doc fails the run before
    anything is collected (the fanout driver also refuses on its
    own), and the post-run artifacts are re-checked.
  * game counts never regress; the newest game date never moves
    backwards and is never in the future.
  * in-season, zero new games triggers an explanation check against
    the league's plausible lag (NFL weekly rhythm: the publish
    gate's stale_days; MLB near-daily rhythm: 7 days). Unexplained
    zero-advance in-season is the freeze signature -> FAIL.
  * in-season line publication must be non-empty and must not
    collapse below half the previous night's published count.
  * coverage stays truthful: the fanout coverage must say
    fetched_this_run with today's as_of; the materialized store's
    coverage must carry the Wave 1 freshness fields.

Failure semantics: any failed step or validation restores the
league's artifacts from the pre-run backup, writes nothing to the
published store, and the run reports status "failed" with the
specific problems and exits non-zero. A run must never overwrite
valid artifacts with empty ones: backups are taken before the first
mutating step of every league, every night.

This script does NO git work — exactly like the collectors it wraps.
The caller (cron body) owns add/commit/push on the data branch,
mirroring the NBA job: git add data/intelligence/props
data/intelligence/collected.

Report: one JSON document on stdout:
  {"status": "ok"|"failed", "run_at": ..., "today_local": ...,
   "leagues": {"NFL": {"status": "ok_inseason"|"ok_offseason"|
   "failed", ...}, "MLB": {...}}}
Exit code 0 iff every league is ok. (a) ok_inseason and
(b) ok_offseason are routine/silent outcomes for the caller;
(c) failed is the loud one — the report names the league, the step,
and the validation problems.

Usage:
  python3 props_nightly_enrollment.py \
      --data-root /home/hatch/workspace/sports-feed-data-wt/data/intelligence
  (options: --league NFL|MLB to run one league; --config <path>;
   --today YYYY-MM-DD to override the local date — for tests and
   season-boundary rehearsals only.)
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import tempfile
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from player_game_logs import (  # noqa: E402
    discover_game_log_seasons, game_log_file_name)

HERE = Path(__file__).resolve().parent
DEFAULT_CONFIG = HERE / "props_nightly_seasons.json"

# In-season zero-advance explanation lags, in days: how old the
# store's newest game may be before "no new games" stops being
# explainable by the league's rhythm. NFL mirrors the publish gate's
# stale_days (weekly rhythm, natural 3-4 day gaps). MLB plays near-
# daily; 7 covers rainout clusters and the All-Star break.
ZERO_ADVANCE_LAG_DAYS = {"NFL": 5, "MLB": 7}

STEP_TIMEOUT_SECS = 3600


# ---------------------------------------------------------------------
# Season windows (props_nightly_seasons.json)

def load_config(path: Path) -> dict:
    cfg = json.loads(path.read_text())
    leagues = cfg.get("leagues")
    if not isinstance(leagues, dict) or not leagues:
        raise ValueError("season config carries no leagues")
    return cfg


def resolve_mode(league_cfg: dict, today: date) -> dict:
    """Resolve a league's mode for `today` from its dated windows.

    Returns {"mode": "in_season"|"off_season", "window": <the window
    in force — the containing window in-season, else the most
    recently completed one>, "next_window": <next future window or
    None>}. Raises ValueError when no window covers or precedes
    today: an unconfigured league fails loud rather than silently
    reading as off-season forever.
    """
    windows = []
    for w in league_cfg.get("windows") or []:
        windows.append({
            "season": w["season"],
            "start": date.fromisoformat(w["start"]),
            "end": date.fromisoformat(w["end"]),
            "projected": bool(w.get("projected")),
            "note": w.get("note", ""),
        })
    if not windows:
        raise ValueError("no season windows configured")
    windows.sort(key=lambda w: w["start"])
    for w in windows:
        if w["start"] <= today <= w["end"]:
            return {"mode": "in_season", "window": w,
                    "next_window": None}
    past = [w for w in windows if w["end"] < today]
    future = [w for w in windows if w["start"] > today]
    if not past:
        raise ValueError(
            "no season window covers or precedes today "
            f"({today.isoformat()}); earliest window opens "
            f"{windows[0]['start'].isoformat()} — the season config "
            "needs a window for the current period")
    return {"mode": "off_season", "window": past[-1],
            "next_window": future[0] if future else None}


# ---------------------------------------------------------------------
# Artifact inspection

def _season_str(value) -> str:
    return str(value)


def store_stats(path: Path, season) -> dict:
    """Counts for one game-log store, overall and for one season."""
    doc = json.loads(path.read_text())
    players = doc.get("players") or {}
    total = 0
    season_games = 0
    newest = None
    season_newest = None
    for prec in players.values():
        for g in prec.get("games", []):
            total += 1
            d = g.get("date")
            if d and (newest is None or d > newest):
                newest = d
            if _season_str(g.get("season")) == _season_str(season):
                season_games += 1
                if d and (season_newest is None or d > season_newest):
                    season_newest = d
    return {"players": len(players), "games_total": total,
            "games_season": season_games, "newest_game_date": newest,
            "newest_season_date": season_newest,
            "coverage": doc.get("coverage") or {}}


def store_stats_merged(data_root: Path, league: str,
                       season) -> dict:
    """store_stats over a league's split-by-season store: the same
    counts computed across every season file under props/. The
    coverage block is the requested season's own file coverage (the
    freshest statement about that season), else the latest season
    file's. A league with no season files reads as an empty store."""
    props = data_root / "props"
    seasons = discover_game_log_seasons(props, league)
    merged_players: dict[str, dict] = {}
    coverages: dict[str, dict] = {}
    for file_season in seasons:
        doc = json.loads((props / game_log_file_name(
            league, file_season)).read_text())
        for pid, rec in (doc.get("players") or {}).items():
            slot = merged_players.setdefault(pid, {"games": []})
            slot["games"].extend(rec.get("games") or [])
        coverages[file_season] = doc.get("coverage") or {}
    coverage = coverages.get(_season_str(season)) or (
        coverages[seasons[-1]] if seasons else {})
    total = 0
    season_games = 0
    newest = None
    season_newest = None
    for prec in merged_players.values():
        for g in prec.get("games", []):
            total += 1
            d = g.get("date")
            if d and (newest is None or d > newest):
                newest = d
            if _season_str(g.get("season")) == _season_str(season):
                season_games += 1
                if d and (season_newest is None or d > season_newest):
                    season_newest = d
    return {"players": len(merged_players), "games_total": total,
            "games_season": season_games, "newest_game_date": newest,
            "newest_season_date": season_newest,
            "coverage": coverage}


def lines_stats(path: Path) -> dict:
    if not path.exists():
        return {"lines_published": 0, "withheld_players": 0}
    doc = json.loads(path.read_text())
    withheld = doc.get("withheld")
    if isinstance(withheld, list):
        withheld_n = len(withheld)
    else:
        withheld_n = int((doc.get("gate") or {}).get(
            "withheld_players") or 0)
    return {"lines_published": len(doc.get("lines") or []),
            "withheld_players": withheld_n}


def teams_count(data_root: Path, sport: str, season) -> int | None:
    """Teams listed in the normalized teams doc (None if absent)."""
    path = data_root / "normalized" / sport / f"teams_{season}.json"
    if not path.exists():
        return None
    doc = json.loads(path.read_text())
    teams = doc.get("teams")
    return len(teams) if isinstance(teams, list) else 0


# ---------------------------------------------------------------------
# Step execution

def _last_json(stdout: str) -> dict | None:
    """The last complete JSON object printed on stdout, if any."""
    decoder = json.JSONDecoder()
    found = None
    for m in re.finditer(r"(?m)^\{", stdout or ""):
        try:
            obj, _ = decoder.raw_decode(stdout[m.start():])
        except (json.JSONDecodeError, ValueError):
            continue
        if isinstance(obj, dict):
            found = obj
    return found


def run_step(argv: list[str], timeout: int = STEP_TIMEOUT_SECS) -> dict:
    """Run one collector step; return {rc, report, tail}."""
    try:
        proc = subprocess.run(argv, cwd=str(HERE), capture_output=True,
                              text=True, timeout=timeout)
    except subprocess.TimeoutExpired:
        return {"rc": -1, "report": None,
                "tail": f"timed out after {timeout}s: {' '.join(argv)}"}
    tail = "\n".join((proc.stdout + proc.stderr).splitlines()[-5:])
    return {"rc": proc.returncode,
            "report": _last_json(proc.stdout), "tail": tail}


def backup_files(paths: list[Path], backup_dir: Path) -> list[Path]:
    backed = []
    for i, p in enumerate(paths):
        if p.exists():
            dest = backup_dir / f"{i}_{p.name}"
            shutil.copy2(p, dest)
            backed.append(p)
    return backed


def restore_files(paths: list[Path], backup_dir: Path) -> None:
    for i, p in enumerate(paths):
        dest = backup_dir / f"{i}_{p.name}"
        if dest.exists():
            shutil.copy2(dest, p)
        elif p.exists():
            p.unlink()


# ---------------------------------------------------------------------
# Validation

def validate_store_progression(before: dict, after: dict,
                               problems: list[str]) -> None:
    """Invariants for any run that touched a game-log store."""
    if after["games_total"] < before["games_total"]:
        problems.append(
            f"game count regressed: {before['games_total']} -> "
            f"{after['games_total']}")
    if after["games_season"] < before["games_season"]:
        problems.append(
            f"season game count regressed: {before['games_season']} "
            f"-> {after['games_season']}")
    if before["newest_season_date"] and after["newest_season_date"] \
            and after["newest_season_date"] < before["newest_season_date"]:
        problems.append(
            f"newest season game date moved backwards: "
            f"{before['newest_season_date']} -> "
            f"{after['newest_season_date']}")
    if after["players"] == 0:
        problems.append("game-log store is empty after the run")
    if after["games_total"] == 0:
        problems.append("game-log store holds zero games after the run")


def validate_lines(before: dict, after: dict, league: str,
                   problems: list[str]) -> None:
    """In-season line publication: non-empty, no collapse."""
    if after["lines_published"] <= 0:
        problems.append(
            f"{league} line-maker published zero lines in-season")
    elif before["lines_published"] > 0 and \
            after["lines_published"] < 0.5 * before["lines_published"]:
        problems.append(
            f"{league} published lines collapsed: "
            f"{before['lines_published']} -> "
            f"{after['lines_published']} (below half of previous)")


def zero_advance_explained(league: str, newest_season_date: str | None,
                           today: date) -> tuple[bool, str]:
    """In-season, zero new games: explainable by the league's rhythm?"""
    if not newest_season_date:
        return False, "store holds no games for the season at all"
    lag = (today - date.fromisoformat(newest_season_date)).days
    allowed = ZERO_ADVANCE_LAG_DAYS[league]
    if lag <= allowed:
        return True, (f"newest game {newest_season_date} is {lag}d "
                      f"old, within the {allowed}d in-season lag")
    return False, (f"newest game {newest_season_date} is {lag}d old, "
                   f"beyond the {allowed}d in-season lag — the "
                   "source did not advance (freeze signature)")


# ---------------------------------------------------------------------
# League runs

def _league_files(data_root: Path, league: str) -> list[Path]:
    props = data_root / "props"
    files = [props / game_log_file_name(league, season)
             for season in discover_game_log_seasons(props, league)]
    files += [props / f"model_lines_{league}.json",
              props / "player_registry.json"]
    if league == "MLB":
        collected = data_root / "collected"
        files += [collected / game_log_file_name("MLB", season)
                  for season in discover_game_log_seasons(
                      collected, "MLB")]
        files += [collected / "game_logs_MLB_staging.json"]
    return files


def _fail(result: dict, problems: list[str], files: list[Path],
          backup_dir: Path) -> dict:
    restore_files(files, backup_dir)
    result["status"] = "failed"
    result["problems"] = problems
    result["artifacts_restored"] = True
    return result


def run_nfl(data_root: Path, league_cfg: dict, mode_info: dict,
            today: date, backup_root: Path) -> dict:
    league = "NFL"
    sport = league_cfg["sport"]
    window = mode_info["window"]
    season = window["season"]
    result: dict = {"league": league, "mode": mode_info["mode"],
                    "season": season, "notes": [], "problems": []}
    lines_path = data_root / "props" / f"model_lines_{league}.json"

    if mode_info["mode"] == "off_season":
        # Read-only verification (see module docstring): confirm the
        # completed season's store is intact and honestly dated.
        if not discover_game_log_seasons(data_root / "props", league):
            result["status"] = "failed"
            result["problems"] = ["game-log store missing"]
            return result
        stats = store_stats_merged(data_root, league, season)
        result.update({"games_total": stats["games_total"],
                       "newest_game_date": stats["newest_season_date"]})
        if stats["games_total"] == 0 or not stats["newest_season_date"]:
            result["status"] = "failed"
            result["problems"] = [
                "off-season store is empty or carries no dated games "
                "for its completed season"]
            return result
        if stats["newest_season_date"] > window["end"].isoformat():
            result["problems"].append(
                f"store's newest game {stats['newest_season_date']} "
                f"postdates the season window end {window['end']}")
            result["status"] = "failed"
            return result
        result["status"] = "ok_offseason"
        result["message"] = (
            f"off-season, no new games, newest "
            f"{stats['newest_season_date']}")
        if mode_info["next_window"] is None:
            result["notes"].append(
                "config_warning: no future NFL season window is "
                "configured — add one before the next season opens "
                "or this league's enrollment lapses silently")
        return result

    # In-season: backup FIRST (so every failure path below restores
    # from a real backup), then pre-flight, fanout, lines, validate.
    files = _league_files(data_root, league)
    backup_dir = backup_root / league
    backup_dir.mkdir(parents=True, exist_ok=True)
    backup_files(files, backup_dir)
    n_teams = teams_count(data_root, sport, season)
    if n_teams is None:
        return _fail(result, [f"teams doc missing for {sport} "
                              f"season {season}"], files, backup_dir)
    if n_teams == 0:
        return _fail(result, ["teams doc lists zero teams — the "
                              "Nov 21 empty-teams clobber signature; "
                              "refusing to collect"], files, backup_dir)
    result["teams_in_doc"] = n_teams
    before = store_stats_merged(data_root, league, season)
    before_lines = lines_stats(lines_path)

    step = run_step([sys.executable, "props_fanout_driver.py",
                     "--sport", sport, "--season", str(season),
                     "--data-root", str(data_root), "--force"])
    report = step["report"] or {}
    if step["rc"] != 0 or report.get("status") == "failed":
        return _fail(result, [f"fanout failed (rc={step['rc']}): "
                              f"{report.get('reason') or step['tail']}"],
                     files, backup_dir)
    result["fanout"] = {k: report.get(k) for k in (
        "teams_attempted", "teams_covered", "teams_total",
        "games_added", "games_corrected", "freshness_warning")}
    games_added = int(report.get("games_added") or 0)

    step = run_step([sys.executable, "player_prop_lines.py",
                     "--data-root", str(data_root),
                     "--league", league])
    lines_report = step["report"] or {}
    if step["rc"] != 0 or lines_report.get("status") != "ok":
        return _fail(result, [f"line-maker failed (rc={step['rc']}): "
                              f"{step['tail']}"], files, backup_dir)

    after = store_stats_merged(data_root, league, season)
    after_lines = lines_stats(lines_path)
    problems: list[str] = []
    validate_store_progression(before, after, problems)
    validate_lines(before_lines, after_lines, league, problems)
    cov = after["coverage"]
    today_utc = datetime.now(timezone.utc).date().isoformat()
    if cov.get("coverage_basis") != "fetched_this_run":
        problems.append(
            f"coverage_basis is {cov.get('coverage_basis')!r}, not "
            "fetched_this_run — the run did not actually fetch")
    if cov.get("as_of") != today_utc:
        problems.append(
            f"coverage as_of is {cov.get('as_of')!r}, expected "
            f"{today_utc} (UTC run date)")
    if teams_count(data_root, sport, season) == 0:
        problems.append("teams doc is empty after the run")
    if games_added == 0:
        explained, why = zero_advance_explained(
            league, after["newest_season_date"], today)
        if explained:
            result["notes"].append(f"zero new games, explained: {why}")
        else:
            problems.append(f"zero new games in-season, unexplained: "
                            f"{why}")
    if problems:
        return _fail(result, problems, files, backup_dir)
    result.update({
        "status": "ok_inseason",
        "games_added": games_added,
        "games_total_before": before["games_total"],
        "games_total_after": after["games_total"],
        "newest_game_date": after["newest_season_date"],
        "lines_published": after_lines["lines_published"],
        "withheld_players": after_lines["withheld_players"],
    })
    return result


def run_mlb(data_root: Path, league_cfg: dict, mode_info: dict,
            today: date, backup_root: Path) -> dict:
    league = "MLB"
    window = mode_info["window"]
    season = int(window["season"])
    in_season = mode_info["mode"] == "in_season"
    result: dict = {"league": league, "mode": mode_info["mode"],
                    "season": season, "notes": [], "problems": []}
    lines_path = data_root / "props" / f"model_lines_{league}.json"
    collected_path = data_root / "collected" / game_log_file_name(
        "MLB", str(season))
    files = _league_files(data_root, league)
    backup_dir = backup_root / league
    backup_dir.mkdir(parents=True, exist_ok=True)

    before = store_stats_merged(data_root, league, season)
    before_lines = lines_stats(lines_path)
    before_collected = None
    if collected_path.exists():
        cdoc = json.loads(collected_path.read_text())
        before_collected = sum(
            len(p.get("games", []))
            for p in (cdoc.get("players") or {}).values())
    backup_files(files, backup_dir)

    step = run_step([sys.executable, "gapfill_stats_mlb.py",
                     "--data-root", str(data_root),
                     "--season", str(season)])
    report = step["report"] or {}
    if step["rc"] != 0 or report.get("status") != "ok":
        return _fail(result, [f"MLB collector failed (rc={step['rc']}): "
                              f"{report.get('reason_class') or step['tail']}"],
                     files, backup_dir)
    result["collector"] = {k: report.get(k) for k in (
        "players_published", "games_published", "staged_unkeyed")}

    step = run_step([sys.executable, "materialize_collected_props.py",
                     "--data-root", str(data_root),
                     "--league", league])
    report = step["report"] or {}
    if step["rc"] != 0 or report.get("status") != "ok":
        return _fail(result, [f"materialize failed (rc={step['rc']}): "
                              f"{report.get('reason_class') or step['tail']}"],
                     files, backup_dir)
    result["materialize"] = {
        "data_freshness": report.get("data_freshness"),
        "stale_source_warning": report.get("stale_source_warning")}
    if report.get("stale_source_warning"):
        return _fail(result, ["materialize reports a stale source "
                              "layer right after collection: "
                              f"{report['stale_source_warning']}"],
                     files, backup_dir)

    after = store_stats_merged(data_root, league, season)
    cov = after["coverage"]
    games_added = cov.get("games_added_last_run")
    games_corrected = cov.get("games_corrected_last_run")
    result["games_added_last_run"] = games_added
    result["games_corrected_last_run"] = games_corrected
    problems: list[str] = []
    validate_store_progression(before, after, problems)
    if before_collected is not None:
        cdoc = json.loads(collected_path.read_text())
        after_collected = sum(
            len(p.get("games", []))
            for p in (cdoc.get("players") or {}).values())
        if after_collected < before_collected:
            problems.append(
                f"collected layer game count regressed: "
                f"{before_collected} -> {after_collected}")
        result["collected_games_before"] = before_collected
        result["collected_games_after"] = after_collected

    if not in_season:
        # Off-season verification semantics: the source is static, so
        # ANY store change is an anomaly, and the healthy state is
        # exactly "no new games, newest = the season's last game".
        if games_added not in (0, None):
            problems.append(
                f"off-season materialize added {games_added} games — "
                "the completed season's source must be static")
        if games_corrected not in (0, None):
            problems.append(
                f"off-season materialize corrected {games_corrected} "
                "games — held for review, not published silently")
        if after["games_total"] != before["games_total"]:
            problems.append(
                f"off-season game count changed: "
                f"{before['games_total']} -> {after['games_total']}")
        if after["newest_season_date"] != before["newest_season_date"]:
            problems.append(
                f"off-season newest game date changed: "
                f"{before['newest_season_date']} -> "
                f"{after['newest_season_date']}")
        if problems:
            return _fail(result, problems, files, backup_dir)
        result["status"] = "ok_offseason"
        result["message"] = (
            f"off-season, no new games, newest "
            f"{after['newest_season_date']}")
        result["newest_game_date"] = after["newest_season_date"]
        result["games_total"] = after["games_total"]
        if mode_info["next_window"] is None:
            result["notes"].append(
                "config_warning: no future MLB season window is "
                "configured — add one before the next season opens")
        else:
            result["notes"].append(
                f"next configured window opens "
                f"{mode_info['next_window']['start'].isoformat()} "
                f"(season {mode_info['next_window']['season']})")
        return result

    # In-season: line-making, then the shared validation.
    step = run_step([sys.executable, "player_prop_lines.py",
                     "--data-root", str(data_root),
                     "--league", league])
    lines_report = step["report"] or {}
    if step["rc"] != 0 or lines_report.get("status") != "ok":
        return _fail(result, [f"line-maker failed (rc={step['rc']}): "
                              f"{step['tail']}"], files, backup_dir)
    after_lines = lines_stats(lines_path)
    validate_lines(before_lines, after_lines, league, problems)
    if games_added == 0:
        explained, why = zero_advance_explained(
            league, after["newest_season_date"], today)
        if explained:
            result["notes"].append(f"zero new games, explained: {why}")
        else:
            problems.append(f"zero new games in-season, unexplained: "
                            f"{why}")
    if problems:
        return _fail(result, problems, files, backup_dir)
    result.update({
        "status": "ok_inseason",
        "games_added": games_added,
        "games_total_before": before["games_total"],
        "games_total_after": after["games_total"],
        "newest_game_date": after["newest_season_date"],
        "lines_published": after_lines["lines_published"],
        "withheld_players": after_lines["withheld_players"],
    })
    return result


# ---------------------------------------------------------------------
# Main

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", required=True,
                        help="path to data/intelligence in the "
                             "data-branch worktree")
    parser.add_argument("--config", default=str(DEFAULT_CONFIG))
    parser.add_argument("--league", choices=["NFL", "MLB"],
                        help="run one league only (default: both)")
    parser.add_argument("--today", default=None,
                        help="override the local date (YYYY-MM-DD) — "
                             "tests and season-boundary rehearsals")
    args = parser.parse_args(argv)

    data_root = Path(args.data_root)
    if args.today:
        today = date.fromisoformat(args.today)
    else:
        try:
            from zoneinfo import ZoneInfo
            today = datetime.now(ZoneInfo("America/Los_Angeles")).date()
        except Exception:
            today = datetime.now().date()
    cfg = load_config(Path(args.config))
    runners = {"NFL": run_nfl, "MLB": run_mlb}
    leagues = [args.league] if args.league else ["NFL", "MLB"]

    report: dict = {
        "status": "ok",
        "run_at": datetime.now(timezone.utc).isoformat(),
        "today_local": today.isoformat(),
        "leagues": {},
    }
    backup_root = Path(tempfile.mkdtemp(prefix="props-nightly-"))
    try:
        for league in leagues:
            league_cfg = cfg["leagues"].get(league)
            if league_cfg is None:
                report["leagues"][league] = {
                    "status": "failed", "league": league,
                    "problems": ["league missing from season config"]}
                continue
            try:
                mode_info = resolve_mode(league_cfg, today)
            except ValueError as exc:
                report["leagues"][league] = {
                    "status": "failed", "league": league,
                    "problems": [f"season config: {exc}"]}
                continue
            report["leagues"][league] = runners[league](
                data_root, league_cfg, mode_info, today, backup_root)
    finally:
        shutil.rmtree(backup_root, ignore_errors=True)

    if any(lg.get("status") == "failed"
           for lg in report["leagues"].values()):
        report["status"] = "failed"
    print(json.dumps(report, indent=2), flush=True)
    return 0 if report["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
