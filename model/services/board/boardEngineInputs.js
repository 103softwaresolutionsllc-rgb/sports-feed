/**
 * boardEngineInputs.js — Intelligence Engine aggregates → prediction-model
 * inputs (Sportsbook Predict remake, Phase 2). PURE functions only.
 *
 * The mapping is §2.1 of the sportsbook remake spec. The prediction model
 * itself (predictFlowEngine) does NOT change; what changes is where its
 * inputs come from. Today `teamCardToEngineInputs` reads a card the user
 * typed, and silently substitutes league averages (offense/defense `avg`)
 * for anything missing. This mapping NEVER does that:
 *
 *   THE NO-STATS GATE (binding): a team with no usable inputs gets NO
 *   model read. `aggregateTeamToEngineInputs` returns null and
 *   `buildMatchupModelInputs` returns null for the whole matchup — the
 *   board still shows the book's prices; the model line and edges simply
 *   don't render. League-average numbers are never dressed up as a
 *   team-specific read. Under input schema v2 (1.2.14) the gate reads:
 *   no aggregate record AND no ratings row ⇒ null. A ratings row can
 *   carry a matchup whose aggregates are missing, and says so
 *   (`inputSource: 'ratings'`, raw averages null) — it never invents the
 *   missing raw averages.
 *
 * Input provenance (§2.1 table, as amended by the 1.2.14 upgrade):
 *   - Scoring / opponent averages ← aggregates' recency-weighted averages
 *     (`weighted_averages` in the Engine's per-sport aggregates document):
 *     `points_for_per_game` / `points_against_per_game`, preferring the
 *     home/away split pair (`home_*` for the home team, `away_*` for the
 *     away team) when BOTH split values are held, else the overall pair.
 *     Classification: Historical, with the seasons held carried through
 *     from the aggregates summary so surfaces can state them. Under v2
 *     these raw averages are preserved VERBATIM as `rawPpg` / `rawOppPpg`
 *     on every read, whichever source produced the engine's numbers.
 *   - Ratings-expected points (v2, when the feed's modelInputs section
 *     carries a ratings artifact AND both teams have rows): `ppg` /
 *     `oppPpg` are the contract-preserving construction from the upgrade
 *     spec §4 — each team's pair expresses its schedule-adjusted strength
 *     versus the league average,
 *       ppg_i    = (leagueAvg + offAdj_i + homeAdj_i) × expectedPoss / 100
 *       oppPpg_i = (leagueAvg + defAdj_i + homeAdj_i) × expectedPoss / 100
 *     so (ppg − oppPpg) = netRtg × expectedPoss / 100 and the engine's
 *     differencing reconstructs the ratings margin EXACTLY ONCE. Home
 *     court is applied by the engine's homeEdge alone; the homeAdj term
 *     appears in both of a team's numbers and cancels in its
 *     differential. Both sides of a matchup use the same input
 *     definition — if either team's row is missing, BOTH fall back to
 *     the raw averages. The ratings fit is equal-weight over the season
 *     (NOT recency-weighted — the raw aggregates are the recency-weighted
 *     record, and the two are never blended or confused).
 *   - Form ← the team's recent-results record, mapped through the SAME
 *     `formFromStreak` the card adapter uses. SPEC GAP (named, not
 *     papered over): the Engine's aggregates document as published today
 *     carries no recent-results record, so until it does, callers pass
 *     none and form is `formFromStreak([])` — the engine's own neutral
 *     50 — never a record invented from a W-L string.
 *   - Rest days ← schedule-derived, supplied by the caller (days since
 *     the team's previous game, from feed/harvest schedule data); clamped
 *     exactly as `teamCardToEngineInputs` clamps (0–4, default 2).
 *   - Injury (v2) ← the priced injury-impact artifact in the feed's
 *     modelInputs section, resolved by `injuryForTeam` below into a
 *     structured input { pointsLost, players, source, detail }. The
 *     engine's `injury` field is points-lost at full precision — no
 *     rounding, no clamping, no level mapping anywhere in this module.
 *     `injurySource` names what the number is:
 *       'priced'     — from the artifact, INCLUDING a verified zero (the
 *                      artifact's coverage block shows the source report
 *                      was read for this team and priced nothing);
 *       'unverified' — an artifact exists but its coverage block does
 *                      NOT cover this team (its game is outside the
 *                      edition's slate, or coverage is unproven): the
 *                      number is 0 by definition, never readable as a
 *                      verified healthy team (Safeguard A);
 *       'none'       — no artifact at all (or a malformed priced input):
 *                      the defined no-priced-data state, which is also
 *                      how every league without a priced injury artifact
 *                      is marked as lacking priced injury coverage.
 *   - Home / away ← the slate itself: the board game knows its home team.
 *
 * The returned object is exactly the shape `computePreGameModel` consumes
 * ({ name, ppg, oppPpg, form, rest, injury }) plus provenance fields the
 * engine ignores.
 */

