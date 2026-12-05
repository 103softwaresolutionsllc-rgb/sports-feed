"""103 Sports BetTracker — Player Props permanent taxonomy (Phase 1).

The taxonomy is the PERMANENT layer of the Player Props module: statistical
categories and markets that stay stable regardless of trades, free agency,
roster changes, or retirement. Everything else (player registry, lines,
projections) references these definitions; nothing redefines a statistic
locally.

Phase 1 scope: NBA + NFL markets are fully defined and active. MLB
markets are fully DEFINED (adopted Nov 21, 2026 from the taxonomy
proposal grounded in the collected 2026 game logs) and were ACTIVATED
the same day, once both routes to an MLB props store existed and
agreed: the store materialized from the collected layer under Isaac's
D4 promotion ruling (materialize_collected_props.py) and the direct
MLB Stats API props feed (props_feed_mlb.py). NHL markets are fully
DEFINED (adopted Nov 21, 2026 from the taxonomy proposal grounded in
the collected 20262027 game logs) and were ACTIVATED the same day,
once the collected layer — promoted under Isaac's D4 promotion
ruling for the NHL source — was materialized into an NHL props
store (materialize_collected_props.py) with a prior-season
(20252026) harvest behind the publish gate. MMA remains a
phase-later league stub with NO markets. The structure is data-driven:
registering a new league or market later is a data change, not a code
change.

Market record fields (mirrors the design spec):
  market_id                      e.g. "nba_player_blocks"
  league                         "NBA" | "NFL"
  category                       grouping from the design taxonomy
  market_name                    display name, e.g. "Blocks"
  statistic_key                  canonical stat key, e.g. "blocks"
  statistic_type                 "integer" | "number" | "boolean"
  period                         "full_game" (quarter/half variants are
                                 SEPARATE market definitions, registered
                                 the same way when their phase opens)
  directions                     ["over", "under"]
  supports_alternate_lines       bool
  supports_historical_analysis   bool
  supports_player_projection     bool
  active                         bool

Rules:
  * Statistics come from official or verified game logs (ingestion is a
    later phase; this module only defines what a statistic IS).
  * Counting statistics are whole numbers ("integer"); lines against them
    may be half-points — line handling lives in the validation engine.
"""

from __future__ import annotations

# League registry. "phase1" leagues carry full market definitions
# (individual markets may still be inactive — see the NBA rebound
# splits); "phase_later" leagues are stubs on purpose (see module
# docstring).
LEAGUES = {
    "NBA": {"league": "NBA", "sport": "basketball", "status": "phase1"},
    "NFL": {"league": "NFL", "sport": "american-football", "status": "phase1"},
    "MLB": {"league": "MLB", "sport": "baseball", "status": "phase1"},
    "NHL": {"league": "NHL", "sport": "hockey", "status": "phase1"},
    "MMA": {"league": "MMA", "sport": "mma", "status": "phase_later"},
}


def _market(league: str, category: str, name: str, key: str,
            statistic_type: str = "integer") -> dict:
    return {
        "market_id": f"{league.lower()}_player_{key}",
        "league": league,
        "category": category,
        "market_name": name,
        "statistic_key": key,
        "statistic_type": statistic_type,
        "period": "full_game",
        "directions": ["over", "under"],
        "supports_alternate_lines": True,
        "supports_historical_analysis": True,
        "supports_player_projection": True,
        "active": True,
    }


