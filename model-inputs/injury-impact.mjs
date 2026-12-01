#!/usr/bin/env node
/**
 * injury-impact.mjs — Phase C2: per-team injury impact for tonight's NBA
 * injury report, priced in points from the player-values artifact.
 *
 * PURPOSE
 *   Reads data/intelligence/model/player_values_NBA.json (Phase C1) and the
 *   published injury report data/intelligence/collected/injuries_NBA.json,
 *   and emits a per-team points-lost artifact: how many points of player
 *   value each team is missing for tonight's game, player by player.
 *
 * INTEGRATION POINT (wired by the 1.2.14 coordinated model upgrade)
 *   This points-denominated artifact replaces the coarse 0-3 injury
 *   level at the model/services/board/boardEngineInputs.js seam: the
 *   collector republishes it in the feed's `modelInputs` section
 *   (modelInputs.mjs, after validation + edition-compatibility checks)
 *   and the adapter feeds `pointsLost` to the engine at full precision.
 *   This script itself imports or modifies nothing in the canonical
 *   model — it only writes the artifact.
 *
 * COVERAGE BLOCK (Safeguard A)
 *   The artifact carries a `coverage` block stating, for every
 *   canonical team, whether the source report was read for it in this
 *   edition (report record counts by status, priced/unmatched counts,
 *   the covered slate). A covered team's zero is thereby computed, not
 *   inferred; a team the edition does not cover is marked
 *   covered: false with pointsLost: null — never readable as healthy.
 *
 * METHOD — v1, DETERMINISTIC, REVERSIBLE
 *   Status weights (stated v1 constants, also in the artifact):
 *     Out          -> 1.0 x valuePointsPerGame
 *     Doubtful     -> 0.5 x valuePointsPerGame
 *     Questionable -> 0
 *     Probable     -> 0
 *     Available    -> 0
 *   v1 prices only near-certain absences: Questionable is genuinely
 *   uncertain (a Questionable player may play in full), so v1 applies 0
 *   rather than inventing a probability. This is a documented v1 choice,
 *   reversible by changing the weights and re-running.
 *   appliedPoints = statusWeight x valuePointsPerGame (the player's value
 *   as published in the player-values artifact). A team pointsLost is the
 *   sum of its players' appliedPoints. No market number is read or blended.
 *
 * JOIN RULES (no silent drops — Isaac's rule)
 *   1. Join on player_id against the player-values artifact.
 *   2. If a record has NO player_id, fall back to an exact full-name match
 *      against the NBA player registry; a successful fallback is flagged
 *      matchedBy: "name" in the output.
 *   3. A record whose player_id is present but absent from the
 *      player-values artifact is NOT name-matched (a bad id must stay
 *      visible, not be papered over) — it goes to `unmatched`.
 *   4. Records that match no valued player are listed in `unmatched` with
 *      a reason. Records with an unrecognised status are also listed in
 *      `unmatched` with reason "unknown_status:<status>".
 *   5. A matched player whose value is 0 (below replacement or
 *      insufficient sample) still appears in his team's player list with
 *      appliedPoints 0 — counted, never dropped.
 *
 * TEAM ATTRIBUTION (collector defect, observed 2026-12-01)
 *   The gap-filler collector's PDF parse sometimes writes a page header
 *   into the record's `team` field (e.g. team: "Page 3" for San Antonio
 *   Spurs records in the 2026-12-01T02:00:00Z report; 24 of 116 records),
 *   and sometimes uses a short name ("LA Clippers") where the registry
 *   name is "Los Angeles Clippers". Rule: if record.team is not one of
 *   the canonical team names in the player-values artifact, fall back to
 *   the record's OWN `registry_team` field (the collector's registry
 *   lookup, written into the same record) when that is a canonical name.
 *   Every such correction is flagged per player (teamCorrectedFrom) and
 *   counted in `counts.teamNamesCorrected` — sourced from the record
 *   itself, never invented, never silent. If neither field is a canonical
 *   team name, the record keeps its raw team string and is flagged
 *   teamUnverified: true.
 *
 * INPUTS (read-only)
 *   <data>/data/intelligence/model/player_values_NBA.json   (Phase C1 output)
 *   <data>/data/intelligence/collected/injuries_NBA.json    (published layer)
 *   <data>/data/intelligence/props/player_registry.json     (name fallback)
 * OUTPUT
 *   <data>/data/intelligence/model/injury_impact_NBA.json
 *   where <data> defaults to the sibling sports-feed-data-wt worktree and
 *   can be overridden with --data-root <path>.
 *
 * FAILURE BEHAVIOUR
 *   Missing input files throw with a named message. Every injury record is
 *   accounted for exactly once: matched (by id or by name) or listed in
 *   `unmatched` with a reason. The counts are printed and stored in the
 *   artifact's `counts` block.
 */

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------- constants
const LEAGUE = 'NBA';
const STATUS_WEIGHTS = {
  Out: 1.0,
  Doubtful: 0.5,
  Questionable: 0,
  Probable: 0,
  Available: 0,
};

