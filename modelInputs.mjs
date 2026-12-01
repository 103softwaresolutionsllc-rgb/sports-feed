/**
 * Intelligence Engine model-inputs publishing for the 103 sports feed
 * (1.2.14 coordinated model upgrade, F1). The mirror of aggregates.mjs
 * for the PRICED model inputs: the team-ratings artifact and the
 * injury-impact artifact the board model consumes under input schema
 * v2 (see bettracker-app src/utils/modelVersion.js).
 *
 * Where the artifacts live: the model-input builders
 * (model-inputs/ratings.mjs, model-inputs/injury-impact.mjs) write them
 * to this repo's `data` branch at `data/intelligence/model/`:
 *   ratings_<LEAGUE>.json        (contract 'team-ratings', v 1)
 *   injury_impact_<LEAGUE>.json  (contract 'injury-impact', v 1)
 * This module republishes them WHOLE (validated, never repaired) as
 * the feed's top-level `modelInputs` section, keyed by display sport
 * name — { Basketball: { ratings, injuryImpact } } — the exact keying
 * the app's boardService.modelInputsOf passes through and
 * predictions.mjs looks up per board entry.
 *
 * Sources (the aggregates layer's two modes, same precedence — local
 * wins per document, remote fills the rest; either alone is sufficient
 * and the two are never blended into one document):
 *   1. INTELLIGENCE_DATA_DIR — a local directory laid out as the
 *      pipeline writes it: <dir>/model/<file>.json (a bare
 *      <dir>/<file>.json is also accepted, as in the router).
 *   2. INTELLIGENCE_MODEL_INPUTS_BASE_URL — base URL of the model
 *      directory over HTTPS; defaults to the data branch's published
 *      model directory (DEFAULT_MODEL_INPUTS_BASE_URL).
 *
 * Cost: ZERO provider requests — these are document reads from the
 * data branch (GitHub raw or a local checkout), like aggregates.
 *
 * Honesty rules:
 *   - A document that cannot be loaded or fails validation is WITHHELD
 *     (never partially published, never repaired) and named in the
 *     returned `errors` map, published as the feed's separate
 *     `modelInputsErrors` — never in the feed's `errors`. The model's
 *     defined state for a withheld document is visible in every
 *     downstream provenance field (inputSource / injurySource), never
 *     a silent fallback.
 *   - Safeguard B (edition compatibility): when BOTH artifacts are
 *     candidates for a sport, they must belong to the same edition —
 *     same season, generation timestamps within the edition window,
 *     and the injury artifact's embedded player-values reference from
 *     the same window. Irreconcilable editions withhold BOTH documents
 *     and expose the error: a stale ratings fit must never price
 *     against tonight's injuries.
 *   - Safeguard A (coverage): an injury artifact's coverage block,
 *     when present, is validated as part of the document — a malformed
 *     coverage block withholds the document, because a zero a reader
 *     cannot verify is worse than no number. (An artifact with NO
 *     coverage block still publishes; the adapter then treats every
 *     absent team as unverified, never as a verified zero.)
 *   - collectModelInputs never throws: a total model-inputs outage
 *     degrades to an empty section plus errors, never a failed feed.
 */

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** Display sport name (collector / feed keying) -> model-input league. */
export const MODEL_INPUTS_SPORT_MAP = {
  Basketball: 'NBA',
  // NFL / NHL model inputs do not exist yet (1.2.14 is NBA-first, per
  // the decision record). Those sports publish no modelInputs entry at
  // all, so every read for them carries the explicit lacking-coverage
  // state (injurySource 'none') rather than a fabricated adjustment.
};

export const MODEL_INPUTS_BASE_URL_ENV = 'INTELLIGENCE_MODEL_INPUTS_BASE_URL';
export const MODEL_INPUTS_DATA_DIR_ENV = 'INTELLIGENCE_DATA_DIR';

/** The data branch's published model-inputs directory. */
export const DEFAULT_MODEL_INPUTS_BASE_URL =
  'https://raw.githubusercontent.com/103softwaresolutionsllc-rgb/sports-feed/data/data/intelligence/model';

/**
 * Edition-compatibility windows (Safeguard B). The artifacts are
 * regenerated in one nightly pass, minutes apart; a gap beyond these
 * windows means the documents did not come from the same edition.
 */
export const EDITION_MAX_SKEW_MS = 48 * 60 * 60 * 1000;
export const REPORT_MAX_AGE_MS = 72 * 60 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 5 * 60 * 1000;

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function isIsoTime(v) {
  return typeof v === 'string' && v.length > 0 && Number.isFinite(Date.parse(v));
}

