/**
 * The Odds API board layer for the 103 sports-feed collector.
 *
 * Why this exists (Isaac's decision, 2026-11-17 — design doc amendment):
 * API-Sports' free plan refuses the CURRENT season for Basketball,
 * Baseball and Hockey ("Free plans do not have access to this season,
 * try from 2022 to 2024"), so the board the collector published from
 * API-Sports odds was empty for those sports. The board's odds source is
 * now The Odds API free tier, wired into the same collector run. The
 * PUBLISHED SHAPE DOES NOT CHANGE: entries are byte-for-byte the board
 * shape normalize.mjs's extractBoardGame emits (id / gameId / sport /
 * league / home / away / codes / startTs / startAt / lineSets), and
 * slate items are the toSlateItem shape — only the provenance of the
 * prices changes. API-Sports remains the source for games/stats,
 * aggregates and the props pipeline, and its board entries survive only
 * as a fallback for games The Odds API does not carry.
 *
 * Pure functions only — no I/O. The collector (collector.mjs) owns the
 * fetch, the credit headers, and reading the prior published feed.
 *
 * Credit discipline (free tier = 500 credits/month, SHARED with the
 * SportsBettingGPT backend's Sage get_live_odds usage on the same key):
 * one bulk odds call costs markets × regions. Team leagues fetch 3
 * markets × 1 region = 3 credits each; MMA fetches h2h only (books
 * offer no spreads/totals for fights) = 1 credit.
 *
 * WAVE 2 (League Expansion, 2026-12-06): the sweep unit is now the
 * LEAGUE (ODDS_API_LEAGUES below) — the five original leagues plus
 * NCAAF, NCAAM, NCAAW, WNBA and MLS. Ten leagues cannot sweep on the
 * old uniform 22h cadence (that math projected ~429 credits/month
 * for five sports alone), so each league carries its own cadence
 * and an IN-SEASON WINDOW: outside its window a league is never
 * called at all (an odds call costs credits even when it returns
 * no games), and inside it the gate is weighted by game rhythm
 * and by how far ahead the league's books post complete line
 * sets (24–36h daily-slate leagues, 48h weekly-slate leagues,
 * 72h MLS — see ODDS_API_LEAGUES; the daily-slate gates were
 * re-priced 2026-12-15 after the uniform 36h gate plus the 4h
 * carry-over roll-off produced recurring basketball blackouts).
 * projectedMonthlyCredits() computes the honest projection for
 * any month from this same table — the binding discipline is
 * that every month fits the shared 500-credit pool with ≥100
 * credits of headroom for the other draws on the key (the prop
 * prices layer and the Sage backend), with the LOW_CREDIT_FLOOR
 * global skip as the hard backstop. The tradeoff, stated
 * plainly: board prices for a league refresh at most every
 * ~24–72h in season (they already carried over between sweeps;
 * the app ages them by their fetchedAt), and an offseason
 * league's board is honestly empty until its window opens.
 * The per-sport exports below (ODDS_API_SPORT_KEYS and friends) are
 * the pre-expansion view, kept for the readers that still use them;
 * the collector sweeps by league via leagueSweepPlan.
 *
 * Between a league's sweeps its board entries CARRY OVER from the
 * prior published feed verbatim (their lineSets keep the sweep's
 * fetchedAt, so the app ages them honestly) instead of republishing
 * an empty board.
 */

import { SPORT_APIS, toSlateItem, toPickCard } from './normalize.mjs';

/** Display sport → The Odds API sport key. */
export const ODDS_API_SPORT_KEYS = {
  Basketball: 'basketball_nba',
  Football: 'americanfootball_nfl',
  Baseball: 'baseball_mlb',
  Hockey: 'icehockey_nhl',
  MMA: 'mma_mixed_martial_arts',
};

/**
 * Display sport → published league code for Odds API board entries.
 * Mirrors SPORT_APIS' sportLabel for the four API-Sports sports; MMA
 * is an Odds-API-only board sport (API-Sports MMA is intentionally
 * not wired in normalize.mjs) and publishes under league "UFC" — the
 * app joins board entries, slate items and tabs on these exact
 * strings.
 */
export const ODDS_API_SPORT_LABELS = {
  Basketball: 'NBA',
  Football: 'NFL',
  Baseball: 'MLB',
  Hockey: 'NHL',
  MMA: 'UFC',
};

/**
 * Display sport → The Odds API markets fetched for it (the credit
 * cost of a fetch is markets × regions). Team sports carry the full
 * h2h / spreads / totals set. MMA is h2h ONLY: books do not offer
 * spreads or totals for fights, so a complete moneyline (both
 * fighters priced) is a complete MMA line set (see completeMarkets).
 */
export const ODDS_API_SPORT_MARKETS = {
  Basketball: ['h2h', 'spreads', 'totals'],
  Football: ['h2h', 'spreads', 'totals'],
  Baseball: ['h2h', 'spreads', 'totals'],
  Hockey: ['h2h', 'spreads', 'totals'],
  MMA: ['h2h'],
};

/** The full team-sport market set — the default completeness rule. */
export const ALL_MARKETS = ['h2h', 'spreads', 'totals'];

const HOUR_MS = 60 * 60 * 1000;

