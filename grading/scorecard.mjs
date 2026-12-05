/**
 * scorecard.mjs — the PUBLIC model scorecard, from the grading ledger.
 *
 *   node grading/scorecard.mjs --root <grading root> --out <path>
 *
 * Reads the append-only ledger under <root>/data/grades/*.jsonl
 * (folded by id, later lines supersede — the store.mjs convention)
 * and emits ONE stream's public record: `app-model`, the board's
 * Gaussian probabilities (classification Estimated). The market
 * streams (book-implied, book-implied-pick-card) are graded in the
 * same ledger but are NOT the model and are never blended into this
 * scorecard — they appear nowhere in the output, not even as a
 * comparison column.
 *
 * Definitions (all inherited from grading/math.mjs and
 * grading/records.mjs — this file adds no parallel math):
 *   - A game enters the ledger only when a final score exists, and
 *     is graded from the LAST edition published before its start
 *     (run.mjs edition selection — the closing pre-game read).
 *   - `modelProb` on an app-model record is the model's home win
 *     probability. The FAVORITE is the side priced above 0.5: home
 *     when modelProb >= 0.5, otherwise away. Favorite wins/losses
 *     fold each record's home-side `result` to the favored side
 *     exactly as math.mjs calibrationBuckets does (yFav = p >= 0.5
 *     ? y : 1 - y, y = 1 on a home win). Pushes are neither.
 *   - Brier is math.mjs summarizeGroup's mean of brierContribution
 *     over probability-carrying records: win (p-1)^2, loss (p-0)^2,
 *     push (p-0.5)^2.
 *   - favoriteHitRateCI95 is the 95% confidence interval around
 *     favoriteHitRate — normal approximation p ± 1.96·sqrt(p(1-p)/n)
 *     over the decisive games, clamped to [0, 1] — emitted with the
 *     n it rests on. Pure reporting: it states how much settled
 *     evidence backs the rate and never feeds grading. A league
 *     with no decisive games gets null bounds, like the rate
 *     itself — never zeros, which would fake precision.
 *   - Records with modelProb: null are counted in
 *     probMissingExcluded and excluded from every rate — never
 *     backfilled, never estimated. (The current run.mjs only writes
 *     an app-model record when a probability exists, so a zero here
 *     means no null-probability grades were recorded, not that they
 *     were silently dropped by this script.)
 *   - windowFirst/windowLast are the earliest/latest `settledAt`
 *     (game start) among the graded, probability-carrying records.
 *
 * Output contract: "model-scorecard" v2 (1.2.14). The app-model
 * records are partitioned by model definition: records WITHOUT a
 * modelVersion stamp are the legacy (pre-1.2.14) definition; stamped
 * records belong to the definition they name. The top-level
 * `leagues` / `totals` remain the LEGACY definition's record, computed
 * exactly as v1 computed it — the published historical record does
 * not move when the new definition starts. A `definitions` array
 * carries one full section per definition (legacy + each stamped
 * version, the current definition present even before its first game
 * settles), each with a DERIVED boundary — the earliest archive
 * timestamp and settledAt among that definition's own records — so
 * old-vs-new comparison runs on actual settled results, never on a
 * hand-set date. No record is counted in two sections.
 * Totals recompute rates from the summed counts (favoriteHitRate
 * from summed wins/losses; meanBrier as the pooled mean over all
 * graded records, not an average of league means).
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { loadLedger } from './store.mjs';
import { summarizeGroup } from './math.mjs';
import { MODEL_VERSION, INPUT_SCHEMA_VERSION } from '../model/utils/modelVersion.js';

export const STREAM = 'app-model';

export const METHOD =
  'Graded from the last pre-game archived edition per game (the closing ' +
  'pre-game read); only games with both a model probability and a final ' +
  'score are graded; null-probability games are counted separately as ' +
  'ungradedNoProbability (reported here as probMissingExcluded), never ' +
  'backfilled. The favorite is the side the model priced above 0.5 ' +
  '(home when the home win probability is at least 0.5, otherwise away), ' +
  'and favorite wins/losses fold each record\u2019s home-side result to ' +
  'the favored side exactly as the ledger\u2019s calibration math does. ' +
  'Brier is the mean squared error of the probability against the ' +
  'outcome over probability-carrying grades. This scorecard reports ' +
  'only the app-model stream; the ledger\u2019s book-implied market ' +
  'streams are graded separately and are never blended into these ' +
  'numbers.';

/** Favorite-side wins/losses for one group, folded per math.mjs. */
export function favoriteRecord(records) {
  let favoriteWins = 0;
  let favoriteLosses = 0;
  for (const record of records) {
    const p = record.modelProb;
    if (p == null) continue;
    if (record.result !== 'win' && record.result !== 'loss') continue;
    const y = record.result === 'win' ? 1 : 0;
    const yFav = p >= 0.5 ? y : 1 - y;
    if (yFav === 1) favoriteWins += 1;
    else favoriteLosses += 1;
  }
  return { favoriteWins, favoriteLosses };
}

/**
 * 95% confidence interval for a favorite hit rate, from its win/loss
 * counts: p ± 1.96·sqrt(p(1-p)/n), clamped to [0, 1]. Reporting
 * only. n = 0 (no decisive games) yields null bounds, matching the
 * rate's own null — never zeros.
 */
export function favoriteHitRateCI95(wins, losses) {
  const n = wins + losses;
  if (!n) return { n: 0, low: null, high: null };
  const p = wins / n;
  const margin = 1.96 * Math.sqrt((p * (1 - p)) / n);
  return { n, low: Math.max(0, p - margin), high: Math.min(1, p + margin) };
}

