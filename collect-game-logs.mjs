#!/usr/bin/env node
/**
 * collect-game-logs.mjs — ESPN game-log ingestion for the leagues
 * the Intelligence harvest does not cover (League Expansion Wave 2:
 * NCAAM, NCAAW, NCAAF, WNBA). Run periodically (weekly is plenty —
 * the aggregates move slowly), NOT on the collector's cadence:
 *
 *   node collect-game-logs.mjs --league NCAAM \
 *     --from 2026-11-02 --to 2026-12-06 \
 *     --season 2026-2027 \
 *     --out ~/workspace/sports-feed-data-wt/data/intelligence
 *
 * Writes, under --out (the data branch's data/intelligence layout):
 *   collected/game_logs_<LEAGUE>_<season>.json — the raw records
 *   aggregates/<fileSport>.json                — Engine-shaped doc
 *   model/calibration_<LEAGUE>.json            — the fitted constants
 *     + their provenance (games, window, method). When the sample is
 *     too thin to fit, the calibration file records calibration:
 *     null with the reason — the league stays predictions-disabled.
 *
 * Soccer leagues (model: 'goals' in espnScoreboard.mjs — Wave 3)
 * calibrate through soccerGoalsModel.mjs instead: the calibration
 * document carries the backtest validation block verbatim and the
 * goals parameters only when the backtest VALIDATED against the
 * league-average baseline; a failed or untestable league records
 * calibration: null with the verdict's reason.
 *
 * Source: ESPN's public scoreboard JSON (no key). One request per
 * league-day; completed games only; deduped by ESPN event id (a
 * game can straddle two UTC days in the listing).
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ESPN_GAME_LOG_LEAGUES, gamesFromScoreboard, scoreboardUrl } from './espnScoreboard.mjs';
import { buildAggregatesDoc, fitCalibration } from './gameLogModel.mjs';
import { backtestGoalsModel } from './soccerGoalsModel.mjs';
import { ALIASED_LEAGUES, ODDS_TO_ESPN_TEAM_ALIASES, ODDS_TO_ESPN_MLS_TEAM_ALIASES } from './teamAliases.mjs';

function arg(name, fallback = null) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function* days(from, to) {
  const d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end) {
    yield d.toISOString().slice(0, 10).replaceAll('-', '');
    d.setUTCDate(d.getUTCDate() + 1);
  }
}

async function main() {
  const league = arg('league');
  const from = arg('from');
  const to = arg('to');
  const season = arg('season');
  const outDir = arg('out');
  const delayMs = Number(arg('delay-ms', '120'));
  if (!league || !ESPN_GAME_LOG_LEAGUES[league] || !from || !to || !season || !outDir) {
    console.error('usage: node collect-game-logs.mjs --league NCAAM|NCAAW|NCAAF|WNBA|MLS|NWSL|NCAAMSOC|NCAAWSOC --from YYYY-MM-DD --to YYYY-MM-DD --season <label> --out <data/intelligence dir>');
    process.exit(2);
  }
  const cfg = ESPN_GAME_LOG_LEAGUES[league];

  const byId = new Map();
  let requests = 0;
  for (const yyyymmdd of days(from, to)) {
    const url = scoreboardUrl(league, yyyymmdd);
    const res = await fetch(url);
    requests += 1;
    if (!res.ok) throw new Error(`ESPN HTTP ${res.status} for ${url}`);
    const payload = await res.json();
    for (const game of gamesFromScoreboard(payload, league)) {
      if (game.espnId) byId.set(game.espnId, game);
    }
    if (delayMs > 0) await sleep(delayMs);
  }
  const games = [...byId.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));

  const aliases = league === 'MLS'
    ? ODDS_TO_ESPN_MLS_TEAM_ALIASES
    : ALIASED_LEAGUES.has(league) ? ODDS_TO_ESPN_TEAM_ALIASES : null;
  const aggregates = buildAggregatesDoc(games, {
    fileSport: cfg.fileSport,
    seasonLabel: season,
    aliases,
  });

  let calibrationDoc;
  if (cfg.model === 'goals') {
    // Soccer (Wave 3): the goals model + its backtest gate decide.
    // The parameters publish only on a VALIDATED verdict; the
    // validation block is carried verbatim either way, so a failed
    // league's record shows exactly what was tested and why it
    // stays disabled.
    const bt = backtestGoalsModel(games);
    const dates = games.map((g) => g.date).filter(Boolean).sort();
    calibrationDoc = {
      league,
      season,
      source: 'ESPN scoreboard game logs (collect-game-logs.mjs)',
      fitted_at: new Date().toISOString(),
      games: games.length,
      teams: aggregates.summary.teams,
      window: dates.length ? { from: dates[0], to: dates[dates.length - 1] } : null,
      method: bt.validation?.method ?? null,
      calibration: bt.verdict === 'validated' ? { type: 'goals', ...bt.params } : null,
      validation: bt.validation ?? null,
      verdict: bt.verdict,
      reason: bt.reason ?? null,
    };
  } else {
    const fit = fitCalibration(games);
    calibrationDoc = {
      league,
      season,
      source: 'ESPN scoreboard game logs (collect-game-logs.mjs)',
      fitted_at: new Date().toISOString(),
      games: fit.games,
      teams: fit.teams ?? Object.keys(aggregates.weighted_averages).length,
      window: fit.window ?? null,
      raw_margin_sd: fit.rawMarginSd ?? null,
      method: fit.calibration ? fit.method : null,
      calibration: fit.calibration,
      reason: fit.reason ?? null,
    };
  }
  const fit = calibrationDoc;

  const collectedDir = join(outDir, 'collected');
  const aggregatesDir = join(outDir, 'aggregates');
  const modelDir = join(outDir, 'model');
  await mkdir(collectedDir, { recursive: true });
  await mkdir(aggregatesDir, { recursive: true });
  await mkdir(modelDir, { recursive: true });

  const logsPath = join(collectedDir, `game_logs_${league}_${season}.json`);
  await writeFile(logsPath, JSON.stringify({ league, season, source: 'espn-scoreboard', games }, null, 2));
  const aggregatesPath = join(aggregatesDir, `${cfg.fileSport}.json`);
  await writeFile(aggregatesPath, JSON.stringify(aggregates, null, 2));
  const calibrationPath = join(modelDir, `calibration_${league}.json`);
  await writeFile(calibrationPath, JSON.stringify(calibrationDoc, null, 2));

  console.log(
    `${league}: ${requests} requests, ${games.length} completed games, ` +
      `${calibrationDoc.teams} teams; calibration: ${
        fit.calibration?.type === 'goals'
          ? `goals model (${fit.calibration.variant}) — avgGoals ${fit.calibration.avgGoalsPerTeamGame}, homeAdv ${fit.calibration.homeAdvantage}, rho ${fit.calibration.rho}; backtest ${fit.verdict}`
          : fit.calibration
            ? `sigma ${fit.calibration.sigma}, homeEdge ${fit.calibration.homeEdge}, ECS ${fit.calibration.expectedCombinedScore}`
            : `NONE — ${fit.reason}`
      }`
  );
  console.log(`  wrote ${logsPath}`);
  console.log(`  wrote ${aggregatesPath}`);
  console.log(`  wrote ${calibrationPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