// ------------------------------------------------------------------- paths
const scriptDir = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dataRootArg = args.indexOf('--data-root');
const dataRoot = dataRootArg >= 0
  ? resolve(args[dataRootArg + 1])
  : resolve(scriptDir, '..', '..', 'sports-feed-data-wt'); // ~/workspace/sports-feed-data-wt

const playerValuesPath = join(dataRoot, 'data/intelligence/model/player_values_NBA.json');
const injuriesPath = join(dataRoot, 'data/intelligence/collected/injuries_NBA.json');
const registryPath = join(dataRoot, 'data/intelligence/props/player_registry.json');
const outPath = join(dataRoot, 'data/intelligence/model/injury_impact_NBA.json');

// ----------------------------------------------------------------- helpers
const round = (x, dp) => {
  const f = 10 ** dp;
  return Math.round((x + Number.EPSILON) * f) / f;
};

// -------------------------------------------------------------------- main
const playerValues = JSON.parse(readFileSync(playerValuesPath, 'utf8'));
const injuries = JSON.parse(readFileSync(injuriesPath, 'utf8'));
const registry = JSON.parse(readFileSync(registryPath, 'utf8'));

if (playerValues.contract !== 'player-values') {
  throw new Error(`injury-impact: ${playerValuesPath} is not a player-values artifact`);
}

const valueById = new Map();
const canonicalTeams = new Set();
for (const p of playerValues.players ?? []) {
  valueById.set(p.player_id, p);
  if (p.team) canonicalTeams.add(p.team);
}

// Exact full-name fallback index over NBA registry entries. A name that maps
// to more than one NBA player_id is ambiguous and cannot be name-matched.
const idsByName = new Map();
for (const p of registry.players ?? []) {
  if (p.league !== LEAGUE) continue;
  if (!idsByName.has(p.full_name)) idsByName.set(p.full_name, []);
  idsByName.get(p.full_name).push(p.player_id);
}

const records = injuries.records ?? [];
const teamsByName = new Map(); // effective team -> { team, matchup, gameDate, players: [] }
const unmatched = [];
const reportByTeam = new Map(); // effective team -> { records, byStatus } (Safeguard A accounting)
let matchedById = 0;
let matchedByName = 0;
let teamNamesCorrected = 0;

