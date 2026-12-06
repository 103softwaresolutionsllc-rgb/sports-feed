# Canonical port of the BetTracker app model

Phase B of the BetTracker Quant Apparatus interconnection spec
(`~/workspace/your_files/bettracker-quant-apparatus-interconnection-spec-2026-11-18.md`, §5.1).

## What this is

The BetTracker app's board model — the closed-form Gaussian that prices
board games on-device (`computePreGameModel`: μ from per-game scoring
edges + form/rest/injury edges + home edge, probability =
`normCDF(μ/σ)`) — ported to a canonical shared module so the grading
ledger can compute the **app-model stream** server-side from archived
feed editions, with the same numbers the app produced.

This directory is the canonical home from Phase B onward. The app keeps
its own copies (it is not modified by Phase B); the equivalence test
(`tests/model-equivalence.test.mjs`) proves the port and the app
originals return identical outputs on fixture inputs, so drift between
the two is a test failure, not a silent divergence.

## Source

Originally copied from the BetTracker app repo (`bettracker-app`, HEAD
`6550be3`) on 2026-11-18. Re-cut for the 1.2.14 coordinated model
upgrade from HEAD `236f4ba` (branch `feat/full-features-1-4-0`) on
2026-12-01 — the upgrade was made in the app first (model definition
2.0, input schema v2: ratings-expected points + priced injury points),
then this port was re-cut from the new originals under the same rule:

| Ported file | App original |
|---|---|
| `utils/leagueConfig.js` | `src/utils/leagueConfig.js` (byte-identical) |
| `utils/predictFlowEngine.js` | `src/utils/predictFlowEngine.js` |
| `utils/monteCarloSim.js` | `src/utils/monteCarloSim.js` (byte-identical) |
| `utils/modelVersion.js` | `src/utils/modelVersion.js` (added 1.2.14: MODEL_VERSION / INPUT_SCHEMA_VERSION) |
| `utils/leagueRegistry.js` | `src/utils/leagueRegistry.js` (added in the Wave 2/3 re-cut below) |
| `utils/goalsModel.js` | `src/utils/goalsModel.js` (added in the Wave 3 re-cut below) |
| `services/board/boardEngineInputs.js` | `src/services/board/boardEngineInputs.js` |
| `services/board/boardModel.js` | `src/services/board/boardModel.js` |

Re-cut for League Expansion Waves 2–3 from the app branch
`feat/league-expansion-wave3` on 2026-12-06, under the same rule:
Wave 2 made the board model league-aware in the app (per-league
clocks, the registry gate) and Wave 3 added the soccer goals model
(`buildGameModel` now routes goals leagues to a three-way Poisson
read), but the port was not re-cut at Wave 2 — it had drifted to a
pre-Wave-2 boardModel, and the equivalence harness could no longer
even load the app originals (boardModel imports the registry,
which the harness never copied; verified failing against the
Wave 2 tip). This re-cut restores parity: all eight files above
are the current app originals with only the specifier rewrite, and
the harness copies the two new modules too. The Gaussian path's
outputs on the recorded fixture are unchanged (the equivalence
test proves it); what the re-cut adds server-side is the same
league gating and goals-model reads the app produces.

The ONLY changes from the originals are mechanical: relative import
specifiers gain the `.js` extension Node ESM requires (the app's Metro
bundler resolves extensionless specifiers; Node does not). The layout
mirrors the app's (`utils/`, `board/`) so the specifiers' shapes are
unchanged. No logic was edited.

## What the model consumes (and what reconstruction can and cannot see)

`buildGameModel(game, aggregatesDoc, extras)` is deterministic given:

- the board game (teams, sport, start time) — archived in every feed
  edition's `board` section;
- the Intelligence Engine aggregates doc for the sport — republished by
  the collector into every edition's `aggregates` section, so the
  archive carries the exact doc the app consumed;
- `restDays` extras — the app derives them from the board's own game
  list (`restDaysFromSchedule`), also archived;
- `modelInputs` extras (input schema v2, 1.2.14) — the feed edition's
  own `modelInputs` section ({ ratings, injuryImpact } artifacts),
  which `predictions.mjs` passes from the same edition the archive
  snapshots. The app consumes the identical section on-device, so
  reconstruction and the app price from the same priced inputs.
  Pre-upgrade (v1) editions carry no such section: reconstruction of
  those editions passes no modelInputs, which reproduces the v1
  no-priced-input state (raw aggregates, injury 0) those editions were
  actually produced under, and their grades stay in the scorecard's
  legacy definition. (Under v1 the app additionally derived an injury
  LABEL from a live ESPN report fetched on-device — never archived —
  so v1 on-device reads could differ from reconstruction by the label
  edge; that gap is inherent to the v1 record and is why the version
  boundary exists.)

Calibration note: the app's `calibrationEngine` adjustment is **not**
in the board path — it is applied only by the legacy
`betIntelligenceEngine.computeBetIntelligence` from the device's own
settled-ticket history. Board and ticket-leg probabilities (the Nov 17
91.8% / 93.5% favorites included) are the raw `computePreGameModel`
probabilities via `buildPriceCells`. The app-model stream therefore
grades the raw Gaussian, which is what the board actually published.
