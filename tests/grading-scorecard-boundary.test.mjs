import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { runGrading } from '../grading/run.mjs';
import { loadLedger } from '../grading/store.mjs';
import { buildScorecard } from '../grading/scorecard.mjs';

/**
 * T6 + T7 (archive half) — the 1.2.14 version boundary in grading.
 *
 * A mixed ledger: 190 historical app-model records graded from a v1
 * archive (the shape every pre-upgrade snapshot has — no stamps) and
 * 3 records graded from a v2 archive whose model blocks carry
 * modelVersion '2.0' / inputSchemaVersion '2'. The scorecard must
 * keep the historical record EXACTLY where v1 put it, count the new
 * records only in their own definition, derive the boundary from the
 * records themselves, and never stamp the market streams.
 */

const HIST_GENERATED = '2026-11-01T00:00:00.000Z';
const HIST_START0 = Date.parse('2026-11-05T00:00:00.000Z');
const V2_GENERATED = '2026-12-01T12:00:00.000Z';
const V2_STARTS = [
  '2026-12-02T00:30:00.000Z',
  '2026-12-02T03:00:00.000Z',
  '2026-12-03T01:00:00.000Z',
];

function histGame(i) {
  const startTs = HIST_START0 + i * 3600_000;
  const startAt = new Date(startTs).toISOString();
  return {
    game: {
      id: `h${i}`, gameId: `h${i}`, sport: 'Basketball', league: 'NBA',
      home: `Hist Home ${i}`, away: `Hist Away ${i}`,
      startAt, startTs, lineSets: [], aggregatesPresent: true,
      model: {
        origin: 'model', stream: 'app-model',
        homeWinProb: 0.5 + (i % 9) * 0.03, awayWinProb: 0.5 - (i % 9) * 0.03,
        projectedMargin: (i % 7) - 3, sigma: 11.5, classification: 'Estimated',
      },
    },
    result: {
      sport: 'NBA', date: startAt, home: `Hist Home ${i}`, away: `Hist Away ${i}`,
      homeScore: i % 2 === 0 ? 110 : 95, awayScore: i % 2 === 0 ? 100 : 105,
    },
  };
}

function v2Game(i) {
  const startAt = V2_STARTS[i];
  return {
    game: {
      id: `n${i}`, gameId: `n${i}`, sport: 'Basketball', league: 'NBA',
      home: `New Home ${i}`, away: `New Away ${i}`,
      startAt, startTs: Date.parse(startAt),
      lineSets: [{
        bookmaker: 'DraftKings', fetchedAt: '2026-12-01T12:00:00.000Z',
        moneyline: { home: -150, away: 130 }, spread: null, total: null,
      }],
      aggregatesPresent: true,
      model: {
        origin: 'model', stream: 'app-model',
        homeWinProb: 0.62, awayWinProb: 0.38,
        projectedMargin: 3.1, sigma: 11.5, classification: 'Estimated',
        modelVersion: '2.0', inputSchemaVersion: '2',
        inputs: {
          home: { inputSource: 'ratings', injurySource: 'priced', injuryPointsLost: 0, injuryPlayers: [], injuryReportTs: '2026-12-01T02:00:00+00:00' },
          away: { inputSource: 'ratings', injurySource: 'priced', injuryPointsLost: 26.243, injuryPlayers: [{ name: 'Victor Wembanyama', status: 'Out', appliedPoints: 21.0789 }], injuryReportTs: '2026-12-01T02:00:00+00:00' },
        },
      },
    },
    result: {
      sport: 'NBA', date: startAt, home: `New Home ${i}`, away: `New Away ${i}`,
      homeScore: 108, awayScore: 101,
    },
  };
}