for (const rec of records) {
  const name = rec.player_name;
  const status = rec.status;

  // Effective team: record.team when canonical, else the record's own
  // registry_team when canonical (collector page-header/short-name defect),
  // else the raw string, flagged unverified. See header: TEAM ATTRIBUTION.
  let team = rec.team;
  let teamCorrectedFrom = null;
  let teamUnverified = false;
  if (!canonicalTeams.has(team)) {
    if (rec.registry_team && canonicalTeams.has(rec.registry_team)) {
      teamCorrectedFrom = team;
      team = rec.registry_team;
      teamNamesCorrected += 1;
    } else {
      teamUnverified = true;
    }
  }

  // Safeguard A accounting: EVERY source-report record counts toward
  // its team's coverage, priced or not, matched or not — this is what
  // lets the coverage block below prove a team's zero instead of
  // letting a reader infer one from the team's absence.
  if (!reportByTeam.has(team)) reportByTeam.set(team, { records: 0, byStatus: {} });
  const reportEntry = reportByTeam.get(team);
  reportEntry.records += 1;
  reportEntry.byStatus[status] = (reportEntry.byStatus[status] ?? 0) + 1;

  if (!(status in STATUS_WEIGHTS)) {
    unmatched.push({ name, team, status, reason: `unknown_status:${status}` });
    continue;
  }

  let valued = null;
  let matchedBy = null;
  if (rec.player_id) {
    valued = valueById.get(rec.player_id) ?? null;
    if (!valued) {
      unmatched.push({
        name, team, status,
        reason: `player_id_not_in_player_values:${rec.player_id}`,
      });
      continue;
    }
    matchedBy = 'id';
    matchedById += 1;
  } else {
    const ids = idsByName.get(name) ?? [];
    if (ids.length === 0) {
      unmatched.push({ name, team, status, reason: 'no_player_id_and_no_exact_name_match_in_registry' });
      continue;
    }
    if (ids.length > 1) {
      unmatched.push({ name, team, status, reason: `no_player_id_and_ambiguous_name_match:${ids.join(',')}` });
      continue;
    }
    valued = valueById.get(ids[0]) ?? null;
    if (!valued) {
      unmatched.push({ name, team, status, reason: `name_matched_registry_but_not_in_player_values:${ids[0]}` });
      continue;
    }
    matchedBy = 'name';
    matchedByName += 1;
  }

  const appliedPoints = round(STATUS_WEIGHTS[status] * valued.valuePointsPerGame, 4);
  if (!teamsByName.has(team)) {
    teamsByName.set(team, { team, matchup: rec.matchup, gameDate: rec.game_date, players: [] });
  }
  const bucket = teamsByName.get(team);
  if (bucket.matchup !== rec.matchup || bucket.gameDate !== rec.game_date) {
    throw new Error(
      `injury-impact: team ${team} has inconsistent matchup/gameDate across records ` +
      `(${bucket.matchup} ${bucket.gameDate} vs ${rec.matchup} ${rec.game_date})`,
    );
  }
  bucket.players.push({
    name,
    player_id: valued.player_id,
    status,
    valuePointsPerGame: valued.valuePointsPerGame,
    appliedPoints,
    matchedBy,
    ...(teamCorrectedFrom ? { teamCorrectedFrom } : {}),
    ...(teamUnverified ? { teamUnverified: true } : {}),
    ...(valued.eligible === false ? { valueNote: valued.reason ?? 'ineligible_value_zero' } : {}),
  });
}

const teams = [...teamsByName.values()].map((t) => {
  const players = [...t.players].sort(
    (a, b) => b.appliedPoints - a.appliedPoints || a.name.localeCompare(b.name),
  );
  const pointsLost = round(players.reduce((s, p) => s + p.appliedPoints, 0), 4);
  return { team: t.team, matchup: t.matchup, gameDate: t.gameDate, pointsLost, players };
});
teams.sort((a, b) => b.pointsLost - a.pointsLost || a.team.localeCompare(b.team));
unmatched.sort((a, b) => a.name.localeCompare(b.name));

