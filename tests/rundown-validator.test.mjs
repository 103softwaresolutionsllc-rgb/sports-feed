/**
 * TheRundown shadow validator (rundownValidator.mjs, Fix (d)).
 *
 * Pins: the key-absent no-op (the path production exercises until
 * THERUNDOWN_API_KEY is pasted into Vercel), conservative identity
 * matching (safeguard S2: uncertain is counted, never merged),
 * same-book price comparison against real captured payloads,
 * the licensing boundary (no TheRundown price, line, or timestamp
 * ever enters the artifact), the data-point budget pacing and
 * quota stops, and the never-break-the-feed guarantee — a
 * validator failure of any kind leaves the feed object untouched
 * and the publish path standing.
 *
 * Fixtures: tests/fixtures/rundown-affiliates.json and
 * rundown-nba-events-2026-12-16.json are trimmed REAL captures
 * taken 2026-12-15 through the custom.therundown connector (the
 * events fixture's third event is shape-faithful synthetic, for
 * the reverse-gap case; deep links and most alternate lines were
 * trimmed). No key material appears in any fixture.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRICE_DISAGREEMENT_THRESHOLD,
  VALIDATION_INDEX_PATH,
  boardPairsFor,
  compareMatchedGame,
  extractRundownEvent,
  matchBoardEntry,
  normalizeTeamKey,
  persistRundownValidation,
  resolveFreeBooks,
  runRundownValidation,
  validationPathFor,
} from '../rundownValidator.mjs';

const AFFILIATES = JSON.parse(
  readFileSync(new URL('./fixtures/rundown-affiliates.json', import.meta.url), 'utf8')
);
const EVENTS = JSON.parse(
  readFileSync(new URL('./fixtures/rundown-nba-events-2026-12-16.json', import.meta.url), 'utf8')
);

const NOW = new Date('2026-12-15T12:00:00.000Z');
const KEY_ENV = { THERUNDOWN_API_KEY: 'test-key-not-a-real-key' };

function headersOf(map) {
  const lower = new Map(
    Object.entries(map).map(([k, v]) => [k.toLowerCase(), String(v)])
  );
  return { get: (name) => lower.get(String(name).toLowerCase()) ?? null };
}

const RICH_HEADERS = headersOf({
  'x-datapoints': 0,
  'x-datapoints-used': 1200,
  'x-datapoints-remaining': 18800,
  'x-datapoints-limit': 20000,
  'x-datapoints-monthly-used': 5400,
  'x-datapoints-monthly-remaining': 194600,
  'x-datapoints-monthly-limit': 200000,
  'x-data-delay-seconds': 300,
});

function jsonResponse(payload, { status = 200, headers = RICH_HEADERS, points = null } = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers:
      points == null
        ? headers
        : headersOf({
            'x-datapoints': points,
            'x-datapoints-remaining': 18800,
            'x-datapoints-monthly-remaining': 194600,
          }),
    json: async () => payload,
  };
}

/** A fetch that serves the two fixtures and records its calls. */
function fixtureFetch(calls, { eventsPoints = 56 } = {}) {
  return async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/affiliates')) return jsonResponse(AFFILIATES);
    if (String(url).includes('/events/')) {
      return jsonResponse(EVENTS, { points: eventsPoints });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
}

function boardEntry(overrides) {
  return {
    id: 'apisp-board-basketball_nba-game',
    gameId: 'game',
    sport: 'Basketball',
    league: 'NBA',
    home: 'Cleveland Cavaliers',
    away: 'San Antonio Spurs',
    homeCode: null,
    awayCode: null,
    startTs: Date.parse('2026-12-16T01:00:00Z'),
    startAt: '2026-12-16T01:00:00.000Z',
    lineSets: [
      {
        bookmaker: 'DraftKings',
        fetchedAt: '2026-12-15T02:00:00.000Z',
        moneyline: { home: '+155', away: '-175' },
        spread: { line: 4.5, home: '-105', away: '-115' },
        total: { line: 227.5, over: '-110', under: '-110' },
      },
    ],
    ...overrides,
  };
}

function testFeed() {
  return {
    generatedAt: '2026-12-15T12:00:00.000Z',
    board: [
      // Game 1: matched, compared against DraftKings.
      boardEntry({ id: 'apisp-board-basketball_nba-g1', gameId: 'g1' }),
      // Game 2: matched by identity, but the board's book is
      // Caesars — outside the free set, so no price comparison.
      boardEntry({
        id: 'apisp-board-basketball_nba-g2',
        gameId: 'g2',
        home: 'Portland Trail Blazers',
        away: 'Denver Nuggets',
        startTs: Date.parse('2026-12-16T04:00:00Z'),
        startAt: '2026-12-16T04:00:00.000Z',
        lineSets: [
          {
            bookmaker: 'Caesars',
            fetchedAt: '2026-12-15T02:00:00.000Z',
            moneyline: { home: '+105', away: '-125' },
            spread: { line: 1.5, home: '-110', away: '-110' },
            total: { line: 231.5, over: '-110', under: '-110' },
          },
        ],
      }),
      // Game 3: on the board, absent from TheRundown's day.
      boardEntry({
        id: 'apisp-board-basketball_nba-g3',
        gameId: 'g3',
        home: 'Phoenix Suns',
        away: 'Los Angeles Lakers',
        startTs: Date.parse('2026-12-16T02:00:00Z'),
        startAt: '2026-12-16T02:00:00.000Z',
      }),
      // Game 4: same teams as game 1, start 90 minutes later —
      // inside the uncertain window, outside the match tolerance.
      boardEntry({
        id: 'apisp-board-basketball_nba-g4',
        gameId: 'g4',
        startTs: Date.parse('2026-12-16T02:30:00Z'),
        startAt: '2026-12-16T02:30:00.000Z',
      }),
      // Out of scope: a league TheRundown does not carry, and a
      // line-less ESPN-sourced entry.
      boardEntry({
        id: 'apisp-board-mma_mixed_martial_arts-g5',
        gameId: 'g5',
        sport: 'MMA',
        league: 'UFC',
      }),
      boardEntry({
        id: 'espn-board-ncaaw-g6',
        gameId: 'g6',
        sport: "Women's College Basketball",
        league: 'NCAAW',
        lineSets: [],
      }),
    ],
  };
}

test('validator: team keys reconcile spelling variants but not different teams', () => {
  assert.equal(
    normalizeTeamKey('Portland Trail Blazers'),
    normalizeTeamKey('Portland Trailblazers')
  );
  assert.notEqual(
    normalizeTeamKey('Los Angeles Lakers'),
    normalizeTeamKey('Los Angeles Clippers')
  );
});

test('validator: free books resolve from the live affiliates shape, ids never hardcoded', () => {
  const books = resolveFreeBooks(AFFILIATES);
  assert.deepEqual(books, [
    { name: 'DraftKings', affiliateId: 19 },
    { name: 'FanDuel', affiliateId: 23 },
    { name: 'BetMGM', affiliateId: 22 },
  ]);
});

test('validator: extraction keeps each book\'s own main lines unblended', () => {
  const books = resolveFreeBooks(AFFILIATES);
  const extracted = extractRundownEvent(EVENTS.events[0], books.map((b) => b.affiliateId));
  assert.equal(extracted.home, 'Cleveland Cavaliers');
  assert.equal(extracted.away, 'San Antonio Spurs');
  // DraftKings' main total is 225.5; FanDuel's and BetMGM's is
  // 226.5. Each book keeps its own — nothing is averaged or borrowed.
  assert.equal(extracted.books[19].total.line, 225.5);
  assert.equal(extracted.books[23].total.line, 226.5);
  assert.equal(extracted.books[22].total.line, 226.5);
  assert.equal(extracted.books[19].moneyline.home.price, 162);
  assert.equal(extracted.books[19].spread.line, 4.5);
});

test('validator: finals are not comparable events', () => {
  const books = resolveFreeBooks(AFFILIATES);
  const final = JSON.parse(JSON.stringify(EVENTS.events[0]));
  final.score.event_status = 'STATUS_FINAL';
  assert.equal(extractRundownEvent(final, books.map((b) => b.affiliateId)), null);
});

test('validator: board pairs scope to carried leagues with priced entries', () => {
  const pairs = boardPairsFor(testFeed());
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].league, 'NBA');
  assert.equal(pairs[0].date, '2026-12-16');
  assert.equal(pairs[0].games.length, 4);
});

