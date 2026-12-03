/**
 * Player-prop prices for the 103 sports feed (wagered-prop activation,
 * 2026-12-01). The mirror of modelInputs.mjs for the PRICED prop
 * market: one bulk Odds API sweep per edition publishes the props
 * board The Odds API carries, so BetTracker's props flow can attach a
 * real, sourced price to a pick instead of tracking it picks-only.
 *
 * Where it lands: the feed's top-level `propPrices` section, keyed by
 * display sport name — { Basketball: { version, source, capturedAt,
 * events } } — the exact keying the app's boardService.propPricesOf
 * passes through.
 *
 * Source: The Odds API free tier, PER-EVENT endpoint, one call per
 * game:
 *   GET /v4/sports/basketball_nba/events/{eventId}/odds/?regions=us
 *       &markets=player_points,player_rebounds,player_assists,
 *         player_threes,player_points_rebounds_assists
 *       &oddsFormat=american
 * Cost is markets × regions = 5 credits PER EVENT. (The bulk
 * /sports/{sport}/odds endpoint was the original plan, but a live
 * probe on 2026-12-01 proved it refuses player-prop markets outright
 * — HTTP 422 "Markets not supported by this endpoint". The bulk
 * endpoint is never used here.)
 *
 * Credit discipline (free tier, Isaac's ruling 2026-12-01 — NO paid
 * upgrade until BetTracker has 5+ paid-tier customers):
 *   - At most one props sweep per PROP_PRICES_MIN_INTERVAL_MS (24h),
 *     targeting games starting within 24h, in commence-time order,
 *     capped at PROP_PRICES_SWEEP_CREDIT_CAP (15 credits = 3 events
 *     per sweep). Only the soonest games are priced; the rest stay
 *     picks-only — the cap is what keeps the free tier viable.
 *   - A props-specific reserve (100 credits, above the shared
 *     LOW_CREDIT_FLOOR of 50): under it, no sweep at all, so the
 *     props layer can never starve SportsBettingGPT's Sage usage on
 *     the same key. Worst-case props spend is therefore bounded by
 *     the reserve, not by the cap.
 *   - Between sweeps the prior published edition carries over VERBATIM
 *     (its capturedAt ages honestly in the app, which degrades props
 *     to pick-only past its 30h freshness bound, PROP_PRICE_MAX_AGE_MS
 *     in the app — one 24h sweep cycle plus publish-cadence grace —
 *     never to a stale wager). A sweep's prices stay quotable for the
 *     games they cover until the next sweep can replace them; an
 *     edition the collector fails to refresh ages out to pick-only —
 *     honest degradation, never a stale wager.
 *   - The sweep reads its game list from THIS run's merged board, and
 *     only Odds API entries (id prefix `apisp-board-Basketball-`,
 *     whose gameId IS the Odds API event id) are eligible — an
 *     API-Sports fallback entry's gameId is not an Odds API id and
 *     must never be fetched as one.
 *
 * Book choice is PER PROP, not per game: for each player + market +
 * line, the first book in PROP_PRICE_BOOK_PREFERENCE carrying both
 * sides wins; a book missing that prop simply does not supply it. Two
 * books' prices are never blended into one prop — each prop records
 * its own bookmaker.
 *
 * Honesty rules:
 *   - A prop enters the artifact only with a real price from a real
 *     book: BOTH Over and Under outcomes present, the SAME finite
 *     line (> 0) on both sides, and both prices valid American odds
 *     (oddsapi.mjs's americanPriceString rule). Anything else is
 *     dropped, never repaired or estimated.
 *   - collectPropPrices never throws: a total outage degrades to the
 *     prior edition (or an empty section) plus errors, never a
 *     failed feed. Editions are never blended: a failed fetch carries
 *     the prior edition verbatim; a successful fetch replaces it whole.
 *   - The artifact carries no opening/closing prices and no
 *     historical odds — those are paid-tier data (Isaac's ruling:
 *     not available yet). Prop CLV is never computed from this
 *     artifact.
 */

import { LOW_CREDIT_FLOOR, americanPriceString } from './oddsapi.mjs';