function finite(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validate one ratings artifact. Returns the document VERBATIM when it
 * is honestly readable (right contract + version, finite league
 * constants, canonical team rows with finite ratings), else null.
 * Nothing is repaired or defaulted.
 */
export function sanitizeRatingsDoc(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.contract !== 'team-ratings' || raw.v !== 1) return null;
  if (!finite(raw.leagueAvgPtsPer100) || !finite(raw.homeCourtPtsPer100)) return null;
  if (!Array.isArray(raw.teams) || raw.teams.length === 0) return null;
  const seen = new Set();
  for (const row of raw.teams) {
    if (!isPlainObject(row)) return null;
    if (typeof row.team !== 'string' || row.team.length === 0) return null;
    if (seen.has(row.team)) return null;
    seen.add(row.team);
    if (!finite(row.offRtg) || !finite(row.defRtg) || !finite(row.netRtg)) return null;
    if (!finite(row.tempoPossPerGame) || row.tempoPossPerGame <= 0) return null;
  }
  return raw;
}

/**
 * Validate one injury-impact artifact. Returns the document VERBATIM
 * when honestly readable, else null: right contract + version, a
 * parseable source-report timestamp, per-team pointsLost finite and
 * >= 0, per-player appliedPoints finite and >= 0, and — when a
 * coverage block is present (Safeguard A) — a well-formed one (a
 * malformed coverage block withholds the whole document).
 */
export function sanitizeInjuryDoc(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.contract !== 'injury-impact' || raw.v !== 1) return null;
  if (!isIsoTime(raw.sourceReportTimestamp)) return null;
  if (!Array.isArray(raw.teams)) return null;
  for (const row of raw.teams) {
    if (!isPlainObject(row)) return null;
    if (typeof row.team !== 'string' || row.team.length === 0) return null;
    if (!finite(row.pointsLost) || row.pointsLost < 0) return null;
    if (!Array.isArray(row.players)) return null;
    for (const player of row.players) {
      if (!isPlainObject(player)) return null;
      if (typeof player.name !== 'string' || player.name.length === 0) return null;
      if (!finite(player.appliedPoints) || player.appliedPoints < 0) return null;
      if (!finite(player.valuePointsPerGame)) return null;
    }
  }
  if (raw.coverage != null) {
    const cov = raw.coverage;
    if (!isPlainObject(cov)) return null;
    if (!Array.isArray(cov.slate) || !Array.isArray(cov.teams)) return null;
    for (const game of cov.slate) {
      if (!isPlainObject(game) || typeof game.matchup !== 'string' || typeof game.gameDate !== 'string') {
        return null;
      }
    }
    for (const entry of cov.teams) {
      if (!isPlainObject(entry)) return null;
      if (typeof entry.team !== 'string' || entry.team.length === 0) return null;
      if (typeof entry.covered !== 'boolean') return null;
    }
  }
  return raw;
}

/**
 * Safeguard B: do a ratings artifact and an injury artifact belong to
 * the same edition? Returns null when compatible, else a plain message
 * naming the mismatch. Both documents are assumed already sanitized.
 */
export function editionCompatibilityError(ratings, injury) {
  const ratingsSeason = typeof ratings.season === 'string' && ratings.season ? ratings.season : null;
  const valuesRef = isPlainObject(injury.sourcePlayerValues) ? injury.sourcePlayerValues : null;
  const injurySeason = valuesRef && typeof valuesRef.season === 'string' && valuesRef.season
    ? valuesRef.season
    : null;
  if (!ratingsSeason) return 'ratings artifact carries no season to validate its edition against';
  if (!injurySeason) return 'injury artifact carries no player-values season to validate its edition against';
  if (ratingsSeason !== injurySeason) {
    return `season mismatch: ratings ${ratingsSeason} vs injury player-values ${injurySeason}`;
  }
  const ratingsGen = Date.parse(ratings.generatedAt || '');
  const injuryGen = Date.parse(injury.generatedAt || '');
  if (!Number.isFinite(ratingsGen)) return 'ratings artifact carries no parseable generatedAt';
  if (!Number.isFinite(injuryGen)) return 'injury artifact carries no parseable generatedAt';
  if (Math.abs(ratingsGen - injuryGen) > EDITION_MAX_SKEW_MS) {
    return `generation skew too large: ratings ${ratings.generatedAt} vs injury ${injury.generatedAt}`;
  }
  const valuesGen = Date.parse(valuesRef?.generatedAt || '');
  if (!Number.isFinite(valuesGen)) return 'injury artifact carries no parseable player-values generatedAt';
  if (valuesGen > injuryGen + CLOCK_TOLERANCE_MS) {
    return 'injury artifact predates the player values it priced from';
  }
  if (injuryGen - valuesGen > EDITION_MAX_SKEW_MS) {
    return `player-values edition too old for the injury artifact (${valuesRef.generatedAt})`;
  }
  const reportMs = Date.parse(injury.sourceReportTimestamp);
  if (reportMs > injuryGen + CLOCK_TOLERANCE_MS) {
    return 'injury source report is newer than the artifact built from it';
  }
  if (injuryGen - reportMs > REPORT_MAX_AGE_MS) {
    return `injury source report is stale for this edition (${injury.sourceReportTimestamp})`;
  }
  return null;
}