import { formFromStreak } from '../../utils/predictFlowEngine.js';

const PF = 'points_for_per_game';
const PA = 'points_against_per_game';
const HOME_PF = 'home_points_for_per_game';
const HOME_PA = 'home_points_against_per_game';
const AWAY_PF = 'away_points_for_per_game';
const AWAY_PA = 'away_points_against_per_game';

function finitePositive(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function seasonsHeldOf(summary) {
  if (!summary || typeof summary !== 'object') return [];
  return Array.isArray(summary.seasons_held) ? summary.seasons_held.filter((s) => typeof s === 'string') : [];
}

/**
 * Look up one team's weighted-average record in a per-sport aggregates
 * document ({ summary, weighted_averages: { <team>: { <metric>: value } } }).
 * Exact name match only — no fuzzy substitution (canon: a suggestion is
 * never silently used as the team). Returns the record or null.
 */
export function teamAggregateFromDoc(aggregatesDoc, teamName) {
  if (!aggregatesDoc || typeof aggregatesDoc !== 'object') return null;
  const weighted = aggregatesDoc.weighted_averages;
  if (!weighted || typeof weighted !== 'object') return null;
  const record = weighted[teamName];
  return record && typeof record === 'object' ? record : null;
}

/**
 * One team's ratings row from a ratings artifact ({ teams: [...] }),
 * exact canonical-name match only. Returns the row or null.
 */
export function ratingsRowFor(ratingsDoc, teamName) {
  if (!ratingsDoc || typeof ratingsDoc !== 'object') return null;
  if (!Array.isArray(ratingsDoc.teams)) return null;
  const row = ratingsDoc.teams.find((t) => t && t.team === teamName);
  return row && typeof row === 'object' ? row : null;
}

/**
 * The contract-preserving expected-points pair for BOTH teams of a
 * matchup (upgrade spec §4), or null when the artifact's constants or
 * either row cannot support it (non-finite ratings/tempo, non-positive
 * expected possessions). Computed only at the matchup level, the one
 * place both rows and the shared expected possessions are visible.
 * All constants are read from the artifact itself — none hard-coded.
 */
export function expectedPointsPair(ratingsDoc, homeRow, awayRow) {
  const leagueAvg = Number(ratingsDoc?.leagueAvgPtsPer100);
  const homeCourt = Number(ratingsDoc?.homeCourtPtsPer100);
  const homeTempo = Number(homeRow?.tempoPossPerGame);
  const awayTempo = Number(awayRow?.tempoPossPerGame);
  const homeOff = Number(homeRow?.offRtg);
  const homeDef = Number(homeRow?.defRtg);
  const awayOff = Number(awayRow?.offRtg);
  const awayDef = Number(awayRow?.defRtg);
  if (![leagueAvg, homeCourt, homeTempo, awayTempo, homeOff, homeDef, awayOff, awayDef].every(Number.isFinite)) {
    return null;
  }
  const expectedPoss = (homeTempo + awayTempo) / 2;
  if (!(expectedPoss > 0)) return null;
  const build = (offRtg, defRtg, homeAdj) => ({
    ppg: (leagueAvg + (offRtg - leagueAvg) + homeAdj) * expectedPoss / 100,
    oppPpg: (leagueAvg + (defRtg - leagueAvg) + homeAdj) * expectedPoss / 100,
  });
  return {
    home: build(homeOff, homeDef, homeCourt),
    away: build(awayOff, awayDef, -homeCourt),
    expectedPoss,
  };
}

/**
 * Resolve one team's structured priced-injury input from an
 * injury-impact artifact, or null when there is no artifact at all.
 * See the header for the 'priced' / 'unverified' distinction — the
 * coverage block is what lets a zero be a verified statement instead
 * of an inference (Safeguard A).
 */
export function injuryForTeam(injuryDoc, teamName) {
  if (!injuryDoc || typeof injuryDoc !== 'object') return null;
  const detail = {
    sourceReportTimestamp: injuryDoc.sourceReportTimestamp ?? null,
    sourcePlayerValues: injuryDoc.sourcePlayerValues ?? null,
    generatedAt: injuryDoc.generatedAt ?? null,
  };
  const teams = Array.isArray(injuryDoc.teams) ? injuryDoc.teams : [];
  const entry = teams.find((t) => t && t.team === teamName);
  if (entry) {
    return {
      pointsLost: entry.pointsLost,
      players: Array.isArray(entry.players) ? entry.players : [],
      source: 'priced',
      detail,
    };
  }
  const coverageTeams = Array.isArray(injuryDoc.coverage?.teams) ? injuryDoc.coverage.teams : [];
  const coverage = coverageTeams.find((t) => t && t.team === teamName) || null;
  if (coverage && coverage.covered) {
    // The source report was read for this team and priced nothing —
    // a verified zero, computed from the report, not inferred.
    return { pointsLost: 0, players: [], source: 'priced', detail: { ...detail, coverage } };
  }
  // The artifact does not cover this team: 0 by definition, flagged
  // unverified so no surface can present it as a healthy team.
  return { pointsLost: 0, players: [], source: 'unverified', detail: { ...detail, coverage } };
}

/**
 * Map ONE team's aggregates (+ optional v2 model inputs) to engine
 * inputs, or null when the gate withholds the model read for this team.
 *
 * @param {object} args
 * @param {string} args.name — team name (display + engine `name`).
 * @param {object|null} args.aggregate — the team's weighted-average
 *   record (see teamAggregateFromDoc), or null when the Engine holds none.
 * @param {'home'|'away'|null} [args.homeAway] — split preference.
 * @param {string[]} [args.recentResults] — recent-results record
 *   ('W'/'L' entries) when a source publishes one; see header spec gap.
 * @param {number} [args.restDays] — schedule-derived rest, caller-supplied.
 * @param {object|null} [args.injury] — structured priced injury input
 *   ({ pointsLost, players, source, detail }, see injuryForTeam), or
 *   null for the defined no-priced-data state.
 * @param {object|null} [args.expected] — precomputed ratings-expected
 *   { ppg, oppPpg } pair (matchup-level, see expectedPointsPair), or null.
 * @param {object} [args.summary] — the aggregates summary (seasons held).
 */
export function aggregateTeamToEngineInputs({
  name,
  aggregate,
  homeAway = null,
  recentResults = null,
  restDays = null,
  injury = null,
  expected = null,
  summary = null,
} = {}) {
  // Raw recency-weighted averages, exactly as the v1 path computed them
  // (splits preferred, overall fallback). Preserved verbatim as
  // rawPpg / rawOppPpg under either input source.
  let rawPpg = null;
  let rawOppPpg = null;
  let statsSource = null;
  if (aggregate && typeof aggregate === 'object') {
    statsSource = 'overall';
    if (homeAway === 'home') {
      rawPpg = finitePositive(aggregate[HOME_PF]);
      rawOppPpg = finitePositive(aggregate[HOME_PA]);
      if (rawPpg != null && rawOppPpg != null) statsSource = 'home_split';
      else { rawPpg = null; rawOppPpg = null; }
    } else if (homeAway === 'away') {
      rawPpg = finitePositive(aggregate[AWAY_PF]);
      rawOppPpg = finitePositive(aggregate[AWAY_PA]);
      if (rawPpg != null && rawOppPpg != null) statsSource = 'away_split';
      else { rawPpg = null; rawOppPpg = null; }
    }
    if (rawPpg == null || rawOppPpg == null) {
      rawPpg = finitePositive(aggregate[PF]);
      rawOppPpg = finitePositive(aggregate[PA]);
      statsSource = 'overall';
    }
    if (rawPpg == null || rawOppPpg == null) statsSource = null;
  }

  let ppg = null;
  let oppPpg = null;
  let inputSource = null;
  const expectedPpg = expected ? finitePositive(expected.ppg) : null;
  const expectedOppPpg = expected ? finitePositive(expected.oppPpg) : null;
  if (expectedPpg != null && expectedOppPpg != null) {
    ppg = expectedPpg;
    oppPpg = expectedOppPpg;
    inputSource = 'ratings';
  } else if (rawPpg != null && rawOppPpg != null) {
    ppg = rawPpg;
    oppPpg = rawOppPpg;
    inputSource = 'aggregates';
  }
  // THE GATE: no usable scoring inputs from either source ⇒ no model
  // inputs for this team. Never the league average, never a half-pair.
  if (ppg == null || oppPpg == null) return null;

  const restRaw = restDays != null ? Number(restDays) : 2;
  const rest = Number.isFinite(restRaw) ? Math.min(4, Math.max(0, restRaw)) : 2;

  // Priced injury transport: the number moves at full precision — no
  // rounding, no clamping, no level mapping. A malformed priced input
  // degrades to the defined no-data state, visibly (injurySource
  // 'none'), never to a repaired number.
  let injuryPts = 0;
  let injurySource = 'none';
  let injuryPlayers = [];
  let injuryDetail = null;
  if (injury && typeof injury === 'object') {
    const pts = Number(injury.pointsLost);
    if (Number.isFinite(pts)) {
      injuryPts = pts;
      injurySource = injury.source === 'priced' || injury.source === 'unverified'
        ? injury.source
        : 'none';
      injuryPlayers = Array.isArray(injury.players) ? injury.players : [];
      injuryDetail = injury.detail ?? null;
    } else {
      injuryDetail = injury.detail ?? null;
    }
  }

  return {
    name: typeof name === 'string' ? name : '',
    ppg,
    oppPpg,
    rawPpg,
    rawOppPpg,
    inputSource,
    form: formFromStreak(Array.isArray(recentResults) ? recentResults : []),
    rest,
    injury: injuryPts,
    injurySource,
    injuryPlayers,
    injuryDetail,
    classification: 'Historical',
    statsSource,
    seasonsHeld: seasonsHeldOf(summary),
  };
}

/**
 * Build the model inputs for one board matchup. Returns null when EITHER
 * team is gated out — a matchup model read needs both teams' inputs
 * (§2.1: "Where a team has NO aggregate stats, the model read for that
 * game is withheld"; under v2 a ratings pair can carry a team the
 * aggregates miss, but never one side of a matchup alone).
 *
 * On success returns { team1, team2, homeAway: 'home', classification }
 * shaped for the existing engine call:
 *   computePreGameModel(m.team1, m.team2, m.homeAway, sport)
 * with team1 = the home team (the slate knows its home team, §2.1).
 * Each side accepts the same per-team fields as
 * aggregateTeamToEngineInputs minus `name`/`homeAway`, which the matchup
 * supplies: { aggregate, recentResults, restDays }. The priced injury
 * and the ratings-expected pair are NOT caller extras — they are
 * resolved here from `modelInputs` (the sport's model-inputs doc from
 * the feed: { ratings, injuryImpact }), the one place both teams'
 * rows are visible, so the two sides always share one input definition.
 */
export function buildMatchupModelInputs({ homeTeam, awayTeam, home, away, summary = null, modelInputs = null } = {}) {
  const ratingsDoc = modelInputs?.ratings ?? null;
  const injuryDoc = modelInputs?.injuryImpact ?? null;

  const homeRow = ratingsRowFor(ratingsDoc, homeTeam);
  const awayRow = ratingsRowFor(ratingsDoc, awayTeam);
  let homeExpected = null;
  let awayExpected = null;
  if (homeRow && awayRow) {
    const pair = expectedPointsPair(ratingsDoc, homeRow, awayRow);
    if (pair) {
      homeExpected = pair.home;
      awayExpected = pair.away;
    }
  }

  const homeInputs = aggregateTeamToEngineInputs({
    ...(home || {}),
    name: homeTeam,
    homeAway: 'home',
    summary,
    expected: homeExpected,
    injury: injuryForTeam(injuryDoc, homeTeam),
  });
  if (!homeInputs) return null;
  const awayInputs = aggregateTeamToEngineInputs({
    ...(away || {}),
    name: awayTeam,
    homeAway: 'away',
    summary,
    expected: awayExpected,
    injury: injuryForTeam(injuryDoc, awayTeam),
  });
  if (!awayInputs) return null;
  return {
    team1: homeInputs,
    team2: awayInputs,
    homeAway: 'home',
    classification: 'Historical',
    seasonsHeld: homeInputs.seasonsHeld,
    modelInputsMeta: {
      ratings: ratingsDoc
        ? {
          contract: ratingsDoc.contract ?? null,
          v: ratingsDoc.v ?? null,
          generatedAt: ratingsDoc.generatedAt ?? null,
          season: ratingsDoc.season ?? null,
          // The ratings fit weights every game of the season equally;
          // the recency-weighted record is the raw aggregates pair.
          recencyWeighted: false,
        }
        : null,
      injuryImpact: injuryDoc
        ? {
          contract: injuryDoc.contract ?? null,
          v: injuryDoc.v ?? null,
          generatedAt: injuryDoc.generatedAt ?? null,
          sourceReportTimestamp: injuryDoc.sourceReportTimestamp ?? null,
        }
        : null,
    },
  };
}

export default { aggregateTeamToEngineInputs, buildMatchupModelInputs, teamAggregateFromDoc, ratingsRowFor, expectedPointsPair, injuryForTeam };
