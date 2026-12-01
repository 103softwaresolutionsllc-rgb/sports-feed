import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  aggregateTeamToEngineInputs,
  buildMatchupModelInputs,
  injuryForTeam,
} from '../model/services/board/boardEngineInputs.js';
import { buildGameModel, runGameMonteCarlo } from '../model/services/board/boardModel.js';
import {
  computePreGameModel,
  injuryToLevel,
  normCDF,
  teamCardToEngineInputs,
} from '../model/utils/predictFlowEngine.js';
import * as portVersion from '../model/utils/modelVersion.js';
import {
  collectModelInputs,
  editionCompatibilityError,
  sanitizeInjuryDoc,
  sanitizeRatingsDoc,
} from '../modelInputs.mjs';
import { extractPredictions } from '../predictions.mjs';

/**
 * 1.2.14 coordinated model upgrade — T1–T5 + T7 (engine half), the
 * version-constants assertion, F1 validation / Safeguard B, and the
 * Safeguard A coverage block. Fixture values are the REAL published
 * artifacts' (data branch, 2026-12-01 edition): ratings rows for San
 * Antonio / Milwaukee, their priced injury entries, and their raw
 * aggregate records. T6 + the archive half of T7 live in
 * grading-scorecard-boundary.test.mjs.
 */

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_MODEL_VERSION = join(HERE, '../../bettracker-app/src/utils/modelVersion.js');

const RATINGS = {
  contract: 'team-ratings',
  v: 1,
  generatedAt: '2026-12-01T02:04:40.243Z',
  league: 'NBA',
  season: '2026-2027',
  gamesUsed: 296,
  leagueAvgPtsPer100: 100.093,
  homeCourtPtsPer100: 2.483,
  teams: [
    { team: 'San Antonio Spurs', offRtg: 103.681, defRtg: 95.502, netRtg: 8.179, tempoPossPerGame: 112.428, games: 21 },
    { team: 'Milwaukee Bucks', offRtg: 96.256, defRtg: 102.713, netRtg: -6.457, tempoPossPerGame: 114.779, games: 21 },
  ],
};

const INJURY = {
  contract: 'injury-impact',
  v: 1,
  generatedAt: '2026-12-01T02:05:12.300Z',
  league: 'NBA',
  sourceReportTimestamp: '2026-12-01T02:00:00+00:00',
  sourcePlayerValues: { contract: 'player-values', v: 1, generatedAt: '2026-12-01T02:05:12.164Z', season: '2026-2027' },
  teams: [
    {
      team: 'San Antonio Spurs',
      matchup: 'SAS@MIL',
      gameDate: '11/30/2026',
      pointsLost: 26.243,
      players: [
        { name: 'Victor Wembanyama', player_id: 'plyr-0409', status: 'Out', valuePointsPerGame: 21.0789, appliedPoints: 21.0789, matchedBy: 'id' },
        { name: 'Dylan Harper', player_id: 'plyr-0411', status: 'Out', valuePointsPerGame: 5.1641, appliedPoints: 5.1641, matchedBy: 'id' },
      ],
    },
    {
      team: 'Milwaukee Bucks',
      matchup: 'SAS@MIL',
      gameDate: '11/30/2026',
      pointsLost: 2.7247,
      players: [
        { name: 'Jaime Jaquez Jr.', player_id: 'plyr-0245', status: 'Out', valuePointsPerGame: 1.771, appliedPoints: 1.771, matchedBy: 'id' },
        { name: 'Kasparas Jakucionis', player_id: 'plyr-0244', status: 'Out', valuePointsPerGame: 0.9537, appliedPoints: 0.9537, matchedBy: 'id' },
      ],
    },
  ],
  unmatched: [],
};

