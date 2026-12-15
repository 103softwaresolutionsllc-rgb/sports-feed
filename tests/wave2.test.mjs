/**
 * Unit tests for League Expansion Wave 2 (2026-12-06):
 *   - espnScoreboard.mjs — ESPN scoreboard payloads → completed-game
 *     records for NCAAM / NCAAW / NCAAF / WNBA.
 *   - gameLogModel.mjs — game logs → Engine-shaped aggregates + the
 *     SRS calibration fit (validated on synthetic data with KNOWN
 *     parameters, plus the honesty gates: thin samples and one-off
 *     opponents can never carry a fit).
 *   - oddsapi.mjs league layer — per-league sweep plan, season
 *     windows, the credit projection (the acceptance math: every
 *     month fits the shared 500-credit pool with headroom), the
 *     boardMeta migration, and league board mapping.
 *   - aggregates.mjs — league-keyed documents publish alongside the
 *     sport-keyed ones; MLS publishes none (goals-model-gated).
 *
 * All transport is injected or fixture-based: no live calls.
 * Run: node --test tests/wave2.test.mjs
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ESPN_GAME_LOG_LEAGUES,
  gamesFromScoreboard,
  scoreboardUrl,
  espnNcaawBoardGames,
  espnGameToNcaawBoard,
} from '../espnScoreboard.mjs';
import { collectEspnNcaaw } from '../collector.mjs';
import { buildAggregatesDoc, fitCalibration, teamAverages } from '../gameLogModel.mjs';
import {
  LEGACY_ODDS_LEAGUES,
  ODDS_API_LEAGUES,
  boardEntryToSlateItem,
  leagueFetchedAtFromMeta,
  leagueInSeason,
  leagueSweepPlan,
  oddsApiGameToBoard,
  oddsApiGameToBoardForLeague,
  projectedMonthlyCredits,
} from '../oddsapi.mjs';
import { AGGREGATES_LEAGUE_MAP, collectAggregates } from '../aggregates.mjs';

// ---------------------------------------------------------------------
// espnScoreboard
// ---------------------------------------------------------------------

function espnEvent({ id, home, away, hs, as_, completed = true, neutral = false }) {
  return {
    id,
    date: '2026-12-05T22:30Z',
    competitions: [
      {
        id,
        neutralSite: neutral,
        status: { type: { completed } },
        competitors: [
          { homeAway: 'home', score: String(hs), team: { displayName: home } },
          { homeAway: 'away', score: String(as_), team: { displayName: away } },
        ],
      },
    ],
  };
}

test('scoreboardUrl: D1 basketball carries groups=50, FBS carries groups=80, WNBA none', () => {
  assert.match(scoreboardUrl('NCAAM', '20261205'), /mens-college-basketball\/scoreboard\?dates=20261205&groups=50/);
  assert.match(scoreboardUrl('NCAAW', '20261205'), /womens-college-basketball\/scoreboard\?dates=20261205&groups=50/);
  assert.match(scoreboardUrl('NCAAF', '20261128'), /college-football\/scoreboard\?dates=20261128&groups=80/);
  assert.doesNotMatch(scoreboardUrl('WNBA', '20260715'), /groups=/);
  // Wave 3 update (2026-12-06, dated disclosure): this pin originally
  // asserted scoreboardUrl('NWSL', …) throws — NWSL was not a
  // game-log league in Wave 2. Wave 3 enrolls NWSL (and the other
  // soccer leagues) as goals-model leagues; the unknown-league throw
  // is now pinned in tests/wave3.test.mjs against 'EPL'.
});

test('gamesFromScoreboard: completed games only, scores as numbers, neutral flag kept', () => {
  const payload = {
    events: [
      espnEvent({ id: '1', home: 'Houston Cougars', away: 'Texas State Bobcats', hs: 73, as_: 51 }),
      espnEvent({ id: '2', home: 'Duke Blue Devils', away: 'Kansas Jayhawks', hs: 0, as_: 0, completed: false }),
      espnEvent({ id: '3', home: 'UConn Huskies', away: 'South Carolina Gamecocks', hs: 80, as_: 77, neutral: true }),
      { id: '4', competitions: [] },
    ],
  };
  const games = gamesFromScoreboard(payload, 'NCAAM');
  assert.equal(games.length, 2);
  assert.deepEqual(games[0], {
    league: 'NCAAM', espnId: '1', date: '2026-12-05T22:30Z',
    homeTeam: 'Houston Cougars', awayTeam: 'Texas State Bobcats',
    homeScore: 73, awayScore: 51, neutralSite: false,
  });
  assert.equal(games[1].neutralSite, true);
});

// ---------------------------------------------------------------------
// gameLogModel
// ---------------------------------------------------------------------

test('teamAverages: overall + home/away splits are per-team means', () => {
  const games = [
    { homeTeam: 'A', awayTeam: 'B', homeScore: 80, awayScore: 70 },
    { homeTeam: 'B', awayTeam: 'A', homeScore: 90, awayScore: 85 },
  ];
  const avg = teamAverages(games);
  assert.equal(avg.A.points_for_per_game, 82.5);
  assert.equal(avg.A.points_against_per_game, 80);
  assert.equal(avg.A.home_points_for_per_game, 80);
  assert.equal(avg.A.away_points_for_per_game, 85);
  assert.equal(avg.B.home_points_against_per_game, 85);
});

test('buildAggregatesDoc: verified aliases add provider spellings for the same record', () => {
  const games = [
    { homeTeam: 'Indiana State Sycamores', awayTeam: 'Team B', homeScore: 80, awayScore: 70, date: '2026-11-03T00:00Z' },
    { homeTeam: 'Team B', awayTeam: 'Indiana State Sycamores', homeScore: 90, awayScore: 85, date: '2026-11-04T00:00Z' },
  ];
  const doc = buildAggregatesDoc(games, {
    fileSport: 'ncaam', seasonLabel: '2026-2027',
    aliases: { 'Indiana St Sycamores': 'Indiana State Sycamores', 'Ghost St Ghosts': 'No Such Team' },
  });
  assert.deepEqual(doc.weighted_averages['Indiana St Sycamores'], doc.weighted_averages['Indiana State Sycamores']);
  assert.equal(doc.weighted_averages['Ghost St Ghosts'], undefined, 'an alias for an absent team adds nothing');
  assert.equal(doc.summary.teams, 2, 'the summary counts canonical teams only');
});

test('buildAggregatesDoc: Engine shape, one season held, weighted == averages', () => {
  const games = [
    { homeTeam: 'A', awayTeam: 'B', homeScore: 80, awayScore: 70, date: '2026-11-03T00:00Z' },
    { homeTeam: 'B', awayTeam: 'A', homeScore: 90, awayScore: 85, date: '2026-11-04T00:00Z' },
  ];
  const doc = buildAggregatesDoc(games, { fileSport: 'ncaam', seasonLabel: '2026-2027' });
  assert.equal(doc.summary.sport, 'ncaam');
  assert.deepEqual(doc.summary.seasons_held, ['2026-2027']);
  assert.equal(doc.summary.teams, 2);
  assert.deepEqual(doc.weighted_averages, doc.averages);
});

/** Deterministic PRNG (mulberry32) so the synthetic league is stable. */
function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function syntheticLeague({ teams = 30, rounds = 6, trueSigma = 11, trueHomeEdge = 3, seed = 42 } = {}) {
  const rand = prng(seed);
  // Sum of 4 uniforms has SD ≈ 0.577; scale it onto the target sigma.
  const gauss = () => (rand() + rand() + rand() + rand() - 2) * trueSigma * 1.732;
  const ratings = Array.from({ length: teams }, (_, i) => (i - teams / 2) * 0.8);
  const games = [];
  for (let r = 0; r < rounds; r += 1) {
    for (let h = 0; h < teams; h += 1) {
      const a = (h + r + 1) % teams;
      if (a === h) continue;
      const margin = trueHomeEdge + ratings[h] - ratings[a] + gauss();
      const total = 145 + (rand() - 0.5) * 10;
      games.push({
        homeTeam: `Team ${h}`, awayTeam: `Team ${a}`,
        homeScore: Math.round((total + margin) / 2), awayScore: Math.round((total - margin) / 2),
        date: '2026-11-10T00:00Z', neutralSite: false,
      });
    }
  }
  return games;
}

