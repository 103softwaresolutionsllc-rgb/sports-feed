/**
 * fatigue.mjs — fatigue/rest inputs for the board model, from full
 * game-log history (Phase A of the BetTracker "best-of-three" model
 * integration).
 *
 *   node model-inputs/fatigue.mjs
 *        [--logs-dir <dir>] [--predictions-dir <dir>] [--out-dir <dir>]
 *
 * WHY THIS EXISTS
 *   The engine already prices rest: model/utils/predictFlowEngine.js
 *   computePreGameModel applies
 *       restEdge = (homeRest - awayRest) * 0.4 points
 *   with rest clamped to [0, 4] and defaulting to 2 when unknown
 *   (model/services/board/boardEngineInputs.js). But the collector's
 *   own rest source (predictions.mjs) derives rest days from the
 *   edition's slate only — a short look-back window, so a team's
 *   previous game often falls outside it and the default silently
 *   applies. This artifact extends coverage: it computes rest from
 *   the FULL harvested game-log history, one file per league, ready
 *   to be consumed as the rest input for upcoming games.
 *
 * INPUTS
 *   (a) Game logs: <logs-dir>/game_logs_<LEAGUE>_<season>.json —
 *       the split-by-season store (Dec 5, 2026): every season file
 *       for the league is read and merged. Player-level rows
 *       ({ players: { <id>: { games: [{ date, team, season,
 *       ... }] } } }). A team's played-game dates are the DISTINCT
 *       dates of its players' game rows. Only rows from the current
 *       season count — the season the latest season file's coverage
 *       block declares (coverage.season: "2026-2027" for the NBA
 *       logs, "20262027" for NHL, "2026" for NFL/MLB); prior-season
 *       rows are ignored so an off-season gap never masquerades as
 *       rest.
 *   (b) The upcoming slate: the NEWEST predictions archive in
 *       <predictions-dir> (feed-*.json, newest by filename — the
 *       filenames are ISO timestamps). Its games carry league,
 *       startAt, home, away, gameId.
 *
 * DEFINITIONS (deterministic; no invented data)
 *   - restDays for a team in a game = whole days between the team's
 *     most recent played game STRICTLY BEFORE this game's date and
 *     this game's date, comparing calendar dates in UTC. This is the
 *     boardModel.restDaysFromSchedule convention (floor of the
 *     start-difference in days) applied to date-granularity history:
 *     the logs carry dates, not tip times, so the previous game is
 *     taken at its UTC date and the floor of the difference is the
 *     calendar-date difference.
 *   - restDays is null when the logs hold NO earlier current-season
 *     game for the team. Null is honest: the engine's default (2)
 *     then applies downstream. A null is never filled in here.
 *   - backToBack = restDays !== null && restDays <= 1 (played the
 *     day before, or — at date granularity — the same rest bucket
 *     the engine treats as a back-to-back).
 *   - Team matching canonicalizes names with the grading ledger's
 *     normalizeTeamName (grading/results.mjs — case/punctuation
 *     folding plus its alias table, e.g. "LA Clippers" ≡ "Los
 *     Angeles Clippers"), so feed names and log names meet on the
 *     same footing the grader uses. The emitted `team` is the
 *     archive's own spelling.
 *
 * OUTPUT
 *   One file per league that has BOTH game logs and games in the
 *   slate: <out-dir>/fatigue_<LEAGUE>.json —
 *     { generatedAt, league, classification: "Estimated",
 *       sourceArchive, adjustment: { description,
 *       coefficientPointsPerRestDay: 0.4, clamp: [0, 4],
 *       defaultWhenUnknown: 2 },
 *       games: [{ gameId, startAt,
 *                 home: { team, restDays, backToBack },
 *                 away: { team, restDays, backToBack } }] }
 *   A league with a slate but no logs (or logs but no slate) is
 *   reported on stdout and skipped — no file, no fabricated rows.
 *   The `adjustment` block documents the EXISTING engine behavior
 *   this input feeds; this script applies no adjustment itself and
 *   computes no probabilities. Model numbers only — no market data
 *   is read or emitted here.
 *
 * DEFAULT PATHS are this workspace's Phase A layout (sibling data
 * worktree for logs and outputs; the grading staging tree for the
 * freshest predictions archives). Override with the flags.
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeTeamName } from '../grading/results.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const DATA_WT = join(HERE, '..', '..', 'sports-feed-data-wt');

export const ADJUSTMENT = {
  description:
    'Applied by the existing engine (computePreGameModel): restEdge = ' +
    '(homeRestDays \u2212 awayRestDays) \u00D7 0.4 points toward the ' +
    'better-rested team; rest clamped to [0,4]; unknown rest defaults ' +
    'to 2; maximum differential effect \u00B11.6 points',
  coefficientPointsPerRestDay: 0.4,
  clamp: [0, 4],
  defaultWhenUnknown: 2,
};

function parseArgs(argv) {
  const args = {
    logsDir: join(DATA_WT, 'data', 'intelligence', 'props'),
    predictionsDir: '/tmp/grading-stage/data/predictions',
    outDir: join(DATA_WT, 'data', 'intelligence', 'model'),
  };
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--logs-dir') args.logsDir = argv[++i];
    else if (arg === '--predictions-dir') args.predictionsDir = argv[++i];
    else if (arg === '--out-dir') args.outDir = argv[++i];
    else throw new Error(`unknown argument: ${arg}`);
  }
  return args;
}

/** Newest feed-*.json in the predictions dir, by filename. */
export function latestArchive(predictionsDir) {
  const files = readdirSync(predictionsDir)
    .filter((f) => /^feed-.*\.json$/.test(f))
    .sort();
  if (!files.length) throw new Error(`no feed-*.json archives in ${predictionsDir}`);
  const file = files[files.length - 1];
  const doc = JSON.parse(readFileSync(join(predictionsDir, file), 'utf8'));
  if (!doc || doc.contract !== 'prediction-archive') {
    throw new Error(`${file} is not a prediction-archive`);
  }
  return { file, doc };
}

