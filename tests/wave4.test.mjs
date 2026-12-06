/**
 * League Expansion Wave 4 (BE-05) — feed-side integration + grading.
 *
 * DATA HONESTY: every document and final in this suite is REAL
 * recorded data read from the data branch worktree
 * (~/workspace/sports-feed-data-wt): the published aggregates
 * documents (sanitized exactly as collectAggregates publishes them)
 * and finals from the ESPN game logs Waves 2–3 collected. The only
 * constructed pieces are the envelopes around that data — a feed
 * payload / prediction archive carrying a real fixture, and a
 * results-cache file carrying a real final — because the production
 * editions that would carry them are published by the collector, not
 * stored in this repo. No team, score, or document is invented.
 *
 * Repairs proven here (see model/PROVENANCE.md, Wave 4):
 *   F1. extractPredictions resolved aggregates by display sport only,
 *       so no Wave 2 league or MLS ever carried a model read into the
 *       grading stream (NCAAM would have priced against the NBA doc).
 *       Resolution now mirrors the app: league key → sport → registry
 *       id. Goals reads also archive drawProb.
 *   F2. gradeSelections graded a drawn soccer final as a push for a
 *       home moneyline pick; soccer's three-way market makes it a
 *       loss — the same rule the app's settlement applies (R2).
 *   F3. fetch-results had no ESPN paths for the expansion leagues, so
 *       their finals never entered the results cache grading reads.
 *       Paths + defaults now cover them — including NCAA men's
 *       soccer, whose finals accumulate for grading history while its
 *       predictions stay disabled (the Grading test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync, mkdirSync, writeFileSync, readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { extractPredictions } from '../predictions.mjs';
import { sanitizeAggregatesDoc } from '../aggregates.mjs';
import { runGrading, gradeSelections } from '../grading/run.mjs';
import { loadLedger } from '../grading/store.mjs';
import { loadResults, findResult } from '../grading/results.mjs';
import { finalsFromEspnScoreboard } from '../grading/fetch-results.mjs';
import { buildGameModel } from '../model/services/board/boardModel.js';

const DATA = fileURLToPath(new URL('../../sports-feed-data-wt/data/intelligence', import.meta.url));
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));
const publishedDoc = (name) => sanitizeAggregatesDoc(readJson(join(DATA, 'aggregates', `${name}.json`)));

const MLS_DOC = publishedDoc('mls');
const NCAAM_DOC = publishedDoc('ncaam');
const NBA_DOC = publishedDoc('basketball');
const MENS_DOC = publishedDoc('ncaa-mens-soccer');

const mlsLogs = readJson(join(DATA, 'collected', 'game_logs_MLS_2026.json')).games;
const mlsDraw = mlsLogs[0]; // 2026-02-21 St. Louis CITY SC 1–1 Charlotte FC
const ncaamLogs = readJson(join(DATA, 'collected', 'game_logs_NCAAM_2026-2027.json')).games;
const ncaamFinal = ncaamLogs.find(
  (g) => g.homeTeam === 'Grambling Tigers' && g.awayTeam === 'Northern Illinois Huskies',
);
const mensLogs = readJson(join(DATA, 'collected', 'game_logs_NCAAMSOC_2026.json')).games;
const mensFinal = mensLogs.find(
  (g) => g.homeTeam === 'Butler' && g.awayTeam === 'Northern Illinois',
);

const boardEntry = (g, sport, league) => ({
  id: `w4-${league}-${g.espnId}`,
  gameId: g.espnId,
  sport,
  league,
  home: g.homeTeam,
  away: g.awayTeam,
  startAt: new Date(g.date).toISOString(),
  startTs: Date.parse(g.date),
  lineSets: [],
});

test('F1: extractPredictions prices an NCAAM game from the NCAAM document, not the NBA one', () => {
  const archive = extractPredictions({
    generatedAt: '2026-11-01T12:00:00.000Z',
    board: [boardEntry(ncaamFinal, 'Basketball', 'NCAAM')],
    // Both documents published, as production carries them: the NBA
    // doc under its sport key, the NCAAM doc under its league key.
    aggregates: { Basketball: NBA_DOC, NCAAM: NCAAM_DOC },
    picks: [],
  });
  const game = archive.games[0];
  assert.ok(game.model, 'the NCAAM game carries a model read');
  assert.ok(game.model.homeWinProb > 0 && game.model.homeWinProb < 1);
  // The read is the NCAAM document's own: recomputed directly, equal.
  const direct = buildGameModel(
    { id: game.id, gameId: game.gameId, sport: 'Basketball', league: 'NCAAM', homeTeam: ncaamFinal.homeTeam, awayTeam: ncaamFinal.awayTeam, startTime: game.startAt },
    NCAAM_DOC, {},
  );
  assert.equal(game.model.homeWinProb, direct.homeWinProb);
});

test('F1: extractPredictions prices an MLS game from the league document and archives the full three-way read', () => {
  const archive = extractPredictions({
    generatedAt: '2026-02-20T12:00:00.000Z',
    board: [boardEntry(mlsDraw, 'Soccer', 'MLS')],
    aggregates: { MLS: MLS_DOC },
    picks: [],
  });
  const game = archive.games[0];
  assert.ok(game.model, 'the MLS game carries a model read');
  assert.ok(typeof game.model.drawProb === 'number' && game.model.drawProb > 0,
    'the draw probability is archived with the read');
  const sum = game.model.homeWinProb + game.model.awayWinProb + game.model.drawProb;
  assert.ok(Math.abs(sum - 1) < 1e-9, `three-way probabilities sum to 1 (got ${sum})`);
});

test('Failed-model (feed): an NCAA men\'s soccer game gets NO model read, even with its full real document', () => {
  const archive = extractPredictions({
    generatedAt: '2026-08-19T12:00:00.000Z',
    board: [boardEntry(mensFinal, 'Soccer', 'ncaa-mens-soccer')],
    aggregates: { 'ncaa-mens-soccer': MENS_DOC },
    picks: [],
  });
  assert.equal(archive.games[0].model, null,
    'the canonical port refuses the read — nothing gradable is ever archived for the league');
  assert.equal(archive.games[0].aggregatesPresent, true,
    'the document WAS present — the refusal is the validation gate, not missing data');
});

function gradingFixture() {
  const root = mkdtempSync(join(tmpdir(), 'w4-grading-root-'));
  const predictionsRoot = mkdtempSync(join(tmpdir(), 'w4-predictions-'));
  const editionA = extractPredictions({
    generatedAt: '2026-02-20T12:00:00.000Z',
    board: [boardEntry(mlsDraw, 'Soccer', 'MLS')],
    aggregates: { MLS: MLS_DOC },
    picks: [],
  });
  writeFileSync(join(predictionsRoot, 'feed-2026-02-20.json'), JSON.stringify(editionA));
  const editionB = extractPredictions({
    generatedAt: '2026-11-01T12:00:00.000Z',
    board: [boardEntry(ncaamFinal, 'Basketball', 'NCAAM')],
    aggregates: { Basketball: NBA_DOC, NCAAM: NCAAM_DOC },
    picks: [],
  });
  writeFileSync(join(predictionsRoot, 'feed-2026-11-01.json'), JSON.stringify(editionB));
  const resultsDir = join(root, 'data', 'grades', 'results');
  mkdirSync(resultsDir, { recursive: true });
  const cacheFile = (sport, month, g) => writeFileSync(
    join(resultsDir, `espn-${sport}-${month}.json`),
    JSON.stringify({
      source: 'espn-fallback', sport, month, fetchedAt: '2026-12-06T00:00:00.000Z',
      games: [{
        sport, date: new Date(g.date).toISOString(), home: g.homeTeam, away: g.awayTeam,
        homeScore: g.homeScore, awayScore: g.awayScore,
      }],
    }),
  );
  cacheFile('MLS', '2026-02', mlsDraw);
  cacheFile('NCAAM', '2026-11', ncaamFinal);
  cacheFile('ncaa-mens-soccer', '2026-08', mensFinal);
  return { root, predictionsRoot };
}

test('Grading: real expansion-league finals grade end-to-end; a drawn soccer final is a LOSS for the home moneyline pick', async () => {
  const { root, predictionsRoot } = gradingFixture();
  const now = new Date('2026-12-06T12:00:00.000Z');
  const summary = await runGrading({ root, predictionsRoot, now });
  assert.ok(summary.appended >= 2, `records appended (got ${summary.appended})`);
  const { records } = loadLedger(root);
  const all = [...records.values()];
  const mls = all.find((r) => r.source === 'app-model' && r.league === 'MLS');
  assert.ok(mls, 'an MLS app-model grade exists');
  assert.equal(mls.result, 'loss',
    'St. Louis CITY SC vs Charlotte FC finished 1–1 — a three-way moneyline home pick loses on a draw');
  const mlsArchiveGame = JSON.parse(readFileSync(join(predictionsRoot, 'feed-2026-02-20.json'), 'utf8')).games[0];
  assert.equal(mls.modelProb, mlsArchiveGame.model.homeWinProb,
    'the graded probability is the archived read, not a reconstruction');
  const ncaam = all.find((r) => r.source === 'app-model' && r.league === 'NCAAM');
  assert.ok(ncaam, 'an NCAAM app-model grade exists');
  assert.equal(ncaam.result, 'win', 'Grambling beat Northern Illinois 89–87 in the real final');
  const rerun = await runGrading({ root, predictionsRoot, now });
  assert.equal(rerun.appended, 0, 'a second run appends nothing (idempotent ledger)');
});

test('Grading: NCAA men\'s soccer finals accumulate in the results layer while producing zero grades', async () => {
  const { root, predictionsRoot } = gradingFixture();
  const results = loadResults(root);
  const found = findResult(results, {
    sport: 'ncaa-mens-soccer',
    startAt: new Date(mensFinal.date).toISOString(),
    home: mensFinal.homeTeam,
    away: mensFinal.awayTeam,
  });
  assert.ok(found, 'the real men\'s final (Butler 0–2 Northern Illinois) is indexed for grading');
  assert.equal(found.homeScore, mensFinal.homeScore);
  assert.equal(found.awayScore, mensFinal.awayScore);
  const now = new Date('2026-12-06T12:00:00.000Z');
  await runGrading({ root, predictionsRoot, now });
  const { records } = loadLedger(root);
  const mens = [...records.values()].filter(
    (r) => r.league === 'ncaa-mens-soccer' || r.sport === 'ncaa-mens-soccer',
  );
  assert.equal(mens.length, 0,
    'results accumulate, but no prediction record for the league can exist — accumulation never activates the model');
});

test('F3: the ESPN scoreboard parser stamps finals with the caller\'s league identity', () => {
  const payload = {
    events: [{
      date: new Date(mensFinal.date).toISOString(),
      status: { type: { completed: true } },
      competitions: [{
        competitors: [
          { homeAway: 'home', score: String(mensFinal.homeScore), team: { displayName: mensFinal.homeTeam } },
          { homeAway: 'away', score: String(mensFinal.awayScore), team: { displayName: mensFinal.awayTeam } },
        ],
      }],
    }],
  };
  const finals = finalsFromEspnScoreboard(payload, 'ncaa-mens-soccer');
  assert.equal(finals.length, 1);
  assert.equal(finals[0].sport, 'ncaa-mens-soccer');
  assert.equal(finals[0].homeScore, mensFinal.homeScore);
});

test('F3: fetch-results carries an ESPN path for every expansion league and fetches them by default', () => {
  const source = readFileSync(new URL('../grading/fetch-results.mjs', import.meta.url), 'utf8');
  for (const path of [
    'basketball/mens-college-basketball',
    'basketball/womens-college-basketball',
    'football/college-football',
    'basketball/wnba',
    'soccer/usa.1',
    'soccer/usa.nwsl',
    'soccer/usa.ncaa.m.1',
    'soccer/usa.ncaa.w.1',
  ]) {
    assert.ok(source.includes(path), `ESPN path present: ${path}`);
  }
  assert.ok(source.includes("'ncaa-mens-soccer'"),
    'men\'s soccer is in the default fetch set — its finals accumulate by default');
});