test('fitCalibration: recovers known sigma / home edge from synthetic games', () => {
  const games = syntheticLeague({});
  const fit = fitCalibration(games);
  assert.ok(fit.calibration, fit.reason || 'expected a fit');
  assert.ok(Math.abs(fit.calibration.sigma - 11) < 1.2, `sigma ${fit.calibration.sigma}`);
  assert.ok(Math.abs(fit.calibration.homeEdge - 3) < 0.8, `homeEdge ${fit.calibration.homeEdge}`);
  assert.ok(Math.abs(fit.calibration.expectedCombinedScore - 145) < 4);
  assert.equal(fit.teams, 30);
});

test('fitCalibration: a thin sample is refused, with the reason — never a borrowed number', () => {
  const games = syntheticLeague({}).slice(0, 40);
  const fit = fitCalibration(games);
  assert.equal(fit.calibration, null);
  assert.match(fit.reason, /only \d+ games between teams/);
});

test('fitCalibration: one-off opponents cannot carry the fit (eligibility filter)', () => {
  const core = syntheticLeague({});
  // 300 extra games, each involving a school that appears exactly once.
  const oneOffs = [];
  for (let i = 0; i < 300; i += 1) {
    oneOffs.push({
      homeTeam: 'Team 1', awayTeam: `One-Off ${i}`,
      homeScore: 95, awayScore: 40, date: '2026-11-11T00:00Z', neutralSite: false,
    });
  }
  const withNoise = fitCalibration([...core, ...oneOffs]);
  const clean = fitCalibration(core);
  assert.ok(withNoise.calibration && clean.calibration);
  // The one-off blowouts are excluded from the fit set entirely.
  assert.equal(withNoise.games, clean.games);
  assert.ok(Math.abs(withNoise.calibration.sigma - clean.calibration.sigma) < 0.01);
});