/** One document from a local INTELLIGENCE_DATA_DIR, or null. */
async function loadLocalDoc(dataDir, fileName, io) {
  for (const candidate of [join(dataDir, 'model', fileName), join(dataDir, fileName)]) {
    let text;
    try {
      text = await io.readFile(candidate, 'utf8');
    } catch {
      continue; // not at this candidate path — try the next layout
    }
    return JSON.parse(text);
  }
  return null;
}

/** One document from the model-inputs base URL, or null. */
async function loadRemoteDoc(baseUrl, fileName, fetchFn) {
  const url = `${String(baseUrl).replace(/\/+$/, '')}/${fileName}`;
  const res = await fetchFn(url);
  if (!res || !res.ok) {
    throw new Error(`model inputs HTTP ${res?.status ?? 'no response'} for ${fileName}`);
  }
  return res.json();
}

async function loadDoc(fileName, { dataDir, baseUrl, fetchFn, io }) {
  if (dataDir) {
    try {
      const local = await loadLocalDoc(dataDir, fileName, io);
      if (local) return local;
    } catch {
      // unreadable local doc — fall through to remote
    }
  }
  return loadRemoteDoc(baseUrl, fileName, fetchFn);
}

/**
 * Load every covered sport's model-inputs documents. Returns
 * { modelInputs, errors } — `modelInputs` keyed by display sport name
 * with { ratings?, injuryImpact? } per sport, `errors` keyed the same
 * way with a plain message per withheld document or edition mismatch.
 * Never throws.
 *
 * Options (all injectable for tests; production passes nothing):
 *   env      — environment map (default process.env)
 *   fetchFn  — fetch implementation (default global fetch)
 *   io       — { readFile } for the local-directory source
 */
export async function collectModelInputs({
  env = process.env,
  fetchFn = fetch,
  io = { readFile },
} = {}) {
  const modelInputs = {};
  const errors = {};
  const dataDir = env?.[MODEL_INPUTS_DATA_DIR_ENV] || null;
  const baseUrl = env?.[MODEL_INPUTS_BASE_URL_ENV] || DEFAULT_MODEL_INPUTS_BASE_URL;

  for (const [displaySport, league] of Object.entries(MODEL_INPUTS_SPORT_MAP)) {
    const problems = [];
    let ratings = null;
    let injury = null;
    try {
      const raw = await loadDoc(`ratings_${league}.json`, { dataDir, baseUrl, fetchFn, io });
      ratings = sanitizeRatingsDoc(raw);
      if (!ratings) problems.push(`ratings_${league}.json failed validation (withheld)`);
    } catch (err) {
      problems.push(`ratings_${league}.json: ${String(err?.message || err)}`);
    }
    try {
      const raw = await loadDoc(`injury_impact_${league}.json`, { dataDir, baseUrl, fetchFn, io });
      injury = sanitizeInjuryDoc(raw);
      if (!injury) problems.push(`injury_impact_${league}.json failed validation (withheld)`);
    } catch (err) {
      problems.push(`injury_impact_${league}.json: ${String(err?.message || err)}`);
    }
    if (ratings && injury) {
      const mismatch = editionCompatibilityError(ratings, injury);
      if (mismatch) {
        problems.push(`edition mismatch (both withheld): ${mismatch}`);
        ratings = null;
        injury = null;
      }
    }
    const section = {};
    if (ratings) section.ratings = ratings;
    if (injury) section.injuryImpact = injury;
    if (Object.keys(section).length) modelInputs[displaySport] = section;
    if (problems.length) errors[displaySport] = problems.join('; ');
  }
  return { modelInputs, errors };
}

export default { collectModelInputs, sanitizeRatingsDoc, sanitizeInjuryDoc, editionCompatibilityError };