function fixtureRoot() {
  const root = mkdtempSync(join(tmpdir(), 'grading-boundary-'));
  const predictionsRoot = join(root, 'data', 'predictions');
  const resultsDir = join(root, 'data', 'grades', 'results');
  mkdirSync(predictionsRoot, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });

  const hist = Array.from({ length: 190 }, (_, i) => histGame(i));
  const fresh = [0, 1, 2].map(v2Game);
  const cardStart = Date.parse(V2_STARTS[0]);

  writeFileSync(join(predictionsRoot, 'feed-hist.json'), JSON.stringify({
    contract: 'prediction-archive', v: 1, generatedAt: HIST_GENERATED,
    boardSnapshotRef: HIST_GENERATED, source: 'test',
    games: hist.map((h) => h.game), picks: [],
  }));
  writeFileSync(join(predictionsRoot, 'feed-v2.json'), JSON.stringify({
    contract: 'prediction-archive', v: 2, generatedAt: V2_GENERATED,
    boardSnapshotRef: V2_GENERATED, source: 'test',
    games: fresh.map((g) => g.game),
    picks: [{
      id: 'pick-1', sport: 'Basketball', sportLabel: 'NBA',
      teamA: 'Card Away', teamB: 'Card Home', pick: 'Card Home ML',
      footer: 'DraftKings · Moneyline', startTs: cardStart,
      winProb: 60, impliedProb: 0.6, origin: 'book-implied', stream: 'book-implied-pick-card',
    }],
  }));
  writeFileSync(join(resultsDir, 'espn-NBA-2026-11.json'), JSON.stringify({
    source: 'espn-fallback', sport: 'NBA', month: '2026-11', fetchedAt: '2026-12-04T00:00:00.000Z',
    games: hist.map((h) => h.result),
  }));
  writeFileSync(join(resultsDir, 'espn-NBA-2026-12.json'), JSON.stringify({
    source: 'espn-fallback', sport: 'NBA', month: '2026-12', fetchedAt: '2026-12-04T00:00:00.000Z',
    games: [
      ...fresh.map((g) => g.result),
      { sport: 'NBA', date: V2_STARTS[0], home: 'Card Home', away: 'Card Away', homeScore: 99, awayScore: 90 },
    ],
  }));
  return { root, predictionsRoot };
}

test('T6: the scorecard boundary separates legacy from 2.0 without moving history', async () => {
  const { root, predictionsRoot } = fixtureRoot();
  const now = new Date('2026-12-04T00:00:00.000Z');
  const run = await runGrading({ root, predictionsRoot, now });
  assert.equal(run.gamesGraded, 193);

  const { records } = loadLedger(root);
  const all = [...records.values()];
  const appModel = all.filter((r) => r.source === 'app-model');
  const stamped = appModel.filter((r) => r.modelVersion === '2.0');
  const unstamped = appModel.filter((r) => !('modelVersion' in r));
  assert.equal(appModel.length, 193);
  assert.equal(stamped.length, 3);
  assert.equal(unstamped.length, 190);
  assert.ok(stamped.every((r) => r.inputSchemaVersion === '2'));

  // The market streams are never stamped with the model's version.
  const market = all.filter((r) => r.source !== 'app-model');
  assert.ok(market.length > 0, 'market-stream records exist in the mixed ledger');
  assert.ok(market.every((r) => !('modelVersion' in r) && !('inputSchemaVersion' in r)));

  const scorecard = buildScorecard(all, { generatedAt: '2026-12-04T00:00:00.000Z' });
  assert.equal(scorecard.contract, 'model-scorecard');
  assert.equal(scorecard.v, 2);

  // The top level is the legacy definition, computed exactly as v1
  // computed it from the historical records alone.
  const historicalOnly = buildScorecard(unstamped, { generatedAt: '2026-12-04T00:00:00.000Z' });
  assert.deepEqual(scorecard.leagues, historicalOnly.leagues);
  assert.deepEqual(scorecard.totals, historicalOnly.totals);
  assert.equal(scorecard.totals.gamesGraded, 190);

  const legacyDef = scorecard.definitions.find((d) => d.modelVersion === null);
  assert.deepEqual(legacyDef.leagues, historicalOnly.leagues);
  assert.deepEqual(legacyDef.totals, historicalOnly.totals);

  // The 2.0 definition holds ONLY the new records, with a derived boundary.
  const current = scorecard.definitions.find((d) => d.modelVersion === '2.0');
  assert.ok(current, 'current definition present');
  assert.equal(current.inputSchemaVersion, '2');
  assert.equal(current.totals.gamesGraded, 3);
  assert.equal(current.boundary.firstArchiveGeneratedAt, V2_GENERATED);
  assert.equal(current.boundary.firstSettledAt, V2_STARTS[0]); // earliest new settledAt

  // No record is counted in two sections.
  const counted = scorecard.definitions.reduce((n, d) => n + d.totals.gamesGraded, 0);
  assert.equal(counted, appModel.length);
});