# ---------------------------------------------------------------------------
# NBA — permanent statistical categories (design taxonomy)
# ---------------------------------------------------------------------------
_NBA = [
    # Scoring
    _market("NBA", "Scoring", "Points", "points"),
    _market("NBA", "Scoring", "Field Goals Made", "field_goals_made"),
    _market("NBA", "Scoring", "Three-Pointers Made", "three_pointers_made"),
    _market("NBA", "Scoring", "Free Throws Made", "free_throws_made"),
    # Rebounding
    _market("NBA", "Rebounding", "Rebounds", "rebounds"),
    _market("NBA", "Rebounding", "Offensive Rebounds", "offensive_rebounds"),
    _market("NBA", "Rebounding", "Defensive Rebounds", "defensive_rebounds"),
    # Playmaking
    _market("NBA", "Playmaking", "Assists", "assists"),
    _market("NBA", "Playmaking", "Turnovers", "turnovers"),
    # Defense
    _market("NBA", "Defense", "Steals", "steals"),
    _market("NBA", "Defense", "Blocks", "blocks"),
    # Combined
    _market("NBA", "Combined", "Points + Rebounds", "points_rebounds"),
    _market("NBA", "Combined", "Points + Assists", "points_assists"),
    _market("NBA", "Combined", "Rebounds + Assists", "rebounds_assists"),
    _market("NBA", "Combined", "Points + Rebounds + Assists",
            "points_rebounds_assists"),
    # Shooting volume
    _market("NBA", "Shooting", "Field Goal Attempts", "field_goal_attempts"),
    _market("NBA", "Shooting", "Three-Point Attempts",
            "three_point_attempts"),
    _market("NBA", "Shooting", "Free Throw Attempts", "free_throw_attempts"),
    _market("NBA", "Shooting", "Field Goal Percentage",
            "field_goal_percentage", "number"),
    # Playing time
    _market("NBA", "Playing Time", "Minutes Played", "minutes", "number"),
    # Special
    _market("NBA", "Special", "Double-Double", "double_double", "boolean"),
    _market("NBA", "Special", "Triple-Double", "triple_double", "boolean"),
]

# ESPN game logs — the only live NBA source while API-Sports is
# suspended — carry total rebounds only, never the offensive/defensive
# split. These two markets therefore stay INACTIVE (unsupported,
# visibly) rather than present-but-empty: no approximation, no silent
# gap. Reactivation needs a source that actually records the split
# (API-Sports reinstatement is Isaac's call).
for _m in _NBA:
    if _m["statistic_key"] in ("offensive_rebounds", "defensive_rebounds"):
        _m["active"] = False

# ---------------------------------------------------------------------------
# NFL — permanent statistical categories (design taxonomy)
# ---------------------------------------------------------------------------
_NFL = [
    # Passing
    _market("NFL", "Passing", "Passing Yards", "passing_yards"),
    _market("NFL", "Passing", "Completions", "completions"),
    _market("NFL", "Passing", "Passing Attempts", "passing_attempts"),
    _market("NFL", "Passing", "Passing Touchdowns", "passing_touchdowns"),
    _market("NFL", "Passing", "Interceptions Thrown",
            "passing_interceptions"),
    # Rushing
    _market("NFL", "Rushing", "Rushing Yards", "rushing_yards"),
    _market("NFL", "Rushing", "Rushing Attempts", "rushing_attempts"),
    _market("NFL", "Rushing", "Longest Rush", "longest_rush"),
    _market("NFL", "Rushing", "Rushing Touchdowns", "rushing_touchdowns"),
    # Receiving
    _market("NFL", "Receiving", "Receptions", "receptions"),
    _market("NFL", "Receiving", "Receiving Yards", "receiving_yards"),
    _market("NFL", "Receiving", "Targets", "targets"),
    _market("NFL", "Receiving", "Longest Reception", "longest_reception"),
    _market("NFL", "Receiving", "Receiving Touchdowns",
            "receiving_touchdowns"),
    # Combined
    _market("NFL", "Combined", "Passing + Rushing Yards",
            "passing_rushing_yards"),
    _market("NFL", "Combined", "Rushing + Receiving Yards",
            "rushing_receiving_yards"),
    # Scoring (line is 0.5 for anytime/first; 1.5 for multiple)
    _market("NFL", "Scoring", "Anytime Touchdown", "anytime_touchdown",
            "boolean"),
    _market("NFL", "Scoring", "First Touchdown", "first_touchdown",
            "boolean"),
    _market("NFL", "Scoring", "Multiple Touchdowns", "multiple_touchdowns",
            "boolean"),
    # Defense
    _market("NFL", "Defense", "Tackles", "tackles"),
    _market("NFL", "Defense", "Solo Tackles", "solo_tackles"),
    _market("NFL", "Defense", "Sacks", "sacks", "number"),
    _market("NFL", "Defense", "Interceptions", "interceptions"),
    _market("NFL", "Defense", "Passes Defended", "passes_defended"),
    _market("NFL", "Defense", "Forced Fumbles", "forced_fumbles"),
    # Kicking
    _market("NFL", "Kicking", "Field Goals Made", "field_goals_made"),
    _market("NFL", "Kicking", "Extra Points Made", "extra_points_made"),
    _market("NFL", "Kicking", "Kicking Points", "kicking_points"),
    # Special teams
    _market("NFL", "Special Teams", "Punt Return Yards",
            "punt_return_yards"),
    _market("NFL", "Special Teams", "Kickoff Return Yards",
            "kickoff_return_yards"),
    _market("NFL", "Special Teams", "Return Touchdowns",
            "return_touchdowns"),
]