test('validator: matching is conservative — exact, uncertain, none', () => {
  const books = resolveFreeBooks(AFFILIATES);
  const events = EVENTS.events
    .map((e) => extractRundownEvent(e, books.map((b) => b.affiliateId)))
    .filter(Boolean);
  const feed = testFeed();
  assert.equal(matchBoardEntry(feed.board[0], events).kind, 'matched');
  assert.equal(matchBoardEntry(feed.board[3], events).kind, 'uncertain');
  assert.equal(matchBoardEntry(feed.board[2], events).kind, 'none');
});

test('validator: comparison counts disagreement, staleness, and a moved line', () => {
  const books = resolveFreeBooks(AFFILIATES);
  const event = extractRundownEvent(EVENTS.events[0], books.map((b) => b.affiliateId));
  const cmp = compareMatchedGame(testFeed().board[0], event, books);
  assert.equal(cmp.bookCovered, true);
  // Moneyline (2) + spread (2) compared; the total's line moved
  // (board 227.5 vs DraftKings' main 225.5), so its prices are
  // not compared — a price comparison across different lines
  // would be meaningless.
  assert.equal(cmp.priceComparisons, 4);
  // Away moneyline: board -175 vs their -194 — past the bar.
  assert.equal(cmp.disagreements.length, 1);
  assert.equal(cmp.disagreements[0].market, 'moneyline');
  assert.equal(cmp.disagreements[0].side, 'away');
  // Both moneyline prices updated after the board's fetch and
  // differ from it (by 7 and 19) — stale. The spread prices also
  // updated later but are identical, so they are NOT stale.
  assert.equal(cmp.stale.length, 2);
  assert.equal(cmp.lineMismatches.length, 1);
  assert.equal(cmp.lineMismatches[0].market, 'total');
  assert.equal(cmp.lineMismatches[0].boardLine, 227.5);
  assert.ok(PRICE_DISAGREEMENT_THRESHOLD > 9);
});

