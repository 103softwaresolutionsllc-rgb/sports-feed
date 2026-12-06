/**
 * Unit tests for League Expansion Wave 3 (2026-12-06):
 *   - espnScoreboard.mjs soccer leagues — MLS, NWSL, and NCAA
 *     Division I men's/women's soccer paths (verified live).
 *   - soccerGoalsModel.mjs — the Poisson goals model: scoreline
 *     distribution sanity, the ratio-strength estimator, and the
 *     backtest GATE (a synthetic league with real strength spread
 *     validates and beats the league-average baseline; a thin
 *     sample is refused with the reason — never enabled on hope).
 *   - aggregates.mjs — the soccer documents publish under the app's
 *     lookup keys (board code for MLS, registry ids for the
 *     bring-your-own-line leagues).
 *
 * All transport is injected or fixture-based: no live calls.
 * Run: node --test tests/wave3.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ESPN_GAME_LOG_LEAGUES, gamesFromScoreboard, scoreboardUrl } from '../espnScoreboard.mjs';
import {
  backtestGoalsModel,
  dixonColesTau,
  evaluateGames,
  fitGoalsModel,
  matchProbabilities,
  poissonPmf,
  scoreDistribution,
  strengthsFromGames,
} from '../soccerGoalsModel.mjs';
import { AGGREGATES_LEAGUE_MAP, collectAggregates } from '../aggregates.mjs';

// ---------------------------------------------------------------------
// espnScoreboard — soccer leagues
// ---------------------------------------------------------------------

test('scoreboardUrl: the four soccer leagues resolve to their verified ESPN paths', () => {
  assert.match(scoreboardUrl('MLS', '20261024'), /soccer\/usa\.1\/scoreboard\?dates=20261024/);
  assert.match(scoreboardUrl('NWSL', '20261107'), /soccer\/usa\.nwsl\/scoreboard\?dates=20261107/);
  assert.match(scoreboardUrl('NCAAMSOC', '20260912'), /soccer\/usa\.ncaa\.m\.1\/scoreboard\?dates=20260912/);
  assert.match(scoreboardUrl('NCAAWSOC', '20260913'), /soccer\/usa\.ncaa\.w\.1\/scoreboard\?dates=20260913/);
  assert.equal(ESPN_GAME_LOG_LEAGUES.MLS.model, 'goals');
  assert.equal(ESPN_GAME_LOG_LEAGUES.NCAAMSOC.fileSport, 'ncaa-mens-soccer');
  assert.throws(() => scoreboardUrl('EPL', '20261205'), /unknown ESPN game-log league/);
});

test('gamesFromScoreboard: a soccer payload yields draw-capable records (scores kept as played)', () => {
  const payload = {
    events: [
      {
        id: 's1', date: '2026-11-07T20:00Z',
        competitions: [{
          id: 's1', status: { type: { completed: true } },
          competitors: [
            { homeAway: 'home', score: '2', team: { displayName: 'Rhode Island' } },
            { homeAway: 'away', score: '2', team: { displayName: 'Davidson' } },
          ],
        }],
      },
      {
        id: 's2', date: '2026-11-07T22:00Z',
        competitions: [{
          id: 's2', status: { type: { completed: false } },
          competitors: [
            { homeAway: 'home', score: '1', team: { displayName: 'Kent State' } },
            { homeAway: 'away', score: '0', team: { displayName: 'Ball State' } },
          ],
        }],
      },
    ],
  };
  const games = gamesFromScoreboard(payload, 'NCAAMSOC');
  assert.equal(games.length, 1, 'only the completed game becomes a record');
  assert.equal(games[0].homeScore, 2);
  assert.equal(games[0].awayScore, 2, 'a draw is a real record, not a dropped game');
});

// ---------------------------------------------------------------------
// soccerGoalsModel — distribution math
// ---------------------------------------------------------------------

test('poissonPmf: a proper mass function', () => {
  let total = 0;
  for (let k = 0; k <= 30; k += 1) total += poissonPmf(2.7, k);
  assert.ok(Math.abs(total - 1) < 1e-9);
  assert.equal(poissonPmf(0, 0), 1);
  assert.equal(poissonPmf(0, 2), 0);
  assert.equal(poissonPmf(-1, 0), 0);
});

test('scoreDistribution: three-way probabilities sum to 1 and the draw is real', () => {
  const d = scoreDistribution(1.35, 1.1, {});
  assert.ok(Math.abs(d.homeWin + d.draw + d.awayWin - 1) < 1e-9);
  assert.ok(d.draw > 0.2 && d.draw < 0.35, `even-ish teams draw ~26% (got ${d.draw})`);
  assert.ok(d.homeWin > d.awayWin, 'the home side carries the edge at equal lambdas-plus');
  const symmetric = scoreDistribution(1.2, 1.2, {});
  assert.ok(Math.abs(symmetric.homeWin - symmetric.awayWin) < 1e-9, 'equal lambdas split the win mass');
});

test('dixonColesTau: only the four low cells move, and rho = 0 is plain Poisson', () => {
  assert.equal(dixonColesTau(2, 1, 1.4, 1.1, -0.1), 1);
  assert.equal(dixonColesTau(0, 0, 1.4, 1.1, 0), 1);
  assert.ok(Math.abs(dixonColesTau(0, 0, 1.4, 1.1, -0.1) - (1 - 1.4 * 1.1 * -0.1)) < 1e-12);
  assert.ok(Math.abs(dixonColesTau(1, 1, 1.4, 1.1, -0.1) - 1.1) < 1e-12);
  const plain = scoreDistribution(1.4, 1.1, { rho: 0 });
  const dc = scoreDistribution(1.4, 1.1, { rho: -0.1 });
  assert.ok(Math.abs(plain.homeWin + plain.draw + plain.awayWin - 1) < 1e-9);
  assert.ok(Math.abs(dc.homeWin + dc.draw + dc.awayWin - 1) < 1e-9);
  assert.ok(dc.draw > plain.draw, 'negative rho lifts the low-draw cells (0-0, 1-1)');
});

// ---------------------------------------------------------------------
// soccerGoalsModel — synthetic league with KNOWN strengths
// ---------------------------------------------------------------------

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function poissonSample(rand, lambda) {
  const L = Math.exp(-lambda);
  let k = 0;
  let p = 1;
  do { k += 1; p *= rand(); } while (p > L);
  return k - 1;
}

/**
 * A 16-team double round-robin (480 games) generated from KNOWN
 * multiplicative strengths: team i attacks at 0.75 + i·0.035 and
 * concedes at 1.25 − i·0.035, league average 1.35 goals, home
 * advantage 1.25. Dates run in round order so the chronological
 * backtest split is honest.
 */
