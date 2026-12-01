/**
 * modelVersion.js — the ONE source of truth for model version stamps
 * (1.4.x Workstream A; closes gap G1, "legs record model_version: null").
 *
 * Every leg locks the version of the model that produced its probability
 * AT LOCK TIME, so graded results can later be broken down by the exact
 * model that made the call (calibrationMetrics reads these stamps through
 * the unified record). Before this module, both leg builders wrote
 * `model_version: null` and version strings elsewhere were ad hoc.
 *
 * RULES:
 *   - Bump a constant when ITS model's coefficients or inputs change —
 *     and only then. A version stamp is a claim about which model made
 *     the prediction; never restamp an already-locked leg.
 *   - Legs locked before this stamp existed keep `model_version: null`
 *     forever. Null means "version not recorded" — it is never backfilled
 *     or guessed (the same honesty rule calibrationEngine applies to
 *     missing probabilities).
 *   - Each model stamps its OWN version. The board/pre-game model and
 *     the player-props engine are different models; neither wears the
 *     other's stamp.
 */

/** The shipping closed-form Gaussian pre-game model (predictFlowEngine). */
export const MODEL_VERSION = '2.0';

/**
 * The board model's INPUT SCHEMA version — what the engine's input
 * object ({ name, ppg, oppPpg, form, rest, injury }) MEANS, versioned
 * independently of the model definition above (1.2.14 coordinated
 * upgrade; spec §"Additional requirement"):
 *
 *   v1 — `ppg`/`oppPpg` are raw recency-weighted scoring averages from
 *        the aggregates document, and `injury` is an integer level
 *        0–3 priced at 3.5 points per level.
 *   v2 — `ppg`/`oppPpg` are ratings-expected points (contract-preserving
 *        construction: each team's pair expresses its schedule-adjusted
 *        strength versus the league average, so the engine's differencing
 *        reconstructs the ratings margin exactly once; home court stays
 *        in the engine's homeEdge alone) with the raw averages preserved
 *        alongside as `rawPpg`/`rawOppPpg`, and `injury` is priced
 *        points-lost (a float, full precision, no clamping) with
 *        per-player attribution attached as provenance. When no ratings
 *        row covers a matchup, v2 falls back to the raw averages and
 *        says so (`inputSource: 'aggregates'`); when no priced injury
 *        artifact covers a team, `injury` is 0 with the provenance
 *        (`injurySource`) naming whether that zero is verified or
 *        unverified coverage — never a silent default.
 */
export const INPUT_SCHEMA_VERSION = '2';

/** The player-props projection engine (playerProps/propsEngine). */
export const PROP_MODEL_VERSION = '1.1';

export default { MODEL_VERSION, INPUT_SCHEMA_VERSION, PROP_MODEL_VERSION };