const AGGREGATES = {
  summary: { classification: 'Historical', seasons_held: ['2022-2023', '2023-2024', '2024-2025', '2025-2026', '2026-2027'] },
  weighted_averages: {
    'San Antonio Spurs': {
      points_for_per_game: 113.15, points_against_per_game: 119.052,
      home_points_for_per_game: 115.536, home_points_against_per_game: 119.118,
      away_points_for_per_game: 110.763, away_points_against_per_game: 118.986,
    },
    'Milwaukee Bucks': {
      points_for_per_game: 116.549, points_against_per_game: 114.131,
      home_points_for_per_game: 119.13, home_points_against_per_game: 113.392,
      away_points_for_per_game: 113.924, away_points_against_per_game: 114.9,
    },
  },
};

const MODEL_INPUTS = { ratings: RATINGS, injuryImpact: INJURY };
const GAME = { sport: 'Basketball', league: 'NBA', homeTeam: 'Milwaukee Bucks', awayTeam: 'San Antonio Spurs', startTime: null };
const EPS = 1e-9;

function approx(actual, expected, eps = EPS, label = '') {
  assert.ok(
    typeof actual === 'number' && Math.abs(actual - expected) <= eps,
    `${label} expected ${expected} ±${eps}, got ${actual}`
  );
}

