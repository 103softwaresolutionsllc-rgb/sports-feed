# Team ratings — integration notes (Phase B, best-of-three model integration)

Status as of 2026-11-30: the ratings solver exists and runs nightly-ready, but
it is **NOT wired into the board model**. This note documents the seam where
it would connect, the formula a ratings-based input would use, and why the
wiring is deliberately not done on the feed side.

## What exists

- Solver: `model-inputs/ratings.mjs` (this directory). Deterministic
  iterative least squares over team-games reconstructed from the NBA player
  game logs; method and every constant are documented in its header.
- Artifact: `data/intelligence/model/ratings_NBA.json` in the data worktree
  (`~/workspace/sports-feed-data-wt/data/intelligence/model/`), contract
  `team-ratings` v1, classification `Estimated` (fitted model output) from
  `Historical` inputs (completed games). One row per team:
  `{ team, offRtg, defRtg, netRtg, tempoPossPerGame, games }`, sorted by
  `netRtg` desc, plus `leagueAvgPtsPer100`, `homeCourtPtsPer100`,
  `gamesUsed` / `gamesDropped`, and a `method` block recording the
  estimator, the possessions caveat, the home-court mode, ridge K,
  iterations, and convergence.
- Current fit (season 2026-2027, as of 2026-11-30): 296 games used,
  0 dropped, converged in 52 sweeps. Ratings are **venue-neutral** and
  per-100 levels are on the no-ORB possession estimator — see the solver
  header before comparing levels with published per-100 figures.

## The integration seam (verified against the code)

The seam is `aggregateTeamToEngineInputs` in
`model/services/board/boardEngineInputs.js`. Today it maps one team's
record from the aggregates document into the `{ name, ppg, oppPpg, form,
rest, injury }` shape that `computePreGameModel` consumes:

- `ppg` / `oppPpg` come from the aggregates document's `weighted_averages`
  for that team — `points_for_per_game` / `points_against_per_game`,
  preferring the home/away split pair (`home_*` for the home team,
  `away_*` for the away team) when both split values are held, else the
  overall pair. These are **per-game, recency-weighted** averages of what
  the team actually scored and conceded; they are not adjusted for opponent
  strength or pace.
- The module's binding rule is the no-stats gate: a team with no aggregate
  record gets `null`, and `buildMatchupModelInputs` then returns `null`
  for the whole matchup — no model read is rendered. League averages are
  never substituted as a team-specific read. Any ratings-based input must
  honour the same gate (no ratings row ⇒ no model read).

## What a ratings-based input would compute

For a specific matchup, team *i* (offense) vs team *j* (defense), the
ratings artifact supports expected **per-game** points directly
comparable to the `ppg` / `oppPpg` the seam produces today:

```
expectedPoss        = (tempo_i + tempo_j) / 2        // tempos from the artifact
expectedPts_i       = (leagueAvgPtsPer100 + offAdj_i + defAdj_j + homeAdj_i)
                      × expectedPoss / 100
expectedPtsAgainst_i = expectedPts_j                  // the same formula, sides swapped
```

where `offAdj_i = offRtg_i − leagueAvgPtsPer100`,
`defAdj_j = defRtg_j − leagueAvgPtsPer100`, and `homeAdj_i` is
`+homeCourtPtsPer100` when *i* is home, `−homeCourtPtsPer100` when *i* is
away, 0 at a neutral site (the board slate knows the home team, so this is
knowable at the seam even though it was not knowable at fit time). The
resulting `ppg = expectedPts_i`, `oppPpg = expectedPtsAgainst_i` drop into
the existing engine-input shape with no other change: form, rest, and
injury handling at the seam are untouched.

Two honest caveats for whoever wires it:

1. **Scale.** Because the fit's possession estimator omits offensive
   rebounds, `leagueAvgPtsPer100` and the tempos are on that estimator's
   scale (~100 pts/100 and ~113 poss/game instead of ~113 and ~100). The
   formula above is internally consistent — expected points per game come
   back out right, because the deflated per-100 level and the inflated
   tempo cancel — but the per-100 numbers must never be mixed with an
   ORB-corrected source in the same calculation.
2. **Recency.** The aggregates path is recency-weighted; the ratings fit
   currently weights every game in the season equally. That is a real
   behavioural difference (early-season games count as much as last
   week's), and choosing between them — or adding a recency weight to the
   solver — is part of the wiring decision, not a detail to smuggle in.

## Why it is NOT wired tonight

`model/` in this repo is a **canonical port of the BetTracker app model**,
kept equivalent to the app by `tests/model-equivalence.test.mjs`: the
ported modules and the app's originals must return identical outputs on
identical inputs, over the app's own recorded board fixture and a grid of
engine inputs. The board model that consumes the seam
(`model/services/board/boardModel.js`) is part of that ported set.

Changing what feeds `aggregateTeamToEngineInputs` — swapping
recency-weighted per-game averages for opponent- and pace-adjusted ratings
— changes the definition of the app-model stream **everywhere that stream
is consumed**: the app itself, the archive snapshots, and the grading
ledger that scores the model's picks. A feed-side change here would
silently redefine what "the model" means in all three places and break
the premise the equivalence test exists to protect.

That makes the wiring an **app-side decision for Isaac**, to be taken as a
model change in the app first (where the equivalence port would then be
re-cut from the new originals), not a feed-side substitution shipped from
this repo. Until that decision is taken, the ratings artifact is published
as a standalone, inspectable input — the "best of three" comparison can be
run against it offline without touching the live stream.

## What does not change either way

The Gaussian distribution layer is untouched by this work and by the
proposed wiring: `computePreGameModel` in
`model/utils/predictFlowEngine.js` still takes `ppg` / `oppPpg` (plus
form, rest, injury, home/away), forms
`mu = ppgEdge + formEdge + restEdge + injEdge + homeEdge`, and returns
`prob = normCDF(mu / sigma)` with the NBA sigma of 11.5. Ratings would
change only **where the per-game points inputs come from** — opponent- and
pace-adjusted expectations instead of raw recency-weighted averages — not
how a margin expectation becomes a win probability.