/** Display sport name (collector / feed keying) -> Odds API sport key. */
export const PROP_PRICES_SPORTS = {
  Basketball: {
    oddsKey: 'basketball_nba',
    markets: [
      'player_points',
      'player_rebounds',
      'player_assists',
      'player_threes',
      'player_points_rebounds_assists',
    ],
  },
  // The Odds API confirms the other three leagues in writing, but
  // only NBA coverage is verified against live data (Dec 1, 2026).
  // A league ships here only after its own live coverage check.
};

export const PROP_PRICES_VERSION = 1;
export const PROP_PRICES_SOURCE = 'the-odds-api';

/** Bookmaker preference, by The Odds API bookmaker `key`. */
export const PROP_PRICE_BOOK_PREFERENCE = ['draftkings', 'fanduel', 'bovada'];

/** Minimum spacing between props sweeps (see the credit math above). */
export const PROP_PRICES_MIN_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** Only sweep for Basketball board entries starting within this window. */
export const PROP_PRICES_UPCOMING_WINDOW_MS = 24 * 60 * 60 * 1000;

/** Maximum credits spent on one props sweep (5 credits per event). */
export const PROP_PRICES_SWEEP_CREDIT_CAP = 15;

/**
 * Props-specific credit reserve: never sweep when the shared pool is
 * below this — above the global LOW_CREDIT_FLOOR, so the props layer
 * can never starve SportsBettingGPT's usage of the same key.
 */
export const PROP_PRICES_CREDIT_RESERVE = 100;

/** Cost of one per-event props fetch: markets × regions. */
export const PROP_PRICES_CREDITS_PER_EVENT = 5;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isIsoTime(v) {
  return typeof v === 'string' && v.length > 0 && Number.isFinite(Date.parse(v));
}

/**
 * One bookmaker's lines for one prop market, as honest prop entries:
 * one per player, only when BOTH Over and Under are present with the
 * same finite line (> 0) and both prices valid American odds. The
 * market's last_update is the bookmaker's as-of time for the prop.
 * Returns [] when the market is absent or carries nothing usable.
 */
export function propLinesFromMarket(market, bookmaker) {
  const outcomes = Array.isArray(market?.outcomes) ? market.outcomes : [];
  const byPlayer = new Map();
  for (const outcome of outcomes) {
    if (!isPlainObject(outcome)) continue;
    const player = typeof outcome.description === 'string' ? outcome.description.trim() : '';
    if (!player) continue;
    const side = outcome.name === 'Over' ? 'over' : outcome.name === 'Under' ? 'under' : null;
    if (!side) continue;
    const line = Number(outcome.point);
    const price = americanPriceString(outcome.price);
    if (!Number.isFinite(line) || !(line > 0) || price == null) continue;
    const key = `${player}||${line}`;
    const slot = byPlayer.get(key) || { player, line, over: null, under: null };
    slot[side] = { price };
    byPlayer.set(key, slot);
  }
  const updatedAt =
    typeof market?.last_update === 'string' && isIsoTime(market.last_update)
      ? market.last_update
      : null;
  const out = [];
  for (const slot of byPlayer.values()) {
    if (!slot.over || !slot.under) continue;
    out.push({
      player: slot.player,
      line: slot.line,
      overPrice: slot.over.price,
      underPrice: slot.under.price,
      bookmaker: bookmaker.title.trim(),
      bookmakerKey: bookmaker.key,
      bookmakerUpdatedAt: updatedAt,
    });
  }
  return out;
}

function marketOf(bookmaker, key) {
  const markets = Array.isArray(bookmaker?.markets) ? bookmaker.markets : [];
  return markets.find((m) => m?.key === key) || null;
}

/**
 * One raw Odds API game → its prop events' props, in the published
 * shape. Book preference applies PER PROP: for each market, books are
 * tried in PROP_PRICE_BOOK_PREFERENCE order (then payload order) and
 * the first book carrying a given player + line wins that prop. A
 * prop no book carries completely never appears. Returns [] when the
 * game carries no usable prop in any of the sport's markets.
 */
