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

export default { ESPN_GAME_LOG_LEAGUES, scoreboardUrl, gamesFromScoreboard };
