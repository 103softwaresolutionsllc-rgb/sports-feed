/**
 * rundownValidator.mjs — the TheRundown SHADOW VALIDATOR (Fix (d),
 * Isaac's authorization 2026-12-15).
 *
 * What this is: an internal validation leg inside the collector. After
 * an edition's board is built and published, it pulls TheRundown's
 * free-plan data for the leagues on the published board and compares
 * it against the line sets the primary provider (The Odds API)
 * actually published: price disagreements, stale board prices, moved
 * lines, and coverage gaps in both directions. Findings are written
 * to a per-run artifact under `validation/` in the same Blob store,
 * plus a rolling index — the same sidecar idiom as history.mjs,
 * predictions.mjs and health.mjs.
 *
 * LICENSING BOUNDARY (non-negotiable): TheRundown's free plan is
 * INTERNAL USE ONLY (its pricing page: Free display rights =
 * "Internal use"; commercial display begins on Pro). Its data must
 * never appear in feed.json's board, slate, or any app-visible field,
 * in raw or transformed form. This module therefore publishes ONLY
 * board-side facts (the board's own game ids, team names, bookmaker,
 * prices and fetch times) plus aggregate counts. No TheRundown price,
 * line value, timestamp, or any number derived from one is written
 * to the artifact. The app never reads `validation/`; the artifact
 * exists for the operator (and the Intelligence Engine's internal
 * checks), exactly as health.json does.
 *
 * NEVER-BREAK-THE-FEED GUARANTEE (same as the other sidecars, and
 * stronger in placement): persistRundownValidation() is called only
 * AFTER the feed.json write has succeeded, catches every failure, and
 * never throws. The validator's own fetches are time-bounded and its
 * comparison work is pure; a TheRundown outage, a quota exhaustion,
 * or a Blob failure degrades to artifact/log lines. The published
 * feed is byte-identical whether the validator runs, no-ops, or
 * fails — the failure-isolation tests live in
 * tests/rundown-validator.test.mjs.
 *
 * KEY STATE: the validator reads its key from THERUNDOWN_API_KEY.
 * Until Isaac pastes that variable into the Vercel project, every
 * run takes the no-op path: an artifact entry recording
 * 'not-configured' and nothing else. That path is the one production
 * exercises first, so it is kept perfectly clean — no fetch is even
 * attempted without a key.
 *
 * DATA-POINT BUDGET (TheRundown docs, "Rate Limits by Plan",
 * checked 2026-12-15): a response costs 2 points per returned event
 * (one `events` + one `scores`) plus 1 point per returned price (one
 * book's price on one side of one line). Filtered the way this
 * module calls — the three free books, markets 1/2/3 (moneyline,
 * spread, total), main lines only, closed lines hidden — one game
 * costs at most 2 + 3 books x 6 prices = 20 points (their own worked
 * example: one NFL game, all three books, all three markets = 20).
 * Free caps: 20,000 points per UTC day and 200,000 per UTC month,
 * reported on every response via the X-Datapoints* headers, which
 * this module reads and records.
 *
 * PACING (revised 2026-12-15, after the first live run): the
 * per-game estimate above badly understates real slates — the
 * first live run's single checked pair cost 595 ACTUAL points, so
 * a budget enforced on estimates is fiction. Three mechanisms now
 * govern spend, all driven by actuals:
 *
 * 1. ACTUAL ACCOUNTING. Every response's X-Datapoints header is
 *    accumulated into usage.pointsThisRun as it arrives, and the
 *    stop decision before each subsequent call compares that
 *    actual total against the run's allowance. (When a response
 *    carries no header, the call is costed from its own payload
 *    by the provider's formula — 2 per event + 1 per price — and
 *    flagged estimated in the artifact.) A single call can still
 *    overshoot the allowance by its own cost; its cost is only
 *    knowable after the fact. What the accounting guarantees is
 *    that overshoot is never compounded by further calls.
 *
 * 2. A MONTHLY PACING GOVERNOR on a fixed 30-DAY CYCLE (Isaac's
 *    ruling, 2026-12-15): the pacing basis is a regular 30-day
 *    cycle anchored to a fixed epoch — not calendar-month lengths
 *    and not the provider's reset quirks. The run allowance is
 *        (monthlyRemaining − holdback) / runsRemainingInCycle
 *        x safetyFactor,
 *    clamped to [floor, ceiling] and capped by the daily window's
 *    remaining-minus-reserve. The holdback (20,000) sets the spend
 *    target at 180,000 of the 200,000 monthly cap (>=10% headroom);
 *    the ceiling (375 = 180,000 / (30 days x 16 runs)) means even
 *    a misread governor cannot project over target at full
 *    cadence; the floor keeps a run useful while any pacing
 *    budget remains. The allowance is recomputed after EVERY
 *    response from the freshest headers — live, the /affiliates
 *    response carries no monthly window, so the events responses
 *    are the governor's real data source and the first call of a
 *    run is the only one ever gated on an assumed window (still
 *    ceiling-bounded). The provider's header-reported remaining
 *    also governs the hard stops (the 500-point reserve and 429
 *    handling) — the cycle shapes distribution, the headers guard
 *    the true caps, and because the governor always works from
 *    actual remaining, overspend early in a window shrinks later
 *    allowances automatically and spend stops entirely once the
 *    remaining balance reaches the holdback.
 *
 * 3. ROTATION. League-date pairs are visited in a deterministic
 *    rotation that advances one pair per collector period
 *    (~90 minutes), soonest-starting pairs first within the
 *    ordering, so a run allowance that covers only a pair or two
 *    still walks the whole slate across the day instead of
 *    re-checking the same pair every run.
 *
 * The calls themselves are already narrowed by every filter the
 * provider documents — the three free books only (affiliate_ids),
 * markets 1/2/3 only, main lines only, closed lines hidden. No
 * documented parameter trims the response further (there is no
 * per-game or per-team filter, and no way to exclude the scores
 * half of the per-event charge), so per-pair cost is whatever the
 * slate costs; pacing, not narrowing, is the control.
 */