export function propsForGame(game, markets) {
  const books = Array.isArray(game?.bookmakers) ? game.bookmakers : [];
  const usable = books.filter(
    (b) => b && typeof b === 'object' && typeof b.key === 'string' && typeof b.title === 'string' && b.title.trim()
  );
  const ordered = [
    ...PROP_PRICE_BOOK_PREFERENCE.map((key) => usable.find((b) => b.key === key)).filter(Boolean),
    ...usable.filter((b) => !PROP_PRICE_BOOK_PREFERENCE.includes(b.key)),
  ];
  const seen = new Set();
  const props = [];
  for (const marketKey of markets) {
    for (const bookmaker of ordered) {
      const market = marketOf(bookmaker, marketKey);
      if (!market) continue;
      for (const prop of propLinesFromMarket(market, bookmaker)) {
        const key = `${marketKey}||${prop.player}||${prop.line}`;
        if (seen.has(key)) continue;
        seen.add(key);
        props.push({ market: marketKey, ...prop });
      }
    }
  }
  return props;
}

/**
 * One raw Odds API game → a published prop event, or null when the
 * game cannot be identified honestly or carries no usable prop.
 * `fetchedAt` is the SWEEP's fetch time — the artifact's as-of time.
 */
export function oddsApiGameToPropEvent(game, markets, fetchedAt) {
  if (!game || typeof game !== 'object') return null;
  if (typeof game.id !== 'string' || !game.id) return null;
  const home = typeof game.home_team === 'string' ? game.home_team.trim() : '';
  const away = typeof game.away_team === 'string' ? game.away_team.trim() : '';
  if (!home || !away) return null;
  const startTs = Date.parse(typeof game.commence_time === 'string' ? game.commence_time : '');
  if (!Number.isFinite(startTs) || startTs <= 0) return null;
  const fetchedMs = Date.parse(typeof fetchedAt === 'string' ? fetchedAt : '');
  if (!Number.isFinite(fetchedMs)) return null;
  const props = propsForGame(game, markets);
  if (props.length === 0) return null;
  return {
    eventId: game.id,
    commenceTime: new Date(startTs).toISOString(),
    homeTeam: home,
    awayTeam: away,
    props,
  };
}

/**
 * A whole Odds API bulk response (array of games) → the published
 * prop-prices document for one display sport. Events with no usable
 * prop are omitted; events sort by commence time.
 */
export function oddsApiPayloadToPropPrices(games, displaySport, fetchedAt) {
  const config = PROP_PRICES_SPORTS[displaySport];
  if (!config) return null;
  const events = [];
  for (const game of Array.isArray(games) ? games : []) {
    const event = oddsApiGameToPropEvent(game, config.markets, fetchedAt);
    if (event) events.push(event);
  }
  events.sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime));
  return {
    version: PROP_PRICES_VERSION,
    source: PROP_PRICES_SOURCE,
    capturedAt: new Date(Date.parse(fetchedAt)).toISOString(),
    events,
  };
}

/**
 * Validate a previously published prop-prices document for one sport.
 * Returns the document VERBATIM when honestly readable (right
 * version/source, parseable capturedAt, well-formed events), else
 * null — an unreadable prior edition is treated as absent, never
 * repaired.
 */
export function sanitizePropPricesDoc(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.version !== PROP_PRICES_VERSION || raw.source !== PROP_PRICES_SOURCE) return null;
  if (!isIsoTime(raw.capturedAt)) return null;
  if (!Array.isArray(raw.events)) return null;
  for (const event of raw.events) {
    if (!isPlainObject(event)) return null;
    if (typeof event.eventId !== 'string' || !event.eventId) return null;
    if (!isIsoTime(event.commenceTime)) return null;
    if (typeof event.homeTeam !== 'string' || !event.homeTeam) return null;
    if (typeof event.awayTeam !== 'string' || !event.awayTeam) return null;
    if (!Array.isArray(event.props)) return null;
    for (const prop of event.props) {
      if (!isPlainObject(prop)) return null;
      if (typeof prop.player !== 'string' || !prop.player) return null;
      if (typeof prop.market !== 'string' || !prop.market) return null;
      if (!Number.isFinite(prop.line) || !(prop.line > 0)) return null;
      if (americanPriceString(prop.overPrice) == null) return null;
      if (americanPriceString(prop.underPrice) == null) return null;
      if (typeof prop.bookmaker !== 'string' || !prop.bookmaker) return null;
      if (typeof prop.bookmakerKey !== 'string' || !prop.bookmakerKey) return null;
    }
  }
  return raw;
}

