/**
 * soccerGoalsModel.mjs — the soccer goals model: fit + historical
 * backtest (League Expansion Wave 3, BE-04). PURE functions only.
 *
 * THE MODEL (scope WS4): a Poisson-family goals model. Each team
 * carries an attacking strength and a defensive strength
 * (multiplicative, league average = 1). Expected goals:
 *
 *   lambda_home = avgGoals · homeAdv · attack_home · defense_away
 *   lambda_away = avgGoals · attack_away · defense_home
 *
 * (neutral-site games drop the homeAdv factor). Match probabilities
 * come from the scoreline matrix P(home goals = x, away goals = y)
 * under independent Poisson marginals, with an optional Dixon–Coles
 * low-score correction (rho) on the (0,0), (0,1), (1,0), (1,1) cells.
 * The matrix yields honest THREE-WAY probabilities (home win / draw /
 * away win) — the draw is a modeled outcome, never a leftover.
 *
 * xG: NOT AVAILABLE from the data sources (ESPN scoreboards carry
 * final scores only). The model is built on goals themselves; no
 * expected-goals figure is fabricated anywhere in this pipeline.
 *
 * THE ESTIMATOR (one definition, feed and app alike): strengths are
 * ratio estimators over a game set — attack_i = (goals for per game)
 * / leagueAvg, defense_i = (goals against per game) / leagueAvg,
 * leagueAvg = total goals / (2 · games). This is exactly the
 * estimator the app computes at runtime from the published
 * aggregates document (points_for/against per game ÷ the fitted
 * league average the registry carries), so the backtest below
 * validates the model the app actually runs — not a feed-only
 * variant of it. homeAdv is fit in one step on the same set: the
 * ratio of actual home goals to the goals the strengths predict
 * without it, over non-neutral games.
 *
 * VALIDATION GATE (a league's predictions enable only through here):
 * a chronological backtest — fit on the first TRAIN_FRACTION of the
 * season's games, predict the rest. The held-out metrics (three-way
 * accuracy, log loss, Brier) are compared against the stated
 * BASELINE: a league-average Poisson model (every team at strength
 * 1, same fitted league average and home advantage, no team
 * strengths, no correction). The model validates only when its
 * log loss AND its Brier score both beat the baseline's on held-out
 * games. The shipped variant (plain Poisson vs Dixon–Coles) is
 * whichever scores the better held-out log loss; both numbers are
 * reported either way. A league that fails — or whose data is too
 * thin to test honestly — gets NO parameters: the calibration
 * document records the verdict and the reason, and the league stays
 * predictions-disabled upstream. Nothing here enables on hope.
 *
 * DATA SUFFICIENCY: mirroring gameLogModel's honesty gates, a fit is
 * attempted only when the logs hold at least MIN_FIT_GAMES games
 * between teams with MIN_TEAM_GAMES+ appearances, and a backtest
 * verdict requires at least MIN_TEST_GAMES held-out games.
 */

export const MIN_FIT_GAMES = 100;
export const MIN_TEAM_GAMES = 5;
export const MIN_TEST_GAMES = 30;
export const TRAIN_FRACTION = 0.7;
export const DEFAULT_MAX_GOALS = 10;

const RHO_GRID = [];
for (let r = -20; r <= 20; r += 2) RHO_GRID.push(r / 100);

const round3 = (v) => Math.round(v * 1000) / 1000;
const round4 = (v) => Math.round(v * 10000) / 10000;

function completedGames(games) {
  return (Array.isArray(games) ? games : []).filter(
    (g) => g && Number.isFinite(g.homeScore) && Number.isFinite(g.awayScore) && g.homeTeam && g.awayTeam
  );
}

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
 * The scoreline distribution for one match: the (maxGoals+1)² matrix
 * (Dixon–Coles-adjusted when rho ≠ 0, renormalized after truncation)
 * and everything derived from it — three-way probabilities and the
 * margin / total distributions the line-comparison layer consumes.
 */
