/**
 * espnScoreboard.mjs — ESPN scoreboard payloads → completed-game
 * records for the leagues The Odds API prices but the Intelligence
 * harvest (API-Sports) does not cover (League Expansion Wave 2).
 *
 * ESPN's public scoreboard JSON is the same source the news layer
 * already reads (news.mjs) — no key, no account. This module is the
 * PURE half: URL construction and payload → game records. Fetching
 * lives in collect-game-logs.mjs.
 *
 * A game record is the smallest honest unit the model-input builder
 * consumes:
 *   { league, espnId, date, homeTeam, awayTeam, homeScore, awayScore,
 *     neutralSite }
 * Only COMPLETED games become records — a scheduled or in-progress
 * game has no final score to learn from, and a record is never
 * fabricated from a partial state.
 *
 * League paths / groups (verified live 2026-12-06):
 *   NCAAM — basketball/mens-college-basketball, groups=50 (all of
 *           Division I; the default scoreboard is top-25 only)
 *   NCAAW — basketball/womens-college-basketball, groups=50
 *   NCAAF — football/college-football, groups=80 (FBS)
 *   WNBA  — basketball/wnba (no group split)
 *
 * Soccer leagues (Wave 3, verified live 2026-12-06) carry
 * model: 'goals' — their calibration is the goals model
 * (soccerGoalsModel.mjs), never the SRS margin fit:
 *   MLS      — soccer/usa.1
 *   NWSL     — soccer/usa.nwsl
 *   NCAAMSOC — soccer/usa.ncaa.m.1 (NCAA Division I men's soccer)
 *   NCAAWSOC — soccer/usa.ncaa.w.1 (NCAA Division I women's soccer)
 * Division I ONLY (Isaac's ruling, Dec 6, 2026): ESPN's NCAA soccer
 * leagues are the Division I competitions; no DII/DIII path exists
 * here by design.
 */

export const ESPN_GAME_LOG_LEAGUES = {
  NCAAM: { path: 'basketball/mens-college-basketball', groups: 50, fileSport: 'ncaam' },
  NCAAW: { path: 'basketball/womens-college-basketball', groups: 50, fileSport: 'ncaaw' },
  NCAAF: { path: 'football/college-football', groups: 80, fileSport: 'ncaaf' },
  WNBA: { path: 'basketball/wnba', groups: null, fileSport: 'wnba' },
  MLS: { path: 'soccer/usa.1', groups: null, fileSport: 'mls', model: 'goals' },
  NWSL: { path: 'soccer/usa.nwsl', groups: null, fileSport: 'nwsl', model: 'goals' },
  NCAAMSOC: { path: 'soccer/usa.ncaa.m.1', groups: null, fileSport: 'ncaa-mens-soccer', model: 'goals' },
  NCAAWSOC: { path: 'soccer/usa.ncaa.w.1', groups: null, fileSport: 'ncaa-womens-soccer', model: 'goals' },
};

const ESPN_BASE = 'https://site.api.espn.com/apis/site/v2/sports';

/** Scoreboard URL for one league + one day (YYYYMMDD). */
export function scoreboardUrl(league, yyyymmdd) {
  const cfg = ESPN_GAME_LOG_LEAGUES[league];
  if (!cfg) throw new Error(`unknown ESPN game-log league: ${league}`);
  const groups = cfg.groups != null ? `&groups=${cfg.groups}` : '';
  return `${ESPN_BASE}/${cfg.path}/scoreboard?dates=${yyyymmdd}${groups}&limit=1000`;
}

function finiteScore(v) {
  const n = typeof v === 'string' ? Number(v) : v;
  return Number.isFinite(n) ? n : null;
}

/**
 * Completed games from one scoreboard payload. Malformed events are
 * skipped, never repaired: an event counts only when its competition
 * is marked completed and both competitors carry a display name and
 * a finite final score.
 */
export function gamesFromScoreboard(payload, league) {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const games = [];
  for (const event of events) {
    const competition = Array.isArray(event?.competitions) ? event.competitions[0] : null;
    if (!competition) continue;
    const completed =
      competition.status?.type?.completed === true || event?.status?.type?.completed === true;
    if (!completed) continue;
    const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
    const home = competitors.find((c) => c?.homeAway === 'home');
    const away = competitors.find((c) => c?.homeAway === 'away');
    if (!home || !away) continue;
    const homeTeam = home.team?.displayName;
    const awayTeam = away.team?.displayName;
    const homeScore = finiteScore(home.score);
    const awayScore = finiteScore(away.score);
    if (!homeTeam || !awayTeam || homeScore == null || awayScore == null) continue;
    games.push({
      league,
      espnId: String(event.id ?? competition.id ?? ''),
      date: typeof event.date === 'string' ? event.date : null,
      homeTeam,
      awayTeam,
      homeScore,
      awayScore,
      neutralSite: competition.neutralSite === true,
    });
  }
  return games;
}

