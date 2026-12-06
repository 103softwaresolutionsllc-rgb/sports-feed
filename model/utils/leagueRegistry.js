/**
 * leagueRegistry.js — THE league registry (League Expansion Wave 1,
 * BE-01). Every league BetTracker knows about is declared HERE, once:
 * its identity (registry id, board code, sport), how its lines are
 * sourced, and its model configuration slot. Surfaces and services ask
 * the registry instead of scattering league-specific conditions through
 * the app.
 *
 * HONESTY RULES baked into the data:
 *   - A league whose data ingestion does not exist yet is declared with
 *     dataStatus 'not-ingested' and predictionEnabled false. It is
 *     REGISTERED, not supported: nothing anywhere may render fixtures,
 *     matchups, or predictions for it until a later wave wires real
 *     ingestion and flips the flags (scope rule: no league is supported
 *     merely because it appears in a list).
 *   - Model parameters are never borrowed silently. Live leagues
 *     resolve sigma / home advantage from the existing model's own
 *     SPORT_CLOCK (single source of truth — the registry stores only
 *     which clock applies). Wave 2's leagues resolve from their OWN
 *     league clocks, whose constants were derived per league from
 *     real game logs (see predictFlowEngine). Leagues not yet
 *     calibrated (the Wave 3 soccer leagues) carry sigma null /
 *     homeAdvantage null: not calibrated, and a null can never be
 *     mistaken for a priced parameter.
 *   - Soccer leagues (MLS included) are goals-model leagues
 *     (model.type 'goals', goalsModelRequired true): their predictions
 *     stay disabled until the Wave 3 goals model validates — a
 *     user-entered line never substitutes for the three-way model
 *     (scope WS4 + Addendum A).
 *   - Line availability is a property of an event and a market, never
 *     of a league (scope's key architectural decision). lineStrategy
 *     only declares where a league's lines NORMALLY come from: 'feed'
 *     (a book line is published for its games) or 'user' (no book
 *     coverage exists — the user-entered fallback is the primary path).
 */

import { getSportClock } from './predictFlowEngine.js';
import { GOALS_MODEL_PARAMS } from './goalsModel.js';
import { SPORT_TO_LEAGUE } from './leagueConfig.js';

export const LINE_STRATEGY = { FEED: 'feed', USER: 'user' };
export const DATA_STATUS = { LIVE: 'live', NOT_INGESTED: 'not-ingested' };

/**
 * One entry per league. `boardCode` is the league code the board/feed
 * carries for live leagues; expansion leagues get their registry code
 * now and a feed code only when a publisher actually publishes one
 * (null until then — never guessed). `oddsApiKey` is The Odds API
 * sport key where the provider has one; null where it has none
 * (verified Dec 6, 2026: the provider carries no NWSL or NCAA soccer
 * key — those leagues are user-line leagues by necessity, not choice).
 */