export function scoreDistribution(lambdaHome, lambdaAway, { maxGoals = DEFAULT_MAX_GOALS, rho = 0 } = {}) {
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

/**
 * Ratio strengths + league average over a game set (the shared
 * estimator; see the header). Returns { avgGoals, strengths } where
 * strengths maps team → { attack, defense, games }.
 */
export function strengthsFromGames(games) {
  const usable = completedGames(games);
  const byTeam = new Map();
  let totalGoals = 0;
  const push = (team, gf, ga) => {
    if (!byTeam.has(team)) byTeam.set(team, { gf: 0, ga: 0, games: 0 });
    const rec = byTeam.get(team);
    rec.gf += gf;
    rec.ga += ga;
    rec.games += 1;
  };
  for (const g of usable) {
    push(g.homeTeam, g.homeScore, g.awayScore);
    push(g.awayTeam, g.awayScore, g.homeScore);
    totalGoals += g.homeScore + g.awayScore;
  }
  const avgGoals = usable.length ? totalGoals / (2 * usable.length) : null;
  const strengths = {};
  if (avgGoals) {
    for (const [team, rec] of byTeam) {
      strengths[team] = {
        attack: round4(rec.gf / rec.games / avgGoals),
        defense: round4(rec.ga / rec.games / avgGoals),
        games: rec.games,
      };
    }
  }
  return { avgGoals: avgGoals ? round4(avgGoals) : null, strengths };
}

/** One-step home-advantage fit over a game set's non-neutral games. */
export function fitHomeAdvantage(games, strengths, avgGoals) {
  let actual = 0;
  let predicted = 0;
  for (const g of completedGames(games)) {
    if (g.neutralSite) continue;
    const h = strengths[g.homeTeam];
    const a = strengths[g.awayTeam];
    if (!h || !a || !avgGoals) continue;
    actual += g.homeScore;
    predicted += avgGoals * h.attack * a.defense;
  }
  return predicted > 0 ? round4(actual / predicted) : null;
}

/** Expected goals for one matchup under fitted parameters. */
export function expectedGoals({ homeTeam, awayTeam, strengths, avgGoals, homeAdvantage, neutralSite = false }) {
  const h = strengths[homeTeam] ?? { attack: 1, defense: 1 };
  const a = strengths[awayTeam] ?? { attack: 1, defense: 1 };
  const adv = neutralSite ? 1 : homeAdvantage;
  return {
    lambdaHome: avgGoals * adv * h.attack * a.defense,
    lambdaAway: avgGoals * a.attack * h.defense,
    homeKnown: Boolean(strengths[homeTeam]),
    awayKnown: Boolean(strengths[awayTeam]),
  };
}

/** Three-way probabilities for one matchup under fitted parameters. */
export function matchProbabilities({ homeTeam, awayTeam, strengths, avgGoals, homeAdvantage, rho = 0, maxGoals = DEFAULT_MAX_GOALS, neutralSite = false }) {
  const eg = expectedGoals({ homeTeam, awayTeam, strengths, avgGoals, homeAdvantage, neutralSite });
  const dist = scoreDistribution(eg.lambdaHome, eg.lambdaAway, { maxGoals, rho });
  return { ...dist, ...eg };
}

function outcomeIndex(g) {
  return g.homeScore > g.awayScore ? 0 : g.homeScore === g.awayScore ? 1 : 2;
}

/** Accuracy / log loss / Brier of a predictor over a game set. */
export function evaluateGames(games, predict) {
  const usable = completedGames(games);
  let correct = 0;
  let logLossSum = 0;
  let brierSum = 0;
  for (const g of usable) {
    const { homeWin, draw, awayWin } = predict(g);
    const probs = [homeWin, draw, awayWin];
    const actual = outcomeIndex(g);
    const predicted = probs.indexOf(Math.max(...probs));
    if (predicted === actual) correct += 1;
    logLossSum += -Math.log(Math.max(probs[actual], 1e-12));
    brierSum += probs.reduce((s, p, i) => s + (p - (i === actual ? 1 : 0)) ** 2, 0);
  }
  const n = usable.length;
  return {
    games: n,
    accuracy: n ? round4(correct / n) : null,
    logLoss: n ? round4(logLossSum / n) : null,
    brier: n ? round4(brierSum / n) : null,
  };
}

/** Best rho (train log loss) for the Dixon–Coles variant. */
function fitRho(games, base) {
  let best = { rho: 0, logLoss: Infinity };
  for (const rho of RHO_GRID) {
    const m = evaluateGames(games, (g) => matchProbabilities({ ...base, homeTeam: g.homeTeam, awayTeam: g.awayTeam, neutralSite: g.neutralSite === true, rho }));
    if (m.logLoss != null && m.logLoss < best.logLoss) best = { rho, logLoss: m.logLoss };
  }
  return best.rho;
}

/**
 * Fit the production parameters on a full game set: ratio strengths,
 * league average, home advantage, and rho under the given variant.
 * Returns null (with reason) when the set cannot carry a fit.
 */
export function fitGoalsModel(games, { variant = 'poisson' } = {}) {
  const usable = completedGames(games);
  const appearances = new Map();
  for (const g of usable) {
    appearances.set(g.homeTeam, (appearances.get(g.homeTeam) ?? 0) + 1);
    appearances.set(g.awayTeam, (appearances.get(g.awayTeam) ?? 0) + 1);
  }
  const eligible = new Set([...appearances.entries()].filter(([, n]) => n >= MIN_TEAM_GAMES).map(([t]) => t));
  const coreGames = usable.filter((g) => eligible.has(g.homeTeam) && eligible.has(g.awayTeam)).length;
  if (coreGames < MIN_FIT_GAMES) {
    return {
      params: null,
      reason: `only ${coreGames} games between teams with ${MIN_TEAM_GAMES}+ logged games (need ${MIN_FIT_GAMES})`,
      games: usable.length,
      coreGames,
    };
  }
  const { avgGoals, strengths } = strengthsFromGames(usable);
  const homeAdvantage = fitHomeAdvantage(usable, strengths, avgGoals);
  if (!avgGoals || !homeAdvantage) {
    return { params: null, reason: 'league average or home advantage could not be fit', games: usable.length, coreGames };
  }
  const rho = variant === 'dixon-coles'
    ? fitRho(usable, { strengths, avgGoals, homeAdvantage })
    : 0;
  return {
    params: { avgGoalsPerTeamGame: avgGoals, homeAdvantage, rho, variant, maxGoals: DEFAULT_MAX_GOALS },
    strengths,
    reason: null,
    games: usable.length,
    coreGames,
    teams: Object.keys(strengths).length,
  };
}

/**
 * The validation gate: a chronological backtest (see the header).
 * Returns { verdict, reason, params, validation } — params are the
 * PRODUCTION fit (all games) under the winning variant, present only
 * when the verdict is 'validated'.
 */
export function backtestGoalsModel(games) {
  const usable = completedGames(games)
    .slice()
    .sort((a, b) => String(a.date ?? '').localeCompare(String(b.date ?? '')));
  const splitAt = Math.floor(usable.length * TRAIN_FRACTION);
  const train = usable.slice(0, splitAt);
  const test = usable.slice(splitAt);

  const trainFit = fitGoalsModel(train, { variant: 'poisson' });
  if (!trainFit.params) {
    return {
      verdict: 'failed',
      reason: `training window cannot carry a fit: ${trainFit.reason}`,
      params: null,
      validation: { trainGames: train.length, testGames: test.length },
    };
  }
  if (test.length < MIN_TEST_GAMES) {
    return {
      verdict: 'failed',
      reason: `only ${test.length} held-out games (need ${MIN_TEST_GAMES})`,
      params: null,
      validation: { trainGames: train.length, testGames: test.length },
    };
  }

  const { strengths, avgGoals: trainAvg } = strengthsFromGames(train);
  const trainAdv = fitHomeAdvantage(train, strengths, trainAvg);
  const base = { strengths, avgGoals: trainAvg, homeAdvantage: trainAdv };
  const rho = fitRho(train, base);

  const predictWith = (params) => (g) => matchProbabilities({
    homeTeam: g.homeTeam, awayTeam: g.awayTeam, neutralSite: g.neutralSite === true, ...params,
  });
  const plain = evaluateGames(test, predictWith({ ...base, rho: 0 }));
  const dixonColes = evaluateGames(test, predictWith({ ...base, rho }));
  const baseline = evaluateGames(test, (g) => {
    const eg = {
      lambdaHome: trainAvg * (g.neutralSite ? 1 : trainAdv),
      lambdaAway: trainAvg,
    };
    const d = scoreDistribution(eg.lambdaHome, eg.lambdaAway, {});
    return d;
  });

  const winner = dixonColes.logLoss < plain.logLoss
    ? { variant: 'dixon-coles', metrics: dixonColes }
    : { variant: 'poisson', metrics: plain };
  const beats = winner.metrics.logLoss < baseline.logLoss && winner.metrics.brier < baseline.brier;

  let unknownTeamTestGames = 0;
  for (const g of test) {
    if (!strengths[g.homeTeam] || !strengths[g.awayTeam]) unknownTeamTestGames += 1;
  }

  const validation = {
    method:
      'Chronological backtest: ratio strengths + league average + home advantage fit on the first 70% of games by date; three-way metrics on the held-out 30%. Baseline: league-average Poisson (all strengths 1, same fitted average and home advantage). Gate: model log loss AND Brier both below baseline.',
    trainGames: train.length,
    testGames: test.length,
    teams: Object.keys(strengths).length,
    fittedRho: rho,
    unknownTeamTestGames,
    plain,
    dixonColes,
    baseline,
    winner: winner.variant,
  };

  if (!beats) {
    return {
      verdict: 'failed',
      reason: `held-out log loss ${winner.metrics.logLoss} / Brier ${winner.metrics.brier} did not both beat the league-average baseline (${baseline.logLoss} / ${baseline.brier})`,
      params: null,
      validation,
    };
  }
  const production = fitGoalsModel(usable, { variant: winner.variant });
  return {
    verdict: 'validated',
    reason: null,
    params: production.params,
    strengths: production.strengths,
    validation,
  };
}

export default {
  MIN_FIT_GAMES,
  MIN_TEAM_GAMES,
  MIN_TEST_GAMES,
  TRAIN_FRACTION,
  DEFAULT_MAX_GOALS,
  poissonPmf,
  dixonColesTau,
  scoreDistribution,
  strengthsFromGames,
  fitHomeAdvantage,
  expectedGoals,
  matchProbabilities,
  evaluateGames,
  fitGoalsModel,
  backtestGoalsModel,
};