/** The prior feed's prop-prices meta, as { fetchedAtMs, creditsRemaining }. */
export function propPricesMetaFromPrior(prior) {
  const meta = prior?.propPricesMeta;
  if (!isPlainObject(meta)) return { fetchedAtMs: null, creditsRemaining: null };
  const fetchedAtMs = Date.parse(typeof meta.fetchedAt === 'string' ? meta.fetchedAt : '');
  const hasSwept = Number.isFinite(fetchedAtMs);
  // A props-layer credit reading is only real if this layer has
  // completed a sweep: the sweep's API responses are the sole source of
  // a props-layer balance, and a completed sweep stamps fetchedAt. A
  // meta with no fetchedAt has never swept, so its creditsRemaining —
  // null OR a number — is not a reading and must stay absent.
  // The original latch: the Dec 1 edition published creditsRemaining
  // null; Number(null) is 0, which is finite, so every later run read
  // it as 0, skipped as low-credits, and published 0 again (diagnosed
  // Dec 2, 2026). The first fix (Dec 3) treated only the null case,
  // but by then the poisoned value had been republished as a literal
  // 0, which stayed finite and kept the board fallback from ever
  // applying — verified live in the Dec 3 11:30 AM PT edition (props
  // meta 0 vs board meta 450 in the same edition). Gating the reading
  // on hasSwept covers both forms; a genuine post-sweep 0 (fetchedAt
  // stamped) is still respected.
  const creditsRemaining =
    !hasSwept || meta.creditsRemaining == null ? NaN : Number(meta.creditsRemaining);
  // The credit pool is SHARED with the board layer: when this layer
  // has no reading of its own (e.g. the first props run), the board
  // meta's last reading is the pool's last known state — the same
  // fallback buildOddsLayer seeds its sweep plan from.
  const rawBoardCredits = prior?.boardMeta?.creditsRemaining;
  const boardCredits = rawBoardCredits == null ? NaN : Number(rawBoardCredits);
  return {
    fetchedAtMs: Number.isFinite(fetchedAtMs) ? fetchedAtMs : null,
    creditsRemaining: Number.isFinite(creditsRemaining)
      ? creditsRemaining
      : Number.isFinite(boardCredits)
        ? boardCredits
        : null,
  };
}

/**
 * This run's props-sweep candidates from the merged board: Odds API
 * Basketball entries (only their gameId is an Odds API event id)
 * starting within the upcoming window, in commence-time order. An
 * API-Sports fallback entry is never a candidate.
 */
export function boardUpcomingBasketballEvents(board, nowMs) {
  if (!Array.isArray(board)) return [];
  return board
    .filter(
      (entry) =>
        entry?.sport === 'Basketball' &&
        typeof entry.id === 'string' &&
        entry.id.startsWith('apisp-board-Basketball-') &&
        typeof entry.gameId === 'string' &&
        entry.gameId &&
        Number.isFinite(entry.startTs) &&
        entry.startTs > nowMs &&
        entry.startTs <= nowMs + PROP_PRICES_UPCOMING_WINDOW_MS
    )
    .sort((a, b) => a.startTs - b.startTs || String(a.gameId).localeCompare(String(b.gameId)));
}

/**
 * The props sweep decision for one run. Rules, in order:
 *   - remaining credits known and below LOW_CREDIT_FLOOR → skip
 *     ('skipped-low-credits'); the shared pool is never drained.
 *   - remaining credits below the props reserve → skip
 *     ('skipped-low-reserve'); the props layer never starves
 *     SportsBettingGPT's usage.
 *   - last sweep younger than PROP_PRICES_MIN_INTERVAL_MS → skip
 *     ('carried'); the prior edition carries over.
 *   - no Basketball board entry starting within 24h → skip
 *     ('skipped-no-upcoming'); nothing to price.
 *   - otherwise → sweep ('due').
 */
