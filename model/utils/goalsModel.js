/**
 * goalsModel.js — the soccer goals model (League Expansion Wave 3,
 * BE-04). PURE functions only.
 *
 * THE MODEL (scope WS4): a Poisson-family goals model — the same
 * estimator the feed's soccerGoalsModel.mjs fits and backtests (the
 * validation gate the soccer leagues' predictions enable through).
 * Each team carries an attacking and a defensive strength
 * (multiplicative, league average = 1), derived from the published
 * aggregates document as goals for/against per game ÷ the league's
 * fitted average — the ratio estimator, identical on both sides of
 * the pipeline so the backtest validates the model the app runs:
 *
 *   lambda_home = avgGoals · homeAdv · attack_home · defense_away
 *   lambda_away = avgGoals · attack_away · defense_home
 *
 * (neutral-site matchups drop the homeAdv factor). Probabilities
 * come from the scoreline matrix under independent Poisson
 * marginals, with the Dixon–Coles low-score correction applied when
 * the league's fitted rho is non-zero. The matrix yields honest
 * THREE-WAY probabilities (home win / draw / away win) — the draw is
 * a modeled outcome — plus the margin and total distributions the
 * line-comparison layer consumes. A line (feed or user-entered) is
 * only ever COMPARED against this distribution; it never feeds it
 * (BE-03 independence, scope WS4's critical rule).
 *
 * xG: not available from the data sources (final scores only). The
 * model is built on goals; no expected-goals input is fabricated.
 *
 * GOALS_MODEL_PARAMS carries each soccer league's fitted constants
 * (the feed artifacts live on the data branch at
 * data/intelligence/model/calibration_<LEAGUE>.json). A league
 * appears here ONLY when its backtest validated against the
 * league-average baseline — the registry attaches these params and
 * enables predictions from them; a league with no entry stays
 * predictions-disabled, exactly like an uncalibrated Gaussian
 * league's null sigma.
 */

import { mulberry32 } from './monteCarloSim.js';

export const GOALS_MAX_GOALS = 10;

/**
 * Fitted goals-model constants per registry league id, from the
 * 2026-season ESPN game-log fits (feed soccerGoalsModel.mjs;
 * chronological backtest, 70/30 — see the calibration artifacts for
 * the full validation blocks). A league whose backtest did not
 * validate is ABSENT, on purpose:
 *   - mls (533 games): plain Poisson beat Dixon–Coles on held-out
 *     log loss (1.0389 vs 1.0400), so rho is 0 — the correction was
 *     tested and not shipped.
 *   - nwsl (247 games): Dixon–Coles validated (held-out log loss
 *     0.9242 vs plain 0.9438, baseline 1.0445); rho 0.2 sits at the
 *     fit grid's edge — recorded as fitted, not extended post-hoc.
 *   - ncaa-womens-soccer (3,205 games): Dixon–Coles validated
 *     (1.0046 vs baseline 1.0536).
 *   - ncaa-mens-soccer: ABSENT — its backtest FAILED (held-out log
 *     loss 1.0752 / Brier 0.6396 vs the league-average baseline's
 *     1.0476 / 0.6341). Ingestion is live; predictions stay disabled
 *     until a future fit validates. See calibration_NCAAMSOC.json.
 */
export const GOALS_MODEL_PARAMS = {
  mls: { avgGoalsPerTeamGame: 1.6173, homeAdvantage: 1.1305, rho: 0, variant: 'poisson' },
  nwsl: { avgGoalsPerTeamGame: 1.3988, homeAdvantage: 1.0841, rho: 0.2, variant: 'dixon-coles' },
  'ncaa-womens-soccer': { avgGoalsPerTeamGame: 1.4137, homeAdvantage: 1.1124, rho: 0.04, variant: 'dixon-coles' },
};

/** Poisson probability mass at k for mean lambda. */
export function poissonPmf(lambda, k) {
  if (!Number.isFinite(lambda) || lambda < 0 || !Number.isInteger(k) || k < 0) return 0;
  if (lambda === 0) return k === 0 ? 1 : 0;
  let logP = -lambda + k * Math.log(lambda);
  for (let i = 2; i <= k; i += 1) logP -= Math.log(i);
  return Math.exp(logP);
}

/** Dixon–Coles tau adjustment for the four low-score cells. */
export function dixonColesTau(x, y, lambdaHome, lambdaAway, rho) {
  if (!rho) return 1;
  if (x === 0 && y === 0) return 1 - lambdaHome * lambdaAway * rho;
  if (x === 0 && y === 1) return 1 + lambdaHome * rho;
  if (x === 1 && y === 0) return 1 + lambdaAway * rho;
  if (x === 1 && y === 1) return 1 - rho;
  return 1;
}

