# Grading ledger — calibration report

Generated 2026-12-02T11:30:32.349Z from 600 ledger records.

Streams are reported separately and are never blended. The book-implied streams grade the market’s prices, not the model.

## book-implied — Book-implied stream (devigged bookmaker prices — NOT the model)

### NHL

Sample: 106 graded picks (51W / 55L / 0P). Brier: **0.2367** over 106 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 75 | 0.547 | 0.560 | 0.013 |
| 0.6-0.7 | 27 | 0.645 | 0.741 | 0.096 |
| 0.7-0.8 | 4 | 0.720 | 0.500 | 0.220 |

### NBA

Sample: 106 graded picks (54W / 52L / 0P). Brier: **0.2390** over 106 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 34 | 0.559 | 0.529 | 0.030 |
| 0.6-0.7 | 31 | 0.654 | 0.613 | 0.041 |
| 0.7-0.8 | 27 | 0.749 | 0.667 | 0.082 |
| 0.8-0.9 | 13 | 0.838 | 0.692 | 0.146 |
| 0.9-1.0 | 1 | 0.903 | 1.000 | 0.097 |

### NFL

Sample: 30 graded picks (20W / 10L / 0P). Brier: **0.2139** over 30 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 5 | 0.552 | 0.800 | 0.248 |
| 0.6-0.7 | 11 | 0.652 | 0.455 | 0.197 |
| 0.7-0.8 | 7 | 0.746 | 0.571 | 0.175 |
| 0.8-0.9 | 6 | 0.849 | 1.000 | 0.151 |
| 0.9-1.0 | 1 | 0.904 | 1.000 | 0.096 |

## app-model — App model stream (the board's Gaussian probabilities, from archived editions)

### NBA

Sample: 106 graded picks (54W / 52L / 0P). Brier: **0.3194** over 106 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 27 | 0.542 | 0.444 | 0.097 |
| 0.6-0.7 | 27 | 0.647 | 0.704 | 0.057 |
| 0.7-0.8 | 20 | 0.755 | 0.400 | 0.355 |
| 0.8-0.9 | 21 | 0.854 | 0.381 | 0.473 |
| 0.9-1.0 | 11 | 0.926 | 0.545 | 0.380 |

### NFL

Sample: 30 graded picks (20W / 10L / 0P). Brier: **0.2602** over 30 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 6 | 0.573 | 0.833 | 0.260 |
| 0.6-0.7 | 7 | 0.654 | 0.857 | 0.203 |
| 0.7-0.8 | 11 | 0.747 | 0.545 | 0.202 |
| 0.8-0.9 | 6 | 0.837 | 0.500 | 0.337 |

### NHL

Sample: 83 graded picks (37W / 46L / 0P). Brier: **0.2804** over 83 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 29 | 0.543 | 0.414 | 0.129 |
| 0.6-0.7 | 38 | 0.646 | 0.447 | 0.199 |
| 0.7-0.8 | 13 | 0.735 | 0.462 | 0.274 |
| 0.8-0.9 | 3 | 0.824 | 0.667 | 0.157 |

## book-implied-pick-card — Book-implied pick-card stream (published winProb, raw implied — NOT the model)

### NFL

Sample: 39 graded picks (22W / 16L / 1P). Brier: **0.2420** over 39 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 5 | 0.570 | 0.400 | 0.170 |
| 0.6-0.7 | 17 | 0.655 | 0.588 | 0.067 |
| 0.7-0.8 | 11 | 0.731 | 0.545 | 0.185 |
| 0.8-0.9 | 5 | 0.844 | 0.800 | 0.044 |

### NBA

Sample: 56 graded picks (29W / 27L / 0P). Brier: **0.2744** over 56 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 23 | 0.571 | 0.522 | 0.050 |
| 0.6-0.7 | 19 | 0.636 | 0.474 | 0.163 |
| 0.7-0.8 | 9 | 0.757 | 0.667 | 0.090 |
| 0.8-0.9 | 4 | 0.832 | 0.500 | 0.332 |
| 0.9-1.0 | 1 | 0.900 | 0.000 | 0.900 |

### NHL

Sample: 44 graded picks (11W / 33L / 0P). Brier: **0.2984** over 44 probability-carrying grades.

| Bucket (favored side) | n | Mean predicted | Actual win rate | Deviation |
|---|---|---|---|---|
| 0.5-0.6 | 33 | 0.547 | 0.242 | 0.305 |
| 0.6-0.7 | 7 | 0.639 | 0.286 | 0.353 |
| 0.7-0.8 | 4 | 0.730 | 0.250 | 0.480 |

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
- FLAG: The NBA fit (1.4144.20261118) is 14 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NFL fit (1.805.20261118) is 14 days old — the fit pipeline publishes weekly; check it.
- FLAG: The MLB fit (1.7413.20261118) is 14 days old — the fit pipeline publishes weekly; check it.
- FLAG: The NHL fit (1.4198.20261118) is 14 days old — the fit pipeline publishes weekly; check it.
- FLAG: The sim service (Phase D) is built but not deployed — Sage cannot serve simulations until it is deployed to Railway (the deploy is Isaac's word).