// ---------------------------------------------------------------------
// oddsapi league layer
// ---------------------------------------------------------------------

test('ODDS_API_LEAGUES: the ten sweep leagues carry the registry provider keys', () => {
  const keys = {
    NBA: 'basketball_nba', NCAAM: 'basketball_ncaab', NCAAW: 'basketball_wncaab',
    WNBA: 'basketball_wnba', NFL: 'americanfootball_nfl', NCAAF: 'americanfootball_ncaaf',
    MLB: 'baseball_mlb', NHL: 'icehockey_nhl', MLS: 'soccer_usa_mls', UFC: 'mma_mixed_martial_arts',
  };
  for (const [league, sportKey] of Object.entries(keys)) {
    assert.equal(ODDS_API_LEAGUES[league]?.sportKey, sportKey, league);
  }
  // h2h-only is preserved as the completeness rule: team leagues sweep
  // all three markets (cost 3), UFC stays h2h-only (cost 1).
  assert.deepEqual(ODDS_API_LEAGUES.NCAAM.markets, ['h2h', 'spreads', 'totals']);
  assert.deepEqual(ODDS_API_LEAGUES.UFC.markets, ['h2h']);
});

test('leagueInSeason: December — WNBA and MLB out, MLS in until Dec 10, bowls in', () => {
  const dec6 = Date.parse('2026-12-06T12:00:00Z');
  assert.equal(leagueInSeason('WNBA', dec6), false);
  assert.equal(leagueInSeason('MLB', dec6), false);
  assert.equal(leagueInSeason('MLS', dec6), true);
  assert.equal(leagueInSeason('MLS', Date.parse('2026-12-11T12:00:00Z')), false);
  assert.equal(leagueInSeason('NCAAF', dec6), true);
  assert.equal(leagueInSeason('NCAAM', dec6), true);
  assert.equal(leagueInSeason('UFC', dec6), true);
  const may = Date.parse('2027-05-10T12:00:00Z');
  assert.equal(leagueInSeason('WNBA', may), true);
  assert.equal(leagueInSeason('NCAAF', may), false);
});

const DEC6 = Date.parse('2026-12-06T12:00:00Z');

test('leagueSweepPlan: first run — in-season leagues due, offseason leagues never called', () => {
  const plan = leagueSweepPlan({ nowMs: DEC6, priorMeta: null, creditsRemaining: 480 });
  assert.deepEqual(new Set(plan.outOfSeason), new Set(['WNBA', 'MLB']));
  assert.ok(plan.due.includes('NCAAM') && plan.due.includes('NCAAF') && plan.due.includes('NBA'));
  assert.ok(!plan.due.includes('WNBA'));
  assert.equal(plan.lowCredits, false);
});

