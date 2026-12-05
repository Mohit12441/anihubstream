// @ts-check
/**
 * tools/sync-kaa.mjs
 *
 * Syncs KickAssAnime (https://www.kaa.lt/) full catalog (/api/anime?page=1..N)
 * into D1 `anime_provider_mapping` (`provider_id = 'kaa'`).
 *
 * Usage:
 *   node tools/sync-kaa.mjs --dry-run [--limit=5]
 *   node tools/sync-kaa.mjs [--remote]
 */

import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, writeFileSync, unlinkSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizeKaaTitle, scoreKaaMatch } from '../functions/api/_kaa.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const KAA_API = 'https://www.kaa.lt/api/anime';
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function findSqlitePath() {
  const d1Dir = resolve(ROOT, '.wrangler/state/v3/d1/miniflare-D1DatabaseObject');
  if (existsSync(d1Dir)) {
    const files = readdirSync(d1Dir).filter((f) => f.endsWith('.sqlite'));
    if (files.length > 0) return resolve(d1Dir, files[0]);
  }
  return null;
}

async function fetchKaaCatalogPage(page) {
  const res = await fetch(`${KAA_API}?page=${page}`, {
    headers: {
      'User-Agent': USER_AGENT,
      Referer: 'https://www.kaa.lt/',
      Accept: 'application/json',
    },
  });
  if (!res.ok) throw new Error(`KAA catalog page ${page} failed: ${res.status}`);
  return res.json();
}

async function fetchAllKaaCatalog(limitPages = 0) {
  const first = await fetchKaaCatalogPage(1);
  const maxPage = limitPages > 0 ? Math.min(limitPages, first.maxPage || 1) : (first.maxPage || 1);
  const items = [...(first.result || [])];

  const remaining = [];
  for (let p = 2; p <= maxPage; p += 1) remaining.push(p);

  const CONCURRENCY = 6;
  for (let i = 0; i < remaining.length; i += CONCURRENCY) {
    const batch = remaining.slice(i, i + CONCURRENCY);
    const results = await Promise.all(
      batch.map((p) =>
        fetchKaaCatalogPage(p).catch((err) => {
          console.warn(`[sync-kaa] Page ${p} error:`, err.message);
          return { result: [] };
        }),
      ),
    );
    for (const r of results) {
      if (Array.isArray(r.result)) items.push(...r.result);
    }
  }
  return { items, maxPage };
}

function loadCatalogFromLocalDb() {
  const sqlitePath = findSqlitePath();
  if (!sqlitePath) return null;
  const db = new DatabaseSync(sqlitePath);
  const rows = db
    .prepare(
      'SELECT id, title, native, year, kind FROM anime',
    )
    .all();
  const existingRows = db
    .prepare(
      "SELECT anime_id, provider_slug FROM anime_provider_mapping WHERE provider_id = 'kaa'",
    )
    .all();
  const existingMap = new Map(existingRows.map((r) => [r.anime_id, r.provider_slug]));
  return { db, rows, existingMap };
}

function loadCatalogFromRemoteD1() {
  const out = execFileSync(
    'npx',
    [
      'wrangler',
      'd1',
      'execute',
      'anihub',
      '--remote',
      '--json',
      '--command',
      '"SELECT id, title, native, year, kind FROM anime"',
    ],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 50 * 1024 * 1024, shell: true },
  );
  const parsed = JSON.parse(out);
  const rows = parsed?.[0]?.results || [];

  const existingOut = execFileSync(
    'npx',
    [
      'wrangler',
      'd1',
      'execute',
      'anihub',
      '--remote',
      '--json',
      '--command',
      '"SELECT anime_id, provider_slug FROM anime_provider_mapping WHERE provider_id = \'kaa\'"',
    ],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 20 * 1024 * 1024, shell: true },
  );
  const existingParsed = JSON.parse(existingOut);
  const existingRows = existingParsed?.[0]?.results || [];
  const existingMap = new Map(existingRows.map((r) => [r.anime_id, r.provider_slug]));
  return { rows, existingMap };
}

