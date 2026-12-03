import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  PROP_PRICES_MIN_INTERVAL_MS,
  collectPropPrices,
  oddsApiPayloadToPropPrices,
  oddsApiGameToPropEvent,
  propsForGame,
  propLinesFromMarket,
  sanitizePropPricesDoc,
  shouldSweepPropPrices,
  boardUpcomingBasketballEvents,
  propPricesMetaFromPrior,
} from '../propPrices.mjs';

const NOW = Date.parse('2026-12-01T19:00:00Z');
const TIP = Date.parse('2026-12-02T01:00:00Z');

function book(key, title, markets) {
  return { key, title, markets };
}

function propMarket(key, lastUpdate, outcomes) {
  return { key, last_update: lastUpdate, outcomes };
}

function game(overrides = {}) {
  return {
    id: 'game-1',
    commence_time: new Date(TIP).toISOString(),
    home_team: 'Chicago Bulls',
    away_team: 'New York Knicks',
    bookmakers: [
      book('draftkings', 'DraftKings', [
        propMarket('player_points', '2026-12-01T18:55:00Z', [
          { name: 'Over', description: 'Jalen Brunson', price: -110, point: 25.5 },
          { name: 'Under', description: 'Jalen Brunson', price: -110, point: 25.5 },
          { name: 'Over', description: 'Josh Hart', price: 120, point: 10.5 },
          { name: 'Under', description: 'Josh Hart', price: -140, point: 10.5 },
        ]),
      ]),
      book('fanduel', 'FanDuel', [
        propMarket('player_points', '2026-12-01T18:50:00Z', [
          { name: 'Over', description: 'Jalen Brunson', price: -105, point: 25.5 },
          { name: 'Under', description: 'Jalen Brunson', price: -115, point: 25.5 },
          { name: 'Over', description: 'Zach LaVine', price: 150, point: 22.5 },
          { name: 'Under', description: 'Zach LaVine', price: -180, point: 22.5 },
        ]),
      ]),
    ],
    ...overrides,
  };
}

function boardEntry(startTs, overrides = {}) {
  return { id: 'apisp-board-Basketball-g1', gameId: 'g1', sport: 'Basketball', startTs, ...overrides };
}

function priorDoc(capturedAt = '2026-12-01T07:00:00Z') {
  return {
    Basketball: {
      version: 1,
      source: 'the-odds-api',
      capturedAt,
      events: [
        {
          eventId: 'game-0',
          commenceTime: new Date(TIP).toISOString(),
          homeTeam: 'Chicago Bulls',
          awayTeam: 'New York Knicks',
          props: [
            {
              player: 'Jalen Brunson',
              market: 'player_points',
              line: 25.5,
              overPrice: '-110',
              underPrice: '-110',
              bookmaker: 'DraftKings',
              bookmakerKey: 'draftkings',
              bookmakerUpdatedAt: '2026-12-01T06:55:00Z',
            },
          ],
        },
      ],
    },
  };
}

function priorFeed(doc = priorDoc('2026-11-29T07:00:00Z')) {
  return {
    propPrices: doc,
    propPricesMeta: { fetchedAt: doc.Basketball.capturedAt, creditsRemaining: 400 },
  };
}

test('propLinesFromMarket: both sides + same line + valid prices enter; anything else drops', () => {
  const market = propMarket('player_points', '2026-12-01T18:55:00Z', [
    { name: 'Over', description: 'Good', price: -110, point: 25.5 },
    { name: 'Under', description: 'Good', price: -110, point: 25.5 },
    { name: 'Over', description: 'NoUnder', price: -110, point: 10.5 },
    { name: 'Over', description: 'Mismatch', price: -110, point: 20.5 },
    { name: 'Under', description: 'Mismatch', price: -110, point: 21.5 },
    { name: 'Over', description: 'BadPrice', price: 50, point: 15.5 },
    { name: 'Under', description: 'BadPrice', price: -110, point: 15.5 },
    { name: 'Over', description: 'ZeroLine', price: -110, point: 0 },
    { name: 'Under', description: 'ZeroLine', price: -110, point: 0 },
  ]);
  const lines = propLinesFromMarket(market, { key: 'draftkings', title: 'DraftKings' });
  assert.deepEqual(lines.map((l) => l.player), ['Good']);
  assert.equal(lines[0].overPrice, '-110');
  assert.equal(lines[0].underPrice, '-110');
  assert.equal(lines[0].line, 25.5);
  assert.equal(lines[0].bookmaker, 'DraftKings');
  assert.equal(lines[0].bookmakerKey, 'draftkings');
  assert.equal(lines[0].bookmakerUpdatedAt, '2026-12-01T18:55:00Z');
});

