// @ts-check
/**
 * cloud-sync/sync-episodes.mjs
 *
 * Automated Cloud Episode Generator & Metadata Enricher:
 * 1. Scans ongoing anime and anime with missing episode rows in D1.
 * 2. Generates canonical episode shells (1..N) with proper id, runtime, and fallback art.
 * 3. Enriches episode titles, thumbnails, and airdates from Kitsu API.
 * 4. Ingests intro/outro skip markers from AniSkip API into episode.markers.
 * 5. Uses d1.mjs REST API to persist directly into remote Cloudflare D1.
 */

import { randomUUID } from 'node:crypto';
import { d1All, d1First, d1Query, hasD1Credentials } from './d1.mjs';
import { acquireLease, leaseKeeper, recordRun, releaseLease } from './state.mjs';
import { notifySearchEnginesOfNewEpisodes } from '../tools/auto-push-new-episodes.mjs';

const RUN_ID = randomUUID();
const LEASE = 'episodes';
const OWNER = `episodes-${RUN_ID}`;
const USER_AGENT = 'AniHubStream/1.0 (Episode Cloud Sync; https://anihubstream.pages.dev)';

const intEnv = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`${name} must be a positive integer, got ${raw}`);
  return n;
};

export const EPISODES_BATCH_LIMIT = intEnv('EPISODES_BATCH_LIMIT', 50);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Fetch episode list from Kitsu
 */