// ---------------------------------------------------------------- coverage
// Safeguard A (decision record, Nov 30 2026): a verified zero must be
// distinguishable from unknown coverage. This block states, for EVERY
// canonical team, whether the source report was read for it in this
// edition — so a team absent from `teams` is never readable as a
// healthy team, and a covered team's zero is computed (report records
// counted, priced records counted, unmatched records counted), not
// inferred. The published injury set is slate-scoped to upcoming
// games, so a team with no records was either not playing in the
// covered window or its game had already tipped when the report was
// pulled — the block says `covered: false` and claims nothing more.
const slateByKey = new Map();
for (const rec of records) {
  if (rec.matchup && rec.game_date) {
    slateByKey.set(`${rec.matchup}|${rec.game_date}`, { matchup: rec.matchup, gameDate: rec.game_date });
  }
}
const pricedByTeam = new Map(teams.map((t) => [t.team, t]));
const unmatchedByTeam = new Map();
for (const u of unmatched) unmatchedByTeam.set(u.team, (unmatchedByTeam.get(u.team) ?? 0) + 1);
const coverage = {
  slate: [...slateByKey.values()].sort(
    (a, b) => a.gameDate.localeCompare(b.gameDate) || a.matchup.localeCompare(b.matchup),
  ),
  teams: [...canonicalTeams].sort().map((team) => {
    const report = reportByTeam.get(team);
    const covered = Boolean(report && report.records > 0);
    return {
      team,
      covered,
      reportRecords: report?.records ?? 0,
      absencesByStatus: report?.byStatus ?? {},
      pricedRecords: pricedByTeam.get(team)?.players.length ?? 0,
      unmatchedRecords: unmatchedByTeam.get(team) ?? 0,
      pointsLost: covered ? (pricedByTeam.get(team)?.pointsLost ?? 0) : null,
      reason: covered
        ? null
        : 'not_in_published_report: no records for this team in the source report as published ' +
          '(the published set is slate-scoped to upcoming games — no covered game, or the game ' +
          'had already tipped). Coverage unknown; NOT a verified zero.',
    };
  }),
  note:
    'covered=true means the source report named this team in this edition and every record was ' +
    'accounted for (priced or listed unmatched), so its pointsLost — including 0 — is a computed ' +
    'statement. covered=false means the edition makes NO statement about the team; readers must ' +
    'treat its injury state as unknown, never as healthy.',
};

const artifact = {
  contract: 'injury-impact',
  v: 1,
  generatedAt: new Date().toISOString(),
  league: LEAGUE,
  classification: 'Estimated',
  sourceReportTimestamp: injuries.report?.report_timestamp ?? null,
  sourcePlayerValues: {
    contract: playerValues.contract,
    v: playerValues.v,
    generatedAt: playerValues.generatedAt,
    season: playerValues.season,
  },
  statusWeights: STATUS_WEIGHTS,
  method: {
    formula: 'appliedPoints = statusWeights[status] * valuePointsPerGame; team pointsLost = sum(appliedPoints)',
    statusWeightRationale:
      'v1 prices only near-certain absences: Out = full value, Doubtful = half value. ' +
      'Questionable is genuinely uncertain and v1 applies 0 (documented v1 choice), as for Probable and Available.',
    join:
      'Join on player_id; records without player_id fall back to an exact full-name match against the NBA ' +
      'registry and are flagged matchedBy "name". A present-but-unknown player_id is never name-matched. ' +
      'Records matching no valued player are listed in unmatched with a reason — never silently dropped.',
    teamAttribution:
      'Team = record.team when it is a canonical team name from the player-values artifact; otherwise the ' +
      'record\'s own registry_team when canonical (collector defect: page headers such as "Page 3" and short ' +
      'names such as "LA Clippers" appear in record.team). Corrections are flagged per player as ' +
      'teamCorrectedFrom and counted in counts.teamNamesCorrected.',
    reversible: true,
    integrationPoint:
      'Points-denominated replacement for the coarse 0-3 injury level at the ' +
      'model/services/board/boardEngineInputs.js seam, wired by the 1.2.14 coordinated ' +
      'model upgrade: republished in the feed modelInputs section by modelInputs.mjs ' +
      '(validated, edition-checked) and consumed as priced points-lost at full precision.',
  },
  counts: {
    recordsProcessed: records.length,
    matchedById,
    matchedByName,
    unmatched: unmatched.length,
    teamNamesCorrected,
  },
  coverage,
  teams,
  unmatched,
};

mkdirSync(dirname(outPath), { recursive: true });
writeFileSync(outPath, `${JSON.stringify(artifact, null, 2)}\n`);

console.log(`injury-impact: wrote ${outPath}`);
console.log(`  records=${records.length} matchedById=${matchedById} matchedByName=${matchedByName} unmatched=${unmatched.length} teamNamesCorrected=${teamNamesCorrected}`);
for (const u of unmatched) console.log(`    UNMATCHED: ${u.name} (${u.team}, ${u.status}) — ${u.reason}`);
console.log('  teams by pointsLost:');
for (const t of teams) console.log(`    ${t.team} — ${t.pointsLost} pts lost (${t.matchup}, ${t.gameDate})`);