test('propsForGame: first book in preference order wins each prop; other books fill gaps', () => {
  const props = propsForGame(game(), [
    'player_points',
  ]);
  const brunson = props.find((p) => p.player === 'Jalen Brunson');
  const hart = props.find((p) => p.player === 'Josh Hart');
  const lavine = props.find((p) => p.player === 'Zach LaVine');
  assert.equal(brunson.bookmakerKey, 'draftkings');
  assert.equal(brunson.overPrice, '-110');
  assert.equal(hart.bookmakerKey, 'draftkings');
  assert.equal(lavine.bookmakerKey, 'fanduel');
  assert.equal(lavine.overPrice, '+150');
  assert.equal(props.length, 3);
});

test('propsForGame: a book missing the market contributes nothing', () => {
  const g = game();
  g.bookmakers = [book('bovada', 'Bovada', [])];
  assert.deepEqual(propsForGame(g, ['player_points']), []);
});

test('oddsApiGameToPropEvent: honest event shape; null for unidentifiable or prop-less games', () => {
  const event = oddsApiGameToPropEvent(game(), ['player_points'], new Date(NOW).toISOString());
  assert.equal(event.eventId, 'game-1');
  assert.equal(event.homeTeam, 'Chicago Bulls');
  assert.equal(event.awayTeam, 'New York Knicks');
  assert.equal(event.commenceTime, new Date(TIP).toISOString());
  assert.equal(event.props.length, 3);
  assert.equal(oddsApiGameToPropEvent({ ...game(), id: '' }, ['player_points'], new Date(NOW).toISOString()), null);
  assert.equal(oddsApiGameToPropEvent({ ...game(), bookmakers: [] }, ['player_points'], new Date(NOW).toISOString()), null);
  assert.equal(oddsApiGameToPropEvent({ ...game(), commence_time: 'not-a-date' }, ['player_points'], new Date(NOW).toISOString()), null);
});

test('oddsApiPayloadToPropPrices: events sort by commence time; empty-prop games omitted', () => {
  const later = game({ id: 'game-2', commence_time: new Date(TIP + 3600e3).toISOString() });
  const empty = game({ id: 'game-3', bookmakers: [] });
  const doc = oddsApiPayloadToPropPrices([later, game(), empty], 'Basketball', new Date(NOW).toISOString());
  assert.equal(doc.version, 1);
  assert.equal(doc.source, 'the-odds-api');
  assert.equal(doc.capturedAt, new Date(NOW).toISOString());
  assert.deepEqual(doc.events.map((e) => e.eventId), ['game-1', 'game-2']);
  assert.equal(oddsApiPayloadToPropPrices([], 'Football', new Date(NOW).toISOString()), null);
});

test('sanitizePropPricesDoc: verbatim when valid; null when malformed', () => {
  const doc = priorDoc().Basketball;
  assert.equal(sanitizePropPricesDoc(doc), doc);
  assert.equal(sanitizePropPricesDoc({ ...doc, version: 2 }), null);
  assert.equal(sanitizePropPricesDoc({ ...doc, source: 'elsewhere' }), null);
  assert.equal(sanitizePropPricesDoc({ ...doc, capturedAt: 'junk' }), null);
  assert.equal(
    sanitizePropPricesDoc({ ...doc, events: [{ ...doc.events[0], props: [{ ...doc.events[0].props[0], overPrice: '50' }] }] }),
    null
  );
  assert.equal(sanitizePropPricesDoc(null), null);
});

