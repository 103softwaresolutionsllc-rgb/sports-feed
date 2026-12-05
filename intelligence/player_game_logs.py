"""103 Sports BetTracker — Player Props per-game log store (Phase 2).

The game-log store is the historical layer the projections read: one
entry per player per game, holding the harvested statistic line for
that game keyed by the permanent taxonomy's statistic_keys
(player_props_taxonomy). It is populated by the player fan-out harvest
(player_props_harvest) from harvested game data — never invented, and
a statistic a game does not carry stays absent from that game's entry
(never zero-filled).

Document format (single JSON document, consistent with the registry):

    {"version": 1, "classification": "Historical", "league": "NBA",
     "players": {player_id: {"games": [entry, ...]}}, "coverage": {}}

On-disk layout (Dec 5, 2026): a league's store is SPLIT BY SEASON —
one file per league-season, game_logs_<LEAGUE>_<season>.json, in the
same directory the monolith game_logs_<LEAGUE>.json used to occupy.
The split exists because GitHub rejects files over 100 MB and the
monoliths were on their way there (collected MLB was 82 MB for a
single season; the props stores grow by a season every year). The
season key is the season value the entries themselves carry — no new
taxonomy. This module is the ONE place that resolves a league+season
to its file: producers and consumers go through game_log_path /
discover_game_log_seasons / GameLogStore.load_split / save_split and
never build the file name themselves.

Split/merge rules:
  * split_document partitions a store document by each game's own
    "season" value; a player appears in a season's file with only
    that season's games. A player with NO games (a rostered slot the
    materializer deliberately carries) has no season signal and is
    filed under the store's home season — its coverage "season",
    else the latest season present. A game whose season is None is
    likewise filed under the home season, its entry unaltered.
  * Each season file carries the store's coverage block narrowed to
    that season ("season" = the file's season, "seasons" = [it]);
    merge_documents restores the union, so a load_split -> save_split
    round trip conserves the coverage seasons list.
  * merge_documents concatenates each player's games across the
    season files and re-sorts them; every other top-level block
    (provenance included) is taken from the latest season's file.
  * save_split writes ONLY the season files whose serialized content
    actually changed, so a verification pass that appends nothing
    leaves every published file byte-identical (the props_feed_mlb
    discipline), and a single-season harvest rewrites one file, not
    the whole store.

    entry = {"game_id": ..., "date": "YYYY-MM-DD" or None,
             "season": str or None, "team": str or None,
             "stats": {statistic_key: float}}

    An entry may additionally carry "opponent" (str) and "home"
    (bool) when the harvesting source verifies them (Wave 1 U1,
    Dec 1, 2026) — fixture identity only; nothing in this store
    consumes them yet.

Rules:
  * Games are deduplicated by game_id (compared as strings, so the
    same game harvested under an int and a str id is one game).
  * Re-harvesting a game with identical stats is a no-op. Re-harvesting
    it with DIFFERENT stats is a stat correction: the stored entry is
    replaced and the caller is told ({"corrected": True}) — corrections
    are explicit, never silent blends of old and new lines.
  * Each player's games are kept sorted chronologically (undated games
    last, ties broken by game_id) so series() reads oldest -> newest.
  * Coverage metadata (which teams / season the store currently covers)
    is written by the harvest via set_coverage(); this module only
    stores it.
"""

from __future__ import annotations

import json
from pathlib import Path

DOCUMENT_VERSION = 1
CLASSIFICATION = "Historical"


def _sort_key(entry: dict):
    return (entry.get("date") is None, entry.get("date") or "",
            str(entry.get("game_id")))


def _numeric(value):
    """Float value of a stored stat, or None (bools are not stats)."""
    if isinstance(value, bool):
        return None
    if isinstance(value, (int, float)):
        return float(value)
    return None


# -- split-by-season layout ------------------------------------------------
# The helpers below are the single resolution point for the on-disk
# layout described in the module docstring.

def game_log_file_name(league: str, season: str) -> str:
    """The file name holding one league-season of game logs."""
    return f"game_logs_{league}_{season}.json"