export function shouldSweepPropPrices({ nowMs, lastSweepMs, creditsRemaining, hasUpcoming }) {
  if (
    creditsRemaining != null &&
    Number.isFinite(Number(creditsRemaining)) &&
    Number(creditsRemaining) < LOW_CREDIT_FLOOR
  ) {
    return { sweep: false, reason: 'skipped-low-credits' };
  }
  if (
    creditsRemaining != null &&
    Number.isFinite(Number(creditsRemaining)) &&
    Number(creditsRemaining) < PROP_PRICES_CREDIT_RESERVE
  ) {
    return { sweep: false, reason: 'skipped-low-reserve' };
  }
  if (
    lastSweepMs != null &&
    Number.isFinite(lastSweepMs) &&
    nowMs - lastSweepMs < PROP_PRICES_MIN_INTERVAL_MS
  ) {
    return { sweep: false, reason: 'carried' };
  }
  if (!hasUpcoming) {
    return { sweep: false, reason: 'skipped-no-upcoming' };
  }
  return { sweep: true, reason: 'due' };
}

async function oddsApiEventPropsGet(eventId, key, markets, fetchFn = fetch) {
  const url =
    `https://api.the-odds-api.com/v4/sports/basketball_nba/events/${encodeURIComponent(eventId)}/odds/` +
    `?apiKey=${encodeURIComponent(key)}&regions=us` +
    `&markets=${markets.join(',')}&oddsFormat=american`;
  const res = await fetchFn(url, { signal: AbortSignal.timeout(20000) });
  const remaining = Number(res.headers.get('x-requests-remaining'));
  const used = Number(res.headers.get('x-requests-used'));
  if (!res.ok) throw new Error(`The Odds API event ${eventId} props HTTP ${res.status}`);
  const data = await res.json();
  return {
    game: isPlainObject(data) ? data : null,
    creditsRemaining: Number.isFinite(remaining) ? remaining : null,
    creditsUsed: Number.isFinite(used) ? used : null,
  };
}

/**
 * Fetch (when due) and publish the prop-prices section. Returns
 * { propPrices, errors, meta, swept } — `propPrices` keyed by display
 * sport name with the published document per sport, `errors` keyed
 * the same way with a plain message per withheld/failed sport,
 * `meta` the run's propPricesMeta. Never throws.
 *
 * Options (all injectable for tests; production passes nothing):
 *   env      — environment map (default process.env)
 *   fetchFn  — fetch implementation (default global fetch)
 *   prior    — the prior published feed (for carry-over + gate)
 *   board    — this run's merged board (for the upcoming-games skip)
 *   nowMs    — run time (default Date.now())
 */