test('shouldSweepPropPrices: floor, reserve, interval, upcoming, due — in order', () => {
  const base = { nowMs: NOW, lastSweepMs: NOW - 2 * PROP_PRICES_MIN_INTERVAL_MS, creditsRemaining: 400, hasUpcoming: true };
  assert.deepEqual(shouldSweepPropPrices(base), { sweep: true, reason: 'due' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, creditsRemaining: 49 }), { sweep: false, reason: 'skipped-low-credits' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, creditsRemaining: 99 }), { sweep: false, reason: 'skipped-low-reserve' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, creditsRemaining: 100 }), { sweep: true, reason: 'due' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, lastSweepMs: NOW - 60e3 }), { sweep: false, reason: 'carried' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, hasUpcoming: false }), { sweep: false, reason: 'skipped-no-upcoming' });
  assert.deepEqual(shouldSweepPropPrices({ ...base, creditsRemaining: null }), { sweep: true, reason: 'due' });
});

test('boardUpcomingBasketballEvents: only Odds API entries starting within 24h, commence order', () => {
  const entries = [
    boardEntry(NOW + 5 * 3600e3, { id: 'apisp-board-Basketball-g5', gameId: 'g5' }),
    boardEntry(NOW + 3600e3, { id: 'apisp-board-Basketball-g1', gameId: 'g1' }),
    boardEntry(NOW - 3600e3, { id: 'apisp-board-Basketball-g0', gameId: 'g0' }),
    boardEntry(NOW + 25 * 3600e3, { id: 'apisp-board-Basketball-g9', gameId: 'g9' }),
    { id: 'apisp-board-Football-x', gameId: 'x', sport: 'Football', startTs: NOW + 3600e3 },
    // An API-Sports fallback entry: its gameId is NOT an Odds API id.
    { id: 'board-Basketball-legacy', gameId: 'legacy-123', sport: 'Basketball', startTs: NOW + 3600e3 },
  ];
  const out = boardUpcomingBasketballEvents(entries, NOW);
  assert.deepEqual(out.map((e) => e.gameId), ['g1', 'g5']);
  assert.deepEqual(boardUpcomingBasketballEvents([], NOW), []);
});

test('propPricesMetaFromPrior: parses meta; unknown fields drop out', () => {
  assert.deepEqual(propPricesMetaFromPrior(priorFeed()), {
    fetchedAtMs: Date.parse('2026-11-29T07:00:00Z'),
    creditsRemaining: 400,
  });
  assert.deepEqual(propPricesMetaFromPrior({}), { fetchedAtMs: null, creditsRemaining: null });
  assert.deepEqual(propPricesMetaFromPrior({ propPricesMeta: { fetchedAt: 'junk', creditsRemaining: 'x' } }), {
    fetchedAtMs: null,
    creditsRemaining: null,
  });
});

test('propPricesMetaFromPrior: null credits fall back to the board reading (Dec 2 latch regression)', () => {
  // The Dec 1 edition published creditsRemaining: null. Number(null) === 0
  // made every subsequent run read 0 and skip as low-credits forever.
  assert.deepEqual(
    propPricesMetaFromPrior({
      propPricesMeta: { fetchedAt: '2026-12-01T20:30:00Z', creditsRemaining: null },
      boardMeta: { creditsRemaining: 461 },
    }),
    { fetchedAtMs: Date.parse('2026-12-01T20:30:00Z'), creditsRemaining: 461 },
  );
  // Both layers null → still unknown, never a fabricated 0.
  assert.deepEqual(
    propPricesMetaFromPrior({
      propPricesMeta: { fetchedAt: null, creditsRemaining: null },
      boardMeta: { creditsRemaining: null },
    }),
    { fetchedAtMs: null, creditsRemaining: null },
  );
});

