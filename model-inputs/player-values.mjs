#!/usr/bin/env node
/**
 * player-values.mjs — Phase C1: NBA player values from box-score game logs.
 *
 * PURPOSE
 *   Prices each NBA player in POINTS PER GAME above a replacement-level
 *   player, using only the player's own 2026-2027 box-score game logs.
 *   The output feeds model-inputs/injury-impact.mjs, which turns tonight's
 *   injury report into a per-team points-lost artifact.
 *
 * INTEGRATION POINT (documented, NOT wired by this script)
 *   The existing engine takes injuries as a coarse level 0-3
 *   (`injuryToLevel` in model/utils/predictFlowEngine.js), worth 3.5 points
 *   per level in computePreGameModel, applied at the
 *   model/services/board/boardEngineInputs.js seam. This artifact (and the
 *   injury-impact artifact derived from it) is the finer, points-denominated
 *   instrument that would replace that 0-3 label at the boardEngineInputs
 *   seam. Nothing here imports or modifies the canonical model in
 *   sports-feed-git/model/ — that port is read-only for this phase.
 *
 * METHOD — v1, DETERMINISTIC, REVERSIBLE (Isaac's rules)
 *   Every constant is stated below and in the artifact's `method` block.
 *   The formula is a stated v1 choice, flagged `reversible: true` in the
 *   artifact: changing any constant and re-running regenerates the values;
 *   no model or market number is blended in anywhere. Market data is never
 *   read by this script.
 *
 *   Per player-game production (simplified Game Score):
 *     prod = points
 *          + 0.7 * rebounds
 *          + 0.7 * assists
 *          + 1.0 * steals
 *          + 1.0 * blocks
 *          - 1.0 * turnovers
 *          - 0.7 * (field_goal_attempts - field_goals_made)
 *          - 0.4 * (free_throw_attempts - free_throws_made)
 *
 *   Player rate          = sum(prod) / sum(minutes)   over 2026-2027 games
 *   minutesPerGame       = sum(minutes) / games
 *   productionPerGame    = sum(prod) / games
 *
 *   Replacement level:
 *     Per team, rank players by total minutes desc (tie-break: player_id
 *     asc, for determinism); the top 8 per team are "rotation". The
 *     replacement pool = every OTHER player league-wide with >= 50 total
 *     minutes. replacementRate = minutes-weighted mean rate of the pool
 *     = sum(prod) / sum(minutes) over the pool.
 *
 *   Eligibility:
 *     A player needs >= 5 games AND >= 50 total minutes in 2026-2027, else
 *     value = 0 with reason "insufficient_sample".
 *
 *   Value:
 *     valueProductionPerGame = max(0, rate - replacementRate) * minutesPerGame
 *     leaguePtsPerProductionUnit
 *       = (sum of all players' points) / (sum of all players' prod)
 *         over the same 2026-2027 game set (all players, eligible or not)
 *     valuePointsPerGame = valueProductionPerGame * leaguePtsPerProductionUnit
 *
 *   Team attribution:
 *     The player's team is the latest registry team_history entry with
 *     to == null (teamSource: "registry_team_history_current"). Only if no
 *     such entry exists (or the player is missing from the registry) is the
 *     modal team in the player's 2026-2027 game logs used instead
 *     (teamSource: "modal_team_in_game_logs"). Which source was used is
 *     recorded per player in the artifact.
 *
 * INPUTS (read-only)
 *   <data>/data/intelligence/props/game_logs_NBA_<season>.json
 *     (the split-by-season store, Dec 5, 2026: every season file is
 *     read and merged; the aggregates below filter to SEASON games)
 *   <data>/data/intelligence/props/player_registry.json
 * OUTPUT
 *   <data>/data/intelligence/model/player_values_NBA.json
 *   where <data> defaults to the sibling sports-feed-data-wt worktree and
 *   can be overridden with --data-root <path>.
 *
 * FAILURE BEHAVIOUR
 *   Missing files, missing stat fields, or a non-positive league production
 *   total throw with a named message. Nothing is silently dropped: every
 *   player in the game-log file appears in the artifact, ineligible players
 *   included, with value 0 and the reason recorded.
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- constants
const SEASON = '2026-2027';
const LEAGUE = 'NBA';
const ROTATION_SIZE_PER_TEAM = 8; // top-N per team by total minutes = rotation
const REPLACEMENT_POOL_MIN_MINUTES = 50; // pool membership floor (total minutes)
const ELIGIBILITY_MIN_GAMES = 5;
const ELIGIBILITY_MIN_MINUTES = 50;

// Simplified Game Score weights (stated v1 constants).
const W = {
  rebounds: 0.7,
  assists: 0.7,
  steals: 1.0,
  blocks: 1.0,
  turnovers: -1.0,
  missedFieldGoal: -0.7, // per (field_goal_attempts - field_goals_made)
  missedFreeThrow: -0.4, // per (free_throw_attempts - free_throws_made)
};

const FORMULA_STRING =
  'prod = points + 0.7*rebounds + 0.7*assists + 1.0*steals + 1.0*blocks ' +
  '- 1.0*turnovers - 0.7*(field_goal_attempts - field_goals_made) ' +
  '- 0.4*(free_throw_attempts - free_throws_made); ' +
  'rate = sum(prod)/sum(minutes) over 2026-2027 games; ' +
  'minutesPerGame = sum(minutes)/games; ' +
  'valueProductionPerGame = max(0, rate - replacementRate) * minutesPerGame; ' +
  'valuePointsPerGame = valueProductionPerGame * leaguePtsPerProductionUnit; ' +
  'leaguePtsPerProductionUnit = sum(all players points)/sum(all players prod) over the same 2026-2027 game set';

// ------------------------------------------------------------------- paths
const scriptDir = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dataRootArg = args.indexOf('--data-root');
const dataRoot = dataRootArg >= 0
  ? resolve(args[dataRootArg + 1])
  : resolve(scriptDir, '..', '..', 'sports-feed-data-wt'); // ~/workspace/sports-feed-data-wt

const propsDir = join(dataRoot, 'data/intelligence/props');
const registryPath = join(dataRoot, 'data/intelligence/props/player_registry.json');
const outPath = join(dataRoot, 'data/intelligence/model/player_values_NBA.json');

// ----------------------------------------------------------------- helpers
const round = (x, dp) => {
  const f = 10 ** dp;
  return Math.round((x + Number.EPSILON) * f) / f;
};

function productionForGame(stats, playerId, gameId) {
  const required = [
    'points', 'rebounds', 'assists', 'steals', 'blocks', 'turnovers',
    'field_goal_attempts', 'field_goals_made',
    'free_throw_attempts', 'free_throws_made', 'minutes',
  ];
  for (const field of required) {
    if (typeof stats?.[field] !== 'number' || Number.isNaN(stats[field])) {
      throw new Error(
        `player-values: missing/non-numeric stat "${field}" for player ${playerId} game ${gameId}`,
      );
    }
  }
  return (
    stats.points
    + W.rebounds * stats.rebounds
    + W.assists * stats.assists
    + W.steals * stats.steals
    + W.blocks * stats.blocks
    + W.turnovers * stats.turnovers
    + W.missedFieldGoal * (stats.field_goal_attempts - stats.field_goals_made)
    + W.missedFreeThrow * (stats.free_throw_attempts - stats.free_throws_made)
  );
}

function modalTeam(games) {
  // Most frequent team; tie-break: team of the most recent game among the
  // tied teams, then team name asc — fully deterministic.
  const counts = new Map();
  for (const g of games) counts.set(g.team, (counts.get(g.team) ?? 0) + 1);
  const max = Math.max(...counts.values());
  const tied = [...counts.entries()].filter(([, c]) => c === max).map(([t]) => t);
  if (tied.length === 1) return tied[0];
  const byRecency = [...games].reverse().find((g) => tied.includes(g.team));
  return byRecency ? byRecency.team : tied.sort()[0];
}

// -------------------------------------------------------------------- main
// The game-log store is split by season (game_logs_NBA_<season>.json);
// read every season file and merge the players' games into one view.
function readSplitGameLogs(dir, league) {
  const files = readdirSync(dir)
    .filter((f) => new RegExp(`^game_logs_${league}_.+\\.json$`).test(f)
      && !f.endsWith('_staging.json'))
    .sort();
  if (files.length === 0) {
    throw new Error(`player-values: no game_logs_${league}_<season>.json files in ${dir}`);
  }
  const merged = { players: {} };
  for (const f of files) {
    const doc = JSON.parse(readFileSync(join(dir, f), 'utf8'));
    for (const [pid, rec] of Object.entries(doc.players ?? {})) {
      const slot = (merged.players[pid] ??= { games: [] });
      slot.games.push(...(rec.games ?? []));
    }
  }
  return merged;
}

const gameLogs = readSplitGameLogs(propsDir, LEAGUE);
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));

const registryById = new Map();
for (const p of registry.players ?? []) {
  if (p.league === LEAGUE) registryById.set(p.player_id, p);
}

// Per-player season aggregates.
const aggregates = new Map(); // player_id -> agg
let gamesSampled = 0;
let leaguePoints = 0;
let leagueProd = 0;

for (const [playerId, entry] of Object.entries(gameLogs.players ?? {})) {
  const seasonGames = (entry.games ?? []).filter((g) => g.season === SEASON);
  let minutes = 0;
  let prod = 0;
  let points = 0;
  for (const g of seasonGames) {
    const p = productionForGame(g.stats, playerId, g.game_id);
    prod += p;
    minutes += g.stats.minutes;
    points += g.stats.points;
  }
  gamesSampled += seasonGames.length;
  leaguePoints += points;
  leagueProd += prod;
  aggregates.set(playerId, {
    player_id: playerId,
    games: seasonGames.length,
    totalMinutes: minutes,
    totalProd: prod,
    totalPoints: points,
    seasonGames,
  });
}

if (gamesSampled === 0) throw new Error(`player-values: no ${SEASON} games found in ${gameLogsPath}`);
if (leagueProd <= 0) throw new Error(`player-values: league production total is not positive (${leagueProd})`);

const leaguePtsPerProductionUnit = leaguePoints / leagueProd;

// Team attribution (registry current entry first, modal log team as fallback).
let teamSourceRegistry = 0;
let teamSourceModal = 0;
for (const agg of aggregates.values()) {
  const reg = registryById.get(agg.player_id);
  agg.name = reg?.full_name ?? null;
  const current = (reg?.team_history ?? []).filter((h) => h.to == null);
  if (current.length > 0) {
    agg.team = current[current.length - 1].team; // latest such entry
    agg.teamSource = 'registry_team_history_current';
    teamSourceRegistry += 1;
  } else if (agg.seasonGames.length > 0) {
    agg.team = modalTeam(agg.seasonGames);
    agg.teamSource = 'modal_team_in_game_logs';
    teamSourceModal += 1;
  } else {
    agg.team = null; // no registry current team and no season games to modal over
    agg.teamSource = 'none_no_current_registry_team_and_no_season_games';
    teamSourceModal += 1;
  }
  if (!agg.name) {
    throw new Error(`player-values: player ${agg.player_id} has game logs but no NBA registry entry/name`);
  }
}

// Replacement level: per-team top-8 by total minutes are rotation; the pool
// is everyone else league-wide with >= REPLACEMENT_POOL_MIN_MINUTES minutes.
const byTeam = new Map();
for (const agg of aggregates.values()) {
  if (!byTeam.has(agg.team)) byTeam.set(agg.team, []);
  byTeam.get(agg.team).push(agg);
}
const rotationIds = new Set();
for (const [, roster] of byTeam) {
  const ranked = [...roster].sort(
    (a, b) => b.totalMinutes - a.totalMinutes || a.player_id.localeCompare(b.player_id),
  );
  for (const agg of ranked.slice(0, ROTATION_SIZE_PER_TEAM)) rotationIds.add(agg.player_id);
}
let poolProd = 0;
let poolMinutes = 0;
let poolPlayers = 0;
for (const agg of aggregates.values()) {
  if (rotationIds.has(agg.player_id)) continue;
  if (agg.totalMinutes < REPLACEMENT_POOL_MIN_MINUTES) continue;
  poolProd += agg.totalProd;
  poolMinutes += agg.totalMinutes;
  poolPlayers += 1;
}
if (poolMinutes <= 0) throw new Error('player-values: replacement pool is empty');
const replacementRate = poolProd / poolMinutes;

// Values.
const players = [];
let eligibleCount = 0;
let insufficientCount = 0;
let belowReplacementCount = 0;
for (const agg of aggregates.values()) {
  const minutesPerGame = agg.games > 0 ? agg.totalMinutes / agg.games : 0;
  const productionPerGame = agg.games > 0 ? agg.totalProd / agg.games : 0;
  const rate = agg.totalMinutes > 0 ? agg.totalProd / agg.totalMinutes : 0;
  const eligible = agg.games >= ELIGIBILITY_MIN_GAMES && agg.totalMinutes >= ELIGIBILITY_MIN_MINUTES;

  let valuePointsPerGame = 0;
  let reason = null;
  if (!eligible) {
    reason = 'insufficient_sample';
    insufficientCount += 1;
  } else {
    eligibleCount += 1;
    const valueProductionPerGame = Math.max(0, rate - replacementRate) * minutesPerGame;
    valuePointsPerGame = valueProductionPerGame * leaguePtsPerProductionUnit;
    if (valueProductionPerGame === 0) {
      reason = 'below_replacement';
      belowReplacementCount += 1;
    }
  }

  players.push({
    player_id: agg.player_id,
    name: agg.name,
    team: agg.team,
    teamSource: agg.teamSource,
    games: agg.games,
    minutesPerGame: round(minutesPerGame, 4),
    productionPerGame: round(productionPerGame, 4),
    valuePointsPerGame: round(valuePointsPerGame, 4),
    eligible,
    ...(reason ? { reason } : {}),
  });
}
players.sort(
  (a, b) => b.valuePointsPerGame - a.valuePointsPerGame || a.player_id.localeCompare(b.player_id),
);

const artifact = {
  contract: 'player-values',
  v: 1,
  generatedAt: new Date().toISOString(),
  league: LEAGUE,
  season: SEASON,
  classification: 'Estimated',
  method: {
    formula: FORMULA_STRING,
    weights: { points: 1.0, ...W },
    replacementDefinition:
      `Per team, players ranked by total ${SEASON} minutes desc (tie-break player_id asc); ` +
      `top ${ROTATION_SIZE_PER_TEAM} per team are "rotation". Replacement pool = every other player ` +
      `league-wide with >= ${REPLACEMENT_POOL_MIN_MINUTES} total minutes. ` +
      'replacementRate = sum(prod)/sum(minutes) over that pool (minutes-weighted mean rate).',
    eligibility:
      `>= ${ELIGIBILITY_MIN_GAMES} games AND >= ${ELIGIBILITY_MIN_MINUTES} total minutes in ${SEASON}; ` +
      'otherwise valuePointsPerGame = 0 with reason "insufficient_sample". ' +
      'Eligible players at or below replacementRate get value 0 with reason "below_replacement".',
    teamAttribution:
      'team = latest registry team_history entry with to == null ' +
      '(teamSource "registry_team_history_current"); fallback, only when no such entry exists, ' +
      'is the modal team in the player\'s 2026-2027 game logs (teamSource "modal_team_in_game_logs"). ' +
      `In this run: ${teamSourceRegistry} players used the registry source, ${teamSourceModal} used the fallback/none source.`,
    replacementRate: round(replacementRate, 6),
    replacementPool: { players: poolPlayers, totalMinutes: round(poolMinutes, 2), totalProduction: round(poolProd, 4) },
    leaguePtsPerProductionUnit: round(leaguePtsPerProductionUnit, 6),
    leagueTotals: { points: round(leaguePoints, 2), production: round(leagueProd, 4) },
    gamesSampled,
    playersTotal: players.length,
    playersEligible: eligibleCount,
    playersInsufficientSample: insufficientCount,
    playersBelowReplacement: belowReplacementCount,
    rounding:
      'Rates/conversion rounded to 6 dp and per-game values to 4 dp in this artifact; ' +
      'all internal computation used full precision.',
    reversible: true,
    reversibilityNote:
      'v1 stated formula. Every constant is above; change a constant and re-run to regenerate. ' +
      'No market data is read or blended anywhere in this valuation.',
    integrationPoint:
      'Points-denominated replacement for the coarse 0-3 injury level (injuryToLevel in ' +
      'model/utils/predictFlowEngine.js, 3.5 pts/level) at the model/services/board/boardEngineInputs.js ' +
      'seam, via the injury-impact artifact derived from these values. Documented only — NOT wired.',
    inputs: {
      gameLogs: 'data/intelligence/props/game_logs_NBA_<season>.json (split store, all season files merged)',
      playerRegistry: 'data/intelligence/props/player_registry.json',
    },
  },
  players,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`);

console.log(`player-values: wrote ${outPath}`);
console.log(`  gamesSampled=${gamesSampled} players=${players.length} eligible=${eligibleCount} insufficient=${insufficientCount} belowReplacement=${belowReplacementCount}`);
console.log(`  replacementRate=${replacementRate.toFixed(6)} (pool: ${poolPlayers} players, ${poolMinutes.toFixed(1)} min)`);
console.log(`  leaguePtsPerProductionUnit=${leaguePtsPerProductionUnit.toFixed(6)} (points=${leaguePoints}, prod=${leagueProd.toFixed(2)})`);
console.log('  top 10:');
for (const p of players.slice(0, 10)) {
  console.log(`    ${p.name} (${p.team}) — ${p.valuePointsPerGame} pts/game, ${p.minutesPerGame} mpg, ${p.games} games`);
}