test('leagueSweepPlan: a league swept an hour ago carries; the floor blocks everything', () => {
  const priorMeta = {
    oddsApiLeaguesFetchedAt: { NCAAM: new Date(DEC6 - 60 * 60 * 1000).toISOString() },
  };
  const plan = leagueSweepPlan({ nowMs: DEC6, priorMeta, creditsRemaining: 480 });
  assert.ok(plan.carriedLeagues.includes('NCAAM'));
  assert.ok(plan.due.includes('NBA'));
  const broke = leagueSweepPlan({ nowMs: DEC6, priorMeta: null, creditsRemaining: 30 });
  assert.equal(broke.lowCredits, true);
  assert.deepEqual(broke.due, []);
});

test('leagueSweepPlan: the re-priced gates (2026-12-15) — NBA due at 24h, NCAAM/NHL carried until 30h', () => {
  const H = 60 * 60 * 1000;
  assert.equal(ODDS_API_LEAGUES.NBA.intervalMs, 24 * H);
  assert.equal(ODDS_API_LEAGUES.NCAAM.intervalMs, 30 * H);
  assert.equal(ODDS_API_LEAGUES.NHL.intervalMs, 30 * H);
  const priorMeta = {
    oddsApiLeaguesFetchedAt: {
      NBA: new Date(DEC6 - 25 * H).toISOString(),
      NCAAM: new Date(DEC6 - 25 * H).toISOString(),
      NHL: new Date(DEC6 - 31 * H).toISOString(),
    },
  };
  const plan = leagueSweepPlan({ nowMs: DEC6, priorMeta, creditsRemaining: 480 });
  assert.ok(plan.due.includes('NBA'), 'NBA swept 25h ago is past its 24h gate');
  assert.ok(plan.carriedLeagues.includes('NCAAM'), 'NCAAM swept 25h ago is inside its 30h gate');
  assert.ok(plan.due.includes('NHL'), 'NHL swept 31h ago is past its 30h gate');
});

test('leagueFetchedAtFromMeta: legacy leagues inherit their sport stamp; expansion leagues do not', () => {
  const stamp = '2026-12-05T10:00:00.000Z';
  const byLeague = leagueFetchedAtFromMeta({
    oddsApiSportsFetchedAt: { basketball_nba: stamp },
  });
  assert.equal(byLeague.NBA, Date.parse(stamp));
  assert.equal(byLeague.NCAAM, undefined);
});

test('leagueSweepPlan: NCAAW is retired from the Odds plan entirely (fix c)', () => {
  const plan = leagueSweepPlan({ nowMs: DEC6, priorMeta: null, creditsRemaining: 480 });
  assert.ok(!plan.due.includes('NCAAW'));
  assert.ok(!plan.carriedLeagues.includes('NCAAW'));
  assert.ok(!plan.outOfSeason.includes('NCAAW'));
  const dec = projectedMonthlyCredits(Date.parse('2026-12-15T12:00:00Z'));
  assert.equal(dec.byLeague.NCAAW, 0, 'the phantom wncaab sweep spends nothing');
});

// A minimal ESPN womens-college-basketball scoreboard event in the
// shape the live endpoint returns.
function wbbEvent(id, date, state, home, away) {
  return {
    id, date,
    status: { type: { state, completed: state === 'post' } },
    competitions: [{
      status: { type: { state, completed: state === 'post' } },
      competitors: [
        { homeAway: 'home', team: { displayName: home } },
        { homeAway: 'away', team: { displayName: away } },
      ],
    }],
  };
}

test('espnNcaawBoardGames + espnGameToNcaawBoard: fixtures publish with empty lineSets; finals slate-only', () => {
  const payload = {
    events: [
      wbbEvent('401857691', '2026-12-16T00:00:00Z', 'pre', 'UConn Huskies', 'South Carolina Gamecocks'),
      wbbEvent('401857700', '2026-12-15T11:00:00Z', 'in', 'LSU Tigers', 'Texas Longhorns'),
      wbbEvent('401857650', '2026-12-15T03:00:00Z', 'post', 'Iowa Hawkeyes', 'Nebraska Cornhuskers'),
      { id: 'broken', date: 'not-a-date', competitions: [] },
    ],
  };
  const games = espnNcaawBoardGames(payload);
  assert.equal(games.length, 3, 'the malformed event is skipped, never repaired');
  const mapped = games.map((g) => espnGameToNcaawBoard(g, '2026-12-15T12:00:00.000Z'));
  const pre = mapped[0];
  assert.equal(pre.entry.league, 'NCAAW');
  assert.equal(pre.entry.sport, 'Basketball');
  assert.deepEqual(pre.entry.lineSets, []);
  assert.equal(pre.entry.source, 'espn-scoreboard');
  assert.equal(pre.entry.id, 'espn-board-NCAAW-401857691');
  assert.equal(pre.slateItem.status, 'upcoming');
  assert.equal(mapped[1].slateItem.status, 'live');
  assert.ok(mapped[1].entry, 'a live game is on the board');
  assert.equal(mapped[2].entry, null, 'a final never joins the board');
  assert.equal(mapped[2].slateItem.status, 'final');
});