const LEAGUE_ENTRIES = [
  // ---- Live leagues (unchanged behavior; parameters resolve from
  // the existing model's SPORT_CLOCK via clockSport) ----
  {
    id: 'nba', displayName: 'NBA', boardCode: 'NBA', sport: 'Basketball',
    lineStrategy: 'feed', oddsApiKey: 'basketball_nba', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'Basketball', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'nfl', displayName: 'NFL', boardCode: 'NFL', sport: 'Football',
    lineStrategy: 'feed', oddsApiKey: 'americanfootball_nfl', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'Football', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'mlb', displayName: 'MLB', boardCode: 'MLB', sport: 'Baseball',
    lineStrategy: 'feed', oddsApiKey: 'baseball_mlb', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'Baseball', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'nhl', displayName: 'NHL', boardCode: 'NHL', sport: 'Hockey',
    lineStrategy: 'feed', oddsApiKey: 'icehockey_nhl', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'Hockey', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'mma', displayName: 'UFC', boardCode: 'UFC', sport: 'MMA',
    lineStrategy: 'feed', oddsApiKey: 'mma_mixed_martial_arts', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'MMA', goalsModelRequired: false, predictionEnabled: true },
  },
  // ---- Expansion leagues (Wave 1 registry only — no ingestion yet,
  // predictions disabled, parameters uncalibrated) ----
  {
    // Wave 2 (2026-12-06): ingestion landed — per-league Odds API
    // sweeps plus ESPN game-log aggregates with an SRS calibration
    // fit per league (see predictFlowEngine's league clocks for the
    // derived constants and their provenance). NCAAF's first slate
    // is the bowl/playoff window.
    id: 'ncaaf', displayName: 'NCAA Football', boardCode: 'NCAAF', sport: 'Football',
    lineStrategy: 'feed', oddsApiKey: 'americanfootball_ncaaf', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'NCAAF', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'ncaam', displayName: "NCAA Men's Basketball", boardCode: 'NCAAM', sport: 'Basketball',
    lineStrategy: 'feed', oddsApiKey: 'basketball_ncaab', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'NCAAM', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    id: 'ncaaw', displayName: "NCAA Women's Basketball", boardCode: 'NCAAW', sport: 'Basketball',
    lineStrategy: 'feed', oddsApiKey: 'basketball_wncaab', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'NCAAW', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    // Ingestion built and verified against the full 2026 season;
    // the board is honestly empty until the May 2027 fixtures exist.
    id: 'wnba', displayName: 'WNBA', boardCode: 'WNBA', sport: 'Basketball',
    lineStrategy: 'feed', oddsApiKey: 'basketball_wnba', dataStatus: 'live',
    model: { type: 'gaussian', clockSport: 'WNBA', goalsModelRequired: false, predictionEnabled: true },
  },
  {
    // Addendum A: MLS lines are feed-sourced, but MLS PREDICTIONS are
    // goals-model-gated exactly like the other soccer leagues. Wave 2
    // landed MLS fixtures, feed lines and the manual fallback with
    // predictions disabled; Wave 3's goals model VALIDATED for MLS
    // (2026 backtest — see GOALS_MODEL_PARAMS), so predictions are
    // enabled with the fitted parameters attached by resolveEntry.
    id: 'mls', displayName: 'MLS', boardCode: 'MLS', sport: 'Soccer',
    lineStrategy: 'feed', oddsApiKey: 'soccer_usa_mls', dataStatus: 'live',
    model: { type: 'goals', clockSport: null, goalsModelRequired: true, predictionEnabled: true },
  },
  {
    // Wave 3: ingestion established (2026 ESPN logs) and the goals
    // model VALIDATED — predictions enabled. No board publishes
    // NWSL games (no Odds API key, boardCode null): its games are
    // keyed by registry id and its lines are user-entered.
    id: 'nwsl', displayName: 'NWSL', boardCode: null, sport: 'Soccer',
    lineStrategy: 'user', oddsApiKey: null, dataStatus: 'live',
    model: { type: 'goals', clockSport: null, goalsModelRequired: true, predictionEnabled: true },
  },
  {
    // Wave 3: ingestion established (1,932 games, 2026), but the
    // goals-model backtest FAILED against the league-average
    // baseline (held-out log loss 1.0752 vs 1.0476) — predictions
    // stay DISABLED and no parameters are attached (the registry
    // forces this: no GOALS_MODEL_PARAMS entry exists). Recorded in
    // calibration_NCAAMSOC.json on the data branch.
    id: 'ncaa-mens-soccer', displayName: "NCAA Men's Soccer", boardCode: null, sport: 'Soccer',
    lineStrategy: 'user', oddsApiKey: null, dataStatus: 'live',
    model: { type: 'goals', clockSport: null, goalsModelRequired: true, predictionEnabled: false },
  },
  {
    // Wave 3: ingestion established (3,205 games, 2026) and the
    // goals model VALIDATED — predictions enabled, keyed by
    // registry id like NWSL.
    id: 'ncaa-womens-soccer', displayName: "NCAA Women's Soccer", boardCode: null, sport: 'Soccer',
    lineStrategy: 'user', oddsApiKey: null, dataStatus: 'live',
    model: { type: 'goals', clockSport: null, goalsModelRequired: true, predictionEnabled: true },
  },
];

