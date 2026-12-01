# Grading ledger — calibration report

Generated 2026-12-01T02:03:22.270Z from 528 ledger records.

Streams are reported separately and are never blended. The book-implied streams grade the market’s prices, not the model.

## book-implied — Book-implied stream (devigged bookmaker prices — NOT the model)

### NHL

Sample: 93 graded picks (46W / 47L / 0P). Brier: **0.2391** over 93 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 67 | 0.546 | 0.552 | 0.006 |
| 0.6-0.7 | 24 | 0.644 | 0.708 | 0.064 |
| 0.7-0.8 | 2 | 0.718 | 0.500 | 0.218 |

### NBA

Sample: 91 graded picks (46W / 45L / 0P). Brier: **0.2330** over 91 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 27 | 0.559 | 0.481 | 0.077 |
| 0.6-0.7 | 26 | 0.652 | 0.615 | 0.037 |
| 0.7-0.8 | 25 | 0.750 | 0.680 | 0.070 |
| 0.8-0.9 | 12 | 0.838 | 0.750 | 0.088 |
| 0.9-1.0 | 1 | 0.903 | 1.000 | 0.097 |

### NFL

Sample: 29 graded picks (20W / 9L / 0P). Brier: **0.2076** over 29 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 5 | 0.552 | 0.800 | 0.248 |
| 0.6-0.7 | 10 | 0.654 | 0.500 | 0.154 |
| 0.7-0.8 | 7 | 0.746 | 0.571 | 0.175 |
| 0.8-0.9 | 6 | 0.849 | 1.000 | 0.151 |
| 0.9-1.0 | 1 | 0.904 | 1.000 | 0.096 |

## app-model — App model stream (the board's Gaussian probabilities, from archived editions)

### NBA

Sample: 91 graded picks (46W / 45L / 0P). Brier: **0.3317** over 91 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 21 | 0.545 | 0.381 | 0.164 |
| 0.6-0.7 | 24 | 0.647 | 0.667 | 0.019 |
| 0.7-0.8 | 17 | 0.752 | 0.412 | 0.341 |
| 0.8-0.9 | 19 | 0.853 | 0.368 | 0.484 |
| 0.9-1.0 | 10 | 0.926 | 0.500 | 0.426 |

### NFL

Sample: 29 graded picks (20W / 9L / 0P). Brier: **0.2453** over 29 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 6 | 0.573 | 0.833 | 0.260 |
| 0.6-0.7 | 7 | 0.654 | 0.857 | 0.203 |
| 0.7-0.8 | 11 | 0.747 | 0.545 | 0.202 |
| 0.8-0.9 | 5 | 0.839 | 0.600 | 0.239 |

### NHL

Sample: 70 graded picks (32W / 38L / 0P). Brier: **0.2840** over 70 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 23 | 0.540 | 0.348 | 0.193 |
| 0.6-0.7 | 34 | 0.644 | 0.441 | 0.203 |
| 0.7-0.8 | 11 | 0.739 | 0.364 | 0.375 |
| 0.8-0.9 | 2 | 0.815 | 1.000 | 0.185 |

## book-implied-pick-card — Book-implied pick-card stream (published winProb, raw implied — NOT the model)

### NFL

Sample: 38 graded picks (22W / 15L / 1P). Brier: **0.2369** over 38 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 5 | 0.570 | 0.400 | 0.170 |
| 0.6-0.7 | 16 | 0.655 | 0.625 | 0.030 |
| 0.7-0.8 | 11 | 0.731 | 0.545 | 0.185 |
| 0.8-0.9 | 5 | 0.844 | 0.800 | 0.044 |

### NBA

Sample: 49 graded picks (25W / 24L / 0P). Brier: **0.2758** over 49 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 18 | 0.569 | 0.444 | 0.125 |
| 0.6-0.7 | 17 | 0.638 | 0.529 | 0.108 |
| 0.7-0.8 | 9 | 0.757 | 0.667 | 0.090 |
| 0.8-0.9 | 4 | 0.832 | 0.500 | 0.332 |
| 0.9-1.0 | 1 | 0.900 | 0.000 | 0.900 |

### NHL

Sample: 38 graded picks (9W / 29L / 0P). Brier: **0.3008** over 38 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 28 | 0.546 | 0.214 | 0.331 |
| 0.6-0.7 | 6 | 0.643 | 0.333 | 0.310 |
| 0.7-0.8 | 4 | 0.730 | 0.250 | 0.480 |

## Source health

Nightly rollup: `data/health/latest.json` · Collector board: `health.json` (Blob store, beside feed.json). The board reports; it never changes a gate.

- api-sports — not-observed (not a link)
- espn-fallback — ok
- player-fan-out — not-in-production (not a link)
- fit-pipeline — not-observed (not a link)
- grading-ledger — ok
- sim-service — not-deployed (not a link)

Needs attention:
- FLAG: The player fan-out has never had a production run (proof runs only, Nov 17) — its production home is the Legion runner, which is not installed yet.
- FLAG: The sim service (Phase D) is built but not deployed — Sage cannot serve simulations until it is deployed to Railway (the deploy is Isaac's word).
