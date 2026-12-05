#!/usr/bin/env node
/**
 * ratings.mjs — Deterministic nightly team-ratings solver (NBA), Phase B of
 * the BetTracker "best-of-three" model integration.
 *
 * WHAT THIS IS
 *   A KenPom-style adjusted efficiency solver. It reconstructs team-games
 *   from player game logs, then fits, by iterative least squares, one
 *   offensive adjustment and one defensive adjustment per team:
 *
 *       expected points per 100 possessions, team i vs team j
 *           = leagueAvgPtsPer100 + offAdj_i + defAdj_j   [+ homeAdj if home]
 *
 *   offAdj_i > 0  = scores more than a league-average offense.
 *   defAdj_j > 0  = concedes more than a league-average defense (WORSE defense).
 *   defAdj_j < 0  = concedes less (better defense).
 *
 *   Published ratings are per 100 possessions against a league-average
 *   opponent:
 *       offRtg_i = leagueAvgPtsPer100 + offAdj_i
 *       defRtg_i = leagueAvgPtsPer100 + defAdj_i
 *       netRtg_i = offRtg_i - defRtg_i = offAdj_i - defAdj_i
 *
 * DETERMINISM (Isaac's rule: deterministic algorithmic logic only)
 *   No ML, no randomness, no sampling, no Date-dependent math except the
 *   `generatedAt` timestamp stamped into the artifact. Teams are processed
 *   in alphabetical order, games in (date, game_id) order, and the solver
 *   runs a fixed update rule to a fixed convergence tolerance, so the same
 *   input file always produces the same ratings (bit-for-bit apart from
 *   `generatedAt`).
 *
 * INPUT
 *   NBA player game logs:
 *     { players: { <player_id>: { games: [ { date, game_id, season, team,
 *         stats: { points, field_goal_attempts, free_throw_attempts,
 *                  turnovers, ... } } ] } } }
 *   Only rows whose `season` equals --season are used.
 *
 * TEAM-GAME RECONSTRUCTION
 *   Rows are grouped by game_id, then by team within the game:
 *     points_i            = sum of player `points`
 *     possession estimate = sum over players of
 *                             field_goal_attempts
 *                             + FTA_COEF * free_throw_attempts
 *                             + turnovers
 *   Game possessions = mean of the two teams' possession estimates, and that
 *   single number is used for BOTH teams in that game (a game has one pace).
 *
 *   POSSESSIONS NOTE (known, documented bias): the textbook possession
 *   formula subtracts offensive rebounds (FGA + 0.44*FTA - ORB + TOV). The
 *   game logs carry total rebounds only — there is NO offensive/defensive
 *   rebound split — so the -ORB term cannot be computed and is OMITTED.
 *   The estimator therefore OVERESTIMATES possessions by roughly a team's
 *   offensive rebounds per game (on the order of 10-12 per game, i.e.
 *   roughly 10% at NBA pace — measured on the 2026-2027 fit: mean estimated
 *   game possessions 112.8, versus roughly 100 true possessions). The bias
 *   is roughly symmetric across teams (every team's estimate omits its own
 *   ORB in the same way), so RATINGS ORDER and net ratings are barely
 *   affected, but the LEVELS are scaled: leagueAvgPtsPer100 reads ~100 on
 *   this estimator instead of the ~113 an ORB-corrected estimator would
 *   give, and tempos read ~113 instead of ~100. Read tempos as "estimated
 *   possessions on this estimator", never as official NBA pace, and do not
 *   compare these per-100 levels directly against published KenPom/ NBA
 *   per-100 numbers without rescaling.
 *
 * USABLE-GAME RULE
 *   A game is usable only when EXACTLY 2 distinct teams have rows for its
 *   game_id. Anything else (1 team, 3+ teams, or a non-positive possession
 *   estimate) is counted in gamesDropped (with a reason breakdown printed
 *   to stdout and stored in the artifact method block) and excluded.
 *   Nothing is dropped silently.
 *
 * HOME / AWAY — NOT RECOVERABLE FROM THE AVAILABLE DATA (limitation)
 *   The game logs do not mark home/away. Two candidate joins were checked
 *   in the data worktree on 2026-11-30 and NEITHER joins:
 *     1. Archive snapshots data/predictions/feed-*.json carry top-level
 *        games[] with home/away, but their gameId values are hex hashes
 *        (e.g. "e7343c795f16a5a2a6fd93dbc58499a6"), while log game_id values
 *        are ESPN numeric event ids (e.g. 401809935). Different id spaces.
 *     2. Harvested raw payloads data/intelligence/raw/basketball/games/**
 *        DO carry teams.home / teams.away, but they are API-Sports games
 *        (API-Sports numeric ids, seasons 2022-2023 .. 2024-2025 in the
 *        harvested files checked) — again a different id space from the
 *        ESPN ids in the logs, and not the target season.
 *   The aggregates document carries home/away SPLIT AVERAGES but no
 *   per-game ids, so it cannot assign a venue to an individual log game.
 *   CONCLUSION: no reliable home/away source joins. The model is therefore
 *   fit WITHOUT a home term (venue-neutral): each team's home and away
 *   games both inform its ratings symmetrically, so ratings are not
 *   biased by venue, they simply do not separate a venue effect.
 *   homeCourtPtsPer100 is NOT estimated from data; it is the prediction
 *   engine's existing constant converted to per-100 terms:
 *       ENGINE_HOME_EDGE_PTS (2.8 pts/game, SPORT_CLOCK.Basketball.homeEdge
 *       in model/utils/predictFlowEngine.js)
 *       / league-average possessions per game * 100.
 *   If a reliable ESPN-id -> home-team mapping is harvested later, the fit
 *   can add a home term (one extra scalar, same solver) — that is the
 *   intended upgrade path, and the artifact's method.homeCourt block says
 *   which mode produced it.
 *
 * SOLVER (iterative least squares, Gauss-Seidel style)
 *   leagueAvgPtsPer100 is fixed first, as total points / total possessions
 *   * 100 over all usable team-games (possessions = game possessions).
 *   Adjustments start at 0. Each sweep:
 *     1. For each team i (alphabetical), set offAdj_i to the exact
 *        least-squares value given the CURRENT defAdj of its opponents:
 *            offAdj_i = mean over i's games of
 *                         (observedPtsPer100 - leagueAvg - defAdj_opp)
 *     2. For each team i (alphabetical), set defAdj_i likewise given the
 *        CURRENT offAdj of its opponents:
 *            defAdj_i = mean over i's games of
 *                         (oppPtsPer100 - leagueAvg - offAdj_opp)
 *     3. Ridge shrinkage: after the full sweep, shrink every adjustment
 *        toward 0 by games_i / (games_i + RIDGE_K). RIDGE_K = 5 is a prior
 *        of 5 league-average games per team: a team with 20 games keeps
 *        20/25 = 80% of its fitted adjustment. This damps small-sample
 *        extremes early in a season; it does not change the ordering
 *        mechanism, only the magnitude. REVERSIBLE: set RIDGE_K = 0 for
 *        the unshrunk fit.
 *   Sweeps repeat until the max absolute adjustment change in a sweep is
 *   < CONVERGENCE_TOL (1e-7) or MAX_SWEEPS (10,000) is reached; the actual
 *   sweep count and final max change are recorded in the artifact.
 *   CENTERING: after convergence, offAdj and defAdj are each re-centred to
 *   mean exactly 0 and leagueAvgPtsPer100 absorbs the removed means
 *   (leagueAvg += meanOff + meanDef), which leaves every fitted matchup
 *   expectation unchanged while making "league average" literally the
 *   mean team.
 *
 * CONSTANTS (every one is a named, reversible judgment call)
 *   FTA_COEF            = 0.44   standard possession-formula FTA coefficient.
 *   RIDGE_K             = 5      shrinkage prior, in league-average games.
 *   CONVERGENCE_TOL     = 1e-7   max rating change per sweep to stop.
 *   MAX_SWEEPS          = 10000  hard cap; hitting it is reported, not hidden.
 *   ENGINE_HOME_EDGE_PTS= 2.8    copied from the engine; conversion only.
 *   ROUND               = 3      decimals in the emitted artifact.
 *
 * OUTPUT
 *   JSON artifact, contract "team-ratings" v1 (see the emit block below).
 *   classification "Estimated" (it is a fitted model output) with
 *   inputsClassification "Historical" (it is fitted on completed games).
 *
 * USAGE
 *   node model-inputs/ratings.mjs [--logs <path>] [--out <path>]
 *                                 [--season <YYYY-YYYY>]
 *   Defaults: logs = the data worktree props directory, out = data
 *   worktree data/intelligence/model/ratings_NBA.json, season =
 *   "2026-2027". --logs may name a single game-log file or the props
 *   directory; a directory resolves to that season's file of the
 *   split-by-season store (game_logs_NBA_<season>.json, Dec 5, 2026).
 *
 * This script writes ONLY the --out artifact. It does not modify the model
 * in model/ and is not wired into the board: see ratings-notes.md.
 */