test('collectEspnNcaaw: window fetch maps the board; a failure carries the prior ESPN entries', async () => {
  const nowMs = Date.parse('2026-12-15T12:00:00Z');
  const payload = {
    events: [wbbEvent('401857691', '2026-12-16T00:00:00Z', 'pre', 'UConn Huskies', 'South Carolina Gamecocks')],
  };
  const okFetch = async () => ({ ok: true, status: 200, json: async () => payload });
  const layer = await collectEspnNcaaw(null, nowMs, okFetch);
  assert.equal(layer.note, null);
  assert.equal(layer.entries.length, 1, 'the same event on three day fetches dedupes to one entry');
  assert.equal(layer.entries[0].league, 'NCAAW');

  const priorFeed = { board: [...layer.entries] };
  const failFetch = async () => { throw new Error('network down'); };
  const degraded = await collectEspnNcaaw(priorFeed, nowMs + 60 * 1000, failFetch);
  assert.ok(degraded.note?.includes('network down'));
  assert.equal(degraded.entries.length, 1, 'the prior ESPN entry carries over');
  assert.equal(degraded.slateItems[0].status, 'upcoming');

  let called = false;
  const june = await collectEspnNcaaw(null, Date.parse('2027-06-15T12:00:00Z'), async () => {
    called = true;
    return okFetch();
  });
  assert.deepEqual(june.entries, []);
  assert.equal(called, false, 'out of season: no ESPN calls at all');
});

test('projectedMonthlyCredits: every month of 2027 fits the shared 500 pool with headroom', () => {
  for (let month = 0; month < 12; month += 1) {
    const { total } = projectedMonthlyCredits(Date.UTC(2027, month, 15));
    assert.ok(total <= 400, `2027-${month + 1}: ${total} projected credits leaves <100 headroom`);
  }
  const dec = projectedMonthlyCredits(Date.parse('2026-12-15T12:00:00Z'));
  assert.ok(dec.total > 250 && dec.total <= 400, `December projection ${dec.total}`);
  assert.equal(dec.byLeague.WNBA, 0);
  assert.equal(dec.byLeague.MLB, 0);
  assert.ok(dec.byLeague.NCAAM > 50, 'NCAAM sweeps through December');
});

// A complete-book Odds API game payload (DraftKings carries all three
// markets complete), in the fixture shape the provider returns.
function oddsGame({ id, home, away }) {
  const book = (key, title) => ({
    key, title, last_update: '2026-12-06T11:58:00Z',
    markets: [
      { key: 'h2h', outcomes: [{ name: home, price: -140 }, { name: away, price: 120 }] },
      { key: 'spreads', outcomes: [{ name: home, point: -3.5, price: -110 }, { name: away, point: 3.5, price: -110 }] },
      { key: 'totals', outcomes: [{ name: 'Over', point: 145.5, price: -110 }, { name: 'Under', point: 145.5, price: -110 }] },
    ],
  });
  return {
    id, sport_key: 'basketball_ncaab', commence_time: '2026-12-07T00:00:00Z',
    home_team: home, away_team: away, bookmakers: [book('draftkings', 'DraftKings')],
  };
}

test('oddsApiGameToBoardForLeague: a college game publishes under its league, sharing the display sport', () => {
  const mapped = oddsApiGameToBoardForLeague(
    oddsGame({ id: 'g1', home: 'Houston Cougars', away: 'Kansas Jayhawks' }), 'NCAAM', '2026-12-06T12:00:00Z'
  );
  assert.ok(mapped);
  assert.equal(mapped.entry.sport, 'Basketball');
  assert.equal(mapped.entry.league, 'NCAAM');
  assert.equal(mapped.entry.id, 'apisp-board-NCAAM-g1');
  assert.equal(mapped.slateItem.id, 'apisp-slate-NCAAM-g1');
  assert.equal(mapped.slateItem.sportLabel, 'NCAAM');
  assert.equal(mapped.entry.lineSets[0].spread.line, -3.5);
});