// ---------------------------------------------------------------------
// NCAAW board source (2026-12-15, fix c)
//
// The Odds API's basketball_wncaab key is a tournament-season key:
// absent from the provider's active sports list in December, and
// its sweeps returned near-nothing all month (NCAAW reached the
// board in exactly one of the Dec 9–15 feed editions) while still
// costing 3 credits a sweep. This scoreboard — the same free ESPN
// endpoint family the game-log layer above already reads, with
// groups=50 (all of Division I) — carries the full women's
// regular season (verified live 2026-12-15: 47 games that day)
// but publishes NO odds. NCAAW board entries therefore publish
// from here with EMPTY lineSets: the app renders a game with no
// line sets as 'No line yet' and offers the bring-your-own-line
// entry — the designed path for a league with fixtures but no
// priced lines. Nothing is fabricated: no moneyline, spread or
// total is invented, and entries are stamped source
// 'espn-scoreboard' so no reader can mistake them for priced
// Odds entries. The Odds sweep for NCAAW is retired in
// oddsapi.mjs (ODDS_API_LEAGUES.NCAAW). Fetching lives in
// collector.mjs (collectEspnNcaaw), per this module's pure-half
// convention; gamesFromScoreboard above stays completed-games
// only — the board needs scheduled and live games too, which is
// what the parser below is for.
// ---------------------------------------------------------------------

/**
 * Scheduled / live / final games from one NCAAW scoreboard
 * payload: { id, homeTeam, awayTeam, startTs, state } with state
 * 'pre' | 'in' | 'post'. An event counts only when it carries an
 * id, a parseable start time and both competitors' display
 * names — anything less is skipped, never repaired.
 */
export function espnNcaawBoardGames(payload) {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  const games = [];
  for (const event of events) {
    const competition = Array.isArray(event?.competitions) ? event.competitions[0] : null;
    if (!competition) continue;
    const competitors = Array.isArray(competition.competitors) ? competition.competitors : [];
    const home = competitors.find((c) => c?.homeAway === 'home');
    const away = competitors.find((c) => c?.homeAway === 'away');
    const homeTeam = home?.team?.displayName;
    const awayTeam = away?.team?.displayName;
    const startTs = Date.parse(event?.date ?? '');
    const state = competition.status?.type?.state ?? event?.status?.type?.state ?? null;
    if (event?.id == null || !homeTeam || !awayTeam || !Number.isFinite(startTs)) continue;
    if (state !== 'pre' && state !== 'in' && state !== 'post') continue;
    games.push({ id: String(event.id), homeTeam, awayTeam, startTs, state });
  }
  return games;
}

/**
 * One parsed NCAAW board game → { entry, slateItem } in the
 * published shapes, or null when the game cannot be identified
 * honestly. The entry's lineSets are EMPTY by design (see the
 * section note). A FINAL game returns entry: null — finals never
 * join the board — but still returns its slateItem (status
 * 'final') so the slate keeps carrying results.
 */
export function espnGameToNcaawBoard(game, fetchedAt) {
  if (!game || typeof game !== 'object') return null;
  const gameId = game.id != null ? String(game.id) : '';
  const homeTeam = typeof game.homeTeam === 'string' ? game.homeTeam.trim() : '';
  const awayTeam = typeof game.awayTeam === 'string' ? game.awayTeam.trim() : '';
  if (!gameId || !homeTeam || !awayTeam || !Number.isFinite(game.startTs)) return null;
  const commenceTime = new Date(game.startTs).toISOString();
  const status = game.state === 'post' ? 'final' : game.state === 'in' ? 'live' : 'upcoming';
  const slateItem = {
    id: `espn-slate-NCAAW-${gameId}`,
    gameId,
    sport: 'Basketball',
    sportLabel: 'NCAAW',
    league: 'NCAAW',
    teams: `${awayTeam} vs ${homeTeam}`,
    status,
    startTs: game.startTs,
    commenceTime,
    source: 'espn-scoreboard',
  };
  if (status === 'final') return { entry: null, slateItem };
  const entry = {
    id: `espn-board-NCAAW-${gameId}`,
    gameId,
    sport: 'Basketball',
    league: 'NCAAW',
    homeTeam,
    awayTeam,
    commenceTime,
    startTs: game.startTs,
    lineSets: [],
    source: 'espn-scoreboard',
    fetchedAt,
  };
  return { entry, slateItem };
}

/**
 * Rebuild a carried ESPN-NCAAW entry's slate twin (the failure
 * carry-over path in the collector). Carried entries are never
 * finals — finals never joined the board — so the status derives
 * from the start time exactly as the Odds twins derive theirs.
 */
export function espnBoardEntryToSlateItem(entry, nowMs) {
  if (!entry || entry.source !== 'espn-scoreboard' || entry.league !== 'NCAAW') {
    return null;
  }
  return {
    id: `espn-slate-NCAAW-${entry.gameId}`,
    gameId: entry.gameId,
    sport: 'Basketball',
    sportLabel: 'NCAAW',
    league: 'NCAAW',
    teams: `${entry.awayTeam} vs ${entry.homeTeam}`,
    status: entry.startTs > nowMs ? 'upcoming' : 'live',
    startTs: entry.startTs,
    commenceTime: entry.commenceTime,
    source: 'espn-scoreboard',
  };
}

export default { ESPN_GAME_LOG_LEAGUES, scoreboardUrl, gamesFromScoreboard };
