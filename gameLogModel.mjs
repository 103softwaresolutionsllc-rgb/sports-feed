/**
 * gameLogModel.mjs — team game logs → the Intelligence Engine's
 * aggregates shape + a league calibration fit (League Expansion
 * Wave 2). PURE functions only.
 *
 * AGGREGATES: buildAggregatesDoc emits the same document shape
 * intelligence_aggregates.py publishes for the pro leagues
 * ({ summary, averages, weighted_averages }) so the collector's
 * aggregates layer and the app's boardEngineInputs consume it
 * unchanged. With one season held, the recency weighting (the
 * Engine's 40/25/15/10/10 across seasons) puts weight 1.0 on that
 * season, so `averages` and `weighted_averages` are the same
 * per-team means — points for/against per game, overall and by
 * home/away split (the designated home/away of the record).
 *
 * CALIBRATION: fitCalibration derives the model's per-league
 * constants from the same logs — never borrowed from a parent sport:
 *   - Team ratings + home advantage are fit together by iterative
 *     least squares (the standard simple-rating-system solve) on
 *     final margins: margin = homeEdge·(home game, non-neutral)
 *     + rating_home − rating_away + ε. Neutral-site games carry no
 *     home edge for either side.
 *   - sigma is the standard deviation of the residuals ε — the
 *     spread of actual margins around the ratings-based expectation,
 *     which is exactly the quantity the Gaussian model's sigma
 *     represents (compare the raw margin SD, also reported: it is
 *     always larger, because it still contains team-strength
 *     differences).
 *   - expectedCombinedScore is the plain mean total.
 * A league whose logs are too thin to fit honestly (below
 * MIN_CALIBRATION_GAMES) gets NO calibration — fitCalibration
 * returns null with the reason, and the league stays
 * predictions-disabled upstream. Nothing here invents a number.
 *
 * ELIGIBILITY: the fit uses only games where BOTH teams have at
 * least MIN_TEAM_GAMES logged games. Early-season college logs are
 * full of one-off opponents (a Division I team's bought game against
 * a school that appears once all season); a one-game team gets a
 * rating that explains its single game exactly, which biases sigma
 * toward zero. The aggregates keep every team — the board's
 * no-stats gate decides reads team by team — but the CALIBRATION
 * is fit on the well-observed core only, and reports how many
 * games and teams it used.
 */

export const MIN_CALIBRATION_GAMES = 100;

/** A team needs this many logged games before its games can carry the fit. */
export const MIN_TEAM_GAMES = 5;

const round3 = (v) => Math.round(v * 1000) / 1000;
const round2 = (v) => Math.round(v * 100) / 100;