function matchCatalog(kaaItems, animeRows) {
  /** @type {Map<string, any[]>} */
  const tokenIndex = new Map();
  for (const row of animeRows) {
    const titles = [row.title, row.native]
      .map(normalizeKaaTitle)
      .filter(Boolean);
    const seenKeys = new Set();
    for (const t of titles) {
      if (!seenKeys.has(t)) {
        seenKeys.add(t);
        const list = tokenIndex.get(t) || [];
        list.push(row);
        tokenIndex.set(t, list);
      }
      const firstWord = t.split(' ')[0];
      if (firstWord && firstWord.length >= 3 && !seenKeys.has(`w:${firstWord}`)) {
        seenKeys.add(`w:${firstWord}`);
        const list = tokenIndex.get(`w:${firstWord}`) || [];
        list.push(row);
        tokenIndex.set(`w:${firstWord}`, list);
      }
    }
  }

  /** @type {Map<number, { animeId: number, kaaSlug: string, score: number, kaaTitle: string, dbTitle: string }>} */
  const bestByAnimeId = new Map();

  for (const item of kaaItems) {
    if (!item?.slug) continue;
    const normTitles = [item.title, item.title_en, item.title_original]
      .map(normalizeKaaTitle)
      .filter(Boolean);

    const candidateRows = new Set();
    for (const t of normTitles) {
      for (const r of tokenIndex.get(t) || []) candidateRows.add(r);
      const fw = t.split(' ')[0];
      if (fw && fw.length >= 3) {
        for (const r of tokenIndex.get(`w:${fw}`) || []) candidateRows.add(r);
      }
    }

    for (const row of candidateRows) {
      const score = scoreKaaMatch(item, {
        title: row.title || '',
        nativeTitle: row.native || '',
        year: row.year || null,
        type: row.kind || null,
      });
      if (score < 70) continue;

      const prev = bestByAnimeId.get(row.id);
      if (!prev || score > prev.score) {
        bestByAnimeId.set(row.id, {
          animeId: row.id,
          kaaSlug: item.slug,
          score,
          kaaTitle: item.title_en || item.title,
          dbTitle: row.title,
        });
      }
    }
  }

  // Deduplicate by kaaSlug so (provider_id, provider_slug) stays unique
  /** @type {Map<string, { animeId: number|string, kaaSlug: string, score: number, kaaTitle: string, dbTitle: string }>} */
  const bestByKaaSlug = new Map();
  for (const m of bestByAnimeId.values()) {
    const prev = bestByKaaSlug.get(m.kaaSlug);
    if (!prev || m.score > prev.score || (m.score === prev.score && m.dbTitle.length < prev.dbTitle.length)) {
      bestByKaaSlug.set(m.kaaSlug, m);
    }
  }

  return Array.from(bestByKaaSlug.values());
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const remote = args.includes('--remote');
  const limitArg = args.find((a) => a.startsWith('--limit='));
  const limitPages = limitArg ? Number(limitArg.split('=')[1]) || 0 : 0;

  console.log(`[sync-kaa] Fetching KAA catalog${limitPages ? ` (limit ${limitPages} pages)` : ''}...`);
  const { items, maxPage } = await fetchAllKaaCatalog(limitPages);
  console.log(`[sync-kaa] Fetched ${items.length} KAA shows across ${maxPage} pages.`);

  let localDb = null;
  let animeRows = [];
  let existingMap = new Map();
  if (remote) {
    console.log('[sync-kaa] Loading anime catalog from remote D1...');
    const remoteData = loadCatalogFromRemoteD1();
    animeRows = remoteData.rows;
    existingMap = remoteData.existingMap;
  } else {
    const local = loadCatalogFromLocalDb();
    if (!local) {
      console.error('[sync-kaa] Local D1 SQLite database not found. Use --remote or start wrangler dev first.');
      process.exit(1);
    }
    localDb = local.db;
    animeRows = local.rows;
    existingMap = local.existingMap;
  }

  console.log(`[sync-kaa] Matching against ${animeRows.length} D1 anime rows (${existingMap.size} existing KAA mappings)...`);
  const matches = matchCatalog(items, animeRows);
  const existingSlugs = new Map(Array.from(existingMap.entries()).map(([aid, slug]) => [slug, aid]));
  const delta = matches.filter((m) => {
    if (existingMap.get(m.animeId) === m.kaaSlug) return false;
    const owner = existingSlugs.get(m.kaaSlug);
    if (owner && owner !== m.animeId) return false;
    return true;
  });
  console.log(`[sync-kaa] Matched ${matches.length} anime to KAA slugs (${delta.length} new/changed).`);

  if (dryRun) {
    console.log('[sync-kaa] Sample delta:', delta.slice(0, 10));
    return;
  }

  if (delta.length === 0) {
    console.log('[sync-kaa] 0 new or changed KAA mappings — skipping D1 writes.');
    return;
  }

  if (localDb) {
    const stmt = localDb.prepare(
      `INSERT INTO anime_provider_mapping (anime_id, provider_id, provider_slug, confidence, updated_at)
       VALUES (?, 'kaa', ?, ?, unixepoch())
       ON CONFLICT(anime_id, provider_id) DO UPDATE SET
         provider_slug = excluded.provider_slug,
         confidence = excluded.confidence,
         updated_at = excluded.updated_at
       WHERE anime_provider_mapping.provider_slug != excluded.provider_slug`,
    );
    localDb.exec('BEGIN');
    for (const m of delta) {
      const conf = Math.min(1.0, Number((m.score / 125).toFixed(2)));
      stmt.run(m.animeId, m.kaaSlug, conf);
    }
    localDb.exec('COMMIT');
    console.log(`[sync-kaa] Upserted ${delta.length} delta KAA mappings into local D1.`);
  }

  if (remote && delta.length > 0) {
    const CHUNK = 200;
    const tmpFile = resolve(ROOT, '.tmp-kaa-sync.sql');
    for (let i = 0; i < delta.length; i += CHUNK) {
      const slice = delta.slice(i, i + CHUNK);
      const values = slice
        .map((m) => {
          const conf = Math.min(1.0, Number((m.score / 125).toFixed(2)));
          const safeId = String(m.animeId).replace(/'/g, "''");
          const safeSlug = String(m.kaaSlug).replace(/'/g, "''");
          return `('${safeId}', 'kaa', '${safeSlug}', ${conf}, unixepoch())`;
        })
        .join(',\n');
      const sql = `INSERT INTO anime_provider_mapping (anime_id, provider_id, provider_slug, confidence, updated_at) VALUES\n${values}\nON CONFLICT(anime_id, provider_id) DO UPDATE SET\n  provider_slug = excluded.provider_slug,\n  confidence = excluded.confidence,\n  updated_at = excluded.updated_at\nWHERE anime_provider_mapping.provider_slug != excluded.provider_slug;`;
      writeFileSync(tmpFile, sql, 'utf8');
      execFileSync('npx', ['wrangler', 'd1', 'execute', 'anihub', '--remote', '-y', '--file', `"${tmpFile}"`], {
        cwd: ROOT,
        stdio: 'inherit',
        shell: true,
      });
    }
    if (existsSync(tmpFile)) unlinkSync(tmpFile);
    console.log(`[sync-kaa] Synced ${delta.length} delta KAA mappings to remote D1.`);
  }
}

main().catch((err) => {
  console.error('[sync-kaa] Fatal:', err);
  process.exit(1);
});