import { put, head } from '@vercel/blob';

export const RUNDOWN_API_BASE = 'https://therundown.io/api/v2';
export const VALIDATION_INDEX_PATH = 'validation/index.json';
export const MAX_VALIDATION_INDEX_ENTRIES = 500;

/** Board league code → TheRundown sport id (from its /sports table,
 *  verified live 2026-12-15). Only leagues TheRundown carries are
 *  here; UFC/MMA, WNBA, MLB and the ESPN-sourced NCAAW are not
 *  validator leagues (the free plan's pre-match scope and the
 *  brief's league list bound the set). */
export const RUNDOWN_SPORT_IDS = {
  NBA: 4,
  NFL: 2,
  NCAAF: 1,
  NCAAM: 5,
  NHL: 6,
  MLS: 10,
};

/** The free plan's three books, by the names its affiliates table
 *  and the board's line sets both use. Ids are NEVER hardcoded:
 *  they are resolved from the live /affiliates response each run. */
export const FREE_BOOK_NAMES = ['DraftKings', 'FanDuel', 'BetMGM'];

/** TheRundown market ids: 1 moneyline, 2 handicap (spread), 3 totals. */
export const RUNDOWN_MARKET_IDS = [1, 2, 3];

/** Identity matching (reporting only — Fix (d) safeguard S2):
 *  a confident match needs the same league, the same normalized
 *  home and away names, and a start time within this tolerance.
 *  Names matching with a start inside the wider window (or a
 *  home/away swap) is UNCERTAIN: counted, never merged, never
 *  compared. */
export const START_MATCH_TOLERANCE_MS = 30 * 60 * 1000;
export const START_UNCERTAIN_TOLERANCE_MS = 2 * 60 * 60 * 1000;

/** American-price disagreement bar, in odds points (e.g. -110 vs
 *  -121 disagrees; -110 vs -115 does not). */
export const PRICE_DISAGREEMENT_THRESHOLD = 10;

/** Free-plan caps from the provider's docs (the response headers
 *  are authoritative when present; these bound the design). */
export const FREE_DAILY_POINT_LIMIT = 20000;
export const FREE_MONTHLY_POINT_LIMIT = 200000;

/** Monthly spend target: 90% of the free monthly cap. The
 *  difference is the holdback the pacing governor never plans to
 *  spend, so a month of validator traffic projects to
 *  <= ~180,000 points with >=10% headroom under the cap. */
export const MONTHLY_SPEND_TARGET_POINTS = 180000;
export const MONTHLY_HOLDBACK_POINTS =
  FREE_MONTHLY_POINT_LIMIT - MONTHLY_SPEND_TARGET_POINTS;

/** The pacing cycle (Isaac's ruling, 2026-12-15): a regular
 *  30-day period, anchored to a fixed epoch — deliberately NOT
 *  the calendar month and NOT the provider's reset schedule.
 *  The provider's header-reported remaining still governs the
 *  hard stops; the cycle only distributes spend. */
export const MONTHLY_CYCLE_DAYS = 30;
export const CYCLE_EPOCH_MS = Date.UTC(2026, 0, 1);

/** Collector cadence: two interleaved ~90-minute schedules,
 *  ~16 editions a day — the divisor the governor paces against. */
export const RUNS_PER_DAY = 16;

/** Applied to the governor's raw allowance: estimation error and
 *  cycle/provider misalignment shave 5% off every run, and the
 *  per-run recompute self-corrects whatever remains. */
export const PACING_SAFETY_FACTOR = 0.95;

/** Per-run allowance ceiling: exactly the even-pace rate for the
 *  spend target over a full cycle (180,000 / (30 x 16) = 375), so
 *  no run's allowance can project the month over target. */
export const RUN_ALLOWANCE_CEILING_POINTS = 375;

/** Per-run allowance floor, applied only while pacing budget
 *  remains: enough for a modest slate pair, so a run late in the
 *  cycle still does useful work instead of dribbling to zero. */
export const RUN_ALLOWANCE_FLOOR_POINTS = 120;

/** Never START a call when the header-reported remaining points in
 *  either window are at or below this reserve. */
export const VALIDATOR_QUOTA_RESERVE_POINTS = 500;

export const FETCH_TIMEOUT_MS = 15000;

/** Distinct UTC dates per league per run (the board's horizon). */
export const MAX_DATES_PER_LEAGUE = 3;

const BLOB_WRITE_OPTS = {
  access: 'public',
  addRandomSuffix: false,
  allowOverwrite: true,
  contentType: 'application/json',
};

/** Blob pathname for one run's artifact. Pure; exported for tests. */
export function validationPathFor(generatedAt) {
  const ts = String(generatedAt || new Date().toISOString());
  return `validation/rundown-${ts.replace(/[:.]/g, '-')}.json`;
}

/**
 * Comparison key for a team name: lowercase, alphanumerics only.
 * "Portland Trail Blazers" (the board) and "Portland Trailblazers"
 * (TheRundown) collapse to the same key; genuinely different names
 * do not. Deliberately NO fuzzy matching and no alias guessing —
 * a name this key cannot reconcile falls to the uncertain bucket
 * at match time or stays unmatched, which is the honest failure
 * mode for a reporting-only comparison.
 */