test('validator: a board book outside the free set is matched but never compared', () => {
  const books = resolveFreeBooks(AFFILIATES);
  const event = extractRundownEvent(EVENTS.events[1], books.map((b) => b.affiliateId));
  const cmp = compareMatchedGame(testFeed().board[1], event, books);
  assert.equal(cmp.bookCovered, false);
  assert.equal(cmp.priceComparisons, 0);
});

test('validator: key absent is a clean no-op — no fetch, artifact says not-configured', async () => {
  let fetchCalls = 0;
  const artifact = await runRundownValidation(testFeed(), {
    env: {},
    now: NOW,
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('must not be called without a key');
    },
  });
  assert.equal(fetchCalls, 0);
  assert.equal(artifact.status, 'not-configured');
  assert.equal(artifact.configured, false);
  assert.equal(artifact.keyState, 'absent');
  assert.equal(artifact.source, 'therundown');
  assert.equal(artifact.usage.pointsThisRun, 0);
  assert.deepEqual(artifact.pairsChecked, []);
  assert.equal(artifact.counts.compared, 0);
});

test('validator: full pass over real payloads produces the expected findings', async () => {
  const calls = [];
  const feed = testFeed();
  const before = structuredClone(feed);
  const artifact = await runRundownValidation(feed, {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: fixtureFetch(calls),
  });
  assert.equal(artifact.status, 'ok');
  assert.equal(artifact.configured, true);
  assert.deepEqual(artifact.books, ['DraftKings', 'FanDuel', 'BetMGM']);
  assert.equal(artifact.counts.boardGamesInScope, 4);
  assert.equal(artifact.counts.matched, 2);
  assert.equal(artifact.counts.compared, 1);
  assert.equal(artifact.counts.bookNotCovered, 1);
  assert.equal(artifact.counts.uncertain, 1);
  assert.equal(artifact.counts.unmatchedBoard, 1);
  assert.equal(artifact.counts.rundownOnly, 1);
  assert.equal(artifact.counts.priceComparisons, 4);
  assert.equal(artifact.counts.disagreements, 1);
  assert.equal(artifact.counts.stalePrices, 2);
  assert.equal(artifact.counts.lineMismatches, 1);
  assert.equal(artifact.usage.pointsThisRun, 56);
  assert.equal(artifact.usage.dailyRemaining, 18800);
  assert.equal(artifact.usage.monthlyRemaining, 194600);
  assert.equal(artifact.usage.dataDelaySeconds, 300);
  assert.equal(artifact.pairsChecked.length, 1);
  assert.equal(artifact.pairsChecked[0].eventsReturned, 3);
  // The feed object is untouched by the pass.
  assert.deepEqual(feed, before);
});

test('validator: the artifact contains no TheRundown price, line, or timestamp', async () => {
  const artifact = await runRundownValidation(testFeed(), {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: fixtureFetch([]),
  });
  const serialized = JSON.stringify(artifact);
  // DraftKings' main total (225.5) and moneyline (162) are
  // TheRundown-side values; its price update timestamps likewise.
  // None may appear — only the board's own facts and counts.
  assert.ok(!serialized.includes('225.5'), 'rundown total line leaked');
  assert.ok(!serialized.includes('02:21:08'), 'rundown updated_at leaked');
  assert.ok(!serialized.includes('"price":162'), 'rundown price leaked');
  assert.ok(!serialized.includes('price_delta'), 'rundown field leaked');
});

test('validator: provider failure is recorded in the artifact, never thrown', async () => {
  const artifact = await runRundownValidation(testFeed(), {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: async () => {
      throw new Error('network down');
    },
  });
  assert.equal(artifact.status, 'failed');
  assert.equal(artifact.errors.length, 1);
  assert.match(artifact.errors[0], /affiliates fetch failed/);
});

