-- AniHubStream catalogue + viewer library, Cloudflare D1 (SQLite).
-- Apply with: wrangler d1 execute anihub --local --file=schema.sql

CREATE TABLE IF NOT EXISTS anime (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL,
  native       TEXT NOT NULL,
  year         INTEGER NOT NULL,
  rating       REAL NOT NULL,
  season       TEXT NOT NULL,
  kind         TEXT NOT NULL,
  status       TEXT NOT NULL,
  art          TEXT NOT NULL,            -- poster art key, resolved to a URL by the client
  key_art      TEXT NOT NULL,            -- wide key-art key
  accent       TEXT NOT NULL,
  synopsis     TEXT NOT NULL,
  rank         INTEGER,
  /* Position in AniList's global trending list at the last hourly refresh by
     sync-worker/; NULL when the title is not trending at that moment. */
  trend_rank   INTEGER,
  alt_seasons  TEXT,                     -- JSON array
  sched_day        INTEGER,
  sched_day_label  TEXT,
  sched_date       TEXT,
  sched_time       TEXT,
  sched_season     TEXT,
  sched_episode    INTEGER,
  sched_sub_at     INTEGER,
  sched_dub_at     INTEGER,
  /* Provenance for rows pulled from the community databases by tools/sync-catalogue.mjs:
     source_ids is a JSON object of {kitsu, anilist, mal}; episode_total is the source's own
     episode count, which can be larger than the number of rows we actually store;
     skip_key_id/skip_key_space record the id AniSkip was queried under for this title, and
     are only filled in when that id's own reported episode lengths agreed with Kitsu's. */
  source_ids     TEXT,
  skip_key_id    INTEGER,
  skip_key_space TEXT,
  episode_total  INTEGER,
  /* When this title entered the catalogue ('datetime' text). Preserved across
     rebuilds by the sync's ON CONFLICT update; the "Just Added" shelf sorts on it. */
  added_at       TEXT,
  /* Folded title + native + kind + status, built by tools/sync-catalogue.mjs via
     foldSearch() from functions/api/_lib.js. The /api/anime search prefilters on
     this column with LIKE so the ranked matcher never needs a full table scan. */
  search_text    TEXT,
  /* The LOCAL writer's own stamp, in unix milliseconds: tools/hourly-refresh.mjs:102 re-stamps
     it on every row it touches and cloud-sync never writes it (that job has cloud_synced_at,
     added by cloud-sync/schema.sql). The pair is what proves the two writers stayed on
     disjoint columns. seed.sql sets it on every row, so a database built without this column
     cannot be seeded at all — `no column named catalogue_synced_at`. It is missing from an
     older production D1 too, and there ALTER TABLE is the only way in: cloud-sync/schema.sql
     carries that statement for exactly that case, and re-running it here is a harmless
     'duplicate column name', which apply-schema counts as already_present. */
  /* Cached serialized JSON array of episode objects for long/finished titles.
     Allows /api/anime/:id to load hundreds of episodes in 1 single row read
     instead of scanning hundreds of individual rows in the episode table. */
  episodes_json  TEXT,
  catalogue_synced_at INTEGER
);

CREATE INDEX IF NOT EXISTS anime_by_trend ON anime(trend_rank);
CREATE INDEX IF NOT EXISTS anime_by_added ON anime(added_at DESC);
CREATE INDEX IF NOT EXISTS anime_by_status ON anime(status);
CREATE INDEX IF NOT EXISTS anime_by_rating ON anime(rating DESC);
CREATE INDEX IF NOT EXISTS anime_by_year ON anime(year DESC, rating DESC);
CREATE INDEX IF NOT EXISTS anime_by_skip_key ON anime(skip_key_space, skip_key_id);
CREATE INDEX IF NOT EXISTS anime_by_search_text ON anime(search_text);
CREATE INDEX IF NOT EXISTS anime_by_title ON anime(title);
CREATE INDEX IF NOT EXISTS anime_by_title_lower ON anime(lower(title));
CREATE INDEX IF NOT EXISTS idx_anime_by_rank ON anime(rank ASC, rating DESC);
CREATE INDEX IF NOT EXISTS idx_anime_rank_expr ON anime((rank IS NULL), rank ASC, rating DESC);
CREATE INDEX IF NOT EXISTS idx_anime_trend_expr ON anime((trend_rank IS NULL), trend_rank ASC, rating DESC);
CREATE INDEX IF NOT EXISTS idx_anime_added_expr ON anime((added_at IS NULL), added_at DESC, rating DESC);
CREATE INDEX IF NOT EXISTS idx_anime_title_nocase ON anime(title COLLATE NOCASE ASC);
CREATE INDEX IF NOT EXISTS idx_anime_rating_title ON anime(rating DESC, title ASC);
CREATE INDEX IF NOT EXISTS idx_anime_status_rating ON anime(status COLLATE NOCASE ASC, rating DESC);