export function normalizeTeamKey(name) {
  return String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

/** TheRundown splits a team into city/name + mascot; the board
 *  carries the joined form. */
export function rundownTeamName(team) {
  const joined = `${team?.name ?? ''} ${team?.mascot ?? ''}`.trim();
  return joined || String(team?.name ?? '').trim();
}

function isUsableAmericanPrice(n) {
  return Number.isFinite(n) && n !== 0 && Math.abs(n) >= 100;
}

function priceNumber(v) {
  const n = Number(v);
  return isUsableAmericanPrice(n) ? n : null;
}

/** Board prices are strings ('-110' / '+130'); parse to numbers. */
function boardPriceNumber(v) {
  if (typeof v !== 'string' && typeof v !== 'number') return null;
  return priceNumber(v);
}

/**
 * Resolve the free books' affiliate ids from a live /affiliates
 * payload. Matching is by normalized name CONTAINING the book's
 * normalized name ('Draftkings' in the table vs 'DraftKings' on
 * the board both normalize to 'draftkings'). Returns
 * [{ name, affiliateId }] in FREE_BOOK_NAMES order, omitting any
 * book the table does not carry — the validator then simply has
 * fewer books to compare, and the artifact says which resolved.
 */
export function resolveFreeBooks(affiliatesPayload) {
  const rows = Array.isArray(affiliatesPayload?.affiliates)
    ? affiliatesPayload.affiliates
    : [];
  const books = [];
  for (const name of FREE_BOOK_NAMES) {
    const key = normalizeTeamKey(name);
    const hit = rows.find(
      (a) => a && normalizeTeamKey(a.affiliate_name).includes(key)
    );
    if (hit && Number.isFinite(Number(hit.affiliate_id))) {
      books.push({ name, affiliateId: Number(hit.affiliate_id) });
    }
  }
  return books;
}

/**
 * One TheRundown event -> the comparison shape, or null when the
 * event cannot be identified honestly (missing teams or start).
 * Only pre-match-relevant events are comparable: finals and other
 * terminal states are excluded (the board never carries them).
 * Prices extracted are the books' MAIN lines only, per book:
 *   moneyline { home, away }        — price numbers
 *   spread    { line, home, away }  — line signed from the HOME
 *                                     team's perspective (the home
 *                                     participant's handicap value)
 *   total     { line, over, under }
 * A market a book has not posted a complete main line for stays
 * null for that book — never borrowed from another book.
 */
const TERMINAL_EVENT_STATUSES = new Set([
  'STATUS_FINAL',
  'STATUS_POSTPONED',
  'STATUS_CANCELED',
  'STATUS_CANCELLED',
  'STATUS_SUSPENDED',
]);

export function extractRundownEvent(event, bookIds) {
  if (!event || typeof event !== 'object') return null;
  const status = String(event?.score?.event_status ?? '');
  if (TERMINAL_EVENT_STATUSES.has(status)) return null;
  const teams = Array.isArray(event.teams) ? event.teams : [];
  const homeTeam = teams.find((t) => t?.is_home);
  const awayTeam = teams.find((t) => t?.is_away);
  if (!homeTeam || !awayTeam) return null;
  const home = rundownTeamName(homeTeam);
  const away = rundownTeamName(awayTeam);
  if (!home || !away) return null;
  const startMs = Date.parse(
    typeof event.event_date === 'string' ? event.event_date : ''
  );
  if (!Number.isFinite(startMs)) return null;

  const wanted = new Set((bookIds ?? []).map(String));
  const books = {};
  const markets = Array.isArray(event.markets) ? event.markets : [];
  for (const market of markets) {
    const marketId = Number(market?.market_id);
    if (!RUNDOWN_MARKET_IDS.includes(marketId)) continue;
    const participants = Array.isArray(market?.participants)
      ? market.participants
      : [];
    for (const participant of participants) {
      const lines = Array.isArray(participant?.lines) ? participant.lines : [];
      for (const line of lines) {
        const prices = line?.prices ?? {};
        for (const [affiliateId, price] of Object.entries(prices)) {
          if (!wanted.has(affiliateId) || !price?.is_main_line) continue;
          const value = priceNumber(price.price);
          if (value == null) continue;
          const book = (books[affiliateId] ??= {
            moneyline: null,
            spread: null,
            total: null,
          });
          const slot = { price: value, updatedAt: price.updated_at ?? null };
          if (marketId === 1) {
            // Moneyline: the participant IS a team.
            const ml = (book.moneyline ??= {});
            if (normalizeTeamKey(participant.name) === normalizeTeamKey(home)) {
              ml.home = slot;
            } else if (
              normalizeTeamKey(participant.name) === normalizeTeamKey(away)
            ) {
              ml.away = slot;
            }
          } else if (marketId === 2) {
            // Handicap: the line value is THIS participant's handicap.
            const handicap = Number(line.value);
            if (!Number.isFinite(handicap)) continue;
            const sp = (book.spread ??= {});
            if (normalizeTeamKey(participant.name) === normalizeTeamKey(home)) {
              sp.home = { ...slot, line: handicap };
            } else if (
              normalizeTeamKey(participant.name) === normalizeTeamKey(away)
            ) {
              sp.away = { ...slot, line: handicap };
            }
          } else if (marketId === 3) {
            const points = Number(line.value);
            if (!Number.isFinite(points) || !(points > 0)) continue;
            const tot = (book.total ??= {});
            if (String(participant.name).toLowerCase() === 'over') {
              tot.over = { ...slot, line: points };
            } else if (String(participant.name).toLowerCase() === 'under') {
              tot.under = { ...slot, line: points };
            }
          }
        }
      }
    }
  }
  // Normalize each book's partial extractions into complete-or-null
  // market shapes, in the board's conventions.
  for (const book of Object.values(books)) {
    const ml = book.moneyline;
    book.moneyline =
      ml?.home && ml?.away
        ? { home: ml.home, away: ml.away }
        : null;
    const sp = book.spread;
    book.spread =
      sp?.home && sp?.away && sp.away.line === -sp.home.line
        ? {
            line: sp.home.line,
            home: sp.home,
            away: sp.away,
          }
        : null;
    const tot = book.total;
    book.total =
      tot?.over && tot?.under && tot.over.line === tot.under.line
        ? { line: tot.over.line, over: tot.over, under: tot.under }
        : null;
  }
  return {
    home,
    away,
    homeKey: normalizeTeamKey(home),
    awayKey: normalizeTeamKey(away),
    startMs,
    startAt: new Date(startMs).toISOString(),
    books,
  };
}

/**
 * The board games the validator covers, grouped into (league, UTC
 * date) poll pairs. Only leagues in RUNDOWN_SPORT_IDS and only
 * entries carrying at least one line set are in scope (a line-less
 * entry has no published price to validate). Pairs are ordered by
 * their soonest game; dates per league capped at
 * MAX_DATES_PER_LEAGUE. Pure; exported for tests.
 */
export function boardPairsFor(feed) {
  const board = Array.isArray(feed?.board) ? feed.board : [];
  const byPair = new Map();
  for (const entry of board) {
    if (!entry || typeof entry !== 'object') continue;
    if (!(entry.league in RUNDOWN_SPORT_IDS)) continue;
    if (!Array.isArray(entry.lineSets) || entry.lineSets.length === 0) {
      continue;
    }
    if (!Number.isFinite(entry.startTs)) continue;
    const date = new Date(entry.startTs).toISOString().slice(0, 10);
    const key = `${entry.league}|${date}`;
    if (!byPair.has(key)) {
      byPair.set(key, {
        league: entry.league,
        sportId: RUNDOWN_SPORT_IDS[entry.league],
        date,
        games: [],
      });
    }
    byPair.get(key).games.push(entry);
  }
  const pairs = [...byPair.values()];
  // Cap dates per league (earliest dates first), then order pairs
  // by soonest game start.
  const datesByLeague = new Map();
  for (const pair of pairs) {
    if (!datesByLeague.has(pair.league)) datesByLeague.set(pair.league, []);
    datesByLeague.get(pair.league).push(pair);
  }
  const capped = [];
  for (const leaguePairs of datesByLeague.values()) {
    leaguePairs.sort((a, b) => a.date.localeCompare(b.date));
    capped.push(...leaguePairs.slice(0, MAX_DATES_PER_LEAGUE));
  }
  const soonest = (p) => Math.min(...p.games.map((g) => g.startTs));
  capped.sort((a, b) => soonest(a) - soonest(b));
  return capped;
}

/**
 * Match one board entry against extracted TheRundown events.
 * Returns { kind: 'matched', event } | { kind: 'uncertain' } |
 * { kind: 'none' }. Conservative by design (safeguard S2): an
 * exact-key, home/away-aligned, in-tolerance candidate is required
 * for 'matched', and it must be UNIQUE — two plausible candidates
 * are uncertainty, not a coin flip.
 */
export function matchBoardEntry(entry, rundownEvents) {
  const homeKey = normalizeTeamKey(entry?.home);
  const awayKey = normalizeTeamKey(entry?.away);
  if (!homeKey || !awayKey || !Number.isFinite(entry?.startTs)) {
    return { kind: 'none' };
  }
  const samePair = (ev, swapped) =>
    swapped
      ? ev.homeKey === awayKey && ev.awayKey === homeKey
      : ev.homeKey === homeKey && ev.awayKey === awayKey;
  const aligned = rundownEvents.filter((ev) => samePair(ev, false));
  const confident = aligned.filter(
    (ev) => Math.abs(ev.startMs - entry.startTs) <= START_MATCH_TOLERANCE_MS
  );
  if (confident.length === 1) return { kind: 'matched', event: confident[0] };
  if (confident.length > 1) return { kind: 'uncertain' };
  const near = rundownEvents.filter(
    (ev) =>
      (samePair(ev, false) || samePair(ev, true)) &&
      Math.abs(ev.startMs - entry.startTs) <= START_UNCERTAIN_TOLERANCE_MS
  );
  if (aligned.length > 0 || near.length > 0) return { kind: 'uncertain' };
  return { kind: 'none' };
}

/**
 * Compare one matched pair. The board side of every finding is the
 * board's OWN data (game id, book, price, fetchedAt); TheRundown
 * contributes only counts and booleans to the result — its prices
 * and timestamps never enter the returned object.
 *
 * The board's published set is ONE book's lines. The honest
 * comparison is against THE SAME book in TheRundown's set. When
 * the board's book is not one of the free books, the game counts
 * as matched-but-not-covered and no price comparison happens.
 */
export function compareMatchedGame(entry, rundownEvent, books) {
  const result = {
    bookCovered: false,
    priceComparisons: 0,
    disagreements: [],
    stale: [],
    lineMismatches: [],
  };
  const lineSet = Array.isArray(entry?.lineSets) ? entry.lineSets[0] : null;
  if (!lineSet) return result;
  const bookKey = normalizeTeamKey(lineSet.bookmaker);
  const book = (books ?? []).find(
    (b) => normalizeTeamKey(b.name) === bookKey
  );
  if (!book) return result;
  const theirs = rundownEvent.books?.[String(book.affiliateId)];
  if (!theirs) return result;
  result.bookCovered = true;

  const boardFetchedMs = Date.parse(lineSet.fetchedAt ?? '');
  const checkPrice = (market, side, boardPriceRaw, theirSlot) => {
    const boardPrice = boardPriceNumber(boardPriceRaw);
    if (boardPrice == null || !theirSlot) return;
    result.priceComparisons += 1;
    const delta = Math.abs(boardPrice - theirSlot.price);
    const finding = {
      gameId: entry.id,
      league: entry.league,
      market,
      side,
      book: lineSet.bookmaker,
      boardPrice: boardPriceRaw,
      boardFetchedAt: lineSet.fetchedAt ?? null,
    };
    if (delta >= PRICE_DISAGREEMENT_THRESHOLD) {
      result.disagreements.push({ ...finding, kind: 'price-disagreement' });
    }
    const theirUpdatedMs = Date.parse(theirSlot.updatedAt ?? '');
    if (
      Number.isFinite(boardFetchedMs) &&
      Number.isFinite(theirUpdatedMs) &&
      theirUpdatedMs > boardFetchedMs &&
      delta > 0
    ) {
      result.stale.push({ ...finding, kind: 'stale-price' });
    }
  };

  if (lineSet.moneyline && theirs.moneyline) {
    checkPrice('moneyline', 'home', lineSet.moneyline.home, theirs.moneyline.home);
    checkPrice('moneyline', 'away', lineSet.moneyline.away, theirs.moneyline.away);
  }
  if (lineSet.spread || theirs.spread) {
    if (lineSet.spread && theirs.spread) {
      if (lineSet.spread.line !== theirs.spread.line) {
        result.lineMismatches.push({
          gameId: entry.id,
          league: entry.league,
          market: 'spread',
          book: lineSet.bookmaker,
          boardLine: lineSet.spread.line,
          boardFetchedAt: lineSet.fetchedAt ?? null,
          kind: 'line-mismatch',
        });
      } else {
        checkPrice('spread', 'home', lineSet.spread.home, theirs.spread.home);
        checkPrice('spread', 'away', lineSet.spread.away, theirs.spread.away);
      }
    }
  }
  if (lineSet.total || theirs.total) {
    if (lineSet.total && theirs.total) {
      if (lineSet.total.line !== theirs.total.line) {
        result.lineMismatches.push({
          gameId: entry.id,
          league: entry.league,
          market: 'total',
          book: lineSet.bookmaker,
          boardLine: lineSet.total.line,
          boardFetchedAt: lineSet.fetchedAt ?? null,
          kind: 'line-mismatch',
        });
      } else {
        checkPrice('total', 'over', lineSet.total.over, theirs.total.over);
        checkPrice('total', 'under', lineSet.total.under, theirs.total.under);
      }
    }
  }
  return result;
}

function headerInt(headers, name) {
  const raw = headers?.get?.(name);
  const n = Number(raw);
  return raw != null && Number.isFinite(n) ? n : null;
}

/** Usage snapshot from a response's X-Datapoints* headers. */
export function usageFromHeaders(headers) {
  return {
    pointsThisResponse: headerInt(headers, 'x-datapoints'),
    dailyUsed: headerInt(headers, 'x-datapoints-used'),
    dailyRemaining: headerInt(headers, 'x-datapoints-remaining'),
    dailyLimit: headerInt(headers, 'x-datapoints-limit'),
    monthlyUsed: headerInt(headers, 'x-datapoints-monthly-used'),
    monthlyRemaining: headerInt(headers, 'x-datapoints-monthly-remaining'),
    monthlyLimit: headerInt(headers, 'x-datapoints-monthly-limit'),
    dataDelaySeconds: headerInt(headers, 'x-data-delay-seconds'),
  };
}

/** Day index (0..29) of `now` inside the fixed 30-day pacing
 *  cycle. Pure and deterministic — the same `now` always yields
 *  the same cycle position, in any timezone (the math is UTC). */
export function cycleDayFor(now) {
  const days = Math.floor((now.getTime() - CYCLE_EPOCH_MS) / 86400000);
  return ((days % MONTHLY_CYCLE_DAYS) + MONTHLY_CYCLE_DAYS) % MONTHLY_CYCLE_DAYS;
}

/**
 * The monthly pacing governor. Given the usage snapshot from the
 * latest response headers, derive the run's current point
 * allowance:
 *
 *   pacingRemaining = max(0, monthlyRemaining - holdback)
 *   allowance = pacingRemaining / runsRemainingInCycle
 *               x PACING_SAFETY_FACTOR,
 *   floored at RUN_ALLOWANCE_FLOOR_POINTS (never above
 *   pacingRemaining itself), capped at
 *   RUN_ALLOWANCE_CEILING_POINTS, and capped again by the daily
 *   window's remaining-minus-reserve.
 *
 * When the headers do not report the monthly window, the window
 * is assumed fresh (full limit remaining) — the ceiling still
 * bounds the run, and the first header-bearing response restores
 * real accounting. Pure; exported for tests.
 */
export function computeRunAllowance(usage, now) {
  const monthlyRemaining =
    usage?.monthlyRemaining != null
      ? usage.monthlyRemaining
      : usage?.monthlyUsed != null
        ? Math.max(0, FREE_MONTHLY_POINT_LIMIT - usage.monthlyUsed)
        : FREE_MONTHLY_POINT_LIMIT;
  const pacingRemaining = Math.max(
    0,
    monthlyRemaining - MONTHLY_HOLDBACK_POINTS
  );
  const cycleDay = cycleDayFor(now);
  const runsRemainingInCycle = (MONTHLY_CYCLE_DAYS - cycleDay) * RUNS_PER_DAY;
  let allowance = 0;
  if (pacingRemaining > 0) {
    allowance = Math.floor(
      (pacingRemaining / runsRemainingInCycle) * PACING_SAFETY_FACTOR
    );
    allowance = Math.max(
      allowance,
      Math.min(RUN_ALLOWANCE_FLOOR_POINTS, pacingRemaining)
    );
    allowance = Math.min(allowance, RUN_ALLOWANCE_CEILING_POINTS);
  }
  if (usage?.dailyRemaining != null) {
    allowance = Math.min(
      allowance,
      Math.max(0, usage.dailyRemaining - VALIDATOR_QUOTA_RESERVE_POINTS)
    );
  }
  return {
    allowance,
    pacingRemaining,
    monthlyRemaining,
    cycleDay,
    runsRemainingInCycle,
  };
}

/**
 * Cost a response from its own payload by the provider's formula
 * (2 points per returned event + 1 per returned price). Used ONLY
 * when the response carried no X-Datapoints header — the header
 * is authoritative whenever present. This is a post-call costing
 * of an actual response, never a pre-call estimate.
 */
export function estimatePointsFromPayload(payload) {
  const events = Array.isArray(payload?.events) ? payload.events : [];
  let prices = 0;
  for (const event of events) {
    for (const market of event?.markets ?? []) {
      for (const participant of market?.participants ?? []) {
        for (const line of participant?.lines ?? []) {
          prices += Object.keys(line?.prices ?? {}).length;
        }
      }
    }
  }
  return 2 * events.length + prices;
}

function emptyCounts() {
  return {
    boardGamesInScope: 0,
    compared: 0,
    matched: 0,
    uncertain: 0,
    unmatchedBoard: 0,
    rundownOnly: 0,
    bookNotCovered: 0,
    priceComparisons: 0,
    disagreements: 0,
    stalePrices: 0,
    lineMismatches: 0,
  };
}

function baseArtifact(feed, now) {
  return {
    kind: 'rundown-shadow-validation',
    v: 1,
    source: 'therundown',
    internalUseOnly: true,
    note:
      'Internal validation only. TheRundown free plan is internal-use; ' +
      'nothing from that provider appears here beyond counts — every ' +
      'price, line and timestamp below is the published board\'s own.',
    generatedAt: now.toISOString(),
    feedGeneratedAt: feed?.generatedAt ?? null,
    configured: false,
    keyState: 'absent',
    status: 'not-configured',
    books: [],
    thresholds: {
      startMatchToleranceMs: START_MATCH_TOLERANCE_MS,
      startUncertainToleranceMs: START_UNCERTAIN_TOLERANCE_MS,
      priceDisagreementThreshold: PRICE_DISAGREEMENT_THRESHOLD,
    },
    budget: {
      freeDailyPointLimit: FREE_DAILY_POINT_LIMIT,
      freeMonthlyPointLimit: FREE_MONTHLY_POINT_LIMIT,
      monthlySpendTarget: MONTHLY_SPEND_TARGET_POINTS,
      monthlyHoldbackPoints: MONTHLY_HOLDBACK_POINTS,
      cycleDays: MONTHLY_CYCLE_DAYS,
      runsPerDay: RUNS_PER_DAY,
      safetyFactor: PACING_SAFETY_FACTOR,
      allowanceCeilingPoints: RUN_ALLOWANCE_CEILING_POINTS,
      allowanceFloorPoints: RUN_ALLOWANCE_FLOOR_POINTS,
      quotaReservePoints: VALIDATOR_QUOTA_RESERVE_POINTS,
      pacing: null,
    },
    usage: {
      pointsThisRun: 0,
      dailyUsed: null,
      dailyRemaining: null,
      monthlyUsed: null,
      monthlyRemaining: null,
      dataDelaySeconds: null,
    },
    pairsChecked: [],
    pairsSkipped: [],
    counts: emptyCounts(),
    findings: { disagreements: [], stale: [], lineMismatches: [] },
    errors: [],
  };
}

/**
 * Run one validation pass against the published feed. Never
 * throws: every failure mode is recorded in the artifact and
 * returned. `fetchImpl` and `now` are injectable for tests.
 */
export async function runRundownValidation(
  feed,
  { env = process.env, fetchImpl = fetch, now = new Date() } = {}
) {
  const artifact = baseArtifact(feed, now);
  const key = String(env?.THERUNDOWN_API_KEY ?? '').trim();
  if (!key) {
    // The no-op path production exercises until the key is pasted
    // into Vercel: record it and stop. No fetch is attempted.
    return artifact;
  }
  artifact.configured = true;
  artifact.keyState = 'configured';
  artifact.status = 'failed'; // until a pair completes

  const callApi = async (path) => {
    const res = await fetchImpl(`${RUNDOWN_API_BASE}${path}`, {
      headers: { 'X-TheRundown-Key': key },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    const usage = usageFromHeaders(res.headers);
    if (usage.pointsThisResponse != null) {
      artifact.usage.pointsThisRun += usage.pointsThisResponse;
    }
    for (const field of [
      'dailyUsed',
      'dailyRemaining',
      'monthlyUsed',
      'monthlyRemaining',
      'dataDelaySeconds',
    ]) {
      if (usage[field] != null) artifact.usage[field] = usage[field];
    }
    return { res, usage };
  };

  let books;
  try {
    const { res } = await callApi('/affiliates');
    if (!res.ok) {
      artifact.errors.push(`affiliates fetch HTTP ${res.status}`);
      return artifact;
    }
    books = resolveFreeBooks(await res.json());
  } catch (err) {
    artifact.errors.push(
      `affiliates fetch failed: ${String(err?.message || err)}`
    );
    return artifact;
  }
  artifact.books = books.map((b) => b.name);
  if (books.length === 0) {
    artifact.errors.push(
      'affiliates table carried none of the free-plan books; nothing to compare'
    );
    return artifact;
  }
  const bookIds = books.map((b) => b.affiliateId);

  const pairs = boardPairsFor(feed);
  artifact.counts.boardGamesInScope = pairs.reduce(
    (n, p) => n + p.games.length,
    0
  );
  // The pacing governor derives the run's allowance from the
  // ACTUAL monthly/daily remaining reported in the response
  // headers (see computeRunAllowance), and re-derives it after
  // every events call from the freshest headers — live, the
  // /affiliates response carries no monthly window, so the events
  // responses are the governor's real data source. The artifact
  // records the latest pacing snapshot, so the operator sees the
  // decision the run actually ended on.
  let pacing = computeRunAllowance(artifact.usage, now);
  artifact.budget.pacing = pacing;
  // Deterministic rotation: the starting pair advances by one each
  // collector period (~90 minutes), so an allowance that cannot
  // cover every pair in one run still visits them all across the
  // day — every pair is the starting pair once per pairs.length
  // periods, and each run walks forward from there.
  const periodMs = 90 * 60 * 1000;
  const runIndex = Math.floor(now.getTime() / periodMs);
  const startAt = pairs.length > 0 ? runIndex % pairs.length : 0;
  const ordered = [...pairs.slice(startAt), ...pairs.slice(0, startAt)];

  let stopped = null; // 'run-budget' | 'quota-reserve' | 'quota-exhausted'
  for (const pair of ordered) {
    if (stopped) {
      artifact.pairsSkipped.push({
        league: pair.league,
        date: pair.date,
        reason: stopped,
      });
      continue;
    }
    // Hard stops first: the provider's own header-reported
    // remaining in either window, at or below the reserve, ends
    // polling regardless of what the governor allowed.
    if (
      (artifact.usage.dailyRemaining != null &&
        artifact.usage.dailyRemaining <= VALIDATOR_QUOTA_RESERVE_POINTS) ||
      (artifact.usage.monthlyRemaining != null &&
        artifact.usage.monthlyRemaining <= VALIDATOR_QUOTA_RESERVE_POINTS)
    ) {
      stopped = 'quota-reserve';
      artifact.pairsSkipped.push({
        league: pair.league,
        date: pair.date,
        reason: stopped,
      });
      continue;
    }
    // The pacing gate, applied before EVERY events call including
    // the first: the run's ACTUAL spend so far (accumulated from
    // response headers as they arrived) against the governor's
    // allowance. No pre-call estimates are consulted — a call's
    // cost enters the ledger only once it has actually happened.
    if (artifact.usage.pointsThisRun >= pacing.allowance) {
      stopped = 'run-budget';
      artifact.pairsSkipped.push({
        league: pair.league,
        date: pair.date,
        reason: stopped,
      });
      continue;
    }
    const query =
      `market_ids=${RUNDOWN_MARKET_IDS.join(',')}` +
      `&affiliate_ids=${bookIds.join(',')}` +
      '&main_line=true&hide_closed=true';
    let payload;
    let points = 0;
    let pointsEstimated = false;
    try {
      const { res, usage } = await callApi(
        `/sports/${pair.sportId}/events/${pair.date}?${query}`
      );
      points = usage.pointsThisResponse ?? 0;
      // Refresh the governor from this response's headers before
      // any further gate decision: the allowance the NEXT pair is
      // judged against reflects the monthly window as it now
      // actually stands, not as the run assumed at its start.
      pacing = computeRunAllowance(artifact.usage, now);
      artifact.budget.pacing = pacing;
      if (res.status === 429) {
        stopped = 'quota-exhausted';
        artifact.errors.push(
          `events ${pair.league} ${pair.date}: HTTP 429 (quota window exhausted)`
        );
        artifact.pairsSkipped.push({
          league: pair.league,
          date: pair.date,
          reason: stopped,
        });
        continue;
      }
      if (!res.ok) {
        artifact.errors.push(
          `events ${pair.league} ${pair.date}: HTTP ${res.status}`
        );
        artifact.pairsChecked.push({
          league: pair.league,
          date: pair.date,
          eventsReturned: 0,
          points,
          error: `HTTP ${res.status}`,
        });
        continue;
      }
      payload = await res.json();
      if (usage.pointsThisResponse == null) {
        // No X-Datapoints header on the response: cost the call
        // from its own payload by the provider's formula and add
        // it to the run ledger, so the pacing gate before the
        // NEXT call still runs on the run's real total. Flagged
        // as estimated on the pair record — the header remains
        // authoritative whenever it is present.
        points = estimatePointsFromPayload(payload);
        pointsEstimated = true;
        artifact.usage.pointsThisRun += points;
      }
    } catch (err) {
      artifact.errors.push(
        `events ${pair.league} ${pair.date} failed: ${String(err?.message || err)}`
      );
      artifact.pairsChecked.push({
        league: pair.league,
        date: pair.date,
        eventsReturned: 0,
        points,
        error: String(err?.message || err),
      });
      continue;
    }
    const rawEvents = Array.isArray(payload?.events) ? payload.events : [];
    const rundownEvents = rawEvents
      .map((e) => extractRundownEvent(e, bookIds))
      .filter(Boolean);
    artifact.pairsChecked.push({
      league: pair.league,
      date: pair.date,
      eventsReturned: rundownEvents.length,
      points,
      ...(pointsEstimated ? { pointsEstimated: true } : {}),
    });
    const matchedEvents = new Set();
    for (const entry of pair.games) {
      const match = matchBoardEntry(entry, rundownEvents);
      if (match.kind === 'matched') {
        matchedEvents.add(match.event);
        artifact.counts.matched += 1;
        const cmp = compareMatchedGame(entry, match.event, books);
        if (!cmp.bookCovered) {
          artifact.counts.bookNotCovered += 1;
        } else {
          artifact.counts.compared += 1;
        }
        artifact.counts.priceComparisons += cmp.priceComparisons;
        artifact.counts.disagreements += cmp.disagreements.length;
        artifact.counts.stalePrices += cmp.stale.length;
        artifact.counts.lineMismatches += cmp.lineMismatches.length;
        artifact.findings.disagreements.push(...cmp.disagreements);
        artifact.findings.stale.push(...cmp.stale);
        artifact.findings.lineMismatches.push(...cmp.lineMismatches);
      } else if (match.kind === 'uncertain') {
        artifact.counts.uncertain += 1;
      } else {
        artifact.counts.unmatchedBoard += 1;
      }
    }
    artifact.counts.rundownOnly += rundownEvents.filter(
      (ev) => !matchedEvents.has(ev)
    ).length;
  }

  if (stopped === 'quota-exhausted') {
    artifact.status = 'quota-exhausted';
  } else if (artifact.errors.length > 0) {
    artifact.status = artifact.pairsChecked.some((p) => !p.error)
      ? 'partial'
      : 'failed';
  } else {
    artifact.status = 'ok';
  }
  return artifact;
}

/** Merge one artifact entry into the index listing (history.mjs's
 *  rule: dedupe by path, newest first, capped). Pure. */
export function mergeValidationIndexEntries(
  existing,
  entry,
  cap = MAX_VALIDATION_INDEX_ENTRIES
) {
  const prior = Array.isArray(existing) ? existing : [];
  const merged = [
    entry,
    ...prior.filter(
      (e) => e && typeof e === 'object' && e.path !== entry.path && e.timestamp
    ),
  ];
  merged.sort((a, b) => String(b.timestamp).localeCompare(String(a.timestamp)));
  return merged.slice(0, Math.max(1, cap));
}

function isNotFound(err) {
  const msg = String(err?.message || err);
  return err?.name === 'BlobNotFoundError' || /does not exist|not found/i.test(msg);
}

async function readValidationIndexEntries(headImpl) {
  let meta;
  try {
    meta = await headImpl(VALIDATION_INDEX_PATH);
  } catch (err) {
    if (isNotFound(err)) return [];
    throw err;
  }
  const res = await fetch(meta.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`validation index fetch HTTP ${res.status}`);
  const data = await res.json();
  return Array.isArray(data?.artifacts) ? data.artifacts : [];
}

/**
 * Run the validator for one edition and persist its artifact +
 * index update. Fully guarded: NEVER throws, runs only after the
 * feed write has succeeded, and no failure here (provider, budget,
 * Blob) can fail or delay the edition. Returns
 * { published, status, url?, error? }. `putImpl` / `headImpl` /
 * `fetchImpl` are injectable for tests.
 */
export async function persistRundownValidation(
  feed,
  {
    env = process.env,
    fetchImpl = fetch,
    now = new Date(),
    putImpl = null,
    headImpl = null,
  } = {}
) {
  let artifact = null;
  try {
    artifact = await runRundownValidation(feed, { env, fetchImpl, now });
    const putFn = putImpl ?? put;
    const path = validationPathFor(artifact.generatedAt);
    const blob = await putFn(
      path,
      JSON.stringify(artifact, null, 2),
      BLOB_WRITE_OPTS
    );
    console.log(
      `rundown-validator: ${artifact.status} ` +
        `(compared ${artifact.counts.compared}, disagreements ${artifact.counts.disagreements}, ` +
        `stale ${artifact.counts.stalePrices}, points ${artifact.usage.pointsThisRun}) -> ${blob?.url ?? path}`
    );
    // Index update is best-effort on top of best-effort, exactly as
    // in history.mjs: the artifact above stands even if it fails.
    try {
      const headFn = headImpl ?? head;
      const existing = await readValidationIndexEntries(headFn);
      const artifacts = mergeValidationIndexEntries(existing, {
        timestamp: artifact.generatedAt,
        path,
        url: blob?.url ?? null,
        status: artifact.status,
      });
      await putFn(
        VALIDATION_INDEX_PATH,
        JSON.stringify(
          { updatedAt: new Date().toISOString(), artifacts },
          null,
          2
        ),
        BLOB_WRITE_OPTS
      );
    } catch (idxErr) {
      console.error(
        `rundown-validator: index update failed (artifact kept, feed unaffected): ${String(
          idxErr?.message || idxErr
        )}`
      );
    }
    return { published: true, status: artifact.status, url: blob?.url ?? null, artifact };
  } catch (err) {
    console.error(
      `rundown-validator: failed (feed unaffected): ${String(err?.message || err)}`
    );
    return {
      published: false,
      status: artifact?.status ?? 'failed',
      error: String(err?.message || err),
      artifact,
    };
  }
}