function mean(values) {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

/** Per-team scoring means from game records (Engine aggregates shape). */
export function teamAverages(games) {
  const byTeam = new Map();
  const push = (team, pf, pa, split) => {
    if (!byTeam.has(team)) byTeam.set(team, { all: [], home: [], away: [] });
    byTeam.get(team)[split].push([pf, pa]);
    if (split !== 'all') byTeam.get(team).all.push([pf, pa]);
  };
  for (const g of games) {
    push(g.homeTeam, g.homeScore, g.awayScore, 'home');
    push(g.awayTeam, g.awayScore, g.homeScore, 'away');
  }
  const out = {};
  for (const [team, splits] of byTeam) {
    const record = {};
    const overall = splits.all;
    if (overall.length) {
      record.points_for_per_game = round3(mean(overall.map(([pf]) => pf)));
      record.points_against_per_game = round3(mean(overall.map(([, pa]) => pa)));
    }
    if (splits.home.length) {
      record.home_points_for_per_game = round3(mean(splits.home.map(([pf]) => pf)));
      record.home_points_against_per_game = round3(mean(splits.home.map(([, pa]) => pa)));
    }
    if (splits.away.length) {
      record.away_points_for_per_game = round3(mean(splits.away.map(([pf]) => pf)));
      record.away_points_against_per_game = round3(mean(splits.away.map(([, pa]) => pa)));
    }
    out[team] = record;
  }
  return out;
}

/**
 * The Engine-shaped aggregates document for one league + season.
 * `fileSport` is the aggregates file stem ('ncaam'); `seasonLabel`
 * is what surfaces state ('2026-2027').
 */
export function buildAggregatesDoc(games, { fileSport, seasonLabel, aliases = null } = {}) {
  const averages = teamAverages(games);
  const teams = Object.keys(averages).length;
  // Verified name variants (teamAliases.mjs): add each provider
  // spelling as an extra key for the SAME record, so the published
  // document answers to both providers' names. A variant never
  // overwrites a canonical key, and an alias whose canonical team
  // is absent from the logs adds nothing.
  if (aliases) {
    for (const [variant, canonical] of Object.entries(aliases)) {
      if (averages[canonical] && !averages[variant]) averages[variant] = averages[canonical];
    }
  }
  return {
    summary: {
      classification: 'Historical',
      label: '1-season average',
      label_detail: `Averages cover the 1 held season(s): ${seasonLabel}.`,
      season_count: 1,
      seasons_held: [seasonLabel],
      sport: fileSport,
      teams,
    },
    averages,
    weighted_averages: averages,
    leaderboards: {},
    player_leaderboards: {},
  };
}

/**
 * Fit { sigma, homeEdge, expectedCombinedScore } from real game
 * logs, or return null (with `reason`) when the sample is too thin.
 * See the module header for the method.
 */
export function fitCalibration(games, { minGames = MIN_CALIBRATION_GAMES, minTeamGames = MIN_TEAM_GAMES } = {}) {
  const completed = (Array.isArray(games) ? games : []).filter(
    (g) => g && Number.isFinite(g.homeScore) && Number.isFinite(g.awayScore) && g.homeTeam && g.awayTeam
  );
  const appearances = new Map();
  for (const g of completed) {
    appearances.set(g.homeTeam, (appearances.get(g.homeTeam) ?? 0) + 1);
    appearances.set(g.awayTeam, (appearances.get(g.awayTeam) ?? 0) + 1);
  }
  const eligible = new Set(
    [...appearances.entries()].filter(([, n]) => n >= minTeamGames).map(([team]) => team)
  );
  const usable = completed.filter((g) => eligible.has(g.homeTeam) && eligible.has(g.awayTeam));
  if (usable.length < minGames) {
    return {
      calibration: null,
      reason: `only ${usable.length} games between teams with ${minTeamGames}+ logged games (need ${minGames})`,
      games: usable.length,
    };
  }

  const teams = [...new Set(usable.flatMap((g) => [g.homeTeam, g.awayTeam]))];
  const idx = new Map(teams.map((t, i) => [t, i]));
  const ratings = new Array(teams.length).fill(0);
  // Home-flag from the HOME team's perspective: +1 home (non-neutral),
  // 0 neutral. The away side sees the negation.
  const rows = usable.map((g) => ({
    h: idx.get(g.homeTeam),
    a: idx.get(g.awayTeam),
    margin: g.homeScore - g.awayScore,
    homeFlag: g.neutralSite ? 0 : 1,
    total: g.homeScore + g.awayScore,
  }));

  let homeEdge = 0;
  for (let iter = 0; iter < 500; iter += 1) {
    // Home edge: mean residual over non-neutral games.
    const nonNeutral = rows.filter((r) => r.homeFlag === 1);
    homeEdge = mean(nonNeutral.map((r) => r.margin - (ratings[r.h] - ratings[r.a]))) ?? 0;
    // Ratings: Gauss–Seidel sweeps on the normal equations.
    let maxDelta = 0;
    const sums = new Array(teams.length).fill(0);
    const counts = new Array(teams.length).fill(0);
    for (const r of rows) {
      // Home team's view: margin = homeEdge·flag + r_h − r_a
      sums[r.h] += r.margin - homeEdge * r.homeFlag + ratings[r.a];
      counts[r.h] += 1;
      // Away team's view: −margin = −homeEdge·flag + r_a − r_h
      sums[r.a] += -r.margin + homeEdge * r.homeFlag + ratings[r.h];
      counts[r.a] += 1;
    }
    for (let t = 0; t < teams.length; t += 1) {
      if (!counts[t]) continue;
      const next = sums[t] / counts[t];
      maxDelta = Math.max(maxDelta, Math.abs(next - ratings[t]));
      ratings[t] = next;
    }
    // Re-center so ratings average zero (identifiability).
    const center = mean(ratings) ?? 0;
    for (let t = 0; t < teams.length; t += 1) ratings[t] -= center;
    if (maxDelta < 1e-7) break;
  }

  const residuals = rows.map((r) => r.margin - (homeEdge * r.homeFlag + ratings[r.h] - ratings[r.a]));
  const residualMean = mean(residuals) ?? 0;
  const sigma = Math.sqrt(mean(residuals.map((e) => (e - residualMean) ** 2)) ?? 0);
  const rawMarginSd = Math.sqrt(
    mean(rows.map((r) => (r.margin - (mean(rows.map((x) => x.margin)) ?? 0)) ** 2)) ?? 0
  );

  const dates = usable.map((g) => g.date).filter(Boolean).sort();
  return {
    calibration: {
      sigma: round2(sigma),
      homeEdge: round2(homeEdge),
      expectedCombinedScore: round2(mean(rows.map((r) => r.total)) ?? 0),
    },
    reason: null,
    games: usable.length,
    teams: teams.length,
    rawMarginSd: round2(rawMarginSd),
    window: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
    method:
      'Iterative least-squares (simple rating system) on final margins; sigma = SD of residuals around the ratings fit; homeEdge fit jointly, neutral-site games excluded from the home term.',
  };
}

export default { MIN_CALIBRATION_GAMES, MIN_TEAM_GAMES, teamAverages, buildAggregatesDoc, fitCalibration };
