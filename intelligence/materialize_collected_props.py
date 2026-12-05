"""materialize_collected_props.py — Route 1 to a league props store:
materialize a Gap-Filler COLLECTED layer into the props game-log
store the line-maker reads (props/game_logs_<LEAGUE>_<season>.json —
the split-by-season layout, Dec 5, 2026; see player_game_logs).

Why this exists, stated plainly: the collected layer is answers-only
by design (Gap-Filler spec, decision D4 — collected data serves Sage's
answers, never the model, until the source earns trust and Isaac
approves promotion per source). On Nov 21, 2026 Isaac ruled the MLB
Stats API source PROMOTED under D4 and approved this materialization
explicitly; the same day he adopted the NHL taxonomy proposal in
full, which is his D4 promotion ruling for the NHL source (the NHL
official web API). Each league's config below carries its own
ruling. The store this module writes therefore carries its
provenance on its face:

  * origin: materialized from the collected layer — NOT a direct
    provider harvest, and never dressed as one;
  * source: the league's real source (MLB Stats API via
    gapfill_stats_mlb; NHL official web API via gapfill_stats_nhl);
  * the collected layer's own fetch timestamps, carried over;
  * the promotion ruling itself (who, when, under what rule).

Anyone reading the store can see exactly what the data is and why it
is allowed to feed line-making. Route 2 (props_feed_mlb.py) is the
direct-harvest counterpart: it writes the same store from the same
API without the collected layer in between, and the two routes'
outputs are diffed against each other before either is trusted.

Mapping rules (the props-store schema is defined by
player_game_logs.GameLogStore and the NBA/NFL stores):
  * players keyed by the registry's permanent player_id, exactly as
    the collected layer keys them (identity was settled by provider
    ID when the layer was collected — never re-keyed here);
  * a game entry is {game_id, date, season, team, stats} — the
    collected layer's per-game provenance stays behind in the
    layer; the store's own provenance block (below) is where this
    store's origin lives. Fixture identity is the one exception
    (Wave 1 U1, Dec 1, 2026): the layer's opponent — and home,
    where the layer carries it (MLB isHome; NHL home_road,
    translated through the layer's own abbreviation map) — are
    carried into the entry, because the store is where fixture
    identity was authorized to live. Unresolved stays unstamped;
  * derived statistics are applied with the harvest's own
    _add_derived (baseball branch: hits_runs_rbi; hockey branch:
    saves, wins), exactly as a direct harvest would compute them;
  * APPEND semantics: an existing props store is loaded and the
    layer's games are appended into it (the store's append_game
    dedupes by game_id and reports corrections explicitly). The
    collected layer is a current-season snapshot — the collector
    republishes it wholesale — so the props store is the durable
    multi-season record: prior-season games already in the store
    survive every later materialization untouched. A first
    materialization into an empty store is the special case where
    counts conserve exactly (players and games out == in);
  * counts are accounted, never assumed: every game in the layer is
    reported as added, already present, corrected, or unmapped. A
    record that cannot map cleanly (missing game_id/date/season, a
    non-numeric stat value) is REPORTED in the run report and in
    the store's provenance block — never silently dropped, never
    zero-filled, never repaired into plausible-looking data;
  * league-specific string stats are handled explicitly, per
    league config, before the numeric check: NHL's toi ("MM:SS")
    is converted to toi_seconds (integer seconds — a conditioning
    stat, not a market, per decision D5 of the NHL proposal) and
    its decision string is consumed by the wins derivation in
    _add_derived and never carried as a stat. Any OTHER non-numeric
    stat value is an unmapped record, reported — never dropped
    silently. (A full census of the NHL layer, Nov 21, 2026, found
    toi and decision are the only non-numeric stats it carries.)

CLI:
  python3 materialize_collected_props.py --data-root <path>
      [--league MLB]
Reads <data-root>/collected/game_logs_<LEAGUE>_<season>.json (every
season file present — in practice the collector publishes the
current season only), writes the props store's per-season files
under <data-root>/props/, prints a run report.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

try:
    from player_game_logs import (
        GameLogStore, discover_game_log_seasons,
        expand_game_provenance, game_log_path)
    from player_props_harvest import _add_derived
except ImportError:  # package-style import (sports-feed repo layout)
    from intelligence.player_game_logs import (  # type: ignore
        GameLogStore, discover_game_log_seasons,
        expand_game_provenance, game_log_path)
    from intelligence.player_props_harvest import _add_derived  # type: ignore

# League -> config. Fields:
#   sport            — sport key for _add_derived.
#   coverage_source  — what the line-maker stamps onto published
#                      lines as the store's source: it names the real
#                      origin, not a generic provider label.
#   source_name      — the source's name, for the provenance block.
#   collector        — the Gap-Filler collector that built the layer.
#   promotion        — THIS league's D4 promotion ruling, recorded
#                      verbatim in the store's provenance. A ruling
#                      for one source never extends to another.
#   prepare          — optional stats preparation applied to each
#                      game's stats before the numeric check (league
#                      string-stat handling; see module docstring).
#   string_keys      — stat keys allowed to still be strings at the
#                      numeric check because a derivation consumes
#                      them (NHL: decision, consumed by wins).
LEAGUES = {
    "MLB": {
        "sport": "baseball",
        "coverage_source": "mlb-stats-api-collected-promoted",
        "source_name": "MLB Stats API",
        "collector": "gapfill_stats_mlb",
        "promotion": {
            "ruled_by": "Isaac Jones",
            "date": "2026-11-21",
            "basis": ("Gap-Filler D4 promotion ruling (Nov 21, "
                      "2026): the MLB Stats API source is promoted "
                      "from answers-only collected data to a "
                      "line-making input. This store was "
                      "materialized from the collected layer under "
                      "that ruling; it is not direct provider-"
                      "harvest data and must not be represented "
                      "as such."),
        },
    },
    "NHL": {
        "sport": "hockey",
        "coverage_source": "nhl-web-api-collected-promoted",
        "source_name": "NHL official web API",
        "collector": "gapfill_stats_nhl",
        "promotion": {
            "ruled_by": "Isaac Jones",
            "date": "2026-11-21",
            "basis": ("Gap-Filler D4 promotion ruling (Nov 21, "
                      "2026): Isaac adopted the NHL player-props "
                      "taxonomy proposal in full; that adoption is "
                      "his promotion ruling for the NHL source (the "
                      "NHL official web API, api-web.nhle.com), "
                      "promoting it from answers-only collected "
                      "data to a line-making input. This store was "
                      "materialized from the collected layer under "
                      "that ruling; it is not direct provider-"
                      "harvest data and must not be represented "
                      "as such."),
        },
        "prepare": "_prepare_nhl_stats",
        "string_keys": ("decision",),
    },
}


def _numeric(value) -> bool:
    return isinstance(value, (int, float)) \
        and not isinstance(value, bool)


def _toi_to_seconds(value) -> int | None:
    """An NHL time-on-ice string ("MM:SS", minutes may exceed 59
    in overtime) -> integer seconds, or None when the value is not
    a well-formed MM:SS string."""
    if not isinstance(value, str):
        return None
    parts = value.split(":")
    if len(parts) != 2 or not parts[0].isdigit() \
            or len(parts[1]) != 2 or not parts[1].isdigit():
        return None
    minutes, seconds = int(parts[0]), int(parts[1])
    if seconds >= 60:
        return None
    return minutes * 60 + seconds


def _prepare_nhl_stats(stats: dict) -> None:
    """NHL string-stat handling (proposal decision D5), in place.

    toi ("MM:SS") converts to toi_seconds (integer seconds). A toi
    value that does not parse is put back untouched: the numeric
    check then reports the record unmapped — visible, never
    repaired into a plausible number. The decision string is NOT
    touched here: the wins derivation in _add_derived consumes it.
    """
    if "toi" in stats:
        raw = stats.pop("toi")
        seconds = _toi_to_seconds(raw)
        if seconds is not None:
            stats["toi_seconds"] = seconds
        else:
            stats["toi"] = raw


def materialize(data_root: Path, league: str = "MLB",
                now: datetime | None = None) -> dict:
    """Materialize one league's collected layer into its props
    store. Returns the run report (see module docstring)."""
    cfg = LEAGUES[league]
    collected_dir = data_root / "collected"
    layer_seasons = discover_game_log_seasons(collected_dir, league)
    if not layer_seasons:
        return {"status": "failed", "reason_class": "missing_layer",
                "detail": f"no collected layer files at "
                          f"{collected_dir}/game_logs_{league}_"
                          f"<season>.json"}
    layer_docs = []
    for season in layer_seasons:
        # The collected layer is stored with its per-game provenance
        # hoisted to document level (player_game_logs); expand on the
        # way in so this module sees the plain per-game shape.
        layer_doc = expand_game_provenance(json.loads(
            game_log_path(collected_dir, league, season).read_text()))
        if layer_doc.get("league") != league \
                or not layer_doc.get("collected"):
            return {"status": "failed",
                    "reason_class": "not_collected",
                    "detail": "input document is not this league's "
                              "collected layer"}
        layer_docs.append(layer_doc)
    # The freshest layer document stands in for "the layer" wherever
    # a single document's metadata is needed (generated_at, season);
    # the games of every season file are materialized.
    doc = max(layer_docs,
              key=lambda d: str(d.get("generated_at") or ""))
    players_in: dict[str, dict] = {}
    for layer_doc in layer_docs:
        for pid, rec in (layer_doc.get("players") or {}).items():
            slot = players_in.setdefault(pid, {"games": []})
            slot["games"].extend(rec.get("games") or [])

    run_at = now or datetime.now(timezone.utc)
    problems: list[dict] = []
    fetched_ats: list[str] = []
    games_in = 0
    games_added = 0
    games_corrected = 0
    games_stamped = 0
    games_already_present = 0

    prepare = globals()[cfg["prepare"]] if cfg.get("prepare") \
        else None
    string_keys = set(cfg.get("string_keys") or ())

    # NHL fixture identity (Wave 1 U1, Dec 1, 2026): the collected
    # layer stamps each game with the opponent's ABBREVIATION and a
    # home_road flag, while the props store names teams in full. The
    # abbreviation -> full-name map is built from the layer's own
    # records (every game record carries its own team's name and
    # abbreviation), so an opponent resolves only when the layer
    # itself attests the pairing — unmapped stays unstamped.
    abbrev_to_name: dict[str, str] = {}
    if league == "NHL":
        for rec in players_in.values():
            for game in rec.get("games") or []:
                ab = game.get("team_abbrev")
                nm = game.get("team")
                if ab and nm:
                    abbrev_to_name[ab] = nm

    # Append semantics: an existing store is the durable multi-season
    # record and is loaded (all of its season files, merged), never
    # rebuilt from the layer snapshot.
    props_dir = data_root / "props"
    store = GameLogStore.load_split_or_empty(props_dir, league)

    for player_id, rec in players_in.items():
        # Every collected player is carried, including zero-game
        # players (rostered, never appeared): their slot exists with
        # an empty log, so player counts conserve exactly.
        store.document["players"].setdefault(player_id, {"games": []})
        seen_this_run: set[str] = set()
        for game in rec.get("games") or []:
            games_in += 1
            prov = game.get("provenance") or {}
            if prov.get("fetched_at"):
                fetched_ats.append(prov["fetched_at"])
            stats = game.get("stats")
            reason = None
            detail = None
            mapped = None
            if not game.get("game_id"):
                reason = "missing_game_id"
            elif not game.get("date"):
                reason = "missing_date"
            elif not game.get("season"):
                reason = "missing_season"
            elif not isinstance(stats, dict):
                reason = "stats_not_a_mapping"
            elif str(game["game_id"]) in seen_this_run:
                # The layer itself carried this game twice for the
                # player — distinct from the game already being in
                # the store from an earlier materialization, which
                # is the normal append case below.
                reason = "duplicate_game_id_in_layer"
            else:
                mapped = dict(stats)
                if prepare is not None:
                    prepare(mapped)
                bad = sorted(k for k, v in mapped.items()
                             if not _numeric(v)
                             and k not in string_keys)
                if bad:
                    reason = "non_numeric_stat_value"
                    detail = {"stat_keys": bad}
                else:
                    _add_derived(cfg["sport"], mapped)
                    bad = sorted(k for k, v in mapped.items()
                                 if not _numeric(v))
                    if bad:
                        reason = "non_numeric_stat_value"
                        detail = {"stat_keys": bad,
                                  "after_derivation": True}
            if reason is not None:
                problem = {
                    "player_id": player_id,
                    "game_id": game.get("game_id"),
                    "reason": reason,
                }
                if detail:
                    problem["detail"] = detail
                problems.append(problem)
                continue
            seen_this_run.add(str(game["game_id"]))
            # Fixture identity (Wave 1 U1, Dec 1, 2026): carry the
            # layer's opponent/home into the store. MLB's layer
            # names the opponent in full and (since the Dec 1
            # collector change) carries home from the split's own
            # isHome flag; NHL's layer carries an opponent
            # abbreviation + home_road, translated here through the
            # layer's own abbreviation map. Anything unresolved
            # stays unstamped — never guessed.
            opponent = game.get("opponent")
            home = game.get("home")
            if league == "NHL":
                opponent = abbrev_to_name.get(opponent) \
                    if opponent else None
                home = {"H": True, "R": False}.get(
                    game.get("home_road"))
            result = store.append_game(player_id, {
                "game_id": game["game_id"],
                "date": game["date"],
                "season": game["season"],
                "team": game.get("team"),
                "stats": mapped,
                "opponent": opponent,
                "home": home,
            })
            if result["added"]:
                games_added += 1
            elif result.get("stamped"):
                # Already in the store; this run amended the entry
                # with fixture fields only. Counts as already
                # present for conservation, and as stamped here.
                games_stamped += 1
                games_already_present += 1
            elif result["corrected"]:
                # The store held this game with different stats:
                # append_game replaced the entry and says so. A
                # correction is explicit, counted here — never a
                # silent blend.
                games_corrected += 1
            else:
                games_already_present += 1

    games_out = games_added + games_corrected + games_already_present
    players_out = len(store.document["players"])
    layer_players_present = all(
        pid in store.document["players"] for pid in players_in)
    # Coverage describes the STORE after this run (all seasons it
    # holds), not just the layer snapshot that fed it.
    store_seasons = sorted({
        g.get("season")
        for rec in store.document["players"].values()
        for g in rec.get("games") or [] if g.get("season")})
    store_teams = sorted({
        g.get("team")
        for rec in store.document["players"].values()
        for g in rec.get("games") or [] if g.get("team")})
    # Freshness guard (Dec 1, 2026): as_of names when the UNDERLYING
    # DATA was fetched — the collected layer's generated_at — never
    # the materialization date. The old stamp (run date, unconditional)
    # let a frozen layer republish nightly behind a fresh as_of while
    # its newest game aged: the store masqueraded as current. The
    # layer's own expiry discipline (36h cap, gapfill spec 4.5) makes
    # an old layer a stale source; that condition is also surfaced in
    # the run report (stale_source_warning) instead of passing quietly.
    layer_generated_at = doc.get("generated_at")
    layer_date = None
    if layer_generated_at:
        try:
            layer_date = datetime.fromisoformat(
                str(layer_generated_at).replace("Z", "+00:00")
            ).strftime("%Y-%m-%d")
        except ValueError:
            layer_date = None
    store_dates = [g.get("date")
                   for rec in store.document["players"].values()
                   for g in rec.get("games") or [] if g.get("date")]
    store.set_coverage({
        "as_of": layer_date or run_at.strftime("%Y-%m-%d"),
        "season": store_seasons[-1] if store_seasons
        else doc.get("season"),
        "seasons": store_seasons or [doc.get("season")],
        "source": cfg["coverage_source"],
        "sport": cfg["sport"],
        "teams_covered": store_teams,
        "newest_game_date": max(store_dates) if store_dates else None,
        "games_added_last_run": games_added,
        "games_corrected_last_run": games_corrected,
        "last_materialized_at": run_at.astimezone(
            timezone.utc).isoformat(),
    })
    store.document["provenance"] = {
        "origin": "materialized_from_collected_layer",
        "source_name": cfg["source_name"],
        "collected_layer": ", ".join(
            f"collected/game_logs_{league}_{season}.json"
            for season in layer_seasons),
        "collected_generated_at": doc.get("generated_at"),
        "collected_fetched_at_min": min(fetched_ats) if fetched_ats
        else None,
        "collected_fetched_at_max": max(fetched_ats) if fetched_ats
        else None,
        "collector": cfg["collector"],
        "materialized_by": "materialize_collected_props",
        "materialized_at": run_at.astimezone(timezone.utc).isoformat(),
        "promotion": dict(cfg["promotion"]),
        "unmapped_records": len(problems),
    }

    # Stale-source check for the run report: the collected layer is
    # built for a 36h refresh cadence (gapfill spec 4.5); a layer
    # older than that at materialize time means the collector stopped
    # advancing and this run is republishing old data. Say so.
    stale_source_warning = None
    if layer_generated_at:
        try:
            layer_dt = datetime.fromisoformat(
                str(layer_generated_at).replace("Z", "+00:00"))
            if layer_dt.tzinfo is None:
                layer_dt = layer_dt.replace(tzinfo=timezone.utc)
            layer_age_hours = (run_at - layer_dt).total_seconds() / 3600
            if layer_age_hours > 36:
                stale_source_warning = (
                    f"collected layer is {layer_age_hours:.0f}h old "
                    f"(generated {layer_generated_at}); the collector "
                    "has not advanced it — this run republishes the "
                    "layer's existing data and the store's as_of stays "
                    "at the layer's date")
        except ValueError:
            stale_source_warning = (
                "collected layer generated_at is unparseable: "
                f"{layer_generated_at!r}")

    props_dir.mkdir(parents=True, exist_ok=True)
    out_files = store.save_split(props_dir)
    return {
        "status": "ok",
        "league": league,
        "data_freshness": {
            "layer_generated_at": layer_generated_at,
            "newest_game_date": max(store_dates) if store_dates
            else None,
            "games_added": games_added,
        },
        "stale_source_warning": stale_source_warning,
        "players_in": len(players_in),
        "players_out": players_out,
        "games_in": games_in,
        "games_out": games_out,
        "games_added": games_added,
        "games_corrected": games_corrected,
        "games_stamped": games_stamped,
        "games_already_present": games_already_present,
        "counts_conserved": layer_players_present
        and games_in == games_out + len(problems),
        "unmapped_records": len(problems),
        "problems": problems[:50],
        "out": [str(p) for p in out_files],
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-root", default="data/intelligence")
    parser.add_argument("--league", default="MLB",
                        choices=sorted(LEAGUES))
    args = parser.parse_args(argv)
    result = materialize(Path(args.data_root), league=args.league)
    print(json.dumps(result, indent=2))
    return 0 if result["status"] == "ok" else 1


if __name__ == "__main__":
    sys.exit(main())