/**
 * Resolve one entry's model configuration slot: sigma / homeAdvantage
 * come from the existing model's SPORT_CLOCK for leagues that run on
 * it today; every other league reports null (uncalibrated) — never a
 * borrowed number. Goals leagues (Wave 3) resolve their fitted
 * parameters from GOALS_MODEL_PARAMS instead: a league is present
 * there ONLY when its backtest validated, so a goals league can
 * never be prediction-enabled without validated parameters — the
 * params' absence forces predictionEnabled false here, whatever the
 * entry says.
 */
function resolveEntry(entry) {
  const clock = entry.model.clockSport ? getSportClock(entry.model.clockSport) : null;
  const goals = entry.model.type === 'goals' ? (GOALS_MODEL_PARAMS[entry.id] ?? null) : null;
  return {
    ...entry,
    model: {
      type: entry.model.type,
      clockSport: entry.model.clockSport,
      sigma: clock ? clock.sigma : null,
      homeAdvantage: clock ? clock.homeEdge : null,
      goals,
      goalsModelRequired: entry.model.goalsModelRequired,
      predictionEnabled: entry.model.type === 'goals'
        ? Boolean(entry.model.predictionEnabled && goals)
        : entry.model.predictionEnabled,
    },
  };
}

const LEAGUES = LEAGUE_ENTRIES.map(resolveEntry);
const BY_ID = new Map(LEAGUES.map((l) => [l.id, l]));
const BY_BOARD_CODE = new Map(LEAGUES.filter((l) => l.boardCode).map((l) => [l.boardCode, l]));

/** All registered leagues, in registry order. */
export function listLeagues() {
  return [...LEAGUES];
}

/** One league by registry id ('nba', 'ncaam', …), or null. */
export function getLeague(id) {
  return BY_ID.get(id) ?? null;
}

/** One league by the code the board/feed carries ('NBA', …), or null. */
export function getLeagueByBoardCode(boardCode) {
  return BY_BOARD_CODE.get(boardCode) ?? null;
}

/**
 * One league by display sport name ('Basketball', …) via the existing
 * sport→league map, or null. Only live leagues resolve this way today —
 * several registry leagues share a sport, so a sport name alone cannot
 * identify an expansion league.
 */
export function getLeagueBySport(sport) {
  const id = SPORT_TO_LEAGUE[sport];
  return id ? getLeague(id) : null;
}

/** Leagues whose predictions may be produced today. */
export function listPredictionEnabledLeagues() {
  return LEAGUES.filter((l) => l.model.predictionEnabled);
}

/** True only when the league is registered AND prediction-enabled. */
export function isPredictionEnabled(id) {
  const league = BY_ID.get(id);
  return Boolean(league && league.model.predictionEnabled);
}

/**
 * The board league-code → sport map for leagues with live team
 * markets — the registry-derived replacement for the hand-maintained
 * map mixedLegs used to carry. Only dataStatus 'live' leagues with a
 * board code appear: an expansion league joins the board's team
 * markets when its ingestion lands, not before.
 */
export function liveTeamMarketLeagues() {
  const out = {};
  for (const l of LEAGUES) {
    if (l.dataStatus === DATA_STATUS.LIVE && l.boardCode) out[l.boardCode] = l.sport;
  }
  return out;
}

export default {
  LINE_STRATEGY,
  DATA_STATUS,
  listLeagues,
  getLeague,
  getLeagueByBoardCode,
  getLeagueBySport,
  listPredictionEnabledLeagues,
  isPredictionEnabled,
  liveTeamMarketLeagues,
};