def game_log_path(directory: str | Path, league: str,
                  season: str) -> Path:
    """The path of one league-season's game-log file."""
    return Path(directory) / game_log_file_name(league, season)


def discover_game_log_seasons(directory: str | Path,
                              league: str) -> list[str]:
    """Sorted season keys for which a split file exists in
    `directory` for `league`. The staging sibling
    (game_logs_<LEAGUE>_staging.json) is not a season and is never
    returned. Season formats are per-league but consistent within a
    league (NBA "2026-2027", NHL "20262027", MLB/NFL "2026"), so a
    plain string sort orders them chronologically."""
    directory = Path(directory)
    prefix = f"game_logs_{league}_"
    seasons = []
    if directory.is_dir():
        for path in directory.iterdir():
            name = path.name
            if name.startswith(prefix) and name.endswith(".json"):
                season = name[len(prefix):-len(".json")]
                if season and season != "staging":
                    seasons.append(season)
    return sorted(seasons)


def _home_season(document: dict, seasons_present: list[str]):
    """The season a season-less record belongs to: the store's
    coverage season when it names one of the seasons present, else
    the latest season present, else the coverage season itself."""
    coverage_season = (document.get("coverage") or {}).get("season")
    if coverage_season is not None \
            and str(coverage_season) in seasons_present:
        return str(coverage_season)
    if seasons_present:
        return seasons_present[-1]
    return str(coverage_season) if coverage_season is not None \
        else None


def split_document(document: dict) -> dict[str, dict]:
    """Partition a game-log store document into one document per
    season (see the module docstring for the rules). Records are
    partitioned, never altered: every game entry lands in exactly
    one season's document, byte-for-byte the same dict."""
    players = document.get("players") or {}
    seasons_present = sorted({
        str(g["season"])
        for rec in players.values()
        for g in rec.get("games") or []
        if g.get("season") is not None})
    home = _home_season(document, seasons_present)
    buckets: dict[str, dict[str, dict]] = {}
    for player_id, rec in players.items():
        games = rec.get("games") or []
        by_season: dict[str, list] = {}
        for game in games:
            season = game.get("season")
            key = str(season) if season is not None else home
            if key is None:
                continue
            by_season.setdefault(key, []).append(game)
        if not games:
            # A rostered slot with no games carries no season signal;
            # it is filed under the home season so player counts
            # conserve across the split.
            if home is not None:
                by_season = {home: []}
        for season, season_games in by_season.items():
            slot = dict(rec)
            slot["games"] = season_games
            buckets.setdefault(season, {})[player_id] = slot
    if not buckets and home is not None:
        # A store with no games at all still has a statement to make
        # — its coverage stamp (the fanout driver stamps coverage on
        # a store before any game lands). File it under the home
        # season so the stamp survives the split.
        buckets[home] = {}
    base = {k: v for k, v in document.items()
            if k not in ("players", "coverage")}
    coverage = document.get("coverage") or {}
    out: dict[str, dict] = {}
    for season, season_players in buckets.items():
        doc = dict(base)
        doc["players"] = season_players
        narrowed = dict(coverage)
        narrowed["season"] = season
        narrowed["seasons"] = [season]
        doc["coverage"] = narrowed
        out[season] = doc
    return out