import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// ---------------------------------------------------------------- constants
const FTA_COEF = 0.44;
const RIDGE_K = 5;
const CONVERGENCE_TOL = 1e-7;
const MAX_SWEEPS = 10000;
const ENGINE_HOME_EDGE_PTS = 2.8;
const ROUND = 3;

const DEFAULT_LOGS =
  '/home/hatch/workspace/sports-feed-data-wt/data/intelligence/props';
const DEFAULT_OUT =
  '/home/hatch/workspace/sports-feed-data-wt/data/intelligence/model/ratings_NBA.json';
const DEFAULT_SEASON = '2026-2027';

// --------------------------------------------------------------------- args
function parseArgs(argv) {
  const args = { logs: DEFAULT_LOGS, out: DEFAULT_OUT, season: DEFAULT_SEASON };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--logs') args.logs = argv[++i];
    else if (a === '--out') args.out = argv[++i];
    else if (a === '--season') args.season = argv[++i];
    else if (a === '--help' || a === '-h') {
      console.log('Usage: node ratings.mjs [--logs <path>] [--out <path>] [--season <YYYY-YYYY>]');
      process.exit(0);
    } else {
      console.error(`Unknown argument: ${a}`);
      process.exit(2);
    }
  }
  return args;
}

const round = (x) => Math.round(x * 10 ** ROUND) / 10 ** ROUND;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ------------------------------------------------------- reconstruct games
function reconstruct(logsDoc, season) {
  // game_id -> Map(team -> { points, possEst, date })
  const byGame = new Map();
  const players = logsDoc?.players ?? {};
  for (const player of Object.values(players)) {
    for (const g of player?.games ?? []) {
      if (g.season !== season) continue;
      const gid = String(g.game_id);
      if (!byGame.has(gid)) byGame.set(gid, new Map());
      const teams = byGame.get(gid);
      if (!teams.has(g.team)) teams.set(g.team, { points: 0, possEst: 0, date: g.date });
      const t = teams.get(g.team);
      const s = g.stats ?? {};
      t.points += num(s.points);
      t.possEst += num(s.field_goal_attempts) + FTA_COEF * num(s.free_throw_attempts) + num(s.turnovers);
      if (g.date > t.date) t.date = g.date;
    }
  }

  const games = []; // { gameId, date, a, b, ptsA, ptsB, poss }
  const dropped = { total: 0, notExactlyTwoTeams: 0, nonPositivePossessions: 0 };
  for (const [gid, teams] of byGame) {
    if (teams.size !== 2) {
      dropped.total += 1;
      dropped.notExactlyTwoTeams += 1;
      continue;
    }
    const [nameA, nameB] = [...teams.keys()].sort();
    const A = teams.get(nameA);
    const B = teams.get(nameB);
    const poss = (A.possEst + B.possEst) / 2;
    if (!(poss > 0)) {
      dropped.total += 1;
      dropped.nonPositivePossessions += 1;
      continue;
    }
    games.push({
      gameId: gid,
      date: A.date >= B.date ? A.date : B.date,
      a: nameA,
      b: nameB,
      ptsA: A.points,
      ptsB: B.points,
      poss,
    });
  }
  games.sort((x, y) => (x.date < y.date ? -1 : x.date > y.date ? 1 : x.gameId < y.gameId ? -1 : 1));
  return { games, dropped, distinctGameIds: byGame.size };
}

