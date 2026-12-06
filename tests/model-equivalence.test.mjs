import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Equivalence proof for the canonical model port (model/PROVENANCE.md):
 * the ported modules and the BetTracker app's originals must return
 * identical outputs on identical inputs. The originals are copied to a
 * temp dir with their extensionless relative imports rewritten for
 * Node ESM (the only difference the port itself carries), then both
 * implementations are exercised over the app's own recorded board
 * fixture and a grid of engine inputs.
 *
 * The Monte Carlo panel is excluded from numeric equality: it draws
 * from Math.random by design in BOTH implementations. Equivalence
 * covers the deterministic path the ledger grades — buildGameModel,
 * buildPriceCells, computePreGameModel.
 */

const APP_SRC = new URL('../../bettracker-app/src/', import.meta.url).pathname;
const PORT = new URL('../model/', import.meta.url).pathname;

const FILES = [
  'utils/leagueConfig.js',
  'utils/predictFlowEngine.js',
  'utils/monteCarloSim.js',
  'utils/modelVersion.js',
  // Wave 3 repair (2026-12-06): boardModel has imported the league
  // registry since Wave 2 and the goals model since Wave 3 — the
  // harness never copied either, so the originals could not load at
  // all (the test was failing on the missing registry module before
  // Wave 3 began; verified against the Wave 2 tip). Both modules
  // are part of the port now and are copied with the rest.
  'utils/leagueRegistry.js',
  'utils/goalsModel.js',
  'services/board/boardEngineInputs.js',
  'services/board/boardModel.js',
];

function rewriteSpecifiers(code) {
  return code.replace(/(from\s+')(\.[^']*?)(')/g, (m, pre, spec, post) =>
    spec.endsWith('.js') || spec.endsWith('.json') ? m : `${pre}${spec}.js${post}`
  );
}

function loadOriginals() {
  const dir = mkdtempSync(join(tmpdir(), 'app-model-originals-'));
  for (const rel of FILES) {
    const dest = join(dir, rel);
    const src = readFileSync(join(APP_SRC, rel), 'utf8');
    const out = rewriteSpecifiers(src);
    cpSync(join(APP_SRC, rel), dest, { force: true });
    writeFileSync(dest, out, 'utf8');
  }
  return dir;
}

function numericLineSet(set) {
  const num = (v) => (typeof v === 'string' ? parseInt(v, 10) : v);
  return {
    bookmaker: set.bookmaker,
    fetchedAt: set.fetchedAt,
    moneyline: set.moneyline ? { home: num(set.moneyline.home), away: num(set.moneyline.away) } : null,
    spread: set.spread ? { line: set.spread.line, home: num(set.spread.home), away: num(set.spread.away) } : null,
    total: set.total ? { line: set.total.line, over: num(set.total.over), under: num(set.total.under) } : null,
  };
}