// A game whose single book carries only the named markets (the
// college reality: most books post a moneyline and one line market,
// rarely all three).
function oddsGamePartial({ id, home, away, marketKeys, bookKey = 'draftkings', bookTitle = 'DraftKings' }) {
  const all = {
    h2h: (h, a) => ({ key: 'h2h', outcomes: [{ name: h, price: -140 }, { name: a, price: 120 }] }),
    spreads: (h, a) => ({ key: 'spreads', outcomes: [{ name: h, point: -3.5, price: -110 }, { name: a, point: 3.5, price: -110 }] }),
    totals: () => ({ key: 'totals', outcomes: [{ name: 'Over', point: 145.5, price: -110 }, { name: 'Under', point: 145.5, price: -110 }] }),
  };
  return {
    id, sport_key: 'basketball_ncaab', commence_time: '2026-12-07T00:00:00Z',
    home_team: home, away_team: away,
    bookmakers: [{
      key: bookKey, title: bookTitle, last_update: '2026-12-06T11:58:00Z',
      markets: marketKeys.map((k) => all[k](home, away)),
    }],
  };
}

test('partialMarkets (fix b): a college game with moneyline + spread but no total publishes, total null', () => {
  const mapped = oddsApiGameToBoardForLeague(
    oddsGamePartial({ id: 'p1', home: 'Houston Cougars', away: 'Kansas Jayhawks', marketKeys: ['h2h', 'spreads'] }),
    'NCAAM', '2026-12-06T12:00:00Z'
  );
  assert.ok(mapped);
  const set = mapped.entry.lineSets[0];
  assert.equal(set.bookmaker, 'DraftKings');
  assert.ok(set.moneyline && set.spread);
  assert.equal(set.spread.line, -3.5);
  assert.equal(set.total, null);
});

test('partialMarkets (fix b): moneyline + total publishes with spread null; moneyline alone still drops', () => {
  const withTotal = oddsApiGameToBoardForLeague(
    oddsGamePartial({ id: 'p2', home: 'Duke Blue Devils', away: 'UNC Tar Heels', marketKeys: ['h2h', 'totals'] }),
    'NCAAM', '2026-12-06T12:00:00Z'
  );
  assert.ok(withTotal);
  assert.equal(withTotal.entry.lineSets[0].spread, null);
  assert.equal(withTotal.entry.lineSets[0].total.line, 145.5);
  const mlOnly = oddsApiGameToBoardForLeague(
    oddsGamePartial({ id: 'p3', home: 'Duke Blue Devils', away: 'UNC Tar Heels', marketKeys: ['h2h'] }),
    'NCAAM', '2026-12-06T12:00:00Z'
  );
  assert.equal(mlOnly, null);
});

test('partialMarkets (fix b): a complete book still beats a partial preferred book', () => {
  const game = oddsGamePartial({
    id: 'p4', home: 'Houston Cougars', away: 'Kansas Jayhawks', marketKeys: ['h2h', 'spreads'],
  });
  // Add a complete non-preference book AFTER the partial DraftKings.
  game.bookmakers.push({
    key: 'bovada', title: 'Bovada', last_update: '2026-12-06T11:58:00Z',
    markets: [
      { key: 'h2h', outcomes: [{ name: 'Houston Cougars', price: -135 }, { name: 'Kansas Jayhawks', price: 115 }] },
      { key: 'spreads', outcomes: [{ name: 'Houston Cougars', point: -3, price: -110 }, { name: 'Kansas Jayhawks', point: 3, price: -110 }] },
      { key: 'totals', outcomes: [{ name: 'Over', point: 144.5, price: -110 }, { name: 'Under', point: 144.5, price: -110 }] },
    ],
  });
  const mapped = oddsApiGameToBoardForLeague(game, 'NCAAM', '2026-12-06T12:00:00Z');
  assert.ok(mapped);
  assert.equal(mapped.entry.lineSets[0].bookmaker, 'Bovada');
  assert.equal(mapped.entry.lineSets[0].total.line, 144.5);
});