test('propPricesMetaFromPrior: never-swept layer has no credit reading, even a numeric 0 (Dec 3 latch regression)', () => {
  // The live Dec 3 11:30 AM PT edition: the latch had republished the
  // poisoned value as a literal 0 with fetchedAt still null (the layer
  // has never completed a sweep). A finite 0 must NOT win over the
  // board's healthy reading — the layer never swept, so it cannot know
  // the balance.
  assert.deepEqual(
    propPricesMetaFromPrior({
      propPricesMeta: { fetchedAt: null, creditsRemaining: 0 },
      boardMeta: { creditsRemaining: 450 },
    }),
    { fetchedAtMs: null, creditsRemaining: 450 },
  );
  // A genuine post-sweep 0 IS a real reading: fetchedAt is stamped by
  // the completed sweep, so the 0 stands and no fallback applies.
  assert.deepEqual(
    propPricesMetaFromPrior({
      propPricesMeta: { fetchedAt: '2026-12-02T20:30:00Z', creditsRemaining: 0 },
      boardMeta: { creditsRemaining: 450 },
    }),
    { fetchedAtMs: Date.parse('2026-12-02T20:30:00Z'), creditsRemaining: 0 },
  );
});

/**
 * Stub fetch for the PER-EVENT props endpoint: `gamesById` maps Odds
 * API event id → raw game payload (or null to fail that event with
 * `failStatus`). Records every URL fetched.
 */
function stubEventFetch(gamesById, { failStatus = 500, remaining = 395, used = 105 } = {}) {
  const urls = [];
  const fetchFn = async (url) => {
    urls.push(url);
    const match = String(url).match(/events\/([^/]+)\/odds\//);
    const eventId = match ? decodeURIComponent(match[1]) : null;
    const game = eventId != null ? gamesById[eventId] : undefined;
    if (game === undefined || game === null) {
      return {
        ok: false,
        status: failStatus,
        headers: { get: () => null },
        json: async () => ({ message: 'not found' }),
      };
    }
    return {
      ok: true,
      status: 200,
      headers: {
        get: (name) =>
          name.toLowerCase() === 'x-requests-remaining'
            ? String(remaining)
            : name.toLowerCase() === 'x-requests-used'
              ? String(used)
              : null,
      },
      json: async () => game,
    };
  };
  return { fetchFn, urls };
}

function candidateBoard(n, startHour = 1) {
  return Array.from({ length: n }, (_, i) =>
    boardEntry(NOW + (startHour + i) * 3600e3, {
      id: `apisp-board-Basketball-ev${i + 1}`,
      gameId: `ev${i + 1}`,
    })
  );
}

test('collectPropPrices: due sweep fetches per-event odds (all 5 markets) for upcoming games', async () => {
  const { fetchFn, urls } = stubEventFetch({ ev1: game({ id: 'ev1' }) });
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior: priorFeed(),
    board: candidateBoard(1),
    nowMs: NOW,
  });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /basketball_nba\/events\/ev1\/odds\//);
  assert.match(urls[0], /regions=us/);
  assert.match(urls[0], /oddsFormat=american/);
  for (const m of ['player_points', 'player_rebounds', 'player_assists', 'player_threes', 'player_points_rebounds_assists']) {
    assert.ok(urls[0].includes(m), `per-event URL carries ${m}`);
  }
  assert.equal(result.swept, true);
  assert.equal(result.meta.status, 'ok');
  assert.equal(result.meta.creditsRemaining, 395);
  assert.equal(result.meta.creditsUsed, 105);
  assert.equal(result.meta.eventsPriced, 1);
  assert.equal(result.meta.creditsSpent, 5);
  assert.equal(result.propPrices.Basketball.events.length, 1);
  assert.equal(result.propPrices.Basketball.events[0].props.length, 3);
  assert.deepEqual(result.errors, {});
});

test('collectPropPrices: the 15-credit cap prices only the 3 soonest games', async () => {
  const gamesById = {};
  for (let i = 1; i <= 5; i += 1) gamesById[`ev${i}`] = game({ id: `ev${i}` });
  const { fetchFn, urls } = stubEventFetch(gamesById);
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior: priorFeed(),
    board: candidateBoard(5),
    nowMs: NOW,
  });
  assert.equal(urls.length, 3);
  assert.deepEqual(
    urls.map((u) => u.match(/events\/(ev\d+)\/odds\//)[1]),
    ['ev1', 'ev2', 'ev3']
  );
  assert.equal(result.meta.creditsSpent, 15);
  assert.equal(result.meta.eventsPriced, 3);
  assert.equal(result.swept, true);
});