# ---------------------------------------------------------------------------
# MLB — permanent statistical categories (adopted Nov 21, 2026)
# ---------------------------------------------------------------------------
# Market set adopted in full from the taxonomy proposal of Nov 21, 2026,
# grounded in the MLB Stats API game logs collected for the 2026 season
# (gapfill_stats_mlb.py): every statistic_key below is the collected
# layer's canonical key, carried directly in the logs. Batting and
# pitching keys are disjoint by construction (a pitcher's hits are
# hits_allowed, his strikeouts pitching_strikeouts), so a two-way
# player's game entry never collides. NOT defined, per the proposal:
# quality starts, rate stats, inning splits, doubles/pitches_thrown
# (second wave). total_bases is carried directly in the logs — it is
# NOT a derived market; hits_runs_rbi is the one derived market,
# computed by player_props_harvest._add_derived from its components.
_MLB = [
    # Batting
    _market("MLB", "Batting", "Hits", "hits"),
    _market("MLB", "Batting", "Total Bases", "total_bases"),
    _market("MLB", "Batting", "Runs Scored", "runs"),
    _market("MLB", "Batting", "Runs Batted In", "rbi"),
    _market("MLB", "Batting", "Home Runs", "home_runs"),
    _market("MLB", "Batting", "Stolen Bases", "stolen_bases"),
    _market("MLB", "Batting", "Walks", "walks"),
    _market("MLB", "Batting", "Strikeouts", "strikeouts"),
    # Pitching
    _market("MLB", "Pitching", "Strikeouts", "pitching_strikeouts"),
    # Outs recorded, NOT innings pitched: the logs' inningsPitched is a
    # baseball-notation string ("6.1" = 6 1/3), never a number; outs is
    # the true count a line grades against (17.5 outs = 5 2/3 innings).
    _market("MLB", "Pitching", "Outs Recorded", "outs_recorded"),
    _market("MLB", "Pitching", "Earned Runs", "earned_runs"),
    _market("MLB", "Pitching", "Hits Allowed", "hits_allowed"),
    _market("MLB", "Pitching", "Walks Allowed", "walks_allowed"),
    # Pitcher Win is a DECISION stat — it depends on the pitcher's team
    # scoring and the bullpen holding the lead, not only on the
    # pitcher's own performance. Defined because it is a real book
    # market and the logs carry the official decision (1 or 0 per game,
    # graded on a 0.5 line); adopted with that flag noted, Nov 21, 2026.
    _market("MLB", "Pitching", "Pitcher Win", "wins"),
    # Combined (derived: hits + runs + rbi)
    _market("MLB", "Combined", "Hits + Runs + RBIs", "hits_runs_rbi"),
]

# ACTIVATED Nov 21, 2026. The defined-but-dormant period ended when
# both routes to an MLB props store were built and their outputs
# verified against each other: (1) props/game_logs_MLB.json
# (split by season as props/game_logs_MLB_<season>.json since
# Dec 5, 2026) materialized from the collected layer under Isaac's
# Gap-Filler D4
# promotion ruling for the MLB Stats API source
# (materialize_collected_props.py — the store carries that provenance
# on its face), and (2) the direct props feed (props_feed_mlb.py)
# harvesting the same API into the same store. All 15 markets are
# active; the publish gate's MLB thresholds live in
# player_prop_lines.GATE_THRESHOLDS.

