# Grading ledger — calibration report

Generated 2026-12-06T18:50:08.831Z from 720 ledger records.

Streams are reported separately and are never blended. The book-implied streams grade the market’s prices, not the model.

## book-implied — Book-implied stream (devigged bookmaker prices — NOT the model)

### NHL

Sample: 135 graded picks (65W / 70L / 0P). Brier: **0.2299** over 135 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 91 | 0.549 | 0.593 | 0.045 |
| 0.6-0.7 | 36 | 0.642 | 0.750 | 0.108 |
| 0.7-0.8 | 8 | 0.721 | 0.625 | 0.096 |

### NBA

Sample: 124 graded picks (63W / 61L / 0P). Brier: **0.2354** over 124 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 38 | 0.558 | 0.500 | 0.058 |
| 0.6-0.7 | 36 | 0.654 | 0.611 | 0.043 |
| 0.7-0.8 | 33 | 0.751 | 0.697 | 0.054 |
| 0.8-0.9 | 16 | 0.836 | 0.688 | 0.149 |
| 0.9-1.0 | 1 | 0.903 | 1.000 | 0.097 |

### NFL

Sample: 31 graded picks (20W / 11L / 0P). Brier: **0.2143** over 31 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 6 | 0.547 | 0.833 | 0.286 |
| 0.6-0.7 | 11 | 0.652 | 0.455 | 0.197 |
| 0.7-0.8 | 7 | 0.746 | 0.571 | 0.175 |
| 0.8-0.9 | 6 | 0.849 | 1.000 | 0.151 |
| 0.9-1.0 | 1 | 0.904 | 1.000 | 0.096 |

## app-model — App model stream (the board's Gaussian probabilities, from archived editions)

### NBA

Sample: 124 graded picks (63W / 61L / 0P). Brier: **0.3217** over 124 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 28 | 0.542 | 0.464 | 0.078 |
| 0.6-0.7 | 29 | 0.647 | 0.655 | 0.008 |
| 0.7-0.8 | 28 | 0.755 | 0.429 | 0.327 |
| 0.8-0.9 | 27 | 0.853 | 0.444 | 0.408 |
| 0.9-1.0 | 12 | 0.929 | 0.500 | 0.429 |

### NFL

Sample: 31 graded picks (20W / 11L / 0P). Brier: **0.2627** over 31 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 7 | 0.574 | 0.714 | 0.140 |
| 0.6-0.7 | 7 | 0.654 | 0.857 | 0.203 |
| 0.7-0.8 | 11 | 0.747 | 0.545 | 0.202 |
| 0.8-0.9 | 6 | 0.837 | 0.500 | 0.337 |

### NHL

Sample: 107 graded picks (47W / 60L / 0P). Brier: **0.2787** over 107 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 42 | 0.544 | 0.333 | 0.210 |
| 0.6-0.7 | 45 | 0.647 | 0.489 | 0.159 |
| 0.7-0.8 | 16 | 0.735 | 0.500 | 0.235 |
| 0.8-0.9 | 4 | 0.819 | 0.500 | 0.319 |

## book-implied-pick-card — Book-implied pick-card stream (published winProb, raw implied — NOT the model)

### NFL

Sample: 40 graded picks (23W / 16L / 1P). Brier: **0.2410** over 40 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 6 | 0.567 | 0.500 | 0.067 |
| 0.6-0.7 | 17 | 0.655 | 0.588 | 0.067 |
| 0.7-0.8 | 11 | 0.731 | 0.545 | 0.185 |
| 0.8-0.9 | 5 | 0.844 | 0.800 | 0.044 |

### NBA

Sample: 67 graded picks (32W / 35L / 0P). Brier: **0.2910** over 67 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 25 | 0.569 | 0.480 | 0.089 |
| 0.6-0.7 | 24 | 0.639 | 0.458 | 0.180 |
| 0.7-0.8 | 10 | 0.759 | 0.600 | 0.159 |
| 0.8-0.9 | 7 | 0.821 | 0.429 | 0.393 |
| 0.9-1.0 | 1 | 0.900 | 0.000 | 0.900 |

### NHL

Sample: 61 graded picks (20W / 41L / 0P). Brier: **0.2833** over 61 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 44 | 0.553 | 0.295 | 0.257 |
| 0.6-0.7 | 12 | 0.646 | 0.417 | 0.229 |
| 0.7-0.8 | 5 | 0.738 | 0.400 | 0.338 |

## Source health

Nightly rollup: `data/health/latest.json` · Collector board: `health.json` (Blob store, beside feed.json). The board reports; it never changes a gate.

- api-sports — gated-off (not a link)
- espn-fallback — ok
- player-fan-out — ok (not a link)
- fit-pipeline — degraded
- grading-ledger — ok
- sim-service — not-deployed (not a link)

Needs attention:
- FLAG: API-Sports is not serving the harvest — games are coming from the ESPN fallback, so the games chain is down to its last verified link. API-Sports stays gated off until the Legion runner is installed.
- FLAG: soccer's newest harvest day (2026-11-18) carried no games from either source — neither API-Sports nor the ESPN fallback served it.
- FLAG: The NBA fit (1.4144.20261118) is 18 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NFL fit (1.805.20261118) is 18 days old — the fit pipeline publishes weekly; check it.
- FLAG: The MLB fit (1.7413.20261118) is 18 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NHL fit (1.4198.20261118) is 18 days old — the fit pipeline publishes weekly; check it.
- FLAG: The sim service (Phase D) is built but not deployed — Sage cannot serve simulations until it is deployed to Railway (the deploy is Isaac's word).
