# Grading ledger — calibration report

Generated 2026-12-07T19:20:50.659Z from 789 ledger records.

Streams are reported separately and are never blended. The book-implied streams grade the market’s prices, not the model.

## book-implied — Book-implied stream (devigged bookmaker prices — NOT the model)

### NHL

Sample: 140 graded picks (69W / 71L / 0P). Brier: **0.2290** over 140 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 95 | 0.550 | 0.600 | 0.050 |
| 0.6-0.7 | 37 | 0.642 | 0.757 | 0.115 |
| 0.7-0.8 | 8 | 0.721 | 0.625 | 0.096 |

### NBA

Sample: 131 graded picks (67W / 64L / 0P). Brier: **0.2341** over 131 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 41 | 0.559 | 0.512 | 0.046 |
| 0.6-0.7 | 36 | 0.654 | 0.611 | 0.043 |
| 0.7-0.8 | 35 | 0.751 | 0.714 | 0.037 |
| 0.8-0.9 | 18 | 0.836 | 0.667 | 0.170 |
| 0.9-1.0 | 1 | 0.903 | 1.000 | 0.097 |

### NFL

Sample: 44 graded picks (30W / 14L / 0P). Brier: **0.2160** over 44 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 7 | 0.547 | 0.714 | 0.167 |
| 0.6-0.7 | 14 | 0.647 | 0.429 | 0.219 |
| 0.7-0.8 | 14 | 0.743 | 0.643 | 0.100 |
| 0.8-0.9 | 7 | 0.855 | 1.000 | 0.145 |
| 0.9-1.0 | 2 | 0.907 | 1.000 | 0.093 |

### NCAAW

Sample: 5 graded picks (2W / 3L / 0P). Brier: **0.1734** over 5 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.7-0.8 | 1 | 0.787 | 1.000 | 0.213 |
| 0.8-0.9 | 3 | 0.860 | 0.667 | 0.193 |
| 0.9-1.0 | 1 | 0.981 | 1.000 | 0.019 |

### MLS

Sample: 1 graded picks (0W / 1L / 0P). Brier: **0.4297** over 1 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.6-0.7 | 1 | 0.655 | 0.000 | 0.655 |

### NCAAM

Sample: 3 graded picks (0W / 3L / 0P). Brier: **0.1916** over 3 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.6-0.7 | 2 | 0.671 | 0.500 | 0.171 |
| 0.7-0.8 | 1 | 0.791 | 1.000 | 0.209 |

## app-model — App model stream (the board's Gaussian probabilities, from archived editions)

### NBA

Sample: 131 graded picks (67W / 64L / 0P). Brier: **0.3131** over 131 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 29 | 0.544 | 0.483 | 0.061 |
| 0.6-0.7 | 30 | 0.646 | 0.667 | 0.021 |
| 0.7-0.8 | 29 | 0.754 | 0.448 | 0.306 |
| 0.8-0.9 | 31 | 0.852 | 0.484 | 0.368 |
| 0.9-1.0 | 12 | 0.929 | 0.500 | 0.429 |

### NFL

Sample: 44 graded picks (30W / 14L / 0P). Brier: **0.2439** over 44 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 10 | 0.576 | 0.600 | 0.024 |
| 0.6-0.7 | 12 | 0.652 | 0.833 | 0.181 |
| 0.7-0.8 | 15 | 0.746 | 0.600 | 0.146 |
| 0.8-0.9 | 7 | 0.839 | 0.571 | 0.268 |

### NHL

Sample: 111 graded picks (50W / 61L / 0P). Brier: **0.2754** over 111 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 45 | 0.546 | 0.356 | 0.191 |
| 0.6-0.7 | 45 | 0.647 | 0.489 | 0.159 |
| 0.7-0.8 | 17 | 0.735 | 0.529 | 0.206 |
| 0.8-0.9 | 4 | 0.819 | 0.500 | 0.319 |

## book-implied-pick-card — Book-implied pick-card stream (published winProb, raw implied — NOT the model)

### NFL

Sample: 46 graded picks (26W / 19L / 1P). Brier: **0.2419** over 46 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 7 | 0.567 | 0.429 | 0.139 |
| 0.6-0.7 | 20 | 0.656 | 0.550 | 0.106 |
| 0.7-0.8 | 13 | 0.734 | 0.615 | 0.118 |
| 0.8-0.9 | 5 | 0.844 | 0.800 | 0.044 |

### NBA

Sample: 70 graded picks (34W / 36L / 0P). Brier: **0.2880** over 70 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 27 | 0.569 | 0.481 | 0.087 |
| 0.6-0.7 | 25 | 0.638 | 0.480 | 0.158 |
| 0.7-0.8 | 10 | 0.759 | 0.600 | 0.159 |
| 0.8-0.9 | 7 | 0.821 | 0.429 | 0.393 |
| 0.9-1.0 | 1 | 0.900 | 0.000 | 0.900 |

### NHL

Sample: 63 graded picks (20W / 43L / 0P). Brier: **0.2850** over 63 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 46 | 0.554 | 0.283 | 0.271 |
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
- FLAG: The NBA fit (1.4144.20261118) is 19 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NFL fit (1.805.20261118) is 19 days old — the fit pipeline publishes weekly; check it.
- FLAG: The MLB fit (1.7413.20261118) is 19 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NHL fit (1.4198.20261118) is 19 days old — the fit pipeline publishes weekly; check it.
- FLAG: The sim service (Phase D) is built but not deployed — Sage cannot serve simulations until it is deployed to Railway (the deploy is Isaac's word).