export async function fetchKitsuEpisodes(kitsuId) {
  if (!kitsuId) return [];
  try {
    const res = await fetch(`https://kitsu.io/api/edge/episodes?filter[mediaId]=${kitsuId}&page[limit]=20&sort=number`, {
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/vnd.api+json' },
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return Array.isArray(data?.data) ? data.data : [];
  } catch {
    return [];
  }
}

/**
 * Fetch AniSkip markers for MAL ID and Episode
 */
export async function fetchAniSkipMarkers(malId, ep) {
  if (!malId || malId <= 0) return [];
  try {
    const res = await fetch(`https://api.aniskip.com/v2/skip-times/${malId}/${ep}?types[]=op&types[]=ed&types[]=mixed-op&types[]=mixed-ed&types[]=recap&episodeLength=1440`, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return [];
    const data = await res.json();
    if (!data?.found || !Array.isArray(data.results)) return [];

    const markers = [];
    for (const r of data.results) {
      const intv = r.interval;
      if (intv?.startTime != null && intv?.endTime != null) {
        const kind = r.skipType === 'recap' ? 'recap' : r.skipType.includes('op') ? 'intro' : 'outro';
        const label = r.skipType === 'recap' ? 'Recap' : r.skipType.includes('op') ? 'Opening' : 'Ending';
        markers.push({ kind, start: Math.round(intv.startTime), end: Math.round(intv.endTime), label });
      }
    }
    return markers;
  } catch {
    return [];
  }
}

/**
 * Executes one bounded episode synchronization pass
 */
export async function syncEpisodes({ limit = EPISODES_BATCH_LIMIT, force = false } = {}) {
  if (!hasD1Credentials()) {
    console.warn(`[sync-episodes] Cloudflare D1 credentials missing. Skipping cloud episode sync cleanly.`);
    return { status: 'skipped', reason: 'missing_credentials', created: 0 };
  }
  console.log(`[sync-episodes] Starting run ${RUN_ID} (budget: ${limit} episodes)...`);
  let leaseHeld = false;
  if (!force) {
    leaseHeld = await acquireLease(LEASE, OWNER);
    if (!leaseHeld) {
      console.warn(`[sync-episodes] Lease '${LEASE}' is held by another runner; exiting cleanly.`);
      return { status: 'skipped', reason: 'lease_held' };
    }
  }

  const keeper = leaseKeeper(LEASE, OWNER);
  let createdCount = 0;
  let enrichedCount = 0;
  const createdUrls = [];

  try {
    await keeper();

    // 1. Find up to 10 anime needing episode generation without scanning the full episode table:
    // Page candidate anime ordered by Ongoing -> trend_rank -> rating, then count episodes only for each page (50 IDs).
    const animeNeedingEps = [];
    const CANDIDATE_PAGE = 50;
    for (let offset = 0; animeNeedingEps.length < 10 && offset < 500; offset += CANDIDATE_PAGE) {
      const candidates = await d1All(
        `SELECT id, title, kind, art, key_art, synopsis, source_ids, episode_total, status, sched_episode
         FROM anime
         WHERE status NOT IN ('Upcoming', 'NOT_YET_RELEASED')
           AND (status = 'Ongoing' OR episode_total IS NOT NULL)
         ORDER BY (CASE WHEN status = 'Ongoing' THEN 0 ELSE 1 END), (CASE WHEN trend_rank IS NOT NULL THEN 0 ELSE 1 END), trend_rank ASC, rating DESC
         LIMIT ?1 OFFSET ?2`,
        [CANDIDATE_PAGE, offset],
      );
      if (!candidates || candidates.length === 0) break;

      const placeholders = candidates.map((_, idx) => `?${idx + 1}`).join(',');
      const countRows = await d1All(
        `SELECT anime_id, count(*) as current_episodes
         FROM episode
         WHERE anime_id IN (${placeholders})
         GROUP BY anime_id`,
        candidates.map((c) => c.id),
      );
      const countByAnime = new Map((countRows || []).map((r) => [r.anime_id, Number(r.current_episodes || 0)]));

      for (const c of candidates) {
        const cur = countByAnime.get(c.id) || 0;
        const needs =
          (c.status === 'Ongoing' && cur < (c.episode_total ?? 2000)) ||
          (c.episode_total !== null && c.episode_total !== undefined && Number(c.episode_total) > cur);
        if (needs) {
          animeNeedingEps.push({ ...c, current_episodes: cur });
          if (animeNeedingEps.length >= 10) break;
        }
      }
    }

    console.log(`[sync-episodes] Found ${animeNeedingEps.length} candidate anime needing episode generation.`);

    for (const anime of animeNeedingEps) {
      if (createdCount >= limit) break;

      let sources = {};
      try {
        sources = typeof anime.source_ids === 'string' ? JSON.parse(anime.source_ids) : anime.source_ids || {};
      } catch {}

      const malId = Number(sources.mal) || null;
      const kitsuId = sources.kitsu || null;

      // Determine max allowed episodes: for Ongoing with known next scheduled episode, never exceed next episode - 1
      let maxAllowed = 2000;
      if (anime.status === 'Ongoing' && Number(anime.sched_episode) > 0) {
        maxAllowed = Math.max(0, Number(anime.sched_episode) - 1);
      } else if (anime.episode_total) {
        maxAllowed = anime.episode_total;
      }
      const targetTotal = Math.min(maxAllowed, anime.episode_total || maxAllowed);
      const startEp = (anime.current_episodes || 0) + 1;
      if (startEp > targetTotal) continue;

      // Fetch Kitsu episodes for enrichment if available
      let kitsuEpisodes = [];
      if (kitsuId) {
        kitsuEpisodes = await fetchKitsuEpisodes(kitsuId);
      }

      for (let n = startEp; n <= targetTotal && createdCount < limit; n++) {
        await keeper();

        const epId = `${anime.id}#${n}`;
        let epTitle = `Episode ${n}`;
        if (targetTotal === 1 || anime.kind === 'Movie' || /movie/i.test(anime.title)) {
          epTitle = anime.title;
        }

        let thumb = anime.key_art || anime.art || '';
        let synopsis = anime.synopsis || '';
        let airdate = null;

        // Enrich from Kitsu if present
        const kMatch = kitsuEpisodes.find((ke) => Number(ke?.attributes?.number) === n);
        if (kMatch?.attributes) {
          const attr = kMatch.attributes;
          if (attr.canonicalTitle) epTitle = String(attr.canonicalTitle).trim();
          if (attr.thumbnail?.original) thumb = attr.thumbnail.original;
          if (attr.synopsis) synopsis = String(attr.synopsis).trim();
          if (attr.airdate) airdate = attr.airdate;
        }

        // Fetch AniSkip markers
        let markers = [];
        if (malId) {
          markers = await fetchAniSkipMarkers(malId, n);
          if (markers.length > 0) enrichedCount++;
        }

        const markersJson = JSON.stringify(markers);

        await d1Query(
          `INSERT INTO episode (
            id, anime_id, n, title, runtime, runtime_seconds, thumb, synopsis, markers, airdate, external_id
          ) VALUES (?1, ?2, ?3, ?4, '24m', 1440, ?5, ?6, ?7, ?8, 'cloud-sync')
          ON CONFLICT(id) DO UPDATE SET
            title = excluded.title,
            thumb = COALESCE(NULLIF(excluded.thumb, ''), episode.thumb),
            synopsis = COALESCE(NULLIF(excluded.synopsis, ''), episode.synopsis),
            markers = CASE WHEN excluded.markers != '[]' THEN excluded.markers ELSE episode.markers END,
            airdate = COALESCE(excluded.airdate, episode.airdate)`,
          [epId, anime.id, n, epTitle, thumb, synopsis, markersJson, airdate]
        );

        createdCount++;
        createdUrls.push(`https://anihubstream.com/watch/${anime.id}/${n}`);
        createdUrls.push(`https://anihubstream.com/watch/${anime.id}`);
        await sleep(100);
      }
    }

    console.log(`[sync-episodes] ✅ Completed pass: Created/updated ${createdCount} episodes (${enrichedCount} with AniSkip markers).`);

    // Notify Bing Webmaster and IndexNow of newly released episode URLs
    if (createdUrls.length > 0) {
      await notifySearchEnginesOfNewEpisodes(createdUrls).catch((err) => {
        console.warn('[sync-episodes] Search engine notification warning:', err.message);
      });
    }

    await recordRun(OWNER, Date.now(), {
      status: 'success',
      episodes_created: createdCount,
      markers_enriched: enrichedCount,
    });

    return { status: 'success', created: createdCount, enriched: enrichedCount, urls: createdUrls };
  } catch (err) {
    console.error('[sync-episodes] Fatal error in episode sync:', err);
    await recordRun(OWNER, Date.now(), { status: 'error', error: err.message }).catch(() => null);
    throw err;
  } finally {
    if (leaseHeld) {
      await releaseLease(LEASE, OWNER).catch(() => null);
    }
  }
}

// CLI entry point
if (process.argv[1] && process.argv[1].endsWith('sync-episodes.mjs')) {
  syncEpisodes({ force: process.argv.includes('--force') })
    .then((res) => {
      console.log('Result:', res);
      process.exit(0);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