test('T6b: the current definition exists (empty) before its first graded game', () => {
  const scorecard = buildScorecard([], { generatedAt: '2026-12-04T00:00:00.000Z' });
  const current = scorecard.definitions.find((d) => d.modelVersion === '2.0');
  assert.ok(current);
  assert.equal(current.inputSchemaVersion, '2');
  assert.equal(current.totals.gamesGraded, 0);
  assert.equal(current.boundary, null);
  assert.deepEqual(current.leagues, []);
});

test('T7 (archive half): a v1 archive grades to the same records as before the upgrade', async () => {
  const root = mkdtempSync(join(tmpdir(), 'grading-v1-golden-'));
  const predictionsRoot = join(root, 'data', 'predictions');
  const resultsDir = join(root, 'data', 'grades', 'results');
  mkdirSync(predictionsRoot, { recursive: true });
  mkdirSync(resultsDir, { recursive: true });
  const startAt = '2026-11-18T00:10:00.000Z';
  writeFileSync(join(predictionsRoot, 'feed-test.json'), JSON.stringify({
    contract: 'prediction-archive', v: 1, generatedAt: '2026-11-17T21:00:17.363Z',
    boardSnapshotRef: '2026-11-17T21:00:17.363Z', source: 'test',
    games: [{
      id: 'g1', gameId: 'g1', sport: 'Basketball', league: 'NBA',
      home: 'Home Team', away: 'Away Team', startAt, startTs: Date.parse(startAt),
      lineSets: [], aggregatesPresent: true,
      model: { origin: 'model', stream: 'app-model', homeWinProb: 0.8, awayWinProb: 0.2 },
    }],
    picks: [],
  }));
  writeFileSync(join(resultsDir, 'espn-NBA-2026-11.json'), JSON.stringify({
    source: 'espn-fallback', sport: 'NBA', month: '2026-11', fetchedAt: '2026-11-19T08:00:00.000Z',
    games: [{ sport: 'NBA', date: startAt, home: 'Home Team', away: 'Away Team', homeScore: 110, awayScore: 100 }],
  }));

  await runGrading({ root, predictionsRoot, now: new Date('2026-11-19T08:00:00.000Z') });
  const { records } = loadLedger(root);
  const all = [...records.values()];
  assert.equal(all.length, 1);
  const [record] = all;
  // Exactly the pre-upgrade record: same fields, same math, no stamps.
  assert.equal(record.contract, 'grade-record');
  assert.equal(record.v, 1);
  assert.equal(record.source, 'app-model');
  assert.equal(record.modelProb, 0.8);
  assert.equal(record.result, 'win');
  assert.ok(Math.abs(record.brierContribution - 0.04) < 1e-12, 'Brier (0.8 − 1)^2 = 0.04');
  assert.ok(!('modelVersion' in record) && !('inputSchemaVersion' in record));
  // And it lands in the scorecard's legacy definition.
  const scorecard = buildScorecard(all);
  assert.equal(scorecard.totals.gamesGraded, 1);
  assert.equal(scorecard.definitions.find((d) => d.modelVersion === '2.0').totals.gamesGraded, 0);
});
