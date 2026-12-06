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

## Wave 4 integration repairs (2026-12-06)

Wave 4 (BE-05) wired every consumer surface to the expansion leagues
and found defects the per-wave suites could not see, because each
lived BETWEEN two surfaces. No model parameter, threshold, or
validated league changed; NCAA men's soccer remains disabled. Each
repair lists root cause, affected files, the corrective change, and
its test evidence. App-side evidence: `scripts/test-league-expansion-wave4.js`
in the app repo (39 checks). Feed-side evidence: `tests/wave4.test.mjs`
in this repo (7 tests, all on real recorded data from the data
branch — real aggregates documents and real ESPN game-log finals;
only the envelopes around them are constructed).

### Feed repairs (this repo)

**F1 — the grading stream priced no expansion league.**
Root cause: `predictions.mjs` `extractPredictions` resolved a game's
aggregates document by display sport only
(`feed.aggregates[entry.sport]`). Expansion leagues publish their
documents under league keys (AGGREGATES_LEAGUE_MAP: `NCAAM`, `MLS`,
`nwsl`, …), so NCAAM games resolved the NBA's Basketball document
(teams never match → no read), NCAAF the NFL's, and MLS nothing at
all. The app-model stream therefore graded none of the five Wave 2
leagues or MLS, silently.
Files: `predictions.mjs`.
Change: resolution now mirrors the app's `modelFor` exactly — the
game's league key, then its display sport, then the registry id (via
the ported registry) — and goals-model reads additionally archive
`drawProb`, so a graded soccer record carries the full three-way
read the app showed.
Evidence: wave4.test.mjs F1 tests — an NCAAM game priced from the
real NCAAM document with the NBA document also present (probability
equal to a direct `buildGameModel` call on that document); an MLS
game archived with home + away + draw probabilities summing to 1.

**F2 — a drawn soccer final graded as a push for a moneyline pick.**
Root cause: `grading/run.mjs` `gradeSelections` applied the binary
result convention (`resultFromScore`: level score → push) to every
sport. Soccer moneyline is a three-way market — the draw is its own
outcome, and a home/away pick loses on it at any book; the app's
ticket settlement had the same defect (R2 below) and the two are
fixed to the same rule so the ledger and the user's tickets never
disagree. No historical record changes meaning: no soccer grades
existed before Wave 4 (F1 saw to that), and the two-way sports keep
the push convention untouched.
Files: `grading/run.mjs`.
Change: for archive games with `sport === 'Soccer'`, a level score
maps to `loss` for the ml-home pick in both the app-model and
book-implied streams.
Evidence: the end-to-end grading test — the real St. Louis CITY SC
vs Charlotte FC final (2026-02-21, 1–1, from the collected MLS game
log) grades `loss` in the app-model stream with the archived
probability; a re-run appends 0 (idempotent).

**F3 — expansion-league finals never entered the results cache.**
Root cause: `grading/fetch-results.mjs` carried ESPN paths for only
NBA/NFL/NHL/MLB and defaulted to the first three, so the results
layer grading reads had no finals for any expansion league. (The
harvest path is not a substitute: `data/intelligence/raw/soccer` is
world soccer, not MLS, and is deliberately not relabeled.)
Files: `grading/fetch-results.mjs`.
Change: ESPN paths added for NCAAM, NCAAW, NCAAF, WNBA, MLS (board
codes) and nwsl / ncaa-mens-soccer / ncaa-womens-soccer (registry
ids — the identities their results must accumulate under), all in
the default fetch set. The soccer paths are the ones Wave 3 verified
against ESPN.
Evidence: parser test stamps a real men's-soccer final with the
caller's league identity; a source pin covers the path map and the
default set; the accumulation test loads a real men's final through
`loadResults`/`findResult` under `ncaa-mens-soccer`.

**Grading test (named) — accumulation without activation.**
NCAA men's soccer finals accumulate in the results layer (F3) while
the league produces zero grade records: `extractPredictions` archives
no model for it even with its full real document present (the port's
registry gate — the failed-model test), so nothing exists for grading
to grade. Proven end-to-end in wave4.test.mjs.

### App repairs (bettracker-app repo; recorded here because they govern how the model's outputs are consumed)

**R1 — BYO soccer leagues could never become ticket legs.**
Root cause: `mixedLegs.validateTeamLeg` admitted only leagues in
TEAM_MARKET_LEAGUES (the board-code set); NWSL and NCAA women's
soccer have no board code, so every leg from them was refused despite
both leagues being validated and enabled.
Change: the gate resolves the leg's league through the registry
(board code or id) and admits exactly the leagues that are live with
predictions enabled — the old set plus the BYO leagues; a
predictions-disabled league (NCAA men's) is refused at this same
gate.
Files: `src/services/mixedTickets/mixedLegs.js`.

**R2 — a drawn final graded a soccer moneyline leg as a push.**
Root cause: `mixedSettlement.gradeTeamLeg` applied the two-way
convention to every league. In a three-way market the draw is a
losing outcome for a side pick.
Change: level score → `loss` when the leg's league resolves to a
goals-model league; `push` stands for two-way leagues (an NBA tie
still pushes — pinned).
Files: `src/services/mixedTickets/mixedSettlement.js`.

**R3 — a copied slip showed a user-entered price as if it were a book price.**
Root cause: `ticketClipboardText.mixedPickLine` printed any leg's
line/odds with no provenance marker.
Change: legs with `line_source === 'user'` are labeled "Your line".
Files: `src/utils/ticketClipboardText.js`.

**R4 — the Predict board could never tab the BYO leagues.**
Root cause: league tabs derive from board games present plus a fixed
legacy five; BYO leagues have no board games by construction.
Change: tabs additionally derive from the registry — live,
prediction-enabled leagues with no board code get a tab under their
display name, rendering their document-driven games. NCAA men's
soccer is not in the derivation (not prediction-enabled).
Files: `src/components/board/SportsbookPredictScreen.js`.

**R5 — the Sim Lab could never simulate a BYO matchup.**
Root cause: the Custom tab's league chips and team universes derive
only from board games present. The adapter already resolved BYO
documents (Wave 3); only the screen derivation was missing.
Change: document-backed leagues (live + prediction-enabled, document
present under board code or registry id) join the chips, and their
Custom team universes come from the document's own team list.
Files: `src/screens/SimsModuleScreen.js`.