test('model port: identical outputs to the app originals', async () => {
  const dir = loadOriginals();
  const origBoard = await import(pathToFileURL(join(dir, 'services/board/boardModel.js')).href);
  const origEngine = await import(pathToFileURL(join(dir, 'utils/predictFlowEngine.js')).href);
  const portBoard = await import(pathToFileURL(join(PORT, 'services/board/boardModel.js')).href);
  const portEngine = await import(pathToFileURL(join(PORT, 'utils/predictFlowEngine.js')).href);

  // computePreGameModel over a grid of plausible team inputs.
  // 1.2.14: the grid's injury values are points floats (input schema
  // v2) — including the real San Antonio priced value (26.243) and a
  // negative value proving the engine transports injury unclamped.
  const injuryScenarios = [
    { t1: 0, t2: 0 },
    { t1: 0, t2: 3.5 },
    { t1: 0, t2: 26.243 },
    { t1: -4.0, t2: 2.0 },
  ];
  for (const sport of ['Basketball', 'Football', 'Baseball', 'Hockey']) {
    for (const homeAway of ['home', 'away', 'neutral']) {
      for (const inj of injuryScenarios) {
        const t1 = { name: 'A', ppg: 114, oppPpg: 106, form: 55, rest: 2, injury: inj.t1 };
        const t2 = { name: 'B', ppg: 104, oppPpg: 112, form: 45, rest: 1, injury: inj.t2 };
        assert.deepEqual(
          portEngine.computePreGameModel(t1, t2, homeAway, sport),
          origEngine.computePreGameModel(t1, t2, homeAway, sport),
          `${sport}/${homeAway}/injury ${inj.t1}v${inj.t2}`
        );
      }
    }
  }

  // buildGameModel + buildPriceCells over the app's recorded fixture.
  const fixture = JSON.parse(readFileSync(join(APP_SRC, 'services/board/data/boardFixture.json'), 'utf8'));
  const entry = fixture.board[0];
  const doc = fixture.aggregates[entry.sport];
  const game = {
    id: entry.id,
    gameId: entry.gameId,
    sport: entry.sport,
    league: entry.league,
    homeTeam: entry.home,
    awayTeam: entry.away,
    startTime: entry.startAt,
    startTs: entry.startTs,
  };
  const extras = { home: { restDays: 2 }, away: { restDays: 3 } };
  const origModel = origBoard.buildGameModel(game, doc, extras);
  const portModel = portBoard.buildGameModel(game, doc, extras);
  assert.ok(origModel, 'fixture game must produce a model read');
  assert.deepEqual(portModel, origModel);

  // Second fixture pass (1.2.14): the same game priced from a
  // modelInputs doc — values are the REAL published artifacts'
  // (2026-12-01 edition: Boston/Miami ratings rows; Boston's priced
  // injury entry trimmed to its priced player, whose appliedPoints
  // sum to the entry's pointsLost; Miami's zero entry). Both
  // implementations must produce the identical read, stamps and
  // provenance included.
  const modelInputs = {
    ratings: {
      contract: 'team-ratings',
      v: 1,
      season: '2026-2027',
      generatedAt: '2026-12-01T02:04:40.243Z',
      leagueAvgPtsPer100: 100.093,
      homeCourtPtsPer100: 2.483,
      teams: [
        { team: 'Boston Celtics', offRtg: 99.007, defRtg: 94.976, netRtg: 4.031, tempoPossPerGame: 111.208, games: 20 },
        { team: 'Miami Heat', offRtg: 103.486, defRtg: 102.786, netRtg: 0.7, tempoPossPerGame: 114.788, games: 19 },
      ],
    },
    injuryImpact: {
      contract: 'injury-impact',
      v: 1,
      generatedAt: '2026-12-01T02:05:12.300Z',
      sourceReportTimestamp: '2026-12-01T02:00:00+00:00',
      sourcePlayerValues: { contract: 'player-values', v: 1, generatedAt: '2026-12-01T02:05:12.164Z', season: '2026-2027' },
      teams: [
        {
          team: 'Boston Celtics',
          pointsLost: 5.0064,
          players: [
            { name: 'Paul George', status: 'Out', valuePointsPerGame: 5.0064, appliedPoints: 5.0064, matchedBy: 'id' },
          ],
        },
        { team: 'Miami Heat', pointsLost: 0, players: [] },
      ],
      unmatched: [],
    },
  };
  const v2Extras = { home: { restDays: 2 }, away: { restDays: 3 }, modelInputs };
  const origV2 = origBoard.buildGameModel(game, doc, v2Extras);
  const portV2 = portBoard.buildGameModel(game, doc, v2Extras);
  assert.ok(portV2, 'v2 fixture pass must produce a model read');
  assert.equal(portV2.inputs.team1.inputSource, 'ratings');
  assert.equal(portV2.inputs.team1.injury, 5.0064);
  assert.equal(portV2.inputs.team1.injurySource, 'priced');
  assert.equal(portV2.modelVersion, '2.0');
  assert.equal(portV2.inputSchemaVersion, '2');
  assert.deepEqual(portV2, origV2);

  const lineSet = numericLineSet(entry.lineSets[0]);
  assert.deepEqual(
    portBoard.buildPriceCells(game, lineSet, portModel),
    origBoard.buildPriceCells(game, lineSet, origModel)
  );

  // The gate agrees too: an uncovered matchup is null in both.
  const gated = { ...game, homeTeam: 'No Such Team' };
  assert.equal(portBoard.buildGameModel(gated, doc, extras), null);
  assert.equal(origBoard.buildGameModel(gated, doc, extras), null);

  // Helpers.
  assert.equal(portBoard.fairAmericanPrice(0.918), origBoard.fairAmericanPrice(0.918));
  const schedule = [game, { ...game, id: 'x', startTime: '2026-11-15T00:30:00.000Z' }];
  assert.equal(
    portBoard.restDaysFromSchedule(schedule, game.homeTeam, game.startTime),
    origBoard.restDaysFromSchedule(schedule, game.homeTeam, game.startTime)
  );
});