function syntheticSoccerLeague({ seed = 7 } = {}) {
  const rand = prng(seed);
  const teams = Array.from({ length: 16 }, (_, i) => `Club ${i}`);
  const attack = teams.map((_, i) => 0.75 + i * 0.035);
  const defense = teams.map((_, i) => 1.25 - i * 0.035);
  const avg = 1.35;
  const adv = 1.25;
  const games = [];
  let day = 0;
  const fixture = (h, a) => {
    const lh = avg * adv * attack[h] * defense[a];
    const la = avg * attack[a] * defense[h];
    games.push({
      homeTeam: teams[h], awayTeam: teams[a],
      homeScore: poissonSample(rand, lh), awayScore: poissonSample(rand, la),
      date: new Date(Date.UTC(2026, 1, 21 + (day += 1))).toISOString(),
      neutralSite: false,
    });
  };
  for (let round = 0; round < 2; round += 1) {
    for (let h = 0; h < 16; h += 1) {
      for (let a = 0; a < 16; a += 1) {
        if (h !== a) fixture(h, a);
      }
    }
  }
  return { games, teams, attack, defense, avg, adv };
}

test('strengthsFromGames: recovers the known strength ordering', () => {
  const { games, teams, attack } = syntheticSoccerLeague({});
  const { avgGoals, strengths } = strengthsFromGames(games);
  // The generator's 1.35 is the per-team baseline BEFORE home
  // advantage; the realized league average folds the 1.25 home
  // factor in: 1.35 · (1 + 1.25) / 2 ≈ 1.52 goals per team-game.
  assert.ok(Math.abs(avgGoals - 1.52) < 0.12, `league average ${avgGoals}`);
  assert.ok(strengths[teams[15]].attack > strengths[teams[0]].attack, 'strongest attack outranks weakest');
  assert.ok(Math.abs(strengths[teams[15]].attack - attack[15]) < 0.25);
  assert.ok(strengths[teams[0]].defense > strengths[teams[15]].defense, 'weakest defense concedes most');
});