test('validator: an events HTTP 500 degrades the run, feed untouched', async () => {
  const feed = testFeed();
  const before = structuredClone(feed);
  const artifact = await runRundownValidation(feed, {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/affiliates')) return jsonResponse(AFFILIATES);
      return jsonResponse({}, { status: 500 });
    },
  });
  assert.equal(artifact.status, 'failed');
  assert.match(artifact.errors.join(' '), /HTTP 500/);
  assert.deepEqual(feed, before);
});

test('validator: a 429 stops the run as quota-exhausted', async () => {
  const artifact = await runRundownValidation(testFeed(), {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/affiliates')) return jsonResponse(AFFILIATES);
      return jsonResponse({}, { status: 429 });
    },
  });
  assert.equal(artifact.status, 'quota-exhausted');
  assert.equal(artifact.pairsSkipped[0].reason, 'quota-exhausted');
});

test('validator: header reserves stop polling before the quota is spent', async () => {
  const calls = [];
  const lowHeaders = headersOf({
    'x-datapoints': 0,
    'x-datapoints-remaining': 400,
    'x-datapoints-monthly-remaining': 194600,
  });
  const artifact = await runRundownValidation(testFeed(), {
    env: KEY_ENV,
    now: NOW,
    fetchImpl: async (url) => {
      calls.push(String(url));
      return jsonResponse(AFFILIATES, { headers: lowHeaders });
    },
  });
  // Only the (free) affiliates call happened; the events pair was
  // skipped on the reserve, and skipping is not an error.
  assert.equal(calls.length, 1);
  assert.equal(artifact.status, 'ok');
  assert.equal(artifact.pairsSkipped[0].reason, 'quota-reserve');
  assert.equal(artifact.usage.pointsThisRun, 0);
});

test('validator: run budget paces pairs and rotation visits them all', async () => {
  const mkGame = (league, sport, startIso, id) =>
    boardEntry({
      id,
      gameId: id,
      sport,
      league,
      home: 'Cleveland Cavaliers',
      away: 'San Antonio Spurs',
      startTs: Date.parse(startIso),
      startAt: new Date(startIso).toISOString(),
    });
  const feed = {
    generatedAt: '2026-12-15T12:00:00.000Z',
    board: [
      mkGame('NFL', 'Football', '2026-12-16T01:00:00Z', 'nfl-1'),
      mkGame('NBA', 'Basketball', '2026-12-16T02:00:00Z', 'nba-1'),
    ],
  };
  const expensiveFetch = (calls) => async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/affiliates')) return jsonResponse(AFFILIATES);
    return jsonResponse({ events: [] }, { points: 450 });
  };
  // 450 points per events call exceeds the 400-point run budget,
  // so each run checks exactly one pair — and consecutive periods
  // start at different pairs (deterministic rotation).
  const calls1 = [];
  const run1 = await runRundownValidation(feed, {
    env: KEY_ENV,
    now: new Date('2026-12-15T12:00:00.000Z'),
    fetchImpl: expensiveFetch(calls1),
  });
  const calls2 = [];
  const run2 = await runRundownValidation(feed, {
    env: KEY_ENV,
    now: new Date('2026-12-15T13:30:00.000Z'),
    fetchImpl: expensiveFetch(calls2),
  });
  assert.equal(run1.pairsChecked.length, 1);
  assert.equal(run1.pairsSkipped.length, 1);
  assert.equal(run1.pairsSkipped[0].reason, 'run-budget');
  assert.equal(run2.pairsChecked.length, 1);
  assert.notEqual(run1.pairsChecked[0].league, run2.pairsChecked[0].league);
});

test('validator: persist writes the artifact and index, and survives a Blob failure', async () => {
  const writes = [];
  const putImpl = async (path, body) => {
    writes.push({ path, body });
    return { url: `https://blob.test/${path}` };
  };
  const headImpl = async () => {
    throw new Error('BlobNotFoundError: does not exist');
  };
  const result = await persistRundownValidation(testFeed(), {
    env: {},
    now: NOW,
    putImpl,
    headImpl,
    fetchImpl: async () => {
      throw new Error('must not be called without a key');
    },
  });
  assert.equal(result.published, true);
  assert.equal(result.status, 'not-configured');
  assert.equal(writes[0].path, validationPathFor(NOW.toISOString()));
  assert.equal(writes[1].path, VALIDATION_INDEX_PATH);
  const index = JSON.parse(writes[1].body);
  assert.equal(index.artifacts.length, 1);
  assert.equal(index.artifacts[0].status, 'not-configured');

  const failed = await persistRundownValidation(testFeed(), {
    env: {},
    now: NOW,
    putImpl: async () => {
      throw new Error('blob store down');
    },
    headImpl,
  });
  assert.equal(failed.published, false);
  assert.match(failed.error, /blob store down/);
});