def merge_documents(documents: list[dict]) -> dict:
    """Inverse of split_document: one in-memory document holding
    every season's games (see the module docstring for the rules)."""
    if not documents:
        return {}
    if len(documents) == 1:
        return documents[0]

    def doc_season(doc: dict):
        seasons = (doc.get("coverage") or {}).get("seasons") or []
        if seasons:
            return str(seasons[-1])
        present = {str(g["season"])
                   for rec in (doc.get("players") or {}).values()
                   for g in rec.get("games") or []
                   if g.get("season") is not None}
        return max(present) if present else None

    latest = max(documents,
                 key=lambda d: (doc_season(d) is not None,
                                doc_season(d) or ""))
    merged = {k: v for k, v in latest.items()
              if k not in ("players", "coverage")}
    players: dict[str, dict] = {}
    for doc in documents:
        for player_id, rec in (doc.get("players") or {}).items():
            slot = players.get(player_id)
            if slot is None:
                # Fresh games list: extending a shallow copy of the
                # record would append the record's games onto
                # themselves.
                slot = dict(rec)
                slot["games"] = []
                players[player_id] = slot
            slot["games"].extend(rec.get("games") or [])
    for slot in players.values():
        slot["games"] = sorted(slot.get("games") or [],
                               key=_sort_key)
    merged["players"] = players
    all_seasons = sorted({
        str(s)
        for doc in documents
        for s in ((doc.get("coverage") or {}).get("seasons") or [])} |
        {str(g["season"])
         for rec in players.values()
         for g in rec.get("games") or []
         if g.get("season") is not None})
    coverage = dict(latest.get("coverage") or {})
    if all_seasons:
        coverage["season"] = all_seasons[-1]
        coverage["seasons"] = all_seasons
    merged["coverage"] = coverage
    return merged


def _stats_equal(a: dict, b: dict) -> bool:
    """Stats-dict equality with numeric coercion (24 == 24.0)."""
    if set(a) != set(b):
        return False
    for key in a:
        va, vb = a[key], b[key]
        na, nb = _numeric(va), _numeric(vb)
        if na is not None and nb is not None:
            if na != nb:
                return False
        elif va != vb:
            return False
    return True