test('partialMarkets (fix b): the pro leagues keep the strict rule — an NBA partial-only game drops', () => {
  const mapped = oddsApiGameToBoardForLeague(
    oddsGamePartial({ id: 'p5', home: 'Los Angeles Lakers', away: 'Boston Celtics', marketKeys: ['h2h', 'spreads'] }),
    'NBA', '2026-12-06T12:00:00Z'
  );
  assert.equal(mapped, null);
});

test('oddsApiGameToBoardForLeague: legacy league ids keep the sport-keyed scheme', () => {
  const game = oddsGame({ id: 'g2', home: 'Los Angeles Lakers', away: 'Boston Celtics' });
  const viaLeague = oddsApiGameToBoardForLeague(game, 'NBA', '2026-12-06T12:00:00Z');
  const viaSport = oddsApiGameToBoard(game, 'Basketball', '2026-12-06T12:00:00Z');
  assert.equal(viaLeague.entry.id, 'apisp-board-Basketball-g2');
  assert.deepEqual(viaLeague.entry, viaSport.entry);
  assert.deepEqual(LEGACY_ODDS_LEAGUES, ['NBA', 'NFL', 'MLB', 'NHL', 'UFC']);
});

test('boardEntryToSlateItem: MLS (Soccer) and carried NCAAM entries rebuild their slate twins', () => {
  const mls = oddsApiGameToBoardForLeague(
    oddsGame({ id: 'g3', home: 'LA Galaxy', away: 'LAFC' }), 'MLS', '2026-12-06T12:00:00Z'
  );
  assert.equal(mls.entry.sport, 'Soccer');
  const mlsSlate = boardEntryToSlateItem(mls.entry, DEC6);
  assert.ok(mlsSlate);
  assert.equal(mlsSlate.sportLabel, 'MLS');
  const ncaam = oddsApiGameToBoardForLeague(
    oddsGame({ id: 'g4', home: 'Duke Blue Devils', away: 'UNC Tar Heels' }), 'NCAAM', '2026-12-06T12:00:00Z'
  );
  const carried = boardEntryToSlateItem(ncaam.entry, DEC6);
  assert.equal(carried.id, 'apisp-slate-NCAAM-g4');
});

// ---------------------------------------------------------------------
// aggregates league documents
// ---------------------------------------------------------------------

test('AGGREGATES_LEAGUE_MAP: the four calibrated leagues; MLS absent by design', () => {
  // Wave 3 update (2026-12-06, dated disclosure): Wave 3 enrolls the
  // soccer leagues in the map — MLS publishes its GOALS-model inputs
  // (not margin-model inputs; the Wave 2 absence was about the
  // margin model) and the bring-your-own-line leagues publish under
  // their registry ids. The full map is pinned in wave3.test.mjs;
  // this pin keeps the Wave 2 four intact within it.
  assert.equal(AGGREGATES_LEAGUE_MAP.NCAAM, 'ncaam');
  assert.equal(AGGREGATES_LEAGUE_MAP.NCAAW, 'ncaaw');
  assert.equal(AGGREGATES_LEAGUE_MAP.NCAAF, 'ncaaf');
  assert.equal(AGGREGATES_LEAGUE_MAP.WNBA, 'wnba');
  assert.equal(AGGREGATES_LEAGUE_MAP.MLS, 'mls');
});

test('collectAggregates: league documents publish keyed by league code', async () => {
  const leagueDoc = {
    summary: {
      sport: 'ncaam', classification: 'Historical', seasons_held: ['2026-2027'],
      season_count: 1, label: '1-season average', teams: 370,
    },
    weighted_averages: { 'Houston Cougars': { points_for_per_game: 78.1, points_against_per_game: 66.4 } },
  };
  const fetchFn = async (url) => ({
    ok: true, status: 200,
    headers: { get: () => null },
    json: async () => (url.endsWith('/ncaam.json') ? leagueDoc : { summary: { sport: 'x' }, weighted_averages: {} }),
  });
  const { aggregates, errors } = await collectAggregates({ env: {}, fetchFn });
  assert.ok(aggregates.NCAAM, 'league doc published under its league code');
  assert.equal(aggregates.NCAAM.weighted_averages['Houston Cougars'].points_for_per_game, 78.1);
  assert.ok(aggregates.Basketball, 'sport docs still publish');
  assert.equal(errors.NCAAM, undefined);
});
