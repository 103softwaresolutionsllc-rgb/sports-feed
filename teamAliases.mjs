/**
 * teamAliases.mjs — verified name variants between The Odds API and
 * ESPN for the college leagues (League Expansion Wave 2).
 *
 * The board names teams the way The Odds API does; the game logs
 * (and therefore the aggregates) name them the way ESPN does. The
 * two disagree SYSTEMATICALLY on a handful of schools — The Odds
 * API abbreviates ("Indiana St Sycamores") where ESPN spells the
 * name out ("Indiana State Sycamores"). The app's aggregates lookup
 * is exact-match BY DESIGN (a suggestion is never silently used as
 * the team), so an unmatched spelling would withhold a model read
 * the data actually supports.
 *
 * This table is the honest bridge: pairs VERIFIED one by one
 * against the real aggregates keys and the real board payload
 * (2026-12-06: the 14 mismatches on the live NCAAB slate, each
 * confirmed present in the ESPN logs under the canonical name).
 * It grows by verification only — never by a fuzzy transform. A
 * school not in the table and not exactly matched stays gated by
 * the no-stats rule, which is the correct failure mode.
 *
 * Applied at ingestion: buildAggregatesDoc adds each Odds-API
 * spelling as an additional key pointing at the canonical record,
 * so the published document answers to both providers' names. The
 * summary's team count stays the canonical (ESPN) count.
 *
 * The college-basketball table serves NCAAM and NCAAW alike — same
 * schools, same two providers.
 */
export const ODDS_TO_ESPN_TEAM_ALIASES = {
  'Tenn-Martin Skyhawks': 'UT Martin Skyhawks',
  'American Eagles': 'American University Eagles',
  "Mt. St. Mary's Mountaineers": "Mount St. Mary's Mountaineers",
  'Indiana St Sycamores': 'Indiana State Sycamores',
  'SE Missouri St Redhawks': 'Southeast Missouri State Redhawks',
  'Arkansas St Red Wolves': 'Arkansas State Red Wolves',
  'Arkansas-Little Rock Trojans': 'Little Rock Trojans',
  'Central Connecticut St Blue Devils': 'Central Connecticut Blue Devils',
  'Murray St Racers': 'Murray State Racers',
  'Jacksonville St Gamecocks': 'Jacksonville State Gamecocks',
  'Miss Valley St Delta Devils': 'Mississippi Valley State Delta Devils',
  'Washington St Cougars': 'Washington State Cougars',
  'North Dakota St Bison': 'North Dakota State Bison',
  'Missouri St Bears': 'Missouri State Bears',
};

/** Leagues whose aggregates are built with the alias table. */
export const ALIASED_LEAGUES = new Set(['NCAAM', 'NCAAW']);

export default { ODDS_TO_ESPN_TEAM_ALIASES, ALIASED_LEAGUES };

/**
 * The Odds API ↔ ESPN table for MLS (Wave 3). ESPN names MLS clubs
 * its own way in the game logs; the board names them The Odds API's
 * way. Pairs are verified against the collected 2026 logs and the
 * live board (see the Wave 3 delivery notes) — verification only,
 * never a fuzzy transform, same rule as the college table.
 */
export const ODDS_TO_ESPN_MLS_TEAM_ALIASES = {
  // Verified 2026-12-06 against the live board's MLS names and the
  // collected 2026 ESPN logs: these two clubs are spelled
  // differently by the two providers. Every other club on the live
  // board (Charlotte FC, FC Cincinnati, FC Dallas, San Jose
  // Earthquakes) matches ESPN exactly.
  'Vancouver Whitecaps FC': 'Vancouver Whitecaps',
  'St. Louis City SC': 'St. Louis CITY SC',
};