/**
 * The scoreline distribution for one match: three-way probabilities
 * plus the margin (home − away goals) and total-goals distributions
 * as plain { value: probability } maps. Identical construction to
 * the feed's scoreDistribution (truncated at maxGoals, Dixon–Coles
 * adjusted, renormalized).
 */
export function scoreDistribution(lambdaHome, lambdaAway, { maxGoals = GOALS_MAX_GOALS, rho = 0 } = {}) {
  const matrix = [];
  let sum = 0;
  for (let x = 0; x <= maxGoals; x += 1) {
    matrix.push([]);
    for (let y = 0; y <= maxGoals; y += 1) {
      const p = poissonPmf(lambdaHome, x) * poissonPmf(lambdaAway, y)
        * dixonColesTau(x, y, lambdaHome, lambdaAway, rho);
      matrix[x].push(p);
      sum += p;
    }
  }
  let homeWin = 0;
  let draw = 0;
  let awayWin = 0;
  const marginProbs = {};
  const totalProbs = {};
  for (let x = 0; x <= maxGoals; x += 1) {
    for (let y = 0; y <= maxGoals; y += 1) {
      const p = matrix[x][y] / sum;
      matrix[x][y] = p;
      if (x > y) homeWin += p;
      else if (x === y) draw += p;
      else awayWin += p;
      marginProbs[x - y] = (marginProbs[x - y] ?? 0) + p;
      totalProbs[x + y] = (totalProbs[x + y] ?? 0) + p;
    }
  }
  return { matrix, homeWin, draw, awayWin, marginProbs, totalProbs };
}

function finitePositive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * One team's goals-model strengths from its aggregates record
 * (overall goals for/against per game — the feed estimator's inputs;
 * venue splits are NOT used: the fit's strengths are overall ratios,
 * and the app computes the same ones). Null when the record cannot
 * support a strength — the caller withholds the read (the no-stats
 * gate, same as every other league).
 */
export function strengthsFromAggregate(aggregate, avgGoals) {
  if (!aggregate || typeof aggregate !== 'object' || !(avgGoals > 0)) return null;
  const gf = finitePositive(aggregate.points_for_per_game);
  const ga = finitePositive(aggregate.points_against_per_game);
  if (gf == null || ga == null) return null;
  return { attack: gf / avgGoals, defense: ga / avgGoals, goalsForPerGame: gf, goalsAgainstPerGame: ga };
}

/** Expected goals for a matchup from both teams' strengths. */
export function expectedGoals({ homeStrength, awayStrength, params, neutralSite = false }) {
  if (!homeStrength || !awayStrength || !params) return null;
  const adv = neutralSite ? 1 : params.homeAdvantage;
  return {
    lambdaHome: params.avgGoalsPerTeamGame * adv * homeStrength.attack * awayStrength.defense,
    lambdaAway: params.avgGoalsPerTeamGame * awayStrength.attack * homeStrength.defense,
  };
}

/**
 * The model's probability for one market + selection against a
 * goals read's distributions — the comparison layer's one entry
 * point (boardModel cells, lineResolution, userLineCell all read
 * through here):
 *   ml     — the three-way probability of the picked side.
 *   spread — cover probability from the goal-margin distribution;
 *            the line is signed from the SELECTION's perspective
 *            (lineResolution's convention); a push counts half,
 *            matching the Monte Carlo's convention.
 *   total  — over/under probability from the total-goals
 *            distribution; a push on an integer line counts half.
 */
export function goalsMarketProb(goals, { marketType, selection, lineValue } = {}) {
  if (!goals) return null;
  if (marketType === 'ml') {
    if (selection === 'home') return goals.threeWay.homeWin;
    if (selection === 'away') return goals.threeWay.awayWin;
    return null;
  }
  if (marketType === 'spread') {
    const line = Number(lineValue);
    if (!Number.isFinite(line)) return null;
    let p = 0;
    for (const [marginStr, prob] of Object.entries(goals.marginProbs)) {
      const margin = selection === 'away' ? -Number(marginStr) : Number(marginStr);
      const cover = margin + line;
      if (cover > 0) p += prob;
      else if (cover === 0) p += prob / 2;
    }
    return p;
  }
  if (marketType === 'total') {
    const line = Number(lineValue);
    if (!Number.isFinite(line)) return null;
    let over = 0;
    for (const [totalStr, prob] of Object.entries(goals.totalProbs)) {
      const total = Number(totalStr);
      if (total > line) over += prob;
      else if (total === line) over += prob / 2;
    }
    return selection === 'under' ? 1 - over : over;
  }
  return null;
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(p * sorted.length)));
  return sorted[idx];
}