/**
 * League code → Odds API sweep configuration (League Expansion
 * Wave 2). The sweep unit is the LEAGUE: five leagues share the
 * Basketball/Football display sports, so a per-sport gate can no
 * longer express their cadences.
 *
 *   sportKey  — the provider's sport key (the app registry's
 *               oddsApiKey values are these same strings).
 *   sport     — the display sport the league's board entries carry.
 *   markets   — fetched markets; the credit cost of one sweep is
 *               markets × 1 region. Team leagues carry the full
 *               h2h/spreads/totals set (h2h-only is preserved as
 *               the completeness rule — a league sweeps all three
 *               or carries over); UFC is h2h only, as before.
 *   partialMarkets — college leagues only (2026-12-15): when NO
 *               book carries a complete set for a game, a book
 *               with a complete moneyline plus at least one of
 *               spread/total complete may still publish, with
 *               the missing market null (see partialMarkets).
 *               Most college games never carry all three markets
 *               at one book, so the completeness rule alone
 *               filtered the college board to near-nothing even
 *               when a sweep landed. Never set for the pro
 *               leagues: their books post complete sets, and the
 *               strict rule stays.
 *   retired   — the league is no longer swept from The Odds API
 *               at all (leagueSweepPlan never plans it and the
 *               projection prices it at zero), because another
 *               source carries it. The entry stays in the table
 *               for its season window and display sport, which
 *               the replacement source's wiring still reads.
 *   intervalMs — the league's sweep gate inside its season,
 *               weighted by the league's game rhythm AND by how
 *               far ahead its books post complete line sets (the
 *               horizon a sweep can actually capture): the NBA
 *               gates at 24h (its books post complete sets only
 *               hours before tip); NCAAM and the NHL gate at 30h
 *               (college sets post day-of; NHL sets post ~29h
 *               out); MLB and the WNBA stay at 36h; weekly-slate
 *               leagues (NFL, NCAAF) at 48h — still 3+ refreshes
 *               between game days; MLS at 72h across its long
 *               season. (Re-priced 2026-12-15: at the old uniform
 *               36h the daily-slate leagues' captured games
 *               rolled off the board hours after tip while the
 *               next sweep was a day-plus away — recurring
 *               blackouts. The tighter gates are paid for by
 *               retiring the NCAAW Odds sweep, a phantom spend
 *               on a tournament-season key; with that retirement
 *               the projection in projectedMonthlyCredits fits
 *               with room to spare: the peak month (November)
 *               projects ≈379 of the 500-credit pool and
 *               December 2026 ≈360.)
 *   season    — [from, to] 'MM-DD' bounds (UTC) of the league's
 *               in-season window, or null for year-round (UFC).
 *               Bounds wrap the year end when from > to. Outside
 *               the window the league is NEVER called: an odds
 *               call costs credits even when it returns no games,
 *               so an offseason league must cost zero.
 */
export const ODDS_API_LEAGUES = {
  NBA: { sportKey: 'basketball_nba', sport: 'Basketball', markets: ALL_MARKETS, intervalMs: 24 * HOUR_MS, season: ['10-15', '06-25'] },
  NCAAM: { sportKey: 'basketball_ncaab', sport: 'Basketball', markets: ALL_MARKETS, partialMarkets: true, intervalMs: 30 * HOUR_MS, season: ['11-01', '04-10'] },
  // NCAAW's Odds sweep is RETIRED (2026-12-15, fix c): basketball_wncaab
  // is a tournament-season key — absent from the provider's active
  // sports list in December — and its sweeps returned near-nothing
  // all month while costing 3 credits each. NCAAW board entries now
  // publish from ESPN's womens-college-basketball scoreboard (see
  // espnScoreboard.mjs and collectEspnNcaaw in collector.mjs). The
  // entry stays for its season window + display sport, which that
  // wiring reads; `retired` takes it out of the sweep plan and the
  // credit projection. Its partialMarkets flag is moot here now —
  // the ESPN entries carry no lines at all, which the app renders
  // as 'No line yet' with BYOL entry.
  NCAAW: { sportKey: 'basketball_wncaab', sport: 'Basketball', markets: ALL_MARKETS, partialMarkets: true, retired: true, intervalMs: 36 * HOUR_MS, season: ['11-01', '04-10'] },
  WNBA: { sportKey: 'basketball_wnba', sport: 'Basketball', markets: ALL_MARKETS, intervalMs: 36 * HOUR_MS, season: ['05-01', '10-15'] },
  NFL: { sportKey: 'americanfootball_nfl', sport: 'Football', markets: ALL_MARKETS, intervalMs: 48 * HOUR_MS, season: ['09-01', '02-15'] },
  NCAAF: { sportKey: 'americanfootball_ncaaf', sport: 'Football', markets: ALL_MARKETS, intervalMs: 48 * HOUR_MS, season: ['08-20', '01-20'] },
  MLB: { sportKey: 'baseball_mlb', sport: 'Baseball', markets: ALL_MARKETS, intervalMs: 36 * HOUR_MS, season: ['03-20', '11-05'] },
  NHL: { sportKey: 'icehockey_nhl', sport: 'Hockey', markets: ALL_MARKETS, intervalMs: 30 * HOUR_MS, season: ['10-01', '06-25'] },
  MLS: { sportKey: 'soccer_usa_mls', sport: 'Soccer', markets: ALL_MARKETS, intervalMs: 72 * HOUR_MS, season: ['02-20', '12-10'] },
  UFC: { sportKey: 'mma_mixed_martial_arts', sport: 'MMA', markets: ['h2h'], intervalMs: 48 * HOUR_MS, season: null },
};

/** The original five leagues, whose board ids keep the sport-keyed scheme. */
export const LEGACY_ODDS_LEAGUES = ['NBA', 'NFL', 'MLB', 'NHL', 'UFC'];