CREATE TABLE IF NOT EXISTS genre (
  id       TEXT PRIMARY KEY,
  label    TEXT NOT NULL,
  tagline  TEXT NOT NULL,
  art      TEXT NOT NULL,
  accent   TEXT NOT NULL,
  position INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS anime_genre (
  anime_id TEXT NOT NULL REFERENCES anime(id) ON DELETE CASCADE,
  genre_id TEXT NOT NULL REFERENCES genre(id),
  PRIMARY KEY (anime_id, genre_id)
);
CREATE INDEX IF NOT EXISTS idx_anime_genre_genre ON anime_genre(genre_id);

CREATE TABLE IF NOT EXISTS episode (
  id              TEXT PRIMARY KEY,      -- '<anime_id>#<n>'
  anime_id        TEXT NOT NULL REFERENCES anime(id) ON DELETE CASCADE,
  n               INTEGER NOT NULL,
  title           TEXT NOT NULL,
  runtime         TEXT NOT NULL,
  runtime_seconds INTEGER NOT NULL,
  thumb           TEXT NOT NULL,
  synopsis        TEXT NOT NULL,
  markers         TEXT NOT NULL,         -- JSON array
  airdate         TEXT,                  -- YYYY-MM-DD as published by the source, or NULL
  external_id     TEXT,                  -- the source's own episode id
  UNIQUE (anime_id, n)
);

CREATE TABLE IF NOT EXISTS anime_theme (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  anime_id    TEXT NOT NULL,
  kind        TEXT NOT NULL,      -- 'OP' or 'ED'
  sequence    INTEGER NOT NULL,   -- 1, 2, 3...
  title       TEXT NOT NULL,
  artist      TEXT NOT NULL,
  episodes    TEXT,               -- e.g. '1-12'
  FOREIGN KEY (anime_id) REFERENCES anime(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_theme_anime ON anime_theme(anime_id);

-- A viewer is an anonymous id in an HttpOnly cookie; nothing here is personally identifying.
CREATE TABLE IF NOT EXISTS viewer (
  id         TEXT PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS library (
  viewer_id TEXT NOT NULL REFERENCES viewer(id) ON DELETE CASCADE,
  anime_id  TEXT NOT NULL REFERENCES anime(id) ON DELETE CASCADE,
  added_at  TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (viewer_id, anime_id)
);

CREATE TABLE IF NOT EXISTS position (
  viewer_id  TEXT NOT NULL REFERENCES viewer(id) ON DELETE CASCADE,
  episode_id TEXT NOT NULL REFERENCES episode(id) ON DELETE CASCADE,
  seconds    REAL NOT NULL CHECK (seconds >= 0),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (viewer_id, episode_id)
);

CREATE INDEX IF NOT EXISTS library_by_viewer ON library(viewer_id, added_at DESC);
CREATE INDEX IF NOT EXISTS position_by_viewer ON position(viewer_id, updated_at DESC);

/* Bookkeeping for the hourly sync worker (sync-worker/): one row, 'hourly_sync',
   holding the last run's JSON summary. */
CREATE TABLE IF NOT EXISTS sync_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

/* Cross-referenced IDs (AniList, Kitsu, MyAnimeList, AniDB) and provider slugs for federated search and playback. */
CREATE TABLE IF NOT EXISTS anime_id_map (
  anime_id      TEXT PRIMARY KEY REFERENCES anime(id) ON DELETE CASCADE,
  mal_id        INTEGER,
  anilist_id    INTEGER,
  kitsu_id      INTEGER,
  anidb_id      INTEGER,
  anikoto_slug  TEXT,
  hianime_slug  TEXT,
  aniwatch_slug TEXT,
  confidence    REAL DEFAULT 1.0,
  updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_id_map_mal ON anime_id_map(mal_id) WHERE mal_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uk_id_map_anilist ON anime_id_map(anilist_id) WHERE anilist_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uk_id_map_kitsu ON anime_id_map(kitsu_id) WHERE kitsu_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS id_map_by_anidb ON anime_id_map(anidb_id) WHERE anidb_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_id_map_anikoto_slug ON anime_id_map(anikoto_slug);
CREATE INDEX IF NOT EXISTS idx_id_map_hianime_slug ON anime_id_map(hianime_slug);
CREATE INDEX IF NOT EXISTS idx_id_map_aniwatch_slug ON anime_id_map(aniwatch_slug);


CREATE TABLE IF NOT EXISTS anime_redirect (
  from_id TEXT PRIMARY KEY,
  to_id   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS redirect_to ON anime_redirect(to_id);

CREATE TABLE IF NOT EXISTS stream_cache (
  key        TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_lock (
  name       TEXT PRIMARY KEY,
  owner      TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS api_usage (
  day       TEXT NOT NULL,
  endpoint  TEXT NOT NULL,
  requests  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, endpoint)
);

CREATE TABLE IF NOT EXISTS sync_runs (
  run_id      TEXT PRIMARY KEY,
  endpoint    TEXT NOT NULL,
  started_at  INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  exit_reason TEXT NOT NULL,
  summary     TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS sync_runs_by_endpoint ON sync_runs(endpoint, started_at DESC);

CREATE TABLE IF NOT EXISTS sync_pending (
  anilist_id INTEGER PRIMARY KEY,
  slug       TEXT NOT NULL,
  added_at   INTEGER NOT NULL,
  note       TEXT
);

CREATE TABLE IF NOT EXISTS anime_provider_mapping (
  anime_id       TEXT NOT NULL,
  provider_id    TEXT NOT NULL,
  provider_slug  TEXT NOT NULL,
  media_id       TEXT,
  dub_available  INTEGER DEFAULT 0,
  confidence     REAL DEFAULT 1.0,
  updated_at     TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (anime_id, provider_id),
  FOREIGN KEY (anime_id) REFERENCES anime(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uk_provider_map_slug 
ON anime_provider_mapping(provider_id, provider_slug);
CREATE INDEX IF NOT EXISTS idx_provider_map_slug 
ON anime_provider_mapping(provider_slug);

-- Automated franchise and season relations for instant, bidirectional season switching
CREATE TABLE IF NOT EXISTS anime_franchise_relation (
  anime_id         TEXT NOT NULL REFERENCES anime(id) ON DELETE CASCADE,
  related_id       TEXT NOT NULL REFERENCES anime(id) ON DELETE CASCADE,
  relation_type    TEXT NOT NULL DEFAULT 'sequel', -- 'sequel', 'prequel', 'movie', 'main'
  chronology_order INTEGER DEFAULT 0,
  created_at       TEXT DEFAULT (datetime('now')),
  PRIMARY KEY (anime_id, related_id)
);

CREATE INDEX IF NOT EXISTS idx_afr_anime ON anime_franchise_relation(anime_id, chronology_order ASC);
CREATE INDEX IF NOT EXISTS idx_afr_related ON anime_franchise_relation(related_id);

-- Dynamic streaming server routes with negative caching and confidence-scored discovery
CREATE TABLE IF NOT EXISTS provider_route (
  anime_id         TEXT NOT NULL,
  provider_id      TEXT NOT NULL,
  server           TEXT NOT NULL,                          -- 'HD-1' | 'HD-2' | 'MGCLD'
  path             TEXT,                                   -- '113415-jujutsu-kaisen'
  status           TEXT NOT NULL DEFAULT 'unresolved',      -- unresolved | ok | missing | ambiguous
  checked_ep       INTEGER,
  checked_at       INTEGER,
  resolved_anilist INTEGER,
  resolved_title   TEXT,
  PRIMARY KEY (anime_id, provider_id, server)
);