export async function collectPropPrices({
  env = process.env,
  fetchFn = fetch,
  prior = null,
  board = [],
  nowMs = Date.now(),
} = {}) {
  const propPrices = {};
  const errors = {};
  const priorMeta = propPricesMetaFromPrior(prior);
  const priorDocRaw = prior?.propPrices?.Basketball ?? null;
  const priorDoc = sanitizePropPricesDoc(priorDocRaw);
  const key = env?.ODDS_API_KEY || null;
  const fetchedAt = new Date(nowMs).toISOString();

  // propPricesMeta.fetchedAt is the last SUCCESSFUL SWEEP time — the
  // 24h sweep-interval gate reads it back next run. A run that carries, skips, or
  // fails must keep the prior sweep time, never this run's time:
  // stamping `now` on a carry would push the gate forward on every
  // 90-minute collector run and the props would never sweep again
  // (the board layer's meta follows the same rule — see
  // sportsFetchedAtFromMeta). Only the success return below stamps
  // this run's fetchedAt.
  const baseMeta = {
    source: PROP_PRICES_SOURCE,
    fetchedAt:
      priorMeta.fetchedAtMs != null
        ? new Date(priorMeta.fetchedAtMs).toISOString()
        : null,
    creditsRemaining: priorMeta.creditsRemaining,
    creditsUsed: prior?.propPricesMeta?.creditsUsed ?? null,
  };

  if (!key) {
    if (priorDoc) propPrices.Basketball = priorDoc;
    return {
      propPrices,
      errors: { Basketball: 'ODDS_API_KEY not configured — prior edition carried' },
      meta: { ...baseMeta, status: 'not-configured' },
      swept: false,
    };
  }

  const decision = shouldSweepPropPrices({
    nowMs,
    lastSweepMs: priorMeta.fetchedAtMs,
    creditsRemaining: priorMeta.creditsRemaining,
    hasUpcoming: boardUpcomingBasketballEvents(board, nowMs).length > 0,
  });
  if (!decision.sweep) {
    if (priorDoc) propPrices.Basketball = priorDoc;
    const status =
      decision.reason === 'skipped-low-credits'
        ? 'skipped-low-credits'
        : decision.reason === 'skipped-low-reserve'
          ? 'skipped-low-reserve'
          : decision.reason === 'skipped-no-upcoming'
            ? 'skipped-no-upcoming'
            : 'carried';
    const note =
      decision.reason === 'skipped-low-credits'
        ? `props sweep skipped: ${priorMeta.creditsRemaining} credits remaining (floor ${LOW_CREDIT_FLOOR})`
        : decision.reason === 'skipped-low-reserve'
          ? `props sweep skipped: ${priorMeta.creditsRemaining} credits remaining (props reserve ${PROP_PRICES_CREDIT_RESERVE})`
          : decision.reason === 'skipped-no-upcoming'
            ? 'props sweep skipped: no Basketball board entry starts within 24h'
            : null;
    return {
      propPrices,
      errors: note ? { Basketball: note } : {},
      meta: { ...baseMeta, status },
      swept: false,
    };
  }

  const config = PROP_PRICES_SPORTS.Basketball;
  const candidates = boardUpcomingBasketballEvents(board, nowMs);
  const maxEvents = Math.floor(PROP_PRICES_SWEEP_CREDIT_CAP / PROP_PRICES_CREDITS_PER_EVENT);
  const events = [];
  const failedEvents = [];
  let creditsRemaining = priorMeta.creditsRemaining;
  let creditsUsed = prior?.propPricesMeta?.creditsUsed ?? null;
  let spent = 0;
  for (const entry of candidates) {
    if (events.length >= maxEvents) break;
    if (spent + PROP_PRICES_CREDITS_PER_EVENT > PROP_PRICES_SWEEP_CREDIT_CAP) break;
    try {
      const { game, creditsRemaining: rem, creditsUsed: used } = await oddsApiEventPropsGet(
        entry.gameId,
        key,
        config.markets,
        fetchFn
      );
      if (rem != null) creditsRemaining = rem;
      if (used != null) creditsUsed = used;
      spent += PROP_PRICES_CREDITS_PER_EVENT;
      const event = game ? oddsApiGameToPropEvent(game, config.markets, fetchedAt) : null;
      if (event) events.push(event);
    } catch (err) {
      failedEvents.push(entry.gameId);
      console.error(`Odds API props event ${entry.gameId}: FAILED — ${String(err?.message || err)}`);
    }
  }
  events.sort((a, b) => Date.parse(a.commenceTime) - Date.parse(b.commenceTime));
  const totalProps = events.reduce((n, e) => n + e.props.length, 0);
  console.log(
    `Odds API props Basketball: ${candidates.length} upcoming games, ${events.length} events priced, ${totalProps} props, ${spent} credits`
  );
  if (events.length === 0) {
    if (priorDoc) propPrices.Basketball = priorDoc;
    const message =
      failedEvents.length > 0
        ? `props sweep failed for every upcoming game (${failedEvents.join(', ')}) — prior edition carried`
        : 'props sweep priced no events — prior edition carried';
    return {
      propPrices,
      errors: { Basketball: message },
      meta: { ...baseMeta, status: 'sweep-failed-carried' },
      swept: false,
    };
  }
  const doc = {
    version: PROP_PRICES_VERSION,
    source: PROP_PRICES_SOURCE,
    capturedAt: fetchedAt,
    events,
  };
  propPrices.Basketball = doc;
  if (failedEvents.length > 0) {
    errors.Basketball = `props sweep priced ${events.length} of ${candidates.length} upcoming games; failed: ${failedEvents.join(', ')}`;
  }
  return {
    propPrices,
    errors,
    meta: {
      ...baseMeta,
      fetchedAt,
      creditsRemaining,
      creditsUsed,
      status: failedEvents.length > 0 ? 'partial' : 'ok',
      eventsPriced: events.length,
      creditsSpent: spent,
    },
    swept: true,
  };
}

export default {
  collectPropPrices,
  oddsApiPayloadToPropPrices,
  oddsApiGameToPropEvent,
  propsForGame,
  propLinesFromMarket,
  sanitizePropPricesDoc,
  shouldSweepPropPrices,
  boardUpcomingBasketballEvents,
  propPricesMetaFromPrior,
};