function monthDay(dateMs) {
  const d = new Date(dateMs);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${mm}-${dd}`;
}

/** Is `league` inside its in-season window at `dateMs`? */
export function leagueInSeason(league, dateMs) {
  const cfg = ODDS_API_LEAGUES[league];
  if (!cfg) return false;
  if (!cfg.season) return true;
  const [from, to] = cfg.season;
  const md = monthDay(dateMs);
  return from <= to ? md >= from && md <= to : md >= from || md <= to;
}

/** Credits one sweep of `league` costs (markets × 1 region). */
export function leagueSweepCost(league) {
  const cfg = ODDS_API_LEAGUES[league];
  if (!cfg || cfg.retired === true) return 0;
  return cfg.markets.length;
}

/**
 * The honest monthly projection for the calendar month containing
 * `dateMs`, computed from ODDS_API_LEAGUES alone: each league
 * contributes (its in-season days in that month ÷ its interval in
 * days) × its sweep cost. Pro-rata by active days — a league whose
 * window opens mid-month is charged only for its active stretch.
 * Returns { total, byLeague } with totals rounded to whole credits.
 */
export function projectedMonthlyCredits(dateMs) {
  const d = new Date(dateMs);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const byLeague = {};
  let total = 0;
  for (const [league, cfg] of Object.entries(ODDS_API_LEAGUES)) {
    let activeDays = 0;
    for (let day = 1; day <= daysInMonth; day += 1) {
      if (leagueInSeason(league, Date.UTC(year, month, day, 12))) activeDays += 1;
    }
    const sweeps = activeDays / (cfg.intervalMs / (24 * HOUR_MS));
    const credits = sweeps * leagueSweepCost(league);
    byLeague[league] = Math.round(credits * 10) / 10;
    total += credits;
  }
  return { total: Math.round(total), byLeague };
}

/**
 * Bookmaker preference, by The Odds API bookmaker `key`. The published
 * line set is ONE book's — the first book in this order that carries
 * all three markets complete; if none of the four does, the first
 * remaining bookmaker (payload order) that carries all three complete.
 * Two books' prices are never blended into one set.
 */
export const BOOKMAKER_PREFERENCE = ['draftkings', 'fanduel', 'betmgm', 'caesars'];

/** Minimum spacing between sweeps (see the credit math in the header). */
export const SWEEP_MIN_INTERVAL_MS = 22 * 60 * 60 * 1000;

/**
 * Gate tolerance (2026-12-15): a league whose gate opens within
 * this window is swept NOW rather than at the next run. Cron
 * invocations start with seconds of jitter — on 2026-12-15 the
 * NBA's gate opened at 10:30:00.489Z and the 10:30 run's sweep
 * decision was stamped just before it, so the league waited a
 * whole extra cycle over a sub-second miss. Sweep stamps
 * re-anchor to the actual sweep time, so the tolerance cannot
 * drift the cadence or add monthly cost beyond one early sweep
 * per gate.
 */
export const SWEEP_GATE_TOLERANCE_MS = 60 * 1000;

/** Never sweep when the shared pool's remaining credits are below this. */
export const LOW_CREDIT_FLOOR = 50;

/** Carried-over games that started longer ago than this are dropped. */
export const CARRY_MAX_START_AGE_MS = 4 * 60 * 60 * 1000;

/** Cross-source "same game" start-time tolerance for the fallback merge. */
export const SAME_GAME_START_TOLERANCE_MS = 2 * 60 * 60 * 1000;

/**
 * Numeric American price (The Odds API with oddsFormat=american returns
 * numbers like -150 / 130) → the published string form ('-150' /
 * '+130'), or null when the price cannot be a real American price:
 * non-finite, zero, or |price| < 100 (the app's usable-price rule).
 */
export function americanPriceString(price) {
  const n = Number(price);
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) < 100) return null;
  return n > 0 ? `+${Math.round(n)}` : `${Math.round(n)}`;
}

function marketOf(bookmaker, key) {
  const markets = Array.isArray(bookmaker?.markets) ? bookmaker.markets : [];
  return markets.find((m) => m?.key === key) || null;
}

function outcomeOf(market, name) {
  const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
  return outcomes.find((o) => o?.name === name) || null;
}

/** One book's moneyline (h2h outcomes named by team), or null. */
function moneylineOf(bookmaker, homeTeam, awayTeam) {
  const h2h = marketOf(bookmaker, 'h2h');
  const mlHome = americanPriceString(outcomeOf(h2h, homeTeam)?.price);
  const mlAway = americanPriceString(outcomeOf(h2h, awayTeam)?.price);
  if (mlHome == null || mlAway == null) return null;
  return { home: mlHome, away: mlAway };
}

/** One book's spread, line signed from the HOME team's perspective. */
function spreadOf(bookmaker, homeTeam, awayTeam) {
  const spreads = marketOf(bookmaker, 'spreads');
  const homeSp = outcomeOf(spreads, homeTeam);
  const awaySp = outcomeOf(spreads, awayTeam);
  const spHome = americanPriceString(homeSp?.price);
  const spAway = americanPriceString(awaySp?.price);
  const homePoint = Number(homeSp?.point);
  const awayPoint = Number(awaySp?.point);
  if (spHome == null || spAway == null) return null;
  if (!Number.isFinite(homePoint) || !Number.isFinite(awayPoint)) return null;
  // The two sides of a spread are the same line with opposite signs
  // (or a 0 / pick'em pair). Anything else is not one honest line.
  if (awayPoint !== -homePoint) return null;
  return { line: homePoint, home: spHome, away: spAway };
}

/** One book's total (Over/Under outcomes' shared point), or null. */
function totalOf(bookmaker) {
  const totals = marketOf(bookmaker, 'totals');
  const over = outcomeOf(totals, 'Over');
  const under = outcomeOf(totals, 'Under');
  const tOver = americanPriceString(over?.price);
  const tUnder = americanPriceString(under?.price);
  const overPoint = Number(over?.point);
  const underPoint = Number(under?.point);
  if (tOver == null || tUnder == null) return null;
  if (!Number.isFinite(overPoint) || !(overPoint > 0) || overPoint !== underPoint) {
    return null;
  }
  return { line: overPoint, over: tOver, under: tUnder };
}

/**
 * One bookmaker's markets from a raw Odds API game, in the board
 * line-set market shapes — or null unless every market in `markets`
 * is complete. The board's Odds API sets are always complete FOR THE
 * MARKETS THE SPORT CARRIES: a partial book never publishes through
 * THIS rule (the fallback merge, not a partial set, is how a thin
 * game gets covered) — the single exception is the college leagues'
 * partialMarkets relaxation (partialMarkets below), which is scoped
 * to them and still prefers a complete book over a partial one.
 *
 * The default is the team-sport set (h2h + spreads + totals): all
 * three must be complete, and the set publishes all three. MMA passes
 * ['h2h']: a complete moneyline IS a complete set, and spread / total
 * publish as null — the published shape always carries all three keys
 * (normalize.mjs's line sets do the same).
 *
 *   moneyline { home, away }          — h2h outcomes named by team
 *   spread    { line, home, away }    — line signed from the HOME
 *                                       team's perspective (the home
 *                                       outcome's point, verbatim)
 *   total     { line, over, under }   — Over/Under outcomes' shared point
 */
export function completeMarkets(bookmaker, homeTeam, awayTeam, markets = ALL_MARKETS) {
  if (!bookmaker || typeof bookmaker !== 'object') return null;
  const wanted = Array.isArray(markets) && markets.length ? markets : ALL_MARKETS;

  const moneyline = moneylineOf(bookmaker, homeTeam, awayTeam);
  if (wanted.includes('h2h') && moneyline == null) return null;

  let spread = null;
  if (wanted.includes('spreads')) {
    spread = spreadOf(bookmaker, homeTeam, awayTeam);
    if (spread == null) return null;
  }

  let total = null;
  if (wanted.includes('totals')) {
    total = totalOf(bookmaker);
    if (total == null) return null;
  }

  if (!moneyline && !spread && !total) return null;
  return { moneyline, spread, total };
}

/**
 * The college-league relaxation (2026-12-15): one bookmaker's
 * PARTIAL set — a complete moneyline plus at least one of spread /
 * total complete, the missing market null — or null when even that
 * bar is not met. The published shape is the same { moneyline,
 * spread, total } triple completeMarkets returns (the shape always
 * carries all three keys; a null market renders as no-line in the
 * app, and BYOL lets the user supply it). Only markets the book
 * actually offers appear — nothing is borrowed from another book
 * or filled in. A moneyline-only book does NOT qualify: a set with
 * no line at all is a fixture, not a priced game, and fixtures are
 * the ESPN layer's job, not this one's.
 */
export function partialMarkets(bookmaker, homeTeam, awayTeam) {
  if (!bookmaker || typeof bookmaker !== 'object') return null;
  const moneyline = moneylineOf(bookmaker, homeTeam, awayTeam);
  if (moneyline == null) return null;
  const spread = spreadOf(bookmaker, homeTeam, awayTeam);
  const total = totalOf(bookmaker);
  if (spread == null && total == null) return null;
  return { moneyline, spread, total };
}

/**
 * Choose the ONE bookmaker whose line set publishes for a game:
 * BOOKMAKER_PREFERENCE order first, then payload order — in both cases
 * only a bookmaker complete for the sport's markets (`markets`,
 * defaulting to the full team-sport set) qualifies. With
 * `partialOk` (the college leagues only), a second pass over the
 * same ordered books accepts a partialMarkets set when NO book is
 * complete — a complete set from any book still beats a partial
 * set from a preferred one. Returns { bookmaker, markets } or
 * null when no book qualifies.
 */
export function chooseBookmaker(game, markets = ALL_MARKETS, { partialOk = false } = {}) {
  const books = Array.isArray(game?.bookmakers) ? game.bookmakers : [];
  const usable = books.filter(
    (b) => b && typeof b === 'object' && typeof b.title === 'string' && b.title.trim()
  );
  const ordered = [
    ...BOOKMAKER_PREFERENCE.map((key) => usable.find((b) => b.key === key)).filter(Boolean),
    ...usable.filter((b) => !BOOKMAKER_PREFERENCE.includes(b.key)),
  ];
  for (const bookmaker of ordered) {
    const chosen = completeMarkets(bookmaker, game.home_team, game.away_team, markets);
    if (chosen) return { bookmaker, markets: chosen };
  }
  if (partialOk) {
    for (const bookmaker of ordered) {
      const chosen = partialMarkets(bookmaker, game.home_team, game.away_team);
      if (chosen) return { bookmaker, markets: chosen };
    }
  }
  return null;
}

/**
 * One raw Odds API game → { entry, slateItem } in the published board /
 * slate shapes, or null when the game cannot be identified honestly or
 * no bookmaker carries a complete line set (for a partialMarkets
 * league: no bookmaker carrying even the partial bar). `fetchedAt` is the SWEEP's
 * fetch time — the board's as-of time for every price in the set.
 *
 * Ids keep the collector's apisp-board- / apisp-slate- scheme with The
 * Odds API game id as the game component: the app joins slate items to
 * board entries by that scheme, and the prices' provenance is carried
 * honestly by the line set's bookmaker name and the feed's boardMeta.
 */
export function oddsApiGameToBoard(game, sport, fetchedAt) {
  // The league code and market set come from THIS layer's maps, not
  // SPORT_APIS: MMA is a board sport only here (API-Sports MMA is not
  // wired), and it must still publish — sport "MMA", league "UFC".
  const league = ODDS_API_SPORT_LABELS[sport];
  const markets = ODDS_API_SPORT_MARKETS[sport];
  return buildBoardEntry(game, { sport, league, markets, idKey: sport, fetchedAt });
}

/**
 * The same mapping for one LEAGUE (Wave 2): the entry carries the
 * league's display sport and publishes under the league code. Board
 * ids stay sport-keyed for the five legacy leagues (the published
 * feed's carry-over bookkeeping keys on them) and are league-keyed
 * for the expansion leagues, whose display sports are shared.
 */
export function oddsApiGameToBoardForLeague(game, leagueCode, fetchedAt) {
  const cfg = ODDS_API_LEAGUES[leagueCode];
  if (!cfg) return null;
  const idKey = LEGACY_ODDS_LEAGUES.includes(leagueCode) ? cfg.sport : leagueCode;
  return buildBoardEntry(game, {
    sport: cfg.sport,
    league: leagueCode,
    markets: cfg.markets,
    partialOk: cfg.partialMarkets === true,
    idKey,
    fetchedAt,
  });
}

function buildBoardEntry(game, { sport, league, markets, partialOk = false, idKey, fetchedAt }) {
  if (!league || !markets || !game || typeof game !== 'object') return null;
  if (typeof game.id !== 'string' || !game.id) return null;
  const home = typeof game.home_team === 'string' ? game.home_team.trim() : '';
  const away = typeof game.away_team === 'string' ? game.away_team.trim() : '';
  if (!home || !away) return null;
  const startTs = Date.parse(typeof game.commence_time === 'string' ? game.commence_time : '');
  if (!Number.isFinite(startTs) || startTs <= 0) return null;
  const fetchedMs = Date.parse(typeof fetchedAt === 'string' ? fetchedAt : '');
  if (!Number.isFinite(fetchedMs)) return null;
  const fetchedIso = new Date(fetchedMs).toISOString();

  const chosen = chooseBookmaker(game, markets, { partialOk });
  if (!chosen) return null;
  const lineSet = {
    bookmaker: chosen.bookmaker.title.trim(),
    fetchedAt: fetchedIso,
    moneyline: chosen.markets.moneyline,
    spread: chosen.markets.spread,
    total: chosen.markets.total,
  };
  const entry = {
    id: `apisp-board-${idKey}-${game.id}`,
    gameId: game.id,
    sport,
    league,
    home,
    away,
    homeCode: null,
    awayCode: null,
    startTs,
    startAt: new Date(startTs).toISOString(),
    lineSets: [lineSet],
  };
  // Slate twin via the same normalizer the API-Sports path uses, so the
  // shape cannot drift. The Odds API lists in-play and upcoming games;
  // a commence time in the past means the game has started.
  const slateItem = toSlateItem({
    id: game.id,
    sport,
    sportLabel: league,
    home,
    away,
    homeCode: null,
    awayCode: null,
    homeScore: null,
    awayScore: null,
    status: startTs <= fetchedMs ? 'live' : 'upcoming',
    statusLong: null,
    startTs,
  });
  // Expansion leagues share a display sport with a legacy league, so
  // their slate ids key on the league to stay unique and joinable.
  if (idKey !== sport) slateItem.id = `apisp-slate-${idKey}-${game.id}`;
  return { entry, slateItem };
}

/**
 * A published board entry → its slate twin. Used on carry-over runs,
 * where the entry survives from the prior feed but the slate is rebuilt
 * every run. Status is read against the CURRENT time (a carried game
 * may have tipped off since the sweep).
 */
export function boardEntryToSlateItem(entry, nowMs) {
  if (!entry || typeof entry !== 'object') return null;
  // A carried entry may belong to an API-Sports sport OR an
  // Odds-API-only board sport (MMA, and Soccer since Wave 2) —
  // accept either map's sports, plus every league-sweep display sport.
  const knownSport =
    SPORT_APIS[entry.sport] ||
    ODDS_API_SPORT_LABELS[entry.sport] ||
    Object.values(ODDS_API_LEAGUES).some((cfg) => cfg.sport === entry.sport);
  if (!knownSport || !entry.home || !entry.away) {
    return null;
  }
  if (!Number.isFinite(entry.startTs) || entry.startTs <= 0) return null;
  const item = toSlateItem({
    id: entry.gameId,
    sport: entry.sport,
    sportLabel: entry.league,
    home: entry.home,
    away: entry.away,
    homeCode: entry.homeCode ?? null,
    awayCode: entry.awayCode ?? null,
    homeScore: null,
    awayScore: null,
    status: entry.startTs <= nowMs ? 'live' : 'upcoming',
    statusLong: null,
    startTs: entry.startTs,
  });
  // Keep the league-keyed slate id the sweep published (see
  // buildBoardEntry) so a carried entry's slate twin is identical.
  if (
    entry.league &&
    ODDS_API_LEAGUES[entry.league] &&
    !LEGACY_ODDS_LEAGUES.includes(entry.league)
  ) {
    item.id = `apisp-slate-${entry.league}-${entry.gameId}`;
  }
  return item;
}

/** A whole Odds API bulk response (array of games) → board + slate lists. */
export function oddsApiPayloadToBoard(games, sport, fetchedAt) {
  const entries = [];
  const slateItems = [];
  for (const game of Array.isArray(games) ? games : []) {
    const mapped = oddsApiGameToBoard(game, sport, fetchedAt);
    if (!mapped) continue;
    entries.push(mapped.entry);
    slateItems.push(mapped.slateItem);
  }
  return { entries, slateItems };
}

/** The league variant: one league's bulk response → board + slate lists. */
export function oddsApiPayloadToBoardForLeague(games, leagueCode, fetchedAt) {
  const entries = [];
  const slateItems = [];
  for (const game of Array.isArray(games) ? games : []) {
    const mapped = oddsApiGameToBoardForLeague(game, leagueCode, fetchedAt);
    if (!mapped) continue;
    entries.push(mapped.entry);
    slateItems.push(mapped.slateItem);
  }
  return { entries, slateItems };
}

/**
 * The PER-SPORT sweep decision (the gate is per sport since the MMA
 * addition, 2026-11-17: a newly added sport must not wait for the
 * other sports' gate). Inputs are that sport's last successful sweep
 * time and the shared pool's remaining credits. Rules, in order:
 *   - remaining credits known and below LOW_CREDIT_FLOOR → skip
 *     ('skipped-low-credits'); the shared pool is never drained by the
 *     board.
 *   - last sweep younger than the gate (minus SWEEP_GATE_TOLERANCE_MS,
 *     so a gate opening during a run's startup jitter still sweeps
 *     in that run) → skip ('carried').
 *   - otherwise → sweep ('due'; also a sport with no recorded sweep).
 */
export function shouldSweep({ nowMs, lastSweepMs, creditsRemaining, intervalMs = SWEEP_MIN_INTERVAL_MS }) {
  if (
    creditsRemaining != null &&
    Number.isFinite(Number(creditsRemaining)) &&
    Number(creditsRemaining) < LOW_CREDIT_FLOOR
  ) {
    return { sweep: false, reason: 'skipped-low-credits' };
  }
  if (
    lastSweepMs != null &&
    Number.isFinite(lastSweepMs) &&
    nowMs - lastSweepMs < intervalMs - SWEEP_GATE_TOLERANCE_MS
  ) {
    return { sweep: false, reason: 'carried' };
  }
  return { sweep: true, reason: 'due' };
}

/**
 * Per-sport last-successful-sweep times from a prior feed's boardMeta,
 * as { oddsSportKey: epochMs }. Reads boardMeta.oddsApiSportsFetchedAt
 * (the per-sport map, ISO values); MIGRATION: a meta written before
 * the per-sport map existed carries only the global oddsApiFetchedAt
 * (the moment every then-wired sport swept together), so the four
 * original sports inherit it for any key the map lacks. A sport with
 * no time in either place (e.g. MMA on its first run) has no entry —
 * it is due immediately. Unknown keys and unparseable times drop out.
 */
export function sportsFetchedAtFromMeta(priorMeta) {
  const byKey = {};
  const map =
    priorMeta?.oddsApiSportsFetchedAt &&
    typeof priorMeta.oddsApiSportsFetchedAt === 'object'
      ? priorMeta.oddsApiSportsFetchedAt
      : {};
  for (const sportKey of Object.values(ODDS_API_SPORT_KEYS)) {
    const ms = Date.parse(typeof map[sportKey] === 'string' ? map[sportKey] : '');
    if (Number.isFinite(ms)) byKey[sportKey] = ms;
  }
  const globalMs = Date.parse(
    typeof priorMeta?.oddsApiFetchedAt === 'string' ? priorMeta.oddsApiFetchedAt : ''
  );
  if (Number.isFinite(globalMs)) {
    for (const sport of ['Basketball', 'Football', 'Baseball', 'Hockey']) {
      const sportKey = ODDS_API_SPORT_KEYS[sport];
      if (byKey[sportKey] == null) byKey[sportKey] = globalMs;
    }
  }
  return byKey;
}

/**
 * This run's sweep plan: which display sports are DUE (their own gate
 * is open — no recorded sweep, or the last one is at least
 * SWEEP_MIN_INTERVAL_MS old) and which CARRY OVER. The low-credit
 * floor is GLOBAL: when the shared pool is under it, nothing sweeps
 * (lowCredits: true, due: []) regardless of any sport's gate.
 * `lastFetchMs` is the migrated per-sport map (see
 * sportsFetchedAtFromMeta), echoed back so the caller can persist the
 * updated map without recomputing the migration.
 */
export function sweepPlan({ nowMs, priorMeta, creditsRemaining }) {
  const lastFetchMs = sportsFetchedAtFromMeta(priorMeta);
  const due = [];
  const carriedSports = [];
  let lowCredits = false;
  for (const [sport, sportKey] of Object.entries(ODDS_API_SPORT_KEYS)) {
    const decision = shouldSweep({
      nowMs,
      lastSweepMs: lastFetchMs[sportKey] ?? null,
      creditsRemaining,
    });
    if (decision.reason === 'skipped-low-credits') lowCredits = true;
    else if (decision.sweep) due.push(sport);
    else carriedSports.push(sport);
  }
  return { lowCredits, due, carriedSports, lastFetchMs };
}

/**
 * Per-LEAGUE last-successful-sweep times from a prior feed's
 * boardMeta, as { leagueCode: epochMs }. Reads the league map
 * (boardMeta.oddsApiLeaguesFetchedAt, ISO values); MIGRATION: a
 * meta written before the league map existed carries only the
 * per-sport map, and each legacy league inherits its display
 * sport's stamp (it was that sport's only league, so the stamp IS
 * its last sweep). Expansion leagues have no fallback — no stamp
 * means never swept, due on their first in-season run.
 */
export function leagueFetchedAtFromMeta(priorMeta) {
  const byLeague = {};
  const map =
    priorMeta?.oddsApiLeaguesFetchedAt &&
    typeof priorMeta.oddsApiLeaguesFetchedAt === 'object'
      ? priorMeta.oddsApiLeaguesFetchedAt
      : {};
  for (const league of Object.keys(ODDS_API_LEAGUES)) {
    const ms = Date.parse(typeof map[league] === 'string' ? map[league] : '');
    if (Number.isFinite(ms)) byLeague[league] = ms;
  }
  const bySportKey = sportsFetchedAtFromMeta(priorMeta);
  for (const league of LEGACY_ODDS_LEAGUES) {
    if (byLeague[league] != null) continue;
    const ms = bySportKey[ODDS_API_LEAGUES[league].sportKey];
    if (Number.isFinite(ms)) byLeague[league] = ms;
  }
  return byLeague;
}

/**
 * This run's LEAGUE sweep plan (Wave 2): which leagues are DUE
 * (in season, and their own gate is open), which CARRY (in season,
 * gate closed), and which are OUT OF SEASON (never called — their
 * entries still carry over like everyone else's). The low-credit
 * floor stays GLOBAL: under it, nothing sweeps. `lastFetchMs` is
 * the migrated per-league map, echoed for the caller to persist.
 */
export function leagueSweepPlan({ nowMs, priorMeta, creditsRemaining }) {
  const lastFetchMs = leagueFetchedAtFromMeta(priorMeta);
  const due = [];
  const carriedLeagues = [];
  const outOfSeason = [];
  let lowCredits = false;
  for (const [league, cfg] of Object.entries(ODDS_API_LEAGUES)) {
    // A retired league (NCAAW) is never planned — not due, not
    // carried, not out-of-season bookkeeping: its board comes from
    // its replacement source, and no credits are spent here.
    if (cfg.retired === true) continue;
    if (!leagueInSeason(league, nowMs)) {
      outOfSeason.push(league);
      continue;
    }
    const decision = shouldSweep({
      nowMs,
      lastSweepMs: lastFetchMs[league] ?? null,
      creditsRemaining,
      intervalMs: cfg.intervalMs,
    });
    if (decision.reason === 'skipped-low-credits') lowCredits = true;
    else if (decision.sweep) due.push(league);
    else carriedLeagues.push(league);
  }
  if (lowCredits) return { lowCredits, due: [], carriedLeagues, outOfSeason, lastFetchMs };
  return { lowCredits, due, carriedLeagues, outOfSeason, lastFetchMs };
}

/**
 * The prior published board's Odds API entries, carried into this run
 * verbatim when no sweep happens. Identified by the ids the last sweep
 * recorded in boardMeta.oddsApiGameIds (API-Sports entries are never
 * carried — that layer republishes its own every run). Games that
 * started more than CARRY_MAX_START_AGE_MS ago are dropped: their odds
 * are dead and the game is over or nearly so.
 */
export function carryOverEntries(priorBoard, priorMeta, nowMs) {
  const ids = new Set(
    Array.isArray(priorMeta?.oddsApiGameIds) ? priorMeta.oddsApiGameIds : []
  );
  if (ids.size === 0 || !Array.isArray(priorBoard)) return [];
  return priorBoard.filter(
    (entry) =>
      entry &&
      ids.has(entry.id) &&
      Number.isFinite(entry.startTs) &&
      entry.startTs > nowMs - CARRY_MAX_START_AGE_MS
  );
}

function teamKey(name) {
  return String(name || '').trim().toLowerCase();
}

/**
 * Cross-source identity: same sport, same team pair (either
 * orientation), start times within tolerance. Used ONLY to keep an
 * API-Sports fallback entry from duplicating a game The Odds API
 * already covers — never to blend the two sources' prices.
 */
export function sameGame(a, b) {
  if (!a || !b || a.sport !== b.sport) return false;
  const aHome = teamKey(a.home);
  const aAway = teamKey(a.away);
  if (!aHome || !aAway) return false;
  const samePair =
    (aHome === teamKey(b.home) && aAway === teamKey(b.away)) ||
    (aHome === teamKey(b.away) && aAway === teamKey(b.home));
  if (!samePair) return false;
  if (!Number.isFinite(a.startTs) || !Number.isFinite(b.startTs)) return false;
  return Math.abs(a.startTs - b.startTs) <= SAME_GAME_START_TOLERANCE_MS;
}

/**
 * Board merge: Odds API entries first (they win every shared game),
 * then API-Sports entries for games The Odds API does not carry.
 */
export function mergeBoard(oddsEntries, apiSportsEntries) {
  const merged = [...(Array.isArray(oddsEntries) ? oddsEntries : [])];
  for (const entry of Array.isArray(apiSportsEntries) ? apiSportsEntries : []) {
    if (!merged.some((o) => sameGame(o, entry))) merged.push(entry);
  }
  return merged;
}

function slateTeams(item) {
  const parts = String(item?.teams || '').split(' vs ');
  if (parts.length !== 2) return null;
  return { away: parts[0], home: parts[1] };
}

/**
 * Slate merge with the same rule, in slate terms: an Odds API slate
 * item and an API-Sports slate item describing the same game collapse
 * to the ODDS API item — its id is the one that joins the Odds API
 * board entry in the app, so the game lists once, with its prices.
 */
export function mergeSlate(oddsItems, apiSportsItems) {
  const merged = [...(Array.isArray(oddsItems) ? oddsItems : [])];
  const asGames = merged
    .map((item) => {
      const t = slateTeams(item);
      return t ? { sport: item.sport, startTs: item.startTs, ...t } : null;
    })
    .filter(Boolean);
  for (const item of Array.isArray(apiSportsItems) ? apiSportsItems : []) {
    const t = slateTeams(item);
    if (!t) {
      merged.push(item);
      continue;
    }
    const game = { sport: item.sport, startTs: item.startTs, ...t };
    if (!asGames.some((o) => sameGame(o, game))) {
      merged.push(item);
      asGames.push(game);
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// Notable Lines failover (Phase 5, 2026-11-17)
//
// The feed's `picks` — the cards the BetTracker Home screen renders as
// "Today's notable lines", whose first card the app also features as
// the "Model snapshot" matchup — normally come from the API-Sports
// picks pipeline in collector.mjs (buildSportFeed → toPickCard). When
// API-Sports suspended the account on 2026-11-17 that pipeline went
// dark (its collector pass is gated off — see collector.mjs's
// apiSportsCollectorEnabled) and the Home sections emptied, while the
// Odds API board above stayed full. This failover rebuilds the same
// pick cards from the board entries THIS layer already produced, so
// the product stays whole. It is a FALLBACK only: the collector calls
// it solely when the API-Sports pass produced zero picks, one edition's
// picks come from ONE source, and every fallback card is labeled
// (below). Sources are never blended inside one edition's picks.
//
// Honesty rules:
//  - The probability on a fallback card is the probability IMPLIED BY
//    THE BOOKMAKER'S MONEYLINE — the exact quantity the API-Sports
//    cards publish (normalize.mjs's "how far off" rule). No model
//    probability, projection, or pick the board does not support is
//    invented: the card's "pick" is the moneyline favorite, with its
//    spread from the SAME book's line set when that book carries one.
//  - Every fallback card carries `source: 'the-odds-api'` — the same
//    provenance string boardMeta uses — and the collector records the
//    edition's picks source in the feed's `picksMeta`. API-Sports
//    cards are byte-for-byte the toPickCard shape they have always
//    been (no source field — their provenance is picksMeta's
//    'api-sports'); a fallback card is the toPickCard shape PLUS the
//    source field, nothing else changed, so the app's reader sees the
//    fields it already consumes.
//  - Only the four API-Sports pipeline sports are eligible (the keys
//    of SPORT_APIS). MMA stays board-only, exactly as it is on the
//    primary path — README: "MMA has no slate/picks/aggregates
//    presence beyond the board."
//  - Input is the Odds layer's OWN entries (fresh sweeps + verbatim
//    carry-over), never the merged board: the merged board can contain
//    API-Sports fallback entries, and labeling one of those
//    'the-odds-api' would be a false provenance claim.
//
// Selection rule ("notable"), deterministic, per sport:
//  1. Eligible: the entry starts in the future and within the next
//     NOTABLE_WINDOW_MS (24h — the same window the API-Sports pass
//     uses for its odds candidates, ODDS_WINDOW_HOURS in
//     collector.mjs), and its chosen line set carries a complete
//     moneyline (both prices readable as American odds).
//  2. Ranked by CLOSEST LINE first: ascending gap between the two
//     sides' implied probabilities — the most competitive matchups
//     are the notable ones. Ties break by earliest start, then by
//     entry id, so the same board always yields the same cards.
//  3. Capped at NOTABLE_MAX_PER_SPORT per sport — the same cap the
//     API-Sports pass applies (MAX_PICKS_PER_SPORT in collector.mjs).
//  The published list is then ordered by start time, exactly like the
//  primary path's editions (the collector sorts picks by startTs), so
//  the featured first card is the earliest-starting selected matchup.
// ---------------------------------------------------------------------------

/** The provenance label every Odds-derived pick card carries. */
export const NOTABLE_PICKS_SOURCE = 'the-odds-api';

/** Per-sport cap for fallback picks — mirrors the primary path's cap. */
export const NOTABLE_MAX_PER_SPORT = 3;

/** Fallback eligibility window — mirrors the primary path's 24h odds window. */
export const NOTABLE_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * American price ('-150' / '+130', string or number) → the probability
 * it implies, 0–100 rounded, or null when the price cannot be a real
 * American price (same validity rule as americanPriceString).
 */
export function americanToImpliedPct(price) {
  const n = Number(typeof price === 'string' ? price.trim() : price);
  if (!Number.isFinite(n) || n === 0 || Math.abs(n) < 100) return null;
  const pct = n < 0 ? (Math.abs(n) / (Math.abs(n) + 100)) * 100 : (100 / (n + 100)) * 100;
  return Math.round(pct);
}

/** Both sides' implied percentages from a board entry's chosen line set, or null. */
function moneylineImplied(entry) {
  const set = Array.isArray(entry?.lineSets) ? entry.lineSets[0] : null;
  const ml = set?.moneyline;
  if (!ml) return null;
  const homePct = americanToImpliedPct(ml.home);
  const awayPct = americanToImpliedPct(ml.away);
  if (homePct == null || awayPct == null) return null;
  return { homePct, awayPct };
}

/** The favorite's spread as a signed string ('-4.5'), from the HOME-signed board line. */
function favoriteSpreadString(spread, favSide) {
  if (!spread || !Number.isFinite(spread.line) || spread.line === 0) return null;
  const favLine = favSide === 'home' ? spread.line : -spread.line;
  return favLine > 0 ? `+${favLine}` : `${favLine}`;
}

/**
 * One Odds API board entry → a pick card in the exact toPickCard shape
 * the app already renders, PLUS `source: 'the-odds-api'`. The favorite
 * is the moneyline favorite of the entry's chosen (single-book) line
 * set; an exact pick'em goes to the home side, mirroring
 * extractFavoriteLine's tie rule. Returns null when the entry cannot
 * produce an honest card: not an API-Sports-pipeline sport (MMA),
 * unidentifiable game, no named bookmaker, or no complete moneyline.
 */
export function boardEntryToPickCard(entry) {
  if (!entry || typeof entry !== 'object') return null;
  if (!SPORT_APIS[entry.sport]) return null;
  if (entry.gameId == null || !entry.home || !entry.away || !entry.league) return null;
  if (!Number.isFinite(entry.startTs) || entry.startTs <= 0) return null;
  const set = Array.isArray(entry.lineSets) ? entry.lineSets[0] : null;
  if (!set || typeof set.bookmaker !== 'string' || !set.bookmaker.trim()) return null;
  const implied = moneylineImplied(entry);
  if (!implied) return null;
  const favSide = implied.homePct >= implied.awayPct ? 'home' : 'away';
  const card = toPickCard(
    {
      id: entry.gameId,
      sport: entry.sport,
      sportLabel: entry.league,
      home: entry.home,
      away: entry.away,
      startTs: entry.startTs,
    },
    {
      favName: favSide === 'home' ? entry.home : entry.away,
      impliedPct: favSide === 'home' ? implied.homePct : implied.awayPct,
      bookmaker: set.bookmaker.trim(),
      spread: favoriteSpreadString(set.spread, favSide),
    }
  );
  return { ...card, source: NOTABLE_PICKS_SOURCE };
}

/**
 * The failover pick list for one edition: the notable cards from the
 * Odds layer's board entries, selected by the rule in the section
 * header above (closest moneylines, per-sport cap, 24h upcoming
 * window), published in start-time order. Pure — `nowMs` is injected
 * so tests are deterministic.
 */
export function notablePicksFromBoard(
  entries,
  { nowMs = Date.now(), maxPerSport = NOTABLE_MAX_PER_SPORT, windowMs = NOTABLE_WINDOW_MS } = {}
) {
  const bySport = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !SPORT_APIS[entry.sport]) continue;
    if (!Number.isFinite(entry.startTs)) continue;
    if (entry.startTs <= nowMs || entry.startTs > nowMs + windowMs) continue;
    const implied = moneylineImplied(entry);
    if (!implied) continue;
    const closeness = Math.abs(implied.homePct - implied.awayPct);
    if (!bySport.has(entry.sport)) bySport.set(entry.sport, []);
    bySport.get(entry.sport).push({ entry, closeness });
  }
  const cards = [];
  for (const list of bySport.values()) {
    list.sort(
      (a, b) =>
        a.closeness - b.closeness ||
        a.entry.startTs - b.entry.startTs ||
        String(a.entry.id).localeCompare(String(b.entry.id))
    );
    for (const { entry } of list.slice(0, maxPerSport)) {
      const card = boardEntryToPickCard(entry);
      if (card) cards.push(card);
    }
  }
  cards.sort(
    (a, b) => a.startTs - b.startTs || String(a.id).localeCompare(String(b.id))
  );
  return cards;
}