// -------------------------------------------------------------------- fit
function fit(games, teamNames) {
  const idx = new Map(teamNames.map((t, i) => [t, i]));
  const n = teamNames.length;
  const gamesOf = Array.from({ length: n }, () => []); // per team: {opp, ptsFor100, ptsAg100}
  let totalPts = 0;
  let totalPoss = 0;
  for (const g of games) {
    const ia = idx.get(g.a);
    const ib = idx.get(g.b);
    const forA = (g.ptsA / g.poss) * 100;
    const forB = (g.ptsB / g.poss) * 100;
    gamesOf[ia].push({ opp: ib, ptsFor100: forA, ptsAg100: forB });
    gamesOf[ib].push({ opp: ia, ptsFor100: forB, ptsAg100: forA });
    totalPts += g.ptsA + g.ptsB;
    totalPoss += 2 * g.poss;
  }
  let leagueAvg = (totalPts / totalPoss) * 100;
  // League-average possessions per game = mean of game possessions.
  const avgPossPerGame = games.reduce((s, g) => s + g.poss, 0) / games.length;

  const off = new Float64Array(n);
  const def = new Float64Array(n);
  const counts = gamesOf.map((l) => l.length);
  let sweeps = 0;
  let maxChange = Infinity;
  while (sweeps < MAX_SWEEPS) {
    const prevOff = Float64Array.from(off);
    const prevDef = Float64Array.from(def);
    // Offensive sweep (Gauss-Seidel: uses the latest def values).
    for (let i = 0; i < n; i += 1) {
      if (!counts[i]) continue;
      let s = 0;
      for (const gm of gamesOf[i]) s += gm.ptsFor100 - leagueAvg - def[gm.opp];
      off[i] = s / counts[i];
    }
    // Defensive sweep (uses the just-updated off values).
    for (let i = 0; i < n; i += 1) {
      if (!counts[i]) continue;
      let s = 0;
      for (const gm of gamesOf[i]) s += gm.ptsAg100 - leagueAvg - off[gm.opp];
      def[i] = s / counts[i];
    }
    // Ridge shrinkage toward 0, after the full sweep.
    for (let i = 0; i < n; i += 1) {
      const f = counts[i] / (counts[i] + RIDGE_K);
      off[i] *= f;
      def[i] *= f;
    }
    maxChange = 0;
    for (let i = 0; i < n; i += 1) {
      maxChange = Math.max(maxChange, Math.abs(off[i] - prevOff[i]), Math.abs(def[i] - prevDef[i]));
    }
    sweeps += 1;
    if (maxChange < CONVERGENCE_TOL) break;
  }

  // Centre: mean(offAdj) = mean(defAdj) = 0; leagueAvg absorbs the means so
  // fitted matchup expectations are unchanged.
  const meanOff = off.reduce((s, v) => s + v, 0) / n;
  const meanDef = def.reduce((s, v) => s + v, 0) / n;
  for (let i = 0; i < n; i += 1) {
    off[i] -= meanOff;
    def[i] -= meanDef;
  }
  leagueAvg += meanOff + meanDef;

  return { leagueAvg, avgPossPerGame, off, def, counts, sweeps, maxChange, gamesOf };
}