class GameLogStore:
    """In-memory view over a game-log JSON document."""

    def __init__(self, document: dict):
        self.document = document
        document.setdefault("version", DOCUMENT_VERSION)
        document.setdefault("classification", CLASSIFICATION)
        document.setdefault("players", {})
        document.setdefault("coverage", {})

    # -- persistence ------------------------------------------------------
    @classmethod
    def load(cls, path: str | Path) -> "GameLogStore":
        with open(path, encoding="utf-8") as fh:
            return cls(json.load(fh))

    @classmethod
    def empty(cls, league: str) -> "GameLogStore":
        return cls({"version": DOCUMENT_VERSION,
                    "classification": CLASSIFICATION, "league": league,
                    "players": {}, "coverage": {}})

    def save(self, path: str | Path) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(self.document, fh, ensure_ascii=False, indent=2,
                      sort_keys=True)
            fh.write("\n")

    # -- split-by-season persistence --------------------------------------
    @classmethod
    def load_split(cls, directory: str | Path,
                   league: str) -> "GameLogStore":
        """Load a league's whole store from its per-season files in
        `directory`, merged into one in-memory document. Raises
        FileNotFoundError when the league has no season files."""
        directory = Path(directory)
        seasons = discover_game_log_seasons(directory, league)
        if not seasons:
            raise FileNotFoundError(
                f"no game_logs_{league}_<season>.json files in "
                f"{directory}")
        documents = []
        for season in seasons:
            with open(game_log_path(directory, league, season),
                      encoding="utf-8") as fh:
                documents.append(json.load(fh))
        return cls(merge_documents(documents))

    @classmethod
    def load_split_or_empty(cls, directory: str | Path,
                            league: str) -> "GameLogStore":
        """load_split, or an empty store when no season files exist
        yet (the first-run case for every writer)."""
        try:
            return cls.load_split(directory, league)
        except FileNotFoundError:
            return cls.empty(league)

    def save_split(self, directory: str | Path,
                   league: str | None = None) -> list[Path]:
        """Write the store as per-season files in `directory`.

        Only season files whose serialized content differs from what
        is already on disk are written; returns the paths written.
        Season files are never deleted here: a season whose games
        all moved elsewhere is a migration decision, not a save."""
        directory = Path(directory)
        league = league or self.document.get("league")
        written = []
        for season, doc in split_document(self.document).items():
            path = game_log_path(directory, league, season)
            text = json.dumps(doc, ensure_ascii=False, indent=2,
                              sort_keys=True) + "\n"
            if path.exists() and path.read_text(
                    encoding="utf-8") == text:
                continue
            directory.mkdir(parents=True, exist_ok=True)
            path.write_text(text, encoding="utf-8")
            written.append(path)
        return written

    # -- mutation ---------------------------------------------------------
    def append_game(self, player_id: str, entry: dict) -> dict:
        """Add one game entry for a player (see module docstring).

        Returns {"added": bool, "corrected": bool, "stamped": bool}:
        a brand-new game_id adds; an existing game_id with identical
        stats AND identical team/date/season is a no-op; an existing
        game_id that differs in stats or in its team stamp replaces
        the stored entry as a correction. (The team clause is what
        lets a re-harvest repair mis-stamped teams — see
        intelligence_espn_players, Nov 20, 2026: ESPN's roster
        endpoint scrambled team assignments, and entries are now
        stamped from each game's own gamelog meta.)

        Fixture fields (Dec 1, 2026, Wave 1 U1): an entry may carry
        "opponent" and "home" when its source verifies them. They are
        stored alongside team/stats, never inside stats. When a
        re-harvest agrees on stats/team/date/season and differs ONLY
        by adding fixture fields the stored entry lacks, the entry is
        replaced and reported as "stamped" — an amendment, not a stat
        correction. A conflicting fixture value (the stored entry
        already carries a different opponent/home) is a correction,
        like any other disagreement.
        """
        slot = self.document["players"].setdefault(player_id,
                                                   {"games": []})
        games = slot.setdefault("games", [])
        stats = {}
        for key, value in (entry.get("stats") or {}).items():
            num = _numeric(value)
            stats[key] = num if num is not None else value
        new_entry = {
            "game_id": entry.get("game_id"),
            "date": entry.get("date"),
            "season": entry.get("season"),
            "team": entry.get("team"),
            "stats": stats,
        }
        for field in ("opponent", "home"):
            if entry.get(field) is not None:
                new_entry[field] = entry[field]
        gid = str(new_entry["game_id"])
        for idx, existing in enumerate(games):
            if str(existing.get("game_id")) != gid:
                continue
            if _stats_equal(existing.get("stats") or {}, stats) \
                    and existing.get("team") == new_entry["team"] \
                    and existing.get("date") == new_entry["date"] \
                    and existing.get("season") == new_entry["season"]:
                fixture_diff = [
                    f for f in ("opponent", "home")
                    if f in new_entry
                    and existing.get(f) != new_entry[f]]
                if not fixture_diff:
                    return {"added": False, "corrected": False,
                            "stamped": False}
                games[idx] = new_entry
                games.sort(key=_sort_key)
                if all(existing.get(f) is None for f in fixture_diff):
                    return {"added": False, "corrected": False,
                            "stamped": True}
                return {"added": False, "corrected": True,
                        "stamped": False}
            games[idx] = new_entry
            games.sort(key=_sort_key)
            return {"added": False, "corrected": True,
                    "stamped": False}
        games.append(new_entry)
        games.sort(key=_sort_key)
        return {"added": True, "corrected": False, "stamped": False}

    # -- reads ------------------------------------------------------------
    def series(self, player_id: str, statistic_key: str) -> list[dict]:
        """Chronological values of one statistic for one player.

        Only games where the statistic is present and numeric appear —
        a game that does not carry the stat is absent from the series,
        never zero-filled.
        """
        slot = self.document["players"].get(player_id) or {}
        out = []
        for game in sorted(slot.get("games", []), key=_sort_key):
            stats = game.get("stats") or {}
            if statistic_key not in stats:
                continue
            value = _numeric(stats[statistic_key])
            if value is None:
                continue
            out.append({
                "game_id": game.get("game_id"),
                "date": game.get("date"),
                "season": game.get("season"),
                "team": game.get("team"),
                "value": value,
            })
        return out

    def games_count(self, player_id: str) -> int:
        """Distinct games held for a player (0 when unknown)."""
        slot = self.document["players"].get(player_id) or {}
        return len(slot.get("games", []))

    # -- coverage ---------------------------------------------------------
    def set_coverage(self, coverage: dict) -> None:
        self.document["coverage"] = dict(coverage)
