import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buildScorecard, favoriteHitRateCI95 } from '../grading/scorecard.mjs';

/**
 * favoriteHitRateCI95 — the 95% confidence interval the scorecard
 * now reports beside every favorite hit rate (Dec 5, 2026).
 *
 * Reporting only: the interval is the normal approximation
 * p ± 1.96·sqrt(p(1-p)/n) over the decisive (favorite win/loss)
 * games, clamped to [0, 1]. It exists so a rate built on 12 settled
 * games does not read with the same confidence as one built on
 * 1,200. No decisive games → null bounds, never zeros.
 */

const EPS = 1e-12;

function close(actual, expected, label) {
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) < EPS,
    `${label}: expected ${expected}, got ${actual}`
  );
}

test('CI: known p/n gives the known interval (60 wins, 40 losses)', () => {
  const ci = favoriteHitRateCI95(60, 40);
  assert.equal(ci.n, 100);
  // p = 0.6, margin = 1.96·sqrt(0.6·0.4/100) = 0.09601999791710057
  close(ci.low, 0.5039800020828994, 'low');
  close(ci.high, 0.6960199979171006, 'high');
});

test('CI: no decisive games gives null bounds, not zeros', () => {
  assert.deepEqual(favoriteHitRateCI95(0, 0), { n: 0, low: null, high: null });
});

test('CI: bounds clamp to [0, 1]', () => {
  // p = 0.95, n = 20: raw high is 1.0455… — clamped to exactly 1.
  const hi = favoriteHitRateCI95(19, 1);
  assert.equal(hi.n, 20);
  close(hi.low, 0.8544814154208721, 'clamped low');
  assert.equal(hi.high, 1);
  // p = 0.25, n = 4: raw low is negative — clamped to exactly 0.
  const lo = favoriteHitRateCI95(1, 3);
  assert.equal(lo.n, 4);
  assert.equal(lo.low, 0);
  close(lo.high, 0.674352447854375, 'clamped high');
});

test('CI: a perfect or winless record collapses to the point', () => {
  assert.deepEqual(favoriteHitRateCI95(5, 0), { n: 5, low: 1, high: 1 });
  assert.deepEqual(favoriteHitRateCI95(0, 5), { n: 5, low: 0, high: 0 });
});

/** Minimal app-model ledger records: modelProb 0.6 (home favorite). */
function graded(sport, result, i) {
  return {
    source: 'app-model',
    sport,
    modelProb: 0.6,
    result,
    settledAt: new Date(Date.parse('2026-11-10T00:00:00.000Z') + i * 3_600_000).toISOString(),
    snapshotId: '2026-11-09T00:00:00.000Z#fixture',
  };
}

test('scorecard rows carry the interval per league and in totals', () => {
  const records = [];
  for (let i = 0; i < 60; i++) records.push(graded('NBA', 'win', i));
  for (let i = 0; i < 40; i++) records.push(graded('NBA', 'loss', 100 + i));
  // A league whose only grades carry no probability: nothing decisive.
  records.push({ ...graded('MLB', 'win', 200), modelProb: null });
  records.push({ ...graded('MLB', 'loss', 201), modelProb: null });

  const card = buildScorecard(records, { generatedAt: '2026-12-05T00:00:00.000Z' });
  const nba = card.leagues.find((row) => row.league === 'NBA');
  const mlb = card.leagues.find((row) => row.league === 'MLB');

  assert.equal(nba.favoriteHitRate, 0.6);
  assert.equal(nba.favoriteHitRateCI95.n, 100);
  close(nba.favoriteHitRateCI95.low, 0.5039800020828994, 'NBA low');
  close(nba.favoriteHitRateCI95.high, 0.6960199979171006, 'NBA high');

  assert.equal(mlb.favoriteHitRate, null);
  assert.deepEqual(mlb.favoriteHitRateCI95, { n: 0, low: null, high: null });
  assert.equal(mlb.probMissingExcluded, 2);

  // Totals pool the same decisive games, so the interval matches.
  assert.equal(card.totals.favoriteHitRateCI95.n, 100);
  close(card.totals.favoriteHitRateCI95.low, 0.5039800020828994, 'totals low');
  close(card.totals.favoriteHitRateCI95.high, 0.6960199979171006, 'totals high');

  // And the legacy definition section (the same records) carries it too.
  const legacy = card.definitions.find((d) => d.modelVersion === null);
  const legacyNba = legacy.leagues.find((row) => row.league === 'NBA');
  assert.equal(legacyNba.favoriteHitRateCI95.n, 100);
});