// -------------------------------------------------------------------- main
function main() {
  const args = parseArgs(process.argv.slice(2));
  const logsPath = statSync(args.logs).isDirectory()
    ? join(args.logs, `game_logs_NBA_${args.season}.json`)
    : args.logs;
  const logsDoc = JSON.parse(readFileSync(logsPath, 'utf8'));
  const { games, dropped, distinctGameIds } = reconstruct(logsDoc, args.season);

  if (!games.length) {
    console.error(`No usable games for season ${args.season} in ${args.logs} — refusing to emit an empty artifact.`);
    process.exit(1);
  }

  const teamNames = [...new Set(games.flatMap((g) => [g.a, g.b]))].sort();
  const { leagueAvg, avgPossPerGame, off, def, counts, sweeps, maxChange, gamesOf } =
    fit(games, teamNames);
  const idx = new Map(teamNames.map((t, i) => [t, i]));

  // Tempo: mean game possessions per team.
  const tempoSum = new Map(teamNames.map((t) => [t, 0]));
  for (const g of games) {
    tempoSum.set(g.a, tempoSum.get(g.a) + g.poss);
    tempoSum.set(g.b, tempoSum.get(g.b) + g.poss);
  }

  const homeCourtPtsPer100 = (ENGINE_HOME_EDGE_PTS / avgPossPerGame) * 100;
  const asOf = games.reduce((m, g) => (g.date > m ? g.date : m), games[0].date);

  const teams = teamNames
    .map((team) => {
      const i = idx.get(team);
      const offRtg = leagueAvg + off[i];
      const defRtg = leagueAvg + def[i];
      return {
        team,
        offRtg: round(offRtg),
        defRtg: round(defRtg),
        netRtg: round(offRtg - defRtg),
        tempoPossPerGame: round(tempoSum.get(team) / counts[i]),
        games: counts[i],
      };
    })
    .sort((x, y) => y.netRtg - x.netRtg || (x.team < y.team ? -1 : 1));

  const artifact = {
    contract: 'team-ratings',
    v: 1,
    generatedAt: new Date().toISOString(),
    league: 'NBA',
    season: args.season,
    asOf,
    classification: 'Estimated',
    inputsClassification: 'Historical',
    method: {
      estimator:
        'Iterative least squares (Gauss-Seidel sweeps, alphabetical team order) fitting ' +
        'expectedPtsPer100(i vs j) = leagueAvgPtsPer100 + offAdj_i + defAdj_j; adjustments ' +
        'centred to mean 0 after convergence, with the removed means absorbed into leagueAvg.',
      possessionsNote:
        'Team possessions estimated per team-game as sum over players of (field_goal_attempts ' +
        '+ 0.44 * free_throw_attempts + turnovers). The logs carry no offensive/defensive ' +
        'rebound split, so the textbook -offensiveRebounds term is omitted: the estimator ' +
        'overestimates possessions by roughly a team\'s offensive rebounds per game ' +
        '(~10% at NBA pace; mean estimated game possessions on this fit are printed in ' +
        'leagueAvgPossessionsPerGame, ~113 vs ~100 true). The bias is roughly symmetric ' +
        'across teams, so ordering and net ratings are barely affected, but per-100 LEVELS ' +
        'are scaled down by the same factor and must not be compared directly with ' +
        'ORB-corrected published per-100 figures. Game possessions = mean of the two ' +
        'team estimates, used for both teams.',
      homeCourt: {
        mode: 'venue-neutral',
        estimatedFromData: false,
        note:
          'Home/away was not recoverable from the logs: archive snapshots use hex-hash ' +
          'gameIds and harvested raw payloads use API-Sports ids/seasons, neither of which ' +
          'joins the ESPN numeric game_ids in the logs. No home term was fitted; ratings ' +
          'are venue-neutral. homeCourtPtsPer100 is the engine constant converted, not an estimate.',
        engineHomeEdgePtsPerGame: ENGINE_HOME_EDGE_PTS,
        conversion: 'engineHomeEdgePtsPerGame / leagueAvgPossessionsPerGame * 100',
      },
      ridgeK: RIDGE_K,
      ftaCoefficient: FTA_COEF,
      convergenceTolerance: CONVERGENCE_TOL,
      iterations: sweeps,
      finalMaxRatingChange: maxChange,
      converged: maxChange < CONVERGENCE_TOL,
      droppedBreakdown: dropped,
    },
    leagueAvgPtsPer100: round(leagueAvg),
    leagueAvgPossessionsPerGame: round(avgPossPerGame),
    homeCourtPtsPer100: round(homeCourtPtsPer100),
    gamesUsed: games.length,
    gamesDropped: dropped.total,
    teams,
  };

  mkdirSync(dirname(args.out), { recursive: true });
  writeFileSync(args.out, `${JSON.stringify(artifact, null, 2)}\n`, 'utf8');

  // ------------------------------------------------------------ verification
  // (a) W-L records reconstructed from the same team-game scores.
  const wl = new Map(teamNames.map((t) => [t, { w: 0, l: 0, pf: 0, pa: 0 }]));
  for (const g of games) {
    const A = wl.get(g.a);
    const B = wl.get(g.b);
    A.pf += g.ptsA; A.pa += g.ptsB;
    B.pf += g.ptsB; B.pa += g.ptsA;
    if (g.ptsA > g.ptsB) { A.w += 1; B.l += 1; }
    else if (g.ptsB > g.ptsA) { B.w += 1; A.l += 1; }
    // NBA games cannot tie; a reconstructed tie would mean missing player
    // rows and is surfaced by the pf/pa printout rather than hidden.
  }
  const standings = [...wl.entries()]
    .map(([team, r]) => ({ team, ...r }))
    .sort((x, y) => y.w - x.w || x.l - y.l || (x.team < y.team ? -1 : 1));

  console.log(`Season ${args.season}: distinct game_ids=${distinctGameIds} used=${games.length} dropped=${dropped.total} ${JSON.stringify(dropped)}`);
  console.log(`leagueAvgPtsPer100=${artifact.leagueAvgPtsPer100} avgPoss/game=${artifact.leagueAvgPossessionsPerGame} homeCourtPtsPer100=${artifact.homeCourtPtsPer100} sweeps=${sweeps} finalMaxChange=${maxChange}`);
  console.log('\nW-L standings (reconstructed):');
  for (const s of standings) console.log(`  ${s.team.padEnd(26)} ${String(s.w).padStart(2)}-${String(s.l).padEnd(3)} PF ${s.pf} PA ${s.pa}`);
  console.log('\nTop 8 by netRtg:');
  for (const t of teams.slice(0, 8)) console.log(`  ${t.team.padEnd(26)} off ${t.offRtg} def ${t.defRtg} net ${t.netRtg} tempo ${t.tempoPossPerGame} (${t.games} g)`);
  console.log('\nBottom 5 by netRtg:');
  for (const t of teams.slice(-5)) console.log(`  ${t.team.padEnd(26)} off ${t.offRtg} def ${t.defRtg} net ${t.netRtg} tempo ${t.tempoPossPerGame} (${t.games} g)`);

  // (c) Hand-check: raw (unadjusted) per-100 scored/allowed vs adjusted,
  // for every team; the full table is printed so any team can be checked.
  console.log('\nRaw vs adjusted per-100 (raw = own scores only, no opponent adjustment):');
  for (const t of teams) {
    const i = idx.get(t.team);
    let rawFor = 0;
    let rawAg = 0;
    for (const gm of gamesOf[i]) { rawFor += gm.ptsFor100; rawAg += gm.ptsAg100; }
    rawFor /= counts[i];
    rawAg /= counts[i];
    console.log(
      `  ${t.team.padEnd(26)} rawFor ${round(rawFor)} rawAg ${round(rawAg)} rawNet ${round(rawFor - rawAg)}` +
      `  |  adjOff ${t.offRtg} adjDef ${t.defRtg} adjNet ${t.netRtg}`,
    );
  }
  console.log(`\nWrote ${args.out}`);
}

main();