/**
 * Team -> sorted array of distinct played-game dates (YYYY-MM-DD),
 * current season only, keyed by normalized team name.
 */
export function teamGameDates(logsDoc) {
  const season = logsDoc?.coverage?.season;
  if (season == null) {
    throw new Error('game logs carry no coverage.season — cannot select the current season');
  }
  const byTeam = new Map();
  const players = logsDoc.players || {};
  const rows = Array.isArray(players) ? players : Object.values(players);
  for (const player of rows) {
    for (const row of player?.games || []) {
      if (row.season !== season) continue;
      if (!row.team || !/^\d{4}-\d{2}-\d{2}$/.test(row.date || '')) continue;
      const key = normalizeTeamName(row.team);
      if (!byTeam.has(key)) byTeam.set(key, new Set());
      byTeam.get(key).add(row.date);
    }
  }
  const out = new Map();
  for (const [team, dates] of byTeam) out.set(team, [...dates].sort());
  return out;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Whole days from `dateStr` (YYYY-MM-DD) to the UTC date of `iso`. */
function daysBetween(dateStr, iso) {
  const from = Date.parse(`${dateStr}T00:00:00.000Z`);
  const toDate = new Date(iso).toISOString().slice(0, 10);
  const to = Date.parse(`${toDate}T00:00:00.000Z`);
  return Math.round((to - from) / DAY_MS);
}

/** Rest for one team: most recent played date strictly before the game's UTC date. */
export function restForTeam(sortedDates, gameStartIso) {
  if (!sortedDates || !sortedDates.length) return null;
  const gameDate = new Date(gameStartIso).toISOString().slice(0, 10);
  let prev = null;
  for (const date of sortedDates) {
    if (date < gameDate) prev = date;
    else break;
  }
  if (prev == null) return null;
  return daysBetween(prev, gameStartIso);
}

export function buildFatigue({ league, archiveFile, games, datesByTeam, generatedAt }) {
  const rows = [];
  for (const game of [...games].sort((a, b) => String(a.startAt).localeCompare(String(b.startAt)))) {
    const side = (team) => {
      const restDays = restForTeam(datesByTeam.get(normalizeTeamName(team)), game.startAt);
      return { team, restDays, backToBack: restDays !== null && restDays <= 1 };
    };
    rows.push({
      gameId: game.gameId ?? game.id ?? null,
      startAt: game.startAt,
      home: side(game.home),
      away: side(game.away),
    });
  }
  return {
    generatedAt,
    league,
    classification: 'Estimated',
    sourceArchive: archiveFile,
    adjustment: ADJUSTMENT,
    games: rows,
  };
}

function main() {
  const args = parseArgs(process.argv);
  const { file: archiveFile, doc } = latestArchive(args.predictionsDir);
  const generatedAt = new Date().toISOString();

  const byLeague = new Map();
  for (const game of doc.games || []) {
    if (!game.league) continue;
    if (!byLeague.has(game.league)) byLeague.set(game.league, []);
    byLeague.get(game.league).push(game);
  }

  mkdirSync(args.outDir, { recursive: true });
  const summary = [];
  for (const [league, games] of [...byLeague.entries()].sort()) {
    const seasonFiles = existsSync(args.logsDir)
      ? readdirSync(args.logsDir)
        .filter((f) => new RegExp(`^game_logs_${league}_.+\\.json$`).test(f)
          && !f.endsWith('_staging.json'))
        .sort()
      : [];
    if (seasonFiles.length === 0) {
      summary.push({ league, games: games.length, skipped: 'no game logs file' });
      continue;
    }
    // Merge the league's season files into one view; coverage comes
    // from the latest season's file so teamGameDates selects the
    // current season exactly as it did from the monolith.
    const logsDoc = { players: {}, coverage: null };
    for (const f of seasonFiles) {
      const doc = JSON.parse(readFileSync(join(args.logsDir, f), 'utf8'));
      for (const [pid, rec] of Object.entries(doc.players ?? {})) {
        const slot = (logsDoc.players[pid] ??= { games: [] });
        slot.games.push(...(rec.games ?? []));
      }
      logsDoc.coverage = doc.coverage ?? logsDoc.coverage;
    }
    const datesByTeam = teamGameDates(logsDoc);
    const artifact = buildFatigue({ league, archiveFile, games, datesByTeam, generatedAt });
    const out = join(args.outDir, `fatigue_${league}.json`);
    writeFileSync(out, JSON.stringify(artifact, null, 2) + '\n', 'utf8');
    let both = 0;
    let oneNull = 0;
    let bothNull = 0;
    for (const g of artifact.games) {
      const nulls = (g.home.restDays === null) + (g.away.restDays === null);
      if (nulls === 0) both += 1;
      else if (nulls === 1) oneNull += 1;
      else bothNull += 1;
    }
    summary.push({
      league,
      games: games.length,
      teamsInLogs: datesByTeam.size,
      bothTeamsRestKnown: both,
      oneTeamRestNull: oneNull,
      bothTeamsRestNull: bothNull,
      backToBacks: artifact.games.reduce(
        (n, g) => n + (g.home.backToBack ? 1 : 0) + (g.away.backToBack ? 1 : 0),
        0
      ),
      out,
    });
  }
  console.log(JSON.stringify({ sourceArchive: archiveFile, generatedAt, summary }, null, 2));
}

const isMain = import.meta.url === `file://${process.argv[1]}`;
if (isMain) {
  try {
    main();
  } catch (err) {
    console.error(`fatigue failed: ${String(err?.message || err)}`);
    process.exit(1);
  }
}