function windowOf(records) {
  let first = null;
  let last = null;
  let firstMs = Infinity;
  let lastMs = -Infinity;
  for (const record of records) {
    const ms = Date.parse(record.settledAt);
    if (!Number.isFinite(ms)) continue;
    if (ms < firstMs) {
      firstMs = ms;
      first = record.settledAt;
    }
    if (ms > lastMs) {
      lastMs = ms;
      last = record.settledAt;
    }
  }
  return { windowFirst: first, windowLast: last };
}

function rowFor(records) {
  const summary = summarizeGroup(records);
  const graded = records.filter((r) => r.modelProb != null);
  const { favoriteWins, favoriteLosses } = favoriteRecord(records);
  const decisive = favoriteWins + favoriteLosses;
  return {
    gamesGraded: graded.length,
    favoriteWins,
    favoriteLosses,
    favoriteHitRate: decisive ? favoriteWins / decisive : null,
    favoriteHitRateCI95: favoriteHitRateCI95(favoriteWins, favoriteLosses),
    meanBrier: summary.brier,
    probMissingExcluded: summary.probMissing,
    ...windowOf(graded),
  };
}

/** One definition's full section: per-league rows + pooled totals. */
function sectionFor(records) {
  const byLeague = new Map();
  for (const record of records) {
    const league = record.sport || record.league || 'unknown';
    if (!byLeague.has(league)) byLeague.set(league, []);
    byLeague.get(league).push(record);
  }
  const leagues = [...byLeague.keys()]
    .sort()
    .map((league) => ({ league, ...rowFor(byLeague.get(league)) }));
  return { leagues, totals: rowFor(records) };
}

/**
 * A definition's boundary, derived from its own records — never
 * configured: the earliest archive generation (the timestamp prefix
 * of its records' snapshotIds) and the earliest settledAt among them.
 * Null when the definition has no records yet: the boundary appears
 * when the first graded game lands, dated by the data itself.
 */
function boundaryOf(records) {
  if (!records.length) return null;
  let firstSettledAt = null;
  let firstSettledMs = Infinity;
  let firstArchiveGeneratedAt = null;
  let firstArchiveMs = Infinity;
  for (const record of records) {
    const settledMs = Date.parse(record.settledAt);
    if (Number.isFinite(settledMs) && settledMs < firstSettledMs) {
      firstSettledMs = settledMs;
      firstSettledAt = record.settledAt;
    }
    const prefix = typeof record.snapshotId === 'string' ? record.snapshotId.split('#')[0] : null;
    const archiveMs = prefix ? Date.parse(prefix) : NaN;
    if (Number.isFinite(archiveMs) && archiveMs < firstArchiveMs) {
      firstArchiveMs = archiveMs;
      firstArchiveGeneratedAt = prefix;
    }
  }
  if (firstSettledAt == null && firstArchiveGeneratedAt == null) return null;
  return { firstArchiveGeneratedAt, firstSettledAt };
}

/**
 * Build the scorecard object from folded ledger records (any stream;
 * only app-model records are read). Pure — the CLI wraps file IO.
 */
export function buildScorecard(records, { generatedAt = new Date().toISOString() } = {}) {
  const model = records.filter((r) => r.source === STREAM);
  const legacy = model.filter((r) => (r.modelVersion ?? null) == null);
  const byVersion = new Map();
  for (const record of model) {
    const version = record.modelVersion ?? null;
    if (version == null) continue;
    if (!byVersion.has(version)) byVersion.set(version, []);
    byVersion.get(version).push(record);
  }
  // The current definition is present even before its first graded
  // game settles — zeroed counts, boundary null (G3, 1.2.14).
  if (!byVersion.has(MODEL_VERSION)) byVersion.set(MODEL_VERSION, []);

  const definitions = [
    {
      modelVersion: null,
      inputSchemaVersion: null,
      label: 'legacy (pre-1.2.14)',
      boundary: boundaryOf(legacy),
      ...sectionFor(legacy),
    },
    ...[...byVersion.keys()].sort().map((version) => {
      const defRecords = byVersion.get(version);
      const stampedSchema = defRecords.find((r) => r.inputSchemaVersion != null)?.inputSchemaVersion;
      return {
        modelVersion: version,
        inputSchemaVersion: stampedSchema ?? (version === MODEL_VERSION ? INPUT_SCHEMA_VERSION : null),
        label: version === MODEL_VERSION ? 'current' : `model ${version}`,
        boundary: boundaryOf(defRecords),
        ...sectionFor(defRecords),
      };
    }),
  ];

  const legacySection = sectionFor(legacy);
  return {
    contract: 'model-scorecard',
    v: 2,
    generatedAt,
    stream: STREAM,
    classification: 'Estimated',
    method: METHOD,
    leagues: legacySection.leagues,
    totals: legacySection.totals,
    definitions,
  };
}

function parseArgs(argv) {
  const args = { root: null, out: null };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--root') args.root = argv[++i];
    else if (arg === '--out') args.out = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  if (!args.root) throw new Error('--root <grading root> is required');
  if (!args.out) throw new Error('--out <path> is required');
  return args;
}

function main() {
  const args = parseArgs(process.argv);
  const { records, lines } = loadLedger(args.root);
  const all = [...records.values()];
  const scorecard = buildScorecard(all);
  if (!all.some((r) => r.source === STREAM)) {
    console.error(
      `warning: no ${STREAM} records in the ledger under ${args.root} ` +
        `(${lines} ledger lines read) — emitting an empty scorecard`
    );
  }
  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, JSON.stringify(scorecard, null, 2) + '\n', 'utf8');
  console.log(
    JSON.stringify(
      { out: args.out, ledgerLines: lines, ledgerRecords: all.length, ...scorecard.totals, leagues: scorecard.leagues },
      null,
      2
    )
  );
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`scorecard failed: ${String(err?.message || err)}`);
    process.exit(1);
  }
}