test('backtestGoalsModel: a league with real strength spread VALIDATES against the baseline', () => {
  const { games } = syntheticSoccerLeague({});
  const bt = backtestGoalsModel(games);
  assert.equal(bt.verdict, 'validated', bt.reason || 'expected validation');
  assert.ok(bt.params, 'production params are produced');
  assert.ok(Math.abs(bt.params.avgGoalsPerTeamGame - 1.52) < 0.12, `avgGoals ${bt.params.avgGoalsPerTeamGame} (realized average, home advantage folded in)`);
  assert.ok(Math.abs(bt.params.homeAdvantage - 1.25) < 0.15, `homeAdv ${bt.params.homeAdvantage}`);
  const winner = bt.validation.winner === 'dixon-coles' ? bt.validation.dixonColes : bt.validation.plain;
  assert.ok(winner.logLoss < bt.validation.baseline.logLoss, 'log loss beats baseline');
  assert.ok(winner.brier < bt.validation.baseline.brier, 'Brier beats baseline');
  assert.ok(winner.accuracy >= bt.validation.baseline.accuracy, 'accuracy at least baseline');
  assert.equal(bt.validation.trainGames + bt.validation.testGames, games.length);
});

test('backtestGoalsModel: a thin sample is refused, with the reason — never enabled on hope', () => {
  const { games } = syntheticSoccerLeague({});
  const bt = backtestGoalsModel(games.slice(0, 60));
  assert.equal(bt.verdict, 'failed');
  assert.equal(bt.params, null);
  assert.match(bt.reason, /training window cannot carry a fit|only \d+ held-out/);
});

test('fitGoalsModel: production fit carries the same honesty gate', () => {
  const { games } = syntheticSoccerLeague({});
  const fit = fitGoalsModel(games);
  assert.ok(fit.params);
  assert.equal(fit.teams, 16);
  const thin = fitGoalsModel(games.slice(0, 40));
  assert.equal(thin.params, null);
  assert.match(thin.reason, /only \d+ games between teams/);
});

test('evaluateGames + matchProbabilities: a perfect predictor scores perfectly', () => {
  const games = [{ homeTeam: 'A', awayTeam: 'B', homeScore: 3, awayScore: 0, date: '2026-03-01T00:00Z' }];
  const perfect = () => ({ homeWin: 1, draw: 0, awayWin: 0 });
  const m = evaluateGames(games, perfect);
  assert.equal(m.accuracy, 1);
  assert.equal(m.logLoss, 0);
  assert.equal(m.brier, 0);
  const probs = matchProbabilities({
    homeTeam: 'A', awayTeam: 'B',
    strengths: { A: { attack: 1.6, defense: 0.7 }, B: { attack: 0.8, defense: 1.3 } },
    avgGoals: 1.35, homeAdvantage: 1.25,
  });
  assert.ok(probs.homeWin > 0.55, `a strong home side is favored (got ${probs.homeWin})`);
  assert.ok(probs.lambdaHome > probs.lambdaAway);
});

// ---------------------------------------------------------------------
// aggregates — soccer documents publish under the app's lookup keys
// ---------------------------------------------------------------------

test('AGGREGATES_LEAGUE_MAP: Wave 2 four intact, soccer leagues added under app lookup keys', () => {
  assert.equal(AGGREGATES_LEAGUE_MAP.NCAAM, 'ncaam');
  assert.equal(AGGREGATES_LEAGUE_MAP.WNBA, 'wnba');
  assert.equal(AGGREGATES_LEAGUE_MAP.MLS, 'mls');
  assert.equal(AGGREGATES_LEAGUE_MAP.nwsl, 'nwsl');
  assert.equal(AGGREGATES_LEAGUE_MAP['ncaa-mens-soccer'], 'ncaa-mens-soccer');
  assert.equal(AGGREGATES_LEAGUE_MAP['ncaa-womens-soccer'], 'ncaa-womens-soccer');
});

test('collectAggregates: the MLS goals-input document publishes keyed MLS', async () => {
  const mlsDoc = {
    summary: {
      sport: 'mls', classification: 'Historical', seasons_held: ['2026'],
      season_count: 1, label: '1-season average', teams: 30,
    },
    weighted_averages: { 'Charlotte FC': { points_for_per_game: 1.62, points_against_per_game: 1.31 } },
  };
  const fetchFn = async (url) => ({
    ok: true, status: 200,
    headers: { get: () => null },
    json: async () => (url.endsWith('/mls.json') ? mlsDoc : { summary: { sport: 'x' }, weighted_averages: {} }),
  });
  const { aggregates, errors } = await collectAggregates({ env: {}, fetchFn });
  assert.ok(aggregates.MLS, 'MLS document published under its board code');
  assert.equal(aggregates.MLS.weighted_averages['Charlotte FC'].points_for_per_game, 1.62);
  assert.equal(errors.MLS, undefined);
});