/** Independent normal CDF (Abramowitz–Stegun 7.1.26 via erf approx). */
function normCDFIndependent(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const poly = t * (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const upper = 1 - Math.exp(-(z * z) / 2) / Math.sqrt(2 * Math.PI) * poly;
  return z >= 0 ? upper : 1 - upper;
}

// ---------------------------------------------------------------- constants

test('constants: port model version constants equal the app originals', async () => {
  const app = await import(pathToFileURL(APP_MODEL_VERSION).href);
  assert.equal(portVersion.MODEL_VERSION, app.MODEL_VERSION);
  assert.equal(portVersion.INPUT_SCHEMA_VERSION, app.INPUT_SCHEMA_VERSION);
  assert.equal(portVersion.MODEL_VERSION, '2.0');
  assert.equal(portVersion.INPUT_SCHEMA_VERSION, '2');
});

// --------------------------------------------------------------------- T1

test('T1: ratings inputs reconstruct the ratings margin exactly once', () => {
  const inputs = buildMatchupModelInputs({
    homeTeam: 'Milwaukee Bucks',
    awayTeam: 'San Antonio Spurs',
    home: { aggregate: AGGREGATES.weighted_averages['Milwaukee Bucks'] },
    away: { aggregate: AGGREGATES.weighted_averages['San Antonio Spurs'] },
    summary: AGGREGATES.summary,
    modelInputs: MODEL_INPUTS,
  });
  assert.ok(inputs, 'matchup inputs produced');
  const L = RATINGS.leagueAvgPtsPer100;
  const H = RATINGS.homeCourtPtsPer100;
  const poss = (114.779 + 112.428) / 2; // 113.6035, shared by both teams
  // §4 verbatim, home = Milwaukee (homeAdj +H), away = San Antonio (−H).
  approx(inputs.team1.ppg, (L + (96.256 - L) + H) * poss / 100, EPS, 'MIL ppg');
  approx(inputs.team1.oppPpg, (L + (102.713 - L) + H) * poss / 100, EPS, 'MIL oppPpg');
  approx(inputs.team2.ppg, (L + (103.681 - L) - H) * poss / 100, EPS, 'SAS ppg');
  approx(inputs.team2.oppPpg, (L + (95.502 - L) - H) * poss / 100, EPS, 'SAS oppPpg');
  // The differential IS the ratings margin — netRtg × poss/100, once.
  approx(inputs.team1.ppg - inputs.team1.oppPpg, -6.457 * poss / 100, EPS, 'MIL differential');
  approx(inputs.team2.ppg - inputs.team2.oppPpg, 8.179 * poss / 100, EPS, 'SAS differential');
  // Raw recency-weighted averages ride along, split-preferred, untouched.
  assert.equal(inputs.team1.rawPpg, 119.13);
  assert.equal(inputs.team1.rawOppPpg, 113.392);
  assert.equal(inputs.team2.rawPpg, 110.763);
  assert.equal(inputs.team2.rawOppPpg, 118.986);
  assert.equal(inputs.team1.inputSource, 'ratings');
  assert.equal(inputs.team2.inputSource, 'ratings');
});

// --------------------------------------------------------------------- T2

test('T2: priced injury moves the probability by the priced differential, once', () => {
  const withInjury = buildGameModel(GAME, AGGREGATES, { modelInputs: MODEL_INPUTS });
  const noInjury = buildGameModel(GAME, AGGREGATES, { modelInputs: { ratings: RATINGS } });
  assert.ok(withInjury && noInjury);
  // Full-precision differential, exactly once: SAS (away) lost 26.243,
  // MIL (home) lost 2.7247 → μ shifts by exactly their difference.
  approx(withInjury.preGame.mu - noInjury.preGame.mu, 26.243 - 2.7247, EPS, 'mu shift');
  // Single-sided: only San Antonio priced → μ shifts by exactly 26.243.
  const sasOnlyDoc = { ...INJURY, teams: INJURY.teams.filter((t) => t.team === 'San Antonio Spurs') };
  const sasOnly = buildGameModel(GAME, AGGREGATES, { modelInputs: { ratings: RATINGS, injuryImpact: sasOnlyDoc } });
  approx(sasOnly.preGame.mu - noInjury.preGame.mu, 26.243, EPS, 'single-sided mu shift');
  assert.equal(sasOnly.inputs.team1.injurySource, 'unverified'); // MIL absent, no coverage block
  // The probability is the Gaussian read of that μ at NBA sigma 11.5,
  // recomputed independently of the port's own normCDF.
  assert.equal(withInjury.preGame.sigma, 11.5);
  approx(withInjury.homeWinProb, normCDFIndependent(withInjury.preGame.mu / 11.5), 1e-6, 'homeWinProb');
  approx(withInjury.homeWinProb, normCDF(withInjury.preGame.mu / 11.5), EPS, 'homeWinProb vs port normCDF');
});

// --------------------------------------------------------------------- T3

test('T3: injury transport — full precision, unclamped, honest absence states', () => {
  const base = { name: 'X', ppg: 110, oppPpg: 108, form: 50, rest: 2, injury: 0 };
  const foe = { name: 'Y', ppg: 108, oppPpg: 110, form: 50, rest: 2, injury: 0 };
  const clean = computePreGameModel(base, foe, 'home', 'Basketball');
  const priced = computePreGameModel({ ...base, injury: 2.0 }, { ...foe, injury: 9.5 }, 'home', 'Basketball');
  approx(priced.mu - clean.mu, 7.5, EPS, 'injEdge 9.5 − 2.0');
  const negative = computePreGameModel(base, { ...foe, injury: -4.0 }, 'home', 'Basketball');
  approx(negative.mu - clean.mu, -4.0, EPS, 'negative injury passes through unclamped');

  // No injury artifact at all → the defined no-data state.
  const noneInputs = buildMatchupModelInputs({
    homeTeam: 'Milwaukee Bucks', awayTeam: 'San Antonio Spurs',
    home: { aggregate: AGGREGATES.weighted_averages['Milwaukee Bucks'] },
    away: { aggregate: AGGREGATES.weighted_averages['San Antonio Spurs'] },
    summary: AGGREGATES.summary,
    modelInputs: { ratings: RATINGS },
  });
  assert.equal(noneInputs.team1.injury, 0);
  assert.equal(noneInputs.team1.injurySource, 'none');

  // Malformed priced input degrades visibly, never to a repaired number.
  const malformed = aggregateTeamToEngineInputs({
    name: 'Milwaukee Bucks',
    aggregate: AGGREGATES.weighted_averages['Milwaukee Bucks'],
    homeAway: 'home',
    injury: { pointsLost: 'lots', source: 'priced', players: [] },
  });
  assert.equal(malformed.injury, 0);
  assert.equal(malformed.injurySource, 'none');
});

test('T3b: coverage distinguishes a verified zero from unknown coverage (Safeguard A)', () => {
  const coveredZeroDoc = {
    ...INJURY,
    teams: [],
    coverage: {
      slate: [{ matchup: 'SAS@MIL', gameDate: '11/30/2026' }],
      teams: [
        { team: 'Milwaukee Bucks', covered: true, reportRecords: 3, pricedRecords: 0, unmatchedRecords: 0, pointsLost: 0 },
        { team: 'San Antonio Spurs', covered: false, reportRecords: 0, pricedRecords: 0, unmatchedRecords: 0, pointsLost: null },
      ],
    },
  };
  const mil = injuryForTeam(coveredZeroDoc, 'Milwaukee Bucks');
  assert.equal(mil.source, 'priced'); // the report was read; zero is computed
  assert.equal(mil.pointsLost, 0);
  const sas = injuryForTeam(coveredZeroDoc, 'San Antonio Spurs');
  assert.equal(sas.source, 'unverified'); // absent ≠ healthy
  assert.equal(sas.pointsLost, 0);
  // No coverage block at all → absent teams are unverified, never priced.
  const legacyDoc = { ...INJURY, teams: [] };
  assert.equal(injuryForTeam(legacyDoc, 'Milwaukee Bucks').source, 'unverified');
  // No artifact → null (the adapter renders that as injurySource 'none').
  assert.equal(injuryForTeam(null, 'Milwaukee Bucks'), null);
});

// --------------------------------------------------------------------- T4

test('T4: apply exactly once — margin, total, archive, and Monte Carlo agree', () => {
  const extras = { home: { restDays: 2 }, away: { restDays: 2 }, modelInputs: MODEL_INPUTS };
  const read = buildGameModel(GAME, AGGREGATES, extras);
  assert.ok(read);
  // Hand-computed μ from the read's own inputs, engine formula verbatim:
  // mu = ppgEdge + formEdge + restEdge + injEdge + homeEdge(2.8, NBA home).
  const { team1, team2 } = read.inputs;
  const muByHand =
    (team1.ppg - team1.oppPpg) - (team2.ppg - team2.oppPpg) +
    (team1.form - team2.form) * 0.12 +
    (team1.rest - team2.rest) * 0.4 +
    (team2.injury - team1.injury) +
    2.8;
  approx(read.projectedMargin, muByHand, EPS, 'projectedMargin = hand-computed mu');
  approx(read.preGame.mu, muByHand, EPS, 'preGame.mu');
  // The total is the ratings-expected scoring sum — injury NOT folded in:
  // identical to the no-injury read's total, while the margins differ.
  assert.equal(read.modelTotal, team1.ppg + team2.ppg);
  const noInjury = buildGameModel(GAME, AGGREGATES, { home: { restDays: 2 }, away: { restDays: 2 }, modelInputs: { ratings: RATINGS } });
  assert.equal(read.modelTotal, noInjury.modelTotal);
  assert.notEqual(read.projectedMargin, noInjury.projectedMargin);

  // The archive prices from the same inputs → identical probability.
  const feed = {
    generatedAt: '2026-12-01T12:00:00.000Z',
    source: 'test',
    board: [{
      id: 'g1', gameId: 'g1', sport: 'Basketball', league: 'NBA',
      home: 'Milwaukee Bucks', away: 'San Antonio Spurs',
      startAt: '2026-12-02T00:30:00.000Z', startTs: Date.parse('2026-12-02T00:30:00.000Z'),
      lineSets: [],
    }],
    aggregates: { Basketball: AGGREGATES },
    modelInputs: { Basketball: MODEL_INPUTS },
    picks: [],
  };
  const archive = extractPredictions(feed);
  assert.equal(archive.games[0].model.homeWinProb, read.homeWinProb);

  // The Monte Carlo entry consumes the same preGame state: with a
  // seeded PRNG, running it on the read and on a hand-carried copy of
  // the same preGame/total gives identical panels.
  let state = 42;
  const originalRandom = Math.random;
  Math.random = () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
  try {
    const panelA = runGameMonteCarlo(GAME, read, null);
    state = 42;
    const panelB = runGameMonteCarlo(GAME, { preGame: read.preGame, modelTotal: read.modelTotal }, null);
    assert.deepEqual(panelA, panelB);
    approx(panelA.meanMargin, read.preGame.mu, 1.5, 'MC mean margin tracks preGame.mu');
  } finally {
    Math.random = originalRandom;
  }
});

// --------------------------------------------------------------------- T5

test('T5: provenance — sources named, raw pair preserved, archive names the players', () => {
  const ratingsRead = buildGameModel(GAME, AGGREGATES, { modelInputs: MODEL_INPUTS });
  const rawRead = buildGameModel(GAME, AGGREGATES, {});
  assert.equal(ratingsRead.inputs.team1.inputSource, 'ratings');
  assert.equal(rawRead.inputs.team1.inputSource, 'aggregates');
  // The raw recency-weighted averages are the same numbers under both.
  assert.equal(ratingsRead.inputs.team1.rawPpg, rawRead.inputs.team1.rawPpg);
  assert.equal(ratingsRead.inputs.team1.rawOppPpg, rawRead.inputs.team1.rawOppPpg);
  assert.equal(ratingsRead.inputs.team2.rawPpg, rawRead.inputs.team2.rawPpg);
  assert.notEqual(ratingsRead.inputs.team1.ppg, rawRead.inputs.team1.ppg); // definitions differ, honestly

  const feed = {
    generatedAt: '2026-12-01T12:00:00.000Z',
    source: 'test',
    board: [{
      id: 'g1', gameId: 'g1', sport: 'Basketball', league: 'NBA',
      home: 'Milwaukee Bucks', away: 'San Antonio Spurs',
      startAt: '2026-12-02T00:30:00.000Z', startTs: Date.parse('2026-12-02T00:30:00.000Z'),
      lineSets: [],
    }],
    aggregates: { Basketball: AGGREGATES },
    modelInputs: { Basketball: MODEL_INPUTS },
    picks: [],
  };
  const archive = extractPredictions(feed);
  assert.equal(archive.v, 2);
  const model = archive.games[0].model;
  assert.equal(model.modelVersion, '2.0');
  assert.equal(model.inputSchemaVersion, '2');
  const away = model.inputs.away; // San Antonio
  assert.equal(away.inputSource, 'ratings');
  assert.equal(away.injurySource, 'priced');
  assert.equal(away.injuryPointsLost, 26.243);
  assert.deepEqual(away.injuryPlayers.map((p) => p.name), ['Victor Wembanyama', 'Dylan Harper']);
  assert.deepEqual(away.injuryPlayers.map((p) => p.appliedPoints), [21.0789, 5.1641]);
  assert.equal(away.injuryReportTs, '2026-12-01T02:00:00+00:00');
});

// --------------------------------------------------------------------- T7a

test('T7 (engine half): typed-card reads are bit-identical to the pre-upgrade model', () => {
  // The pre-upgrade engine took injury as a level 0–3 worth 3.5 points
  // per level. For every label, the card adapter's boundary conversion
  // must reproduce exactly that read through the new points engine.
  for (const label of ['None', 'Low', 'Med', 'High']) {
    const card1 = { name: 'H', points: 112, opp_ppg: 107, streak: ['W', 'W', 'L'], restDays: 3, injuryImpact: 'None' };
    const card2 = { name: 'A', points: 108, opp_ppg: 110, streak: ['L', 'W'], restDays: 1, injuryImpact: label };
    const t1 = teamCardToEngineInputs(card1, 'Basketball');
    const t2 = teamCardToEngineInputs(card2, 'Basketball');
    assert.equal(t2.injury, injuryToLevel(label) * 3.5, `${label} converts at the card boundary`);
    const viaCards = computePreGameModel(t1, t2, 'home', 'Basketball');
    const legacyDirect = computePreGameModel(
      { ...t1, injury: 0 },
      { ...t2, injury: injuryToLevel(label) * 3.5 },
      'home',
      'Basketball'
    );
    assert.deepEqual(viaCards, legacyDirect, `${label} read unchanged`);
  }
});

// ------------------------------------------------- F1 validation + Safeguard B

test('F1: artifact validation withholds malformed documents, never repairs them', () => {
  assert.equal(sanitizeRatingsDoc(RATINGS), RATINGS);
  assert.equal(sanitizeInjuryDoc(INJURY), INJURY);
  assert.equal(sanitizeRatingsDoc({ ...RATINGS, contract: 'something-else' }), null);
  assert.equal(sanitizeRatingsDoc({ ...RATINGS, teams: [...RATINGS.teams, RATINGS.teams[0]] }), null);
  assert.equal(sanitizeRatingsDoc({ ...RATINGS, teams: [{ ...RATINGS.teams[0], offRtg: NaN }] }), null);
  assert.equal(sanitizeInjuryDoc({ ...INJURY, teams: [{ team: 'X', pointsLost: -1, players: [] }] }), null);
  assert.equal(sanitizeInjuryDoc({ ...INJURY, teams: [{ team: 'X', pointsLost: 1, players: [{ name: 'P', appliedPoints: -0.5, valuePointsPerGame: 1 }] }] }), null);
  // A malformed coverage block withholds the document (Safeguard A).
  assert.equal(sanitizeInjuryDoc({ ...INJURY, coverage: { slate: [], teams: [{ team: 'X', covered: 'yes' }] } }), null);
  // No coverage block is fine — absence degrades to 'unverified' downstream.
  const { coverage, ...noCoverage } = { ...INJURY, coverage: undefined };
  assert.ok(sanitizeInjuryDoc(noCoverage));
});

test('F1/Safeguard B: edition compatibility is checked before publication', async () => {
  assert.equal(editionCompatibilityError(RATINGS, INJURY), null);
  const wrongSeason = { ...INJURY, sourcePlayerValues: { ...INJURY.sourcePlayerValues, season: '2025-2026' } };
  assert.match(editionCompatibilityError(RATINGS, wrongSeason), /season mismatch/);
  const staleRatings = { ...RATINGS, generatedAt: '2026-11-28T02:04:40.243Z' }; // 72h before the injury edition
  assert.match(editionCompatibilityError(staleRatings, INJURY), /generation skew/);
  const staleReport = { ...INJURY, sourceReportTimestamp: '2026-11-27T02:00:00+00:00' }; // 96h before generation
  assert.match(editionCompatibilityError(RATINGS, staleReport), /stale/);

  const serve = (docs) => async (url) => {
    const file = url.split('/').pop();
    const doc = docs[file];
    if (!doc) return { ok: false, status: 404, json: async () => null };
    return { ok: true, status: 200, json: async () => doc };
  };
  const good = await collectModelInputs({
    env: {},
    fetchFn: serve({ 'ratings_NBA.json': RATINGS, 'injury_impact_NBA.json': INJURY }),
  });
  assert.deepEqual(good.errors, {});
  assert.equal(good.modelInputs.Basketball.ratings, RATINGS);
  assert.equal(good.modelInputs.Basketball.injuryImpact, INJURY);

  const mismatched = await collectModelInputs({
    env: {},
    fetchFn: serve({ 'ratings_NBA.json': RATINGS, 'injury_impact_NBA.json': wrongSeason }),
  });
  assert.equal(mismatched.modelInputs.Basketball, undefined); // BOTH withheld
  assert.match(mismatched.errors.Basketball, /edition mismatch/);

  const injuryDown = await collectModelInputs({
    env: {},
    fetchFn: serve({ 'ratings_NBA.json': RATINGS }),
  });
  assert.equal(injuryDown.modelInputs.Basketball.ratings, RATINGS); // survivor publishes
  assert.equal(injuryDown.modelInputs.Basketball.injuryImpact, undefined);
  assert.match(injuryDown.errors.Basketball, /injury_impact_NBA\.json/);
});

// ------------------------------------------------------- Safeguard A generator

test('Safeguard A: the injury-impact generator emits a coverage block proving its zeros', () => {
  const root = mkdtempSync(join(tmpdir(), 'injury-coverage-'));
  const modelDir = join(root, 'data', 'intelligence', 'model');
  const collectedDir = join(root, 'data', 'intelligence', 'collected');
  const propsDir = join(root, 'data', 'intelligence', 'props');
  mkdirSync(modelDir, { recursive: true });
  mkdirSync(collectedDir, { recursive: true });
  mkdirSync(propsDir, { recursive: true });

  writeFileSync(join(modelDir, 'player_values_NBA.json'), JSON.stringify({
    contract: 'player-values', v: 1, generatedAt: '2026-12-01T02:05:12.164Z', league: 'NBA', season: '2026-2027',
    players: [
      { player_id: 'p1', name: 'Alpha One', team: 'Team A', valuePointsPerGame: 5, eligible: true },
      { player_id: 'p2', name: 'Beta Two', team: 'Team B', valuePointsPerGame: 3, eligible: true },
      { player_id: 'p3', name: 'Gamma Three', team: 'Team C', valuePointsPerGame: 4, eligible: true },
    ],
  }));
  writeFileSync(join(propsDir, 'player_registry.json'), JSON.stringify({
    registry_version: 1,
    players: [
      { player_id: 'p1', player_name: 'Alpha One', full_name: 'Alpha One', team: 'Team A' },
      { player_id: 'p2', player_name: 'Beta Two', full_name: 'Beta Two', team: 'Team B' },
      { player_id: 'p3', player_name: 'Gamma Three', full_name: 'Gamma Three', team: 'Team C' },
    ],
  }));
  writeFileSync(join(collectedDir, 'injuries_NBA.json'), JSON.stringify({
    generated_at: '2026-12-01T02:00:00+00:00',
    report: { report_timestamp: '2026-12-01T02:00:00+00:00' },
    records: [
      // Team A: a priced absence.
      { player_name: 'Alpha One', player_id: 'p1', team: 'Team A', registry_team: 'Team A', status: 'Out', matchup: 'B@A', game_date: '12/02/2026' },
      // Team B: report read, player Available → a computed zero.
      { player_name: 'Beta Two', player_id: 'p2', team: 'Team B', registry_team: 'Team B', status: 'Available', matchup: 'B@A', game_date: '12/02/2026' },
      // Team C: no records at all → not covered, never a zero.
    ],
  }));

  execFileSync(process.execPath, [join(HERE, '../model-inputs/injury-impact.mjs'), '--data-root', root], { stdio: 'pipe' });
  const artifact = JSON.parse(readFileSync(join(modelDir, 'injury_impact_NBA.json'), 'utf8'));
  assert.ok(artifact.coverage, 'coverage block present');
  assert.deepEqual(artifact.coverage.slate, [{ matchup: 'B@A', gameDate: '12/02/2026' }]);
  const byTeam = new Map(artifact.coverage.teams.map((t) => [t.team, t]));
  assert.equal(byTeam.get('Team A').covered, true);
  assert.equal(byTeam.get('Team A').pointsLost, 5);
  assert.equal(byTeam.get('Team B').covered, true);
  assert.equal(byTeam.get('Team B').pointsLost, 0); // verified zero: report read, nothing priced
  assert.equal(byTeam.get('Team B').reportRecords, 1);
  assert.equal(byTeam.get('Team C').covered, false);
  assert.equal(byTeam.get('Team C').pointsLost, null); // unknown — NOT a zero
  // And the published-layer validation accepts the generated artifact.
  assert.equal(sanitizeInjuryDoc(artifact), artifact);
});