/**
 * Monte Carlo for a soccer match: scorelines sampled from the
 * model's own scoreline matrix (the goal distribution itself, not a
 * Gaussian margin) with the deterministic mulberry32 RNG, reported
 * in the same shape simulateGameMonteCarlo returns — plus drawPct,
 * the outcome a two-way sim cannot express. winPct is the HOME win
 * rate (the panel convention); coverPct is the home team's cover
 * rate against spreadLine (signed from home, the board convention);
 * overPct the rate over totalLine. Pushes count half everywhere.
 */
export function simulateSoccerMatch({
  lambdaHome,
  lambdaAway,
  rho = 0,
  maxGoals = GOALS_MAX_GOALS,
  spreadLine = null,
  totalLine = null,
  sims = 10000,
  seed = null,
}) {
  const n = Math.max(100, Math.min(50000, Math.floor(sims) || 10000));
  const dist = scoreDistribution(lambdaHome, lambdaAway, { maxGoals, rho });
  // Flatten the matrix into a cumulative table over scorelines.
  const cells = [];
  let cumulative = 0;
  for (let x = 0; x <= maxGoals; x += 1) {
    for (let y = 0; y <= maxGoals; y += 1) {
      cumulative += dist.matrix[x][y];
      cells.push({ x, y, upto: cumulative });
    }
  }
  const effectiveSeed = seed != null
    ? seed
    : Math.round(lambdaHome * 1000) * 31 + Math.round(lambdaAway * 1000) * 7 + n;
  const rng = mulberry32(effectiveSeed);
  const line = spreadLine != null && spreadLine !== '' ? parseFloat(spreadLine) : null;
  const oU = totalLine != null && totalLine !== '' ? parseFloat(totalLine) : null;

  const margins = new Array(n);
  const homeFinals = new Array(n);
  const awayFinals = new Array(n);
  let wins = 0;
  let draws = 0;
  let covers = 0;
  let overs = 0;
  for (let i = 0; i < n; i += 1) {
    const roll = rng();
    let cell = cells[cells.length - 1];
    for (const c of cells) {
      if (roll <= c.upto) { cell = c; break; }
    }
    const { x, y } = cell;
    homeFinals[i] = x;
    awayFinals[i] = y;
    margins[i] = x - y;
    if (x > y) wins += 1;
    else if (x === y) draws += 1;
    if (line != null && Number.isFinite(line)) {
      const cover = (x - y) + line;
      if (cover > 0) covers += 1;
      else if (cover === 0) covers += 0.5;
    }
    if (oU != null && Number.isFinite(oU)) {
      const tot = x + y;
      if (tot > oU) overs += 1;
      else if (tot === oU) overs += 0.5;
    }
  }
  const sortedMargins = [...margins].sort((a, b) => a - b);
  const sortedHome = [...homeFinals].sort((a, b) => a - b);
  const sortedAway = [...awayFinals].sort((a, b) => a - b);
  const sortedTotals = homeFinals.map((h, i) => h + awayFinals[i]).sort((a, b) => a - b);
  const lo = percentile(sortedMargins, 0.005);
  const hi = percentile(sortedMargins, 0.995);
  const span = Math.max(hi - lo, 1);
  const bucketCount = 13;
  const bucketWidth = span / bucketCount;
  const buckets = new Array(bucketCount).fill(0);
  for (const m of margins) {
    const idx = Math.min(bucketCount - 1, Math.max(0, Math.floor((m - lo) / bucketWidth)));
    buckets[idx] += 1;
  }
  const distribution = buckets.map((count, i) => ({
    center: Math.round(lo + bucketWidth * (i + 0.5)),
    pct: (count / n) * 100,
  }));
  const winPct = (wins / n) * 100;
  const drawPct = (draws / n) * 100;
  return {
    sims: n,
    winPct,
    drawPct,
    awayWinPct: 100 - winPct - drawPct,
    coverPct: line != null && Number.isFinite(line) ? (covers / n) * 100 : null,
    overPct: oU != null && Number.isFinite(oU) ? (overs / n) * 100 : null,
    medianMargin: percentile(sortedMargins, 0.5),
    medianHome: percentile(sortedHome, 0.5),
    medianAway: percentile(sortedAway, 0.5),
    medianTotal: percentile(sortedTotals, 0.5),
    marginP10: percentile(sortedMargins, 0.1),
    marginP90: percentile(sortedMargins, 0.9),
    homeRange: [percentile(sortedHome, 0.1), percentile(sortedHome, 0.9)],
    awayRange: [percentile(sortedAway, 0.1), percentile(sortedAway, 0.9)],
    distribution,
    meanMargin: lambdaHome - lambdaAway,
    sdMargin: Math.sqrt(lambdaHome + lambdaAway),
  };
}

export default {
  GOALS_MAX_GOALS,
  GOALS_MODEL_PARAMS,
  poissonPmf,
  dixonColesTau,
  scoreDistribution,
  strengthsFromAggregate,
  expectedGoals,
  goalsMarketProb,
  simulateSoccerMatch,
};