test('collectPropPrices: a failed event is skipped; the rest still price (partial)', async () => {
  const { fetchFn, urls } = stubEventFetch({ ev1: game({ id: 'ev1' }), ev2: null, ev3: game({ id: 'ev3' }) });
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior: priorFeed(),
    board: candidateBoard(3),
    nowMs: NOW,
  });
  assert.equal(urls.length, 3);
  assert.equal(result.swept, true);
  assert.equal(result.meta.status, 'partial');
  assert.equal(result.meta.eventsPriced, 2);
  assert.deepEqual(result.propPrices.Basketball.events.map((e) => e.eventId), ['ev1', 'ev3']);
  assert.match(result.errors.Basketball, /failed: ev2/);
});

test('collectPropPrices: carried run never fetches and returns the prior doc verbatim', async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    throw new Error('must not fetch');
  };
  const prior = priorFeed(priorDoc('2026-12-01T07:00:00Z'));
  const priorDocRef = prior.propPrices.Basketball;
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior,
    board: [boardEntry(TIP)],
    nowMs: Date.parse('2026-12-01T07:30:00Z'),
  });
  assert.equal(calls, 0);
  assert.equal(result.swept, false);
  assert.equal(result.meta.status, 'carried');
  assert.equal(result.propPrices.Basketball, priorDocRef);
  assert.deepEqual(result.errors, {});
  // The meta keeps the last SWEEP time, not the carry run's time —
  // stamping now would push the 12h gate forward on every collector
  // run and the props would never sweep again.
  assert.equal(result.meta.fetchedAt, '2026-12-01T07:00:00.000Z');
});

test('collectPropPrices: fetch failure carries the prior doc and names the error', async () => {
  const { fetchFn } = stubEventFetch({});
  const prior = priorFeed();
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior,
    board: candidateBoard(1),
    nowMs: NOW,
  });
  assert.equal(result.swept, false);
  assert.equal(result.meta.status, 'sweep-failed-carried');
  assert.equal(result.propPrices.Basketball, prior.propPrices.Basketball);
  assert.match(result.errors.Basketball, /failed for every upcoming game/);
});

test('collectPropPrices: no key carries the prior doc with a not-configured error', async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    throw new Error('must not fetch');
  };
  const prior = priorFeed();
  const result = await collectPropPrices({
    env: {},
    fetchFn,
    prior,
    board: [boardEntry(TIP)],
    nowMs: NOW,
  });
  assert.equal(calls, 0);
  assert.equal(result.meta.status, 'not-configured');
  assert.equal(result.propPrices.Basketball, prior.propPrices.Basketball);
  assert.match(result.errors.Basketball, /not configured/);
});

test('collectPropPrices: low-credit floor skips the sweep', async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    throw new Error('must not fetch');
  };
  const prior = priorFeed();
  prior.propPricesMeta.creditsRemaining = 49;
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior,
    board: [boardEntry(TIP)],
    nowMs: NOW,
  });
  assert.equal(calls, 0);
  assert.equal(result.meta.status, 'skipped-low-credits');
  assert.match(result.errors.Basketball, /floor 50/);
});

test('collectPropPrices: no upcoming game skips the sweep', async () => {
  let calls = 0;
  const fetchFn = async () => {
    calls += 1;
    throw new Error('must not fetch');
  };
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior: priorFeed(),
    board: [],
    nowMs: NOW,
  });
  assert.equal(calls, 0);
  assert.equal(result.meta.status, 'skipped-no-upcoming');
});

test('collectPropPrices: a malformed prior doc is treated as absent, never repaired', async () => {
  const { fetchFn } = stubEventFetch({});
  const prior = { propPrices: { Basketball: { version: 99, source: 'x', capturedAt: 'junk', events: 'nope' } }, propPricesMeta: { fetchedAt: '2026-11-29T07:00:00Z', creditsRemaining: 400 } };
  const result = await collectPropPrices({
    env: { ODDS_API_KEY: 'k' },
    fetchFn,
    prior,
    board: candidateBoard(1),
    nowMs: NOW,
  });
  assert.deepEqual(result.propPrices, {});
  assert.match(result.errors.Basketball, /failed for every upcoming game/);
});