# ---------------------------------------------------------------------------
# NHL — permanent statistical categories (adopted Nov 21, 2026)
# ---------------------------------------------------------------------------
# Market set adopted in full from the taxonomy proposal of Nov 21, 2026,
# grounded in the NHL official web API game logs collected for the
# 20262027 season (gapfill_stats_nhl.py): every statistic_key below is
# the collected layer's canonical key, carried directly in the logs —
# except the two derived markets (saves, wins), computed by
# player_props_harvest._add_derived from their components. Skater and
# goalie keys are disjoint by population (a goalie's goals/assists are
# novelty stats, not markets), so a player's game entry never collides
# across the two populations. NOT defined, per the proposal:
# shutouts (D2 — too sparse, degenerate 0.5 lines for everyone),
# blocked shots / hits (D4 — the source does not carry them at all),
# plus/minus (signed stat, unfit for the count-family fits), penalty
# minutes, game-winning goals, overtime goals, shorthanded stats,
# power-play goals, shifts, save percentage (rate stat),
# games_started, and time on ice (carried in the props store as
# toi_seconds — a conditioning stat, not a market, per D5).
_NHL = [
    # Scoring
    _market("NHL", "Scoring", "Goals", "goals"),
    _market("NHL", "Scoring", "Points", "points"),
    # Playmaking
    _market("NHL", "Playmaking", "Assists", "assists"),
    # Shooting
    _market("NHL", "Shooting", "Shots on Goal", "shots"),
    # Special teams
    _market("NHL", "Special Teams", "Power Play Points",
            "power_play_points"),
    # Goaltending
    # Saves is DERIVED: shots_against - goals_against (the NHL game
    # log carries no saves field), computed only when both components
    # are present, never zero-filled.
    _market("NHL", "Goaltending", "Saves", "saves"),
    _market("NHL", "Goaltending", "Goals Against", "goals_against"),
    # Goalie Win is a DECISION stat — it depends on the goalie's team
    # scoring and holding the lead, not only on the goalie's own
    # performance. Defined because it is a real book market and the
    # logs carry the official decision (W/L/O per game, graded on a
    # 0.5 line); adopted with that flag noted, Nov 21, 2026.
    _market("NHL", "Goaltending", "Goalie Win", "wins"),
]

# ACTIVATED Nov 21, 2026. The defined-but-dormant period ended when
# the NHL props store existed with both seasons behind the publish
# gate: props/game_logs_NHL.json (split by season as
# props/game_logs_NHL_<season>.json since Dec 5, 2026) materialized
# from the collected layer under Isaac's Gap-Filler D4 promotion
# ruling for the NHL
# source (materialize_collected_props.py — the store carries that
# provenance on its face), including the prior-season (20252026)
# harvest the gate's suspect rule needs. All 8 markets are active;
# the publish gate's NHL thresholds live in
# player_prop_lines.GATE_THRESHOLDS.

MARKETS = _NBA + _NFL + _MLB + _NHL

_BY_ID = {m["market_id"]: m for m in MARKETS}
_BY_LEAGUE: dict[str, list[dict]] = {}
for _m in MARKETS:
    _BY_LEAGUE.setdefault(_m["league"], []).append(_m)


def _norm(text: str) -> str:
    return " ".join(str(text).strip().lower().replace("_", " ")
                    .replace("-", " ").split())


def get_league(league: str | None) -> dict | None:
    """League record for a league code (case-insensitive), or None."""
    if not league:
        return None
    return LEAGUES.get(str(league).strip().upper())


def league_supported(league: str | None) -> bool:
    """True only for leagues with a defined taxonomy (NBA, NFL, MLB, NHL).

    A supported league can still have inactive markets (the NBA rebound
    splits) — market_supported is the per-market check. Phase-later stubs (MMA) are registered but
    NOT supported yet — validation must fail them explicitly rather
    than guess at markets.
    """
    rec = get_league(league)
    return bool(rec and rec["status"] == "phase1")


def markets_for_league(league: str) -> list[dict]:
    rec = get_league(league)
    if not rec:
        return []
    return list(_BY_LEAGUE.get(rec["league"], []))


def get_market(league: str, market_ref: str | None) -> dict | None:
    """Resolve a market within a league by market_id, statistic_key, or
    market name (case/punctuation-insensitive). None if not defined."""
    rec = get_league(league)
    if not rec or market_ref is None:
        return None
    ref = str(market_ref).strip()
    for m in _BY_LEAGUE.get(rec["league"], []):
        if ref == m["market_id"] or ref == m["statistic_key"]:
            return m
    normed = _norm(ref)
    for m in _BY_LEAGUE.get(rec["league"], []):
        if normed in (_norm(m["market_name"]), _norm(m["statistic_key"]),
                      _norm(m["market_id"])):
            return m
    return None


def market_supported(league: str, market_ref: str | None) -> bool:
    m = get_market(league, market_ref)
    return bool(m and m["active"])
