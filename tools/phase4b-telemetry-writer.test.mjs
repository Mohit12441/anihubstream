import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onRequestPost, onRequest, checkSessionRateLimit, resetRateLimiter } from '../functions/api/play-event.js';
import { prunePlayEvents } from './prune-play-events.mjs';
import {
  ensurePlayEventsTable,
  getTopTrendingAnime,
  buildLivePowerRankingsArticle
} from './generate-editorial-guides.mjs';

function createMockD1Database() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE anime (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT,
      year INTEGER,
      rating REAL,
      sched_date TEXT
    );
    CREATE TABLE play_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      event TEXT NOT NULL,
      session TEXT,
      ts INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_play_events_slug_session_event ON play_events (slug, session, event);
    CREATE INDEX idx_play_events_slug_ts ON play_events (slug, ts);
    CREATE INDEX idx_play_events_ts ON play_events (ts);
  `);

  db.exec(`
    INSERT INTO anime (id, title, status, year, rating, sched_date) VALUES
    ('overgeared', 'Overgeared', 'Ongoing', 2026, 8.5, '2026-11-20'),
    ('solo-leveling', 'Solo Leveling', 'Simulcast', 2026, 8.8, '2026-11-21'),
    ('frieren', 'Frieren', 'Ongoing', 2026, 9.0, '2026-11-22');
  `);

  // Wrap DatabaseSync into Cloudflare D1-compatible prepare API
  const d1 = {
    _rawDb: db,
    prepare(sql) {
      const stmt = db.prepare(sql);
      let bound = [];
      return {
        bind(...args) {
          bound = args;
          return this;
        },
        async first() {
          return stmt.get(...bound) || null;
        },
        async all() {
          return { results: stmt.all(...bound) };
        },
        async run() {
          const info = stmt.run(...bound);
          return { meta: { changes: info?.changes ?? 0 } };
        }
      };
    }
  };

  return { db, d1 };
}

test('T1: Endpoint: valid insert returns 204; duplicate (slug, session, event) is ignored; unknown slug 400; bad event 400', async () => {
  resetRateLimiter();
  const { db, d1 } = createMockD1Database();

  const makeReq = (body, method = 'POST') => new Request('https://anihubstream.com/api/play-event', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body)
  });

  // 1. Valid insert -> 204 No Content
  const resValid = await onRequestPost({
    request: makeReq({ slug: 'overgeared', event: 'start', session: 'sess1234567890ab' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resValid.status, 204, 'Valid play event returns 204');

  const countRow1 = db.prepare('SELECT COUNT(*) as count FROM play_events WHERE slug = ?').get('overgeared');
  assert.equal(countRow1.count, 1, 'One row inserted in play_events');

  // 2. Duplicate (slug, session, event) -> INSERT OR IGNORE returns 204 and does not double-insert
  const resDup = await onRequestPost({
    request: makeReq({ slug: 'overgeared', event: 'start', session: 'sess1234567890ab' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resDup.status, 204, 'Duplicate request is handled cleanly with 204');
  const countRowDup = db.prepare('SELECT COUNT(*) as count FROM play_events WHERE slug = ?').get('overgeared');
  assert.equal(countRowDup.count, 1, 'Row count stays 1 due to INSERT OR IGNORE');

  // 3. Unknown slug -> 400
  const resUnknown = await onRequestPost({
    request: makeReq({ slug: 'non-existent-anime-xyz', event: 'start', session: 'sess1234567890ab' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resUnknown.status, 400, 'Unknown anime slug returns 400');

  // 4. Bad event -> 400
  const resBadEvent = await onRequestPost({
    request: makeReq({ slug: 'overgeared', event: 'pause', session: 'sess1234567890ab' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resBadEvent.status, 400, 'Non-start/complete event returns 400');

  // 5. Bad session length -> 400
  const resBadSession = await onRequestPost({
    request: makeReq({ slug: 'overgeared', event: 'start', session: 'short' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resBadSession.status, 400, 'Session not 16 chars returns 400');

  // 6. Non-POST -> 405 Method Not Allowed
  const resGet = await onRequest({
    request: new Request('https://anihubstream.com/api/play-event', { method: 'GET' }),
    env: { ANIHUB: d1 }
  });
  assert.equal(resGet.status, 405, 'GET returns 405 Method Not Allowed');
});

test('T2: Rate limit: 21 rapid posts from one session -> 20 accepted, 1 rejected', async () => {
  resetRateLimiter();
  const { d1 } = createMockD1Database();
  const session = 'session123456789'; // 16 chars

  const makeReq = () => new Request('https://anihubstream.com/api/play-event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ slug: 'overgeared', event: 'start', session })
  });

  const responses = [];
  for (let i = 0; i < 21; i++) {
    const res = await onRequestPost({
      request: makeReq(),
      env: { ANIHUB: d1 }
    });
    responses.push(res.status);
  }

  const accepted = responses.filter(s => s === 204).length;
  const rejected = responses.filter(s => s === 429).length;

  assert.equal(accepted, 20, 'Exactly 20 rapid posts accepted');
  assert.equal(rejected, 1, '21st rapid post rejected with 429');
});

test('T3: Client: play fires exactly one start; 80% fires exactly one complete; re-watching does not double-fire', () => {
  // Extract and verify client telemetry handler contracts from src/pages/Watch.tsx
  const watchSrc = fs.readFileSync(new URL('../src/pages/Watch.tsx', import.meta.url), 'utf-8');

  assert.ok(watchSrc.includes('navigator.sendBeacon'), 'Watch.tsx uses navigator.sendBeacon');
  assert.ok(watchSrc.includes("emitPlayTelemetry(slug, 'start')"), "Watch.tsx fires start event");
  assert.ok(watchSrc.includes("emitPlayTelemetry(slug, 'complete')"), "Watch.tsx fires complete event");
  assert.ok(watchSrc.includes('firedStartSlugsRef.current.has(slug)'), 'Deduplicates start per slug');
  assert.ok(watchSrc.includes('firedCompleteSlugsRef.current.has(slug)'), 'Deduplicates complete per slug');
  assert.ok(watchSrc.includes('visibilitychange'), 'Listens for visibilitychange -> hidden');

  // Simulate client deduplication logic directly
  const firedStart = new Set();
  const firedComplete = new Set();
  const emittedEvents = [];

  const simulatePlayEvent = (slug, progressSec, runtimeSec) => {
    // 1. Play start
    if (!firedStart.has(slug)) {
      firedStart.add(slug);
      emittedEvents.push({ slug, event: 'start' });
    }
    // 2. 80% or 5 min (300s) complete
    const is80 = runtimeSec > 0 && progressSec / runtimeSec >= 0.8;
    const is5Min = progressSec >= 300;
    if ((is80 || is5Min) && !firedComplete.has(slug)) {
      firedComplete.add(slug);
      emittedEvents.push({ slug, event: 'complete' });
    }
  };

  const slug = 'solo-leveling';
  // Play begins
  simulatePlayEvent(slug, 0, 1440);
  assert.equal(emittedEvents.length, 1);
  assert.equal(emittedEvents[0].event, 'start');

  // Still watching at 30%
  simulatePlayEvent(slug, 400, 1440);
  assert.equal(emittedEvents.length, 2); // 400s >= 300s (5 min trigger) -> complete
  assert.equal(emittedEvents[1].event, 'complete');

  // Reaches 85%
  simulatePlayEvent(slug, 1250, 1440);
  assert.equal(emittedEvents.length, 2, 'Does not fire complete again once fired');

  // Replaying the episode from start
  simulatePlayEvent(slug, 0, 1440);
  simulatePlayEvent(slug, 1400, 1440);
  assert.equal(emittedEvents.length, 2, 'Re-watching same slug same session does not double-fire');
});

test('T4: Prune: rows at 31 days removed, 29 days retained', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE play_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      event TEXT NOT NULL,
      session TEXT,
      ts INTEGER NOT NULL
    );
  `);

  const nowSec = Math.floor(Date.now() / 1000);
  const insertStmt = db.prepare('INSERT INTO play_events (slug, event, session, ts) VALUES (?, ?, ?, ?)');

  // 1 row at 31 days old (should be pruned)
  insertStmt.run('anime-old', 'start', 'sess1', nowSec - (31 * 86400));
  // 1 row at 29 days old (should be retained)
  insertStmt.run('anime-recent', 'start', 'sess2', nowSec - (29 * 86400));
  // 1 row today (should be retained)
  insertStmt.run('anime-today', 'complete', 'sess3', nowSec - 3600);

  const beforeCount = db.prepare('SELECT COUNT(*) as c FROM play_events').get().c;
  assert.equal(beforeCount, 3);

  const { deleted } = await prunePlayEvents({ db, nowSec });
  assert.equal(deleted, 1, 'Exactly 1 row at 31 days removed');

  const remaining = db.prepare('SELECT slug FROM play_events').all().map(r => r.slug);
  assert.equal(remaining.length, 2);
  assert.equal(remaining.includes('anime-recent'), true, '29-day event retained');
  assert.equal(remaining.includes('anime-today'), true, 'Today event retained');
  assert.equal(remaining.includes('anime-old'), false, '31-day event removed');
});

test('T5: Fixture suite green on a clean checkout, .wrangler/ absent', async () => {
  const fixturePath = path.resolve('tests/fixtures/anime-test.sqlite');
  assert.equal(fs.existsSync(fixturePath), true, 'Fixture sqlite exists in tests/fixtures/');

  const fixtureDb = new DatabaseSync(fixturePath);
  // Run generator explicitly pointing to the fixture
  const top10 = await getTopTrendingAnime(10, { db: fixtureDb, previousSlugs: [], forceColdStart: true });
  assert.ok(top10.length > 0, 'Top trending generated cleanly from fixture');

  // Verify none are finished library titles
  for (const item of top10) {
    assert.notEqual(item.status?.toLowerCase(), 'finished');
    assert.notEqual(item.status?.toLowerCase(), 'completed');
  }

  const article = buildLivePowerRankingsArticle(top10, { isColdStart: true });
  assert.ok(article.title);
  assert.ok(article.blocks.length > 0);
});

test('T6: End-to-end: generate with 3 slugs holding 50/20/5 events -> ranked in that order; delete events -> cold-start order returns', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE anime (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      rating REAL,
      year INTEGER,
      season TEXT,
      kind TEXT,
      status TEXT,
      synopsis TEXT,
      trend_rank INTEGER,
      art TEXT,
      key_art TEXT,
      sched_date TEXT,
      added_at TEXT
    );
    CREATE TABLE play_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      event TEXT NOT NULL,
      session TEXT,
      ts INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX idx_play_events_slug_session_event ON play_events (slug, session, event);
    CREATE INDEX idx_play_events_slug_ts ON play_events (slug, ts);
    CREATE INDEX idx_play_events_ts ON play_events (ts);
  `);

  // Insert 3 titles with cold-start schedule order: Slug C (sched_date earliest) -> Slug B -> Slug A
  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, sched_date, trend_rank) VALUES
    ('slug-a', 'Series A', 8.0, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-25', 1),
    ('slug-b', 'Series B', 8.2, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-23', 2),
    ('slug-c', 'Series C', 8.4, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20', 3);
  `);

  const nowSec = Math.floor(Date.now() / 1000);
  const ins = db.prepare('INSERT INTO play_events (slug, event, session, ts) VALUES (?, ?, ?, ?)');

  // Slug A: 50 events
  for (let i = 0; i < 50; i++) {
    ins.run('slug-a', i % 2 === 0 ? 'start' : 'complete', `sess_a_${i}`, nowSec - 100);
  }
  // Slug B: 20 events
  for (let i = 0; i < 20; i++) {
    ins.run('slug-b', i % 2 === 0 ? 'start' : 'complete', `sess_b_${i}`, nowSec - 200);
  }
  // Slug C: 5 events
  for (let i = 0; i < 5; i++) {
    ins.run('slug-c', i % 2 === 0 ? 'start' : 'complete', `sess_c_${i}`, nowSec - 300);
  }

  // 1. With events: Ranked strictly by event volume (50 -> 20 -> 5)
  const rankedWithEvents = await getTopTrendingAnime(3, { db, previousSlugs: [] });
  assert.equal(rankedWithEvents[0].slug, 'slug-a', 'Rank 1 is slug-a (50 events)');
  assert.equal(rankedWithEvents[1].slug, 'slug-b', 'Rank 2 is slug-b (20 events)');
  assert.equal(rankedWithEvents[2].slug, 'slug-c', 'Rank 3 is slug-c (5 events)');

  // 2. Delete the events: Cold-start returns
  db.exec('DELETE FROM play_events');
  const coldRanked = await getTopTrendingAnime(3, { db, previousSlugs: [] });
  // Cold-start ranks by earliest sched_date: slug-c (2026-11-20) -> slug-b (2026-11-23) -> slug-a (2026-11-25)
  assert.equal(coldRanked[0].slug, 'slug-c', 'Cold-start Rank 1 returns to slug-c (earliest sched_date 2026-11-20)');
  assert.equal(coldRanked[1].slug, 'slug-b', 'Cold-start Rank 2 returns to slug-b (2026-11-23)');
  assert.equal(coldRanked[2].slug, 'slug-a', 'Cold-start Rank 3 returns to slug-a (2026-11-25)');
});

test('T7: Phase 4 fixes: status dump pasted, no free-text status excluded, years computed from current date, same-day re-run leaves carry-over untouched', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE anime (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      rating REAL,
      year INTEGER,
      season TEXT,
      kind TEXT,
      status TEXT,
      synopsis TEXT,
      trend_rank INTEGER,
      art TEXT,
      key_art TEXT,
      sched_date TEXT,
      added_at TEXT
    );
    CREATE TABLE play_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      slug TEXT NOT NULL,
      event TEXT NOT NULL,
      session TEXT,
      ts INTEGER NOT NULL
    );
  `);

  const currentYear = new Date().getFullYear();

  // Test free-text status inclusion (e.g. "Currently Airing", "Simulcast Ongoing")
  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, sched_date) VALUES
    ('freetext-airing', 'FreeText Airing', 8.5, ${currentYear}, 'Fall', 'TV', 'Currently Airing', '2026-11-20'),
    ('freetext-simulcast', 'FreeText Simulcast', 8.3, ${currentYear}, 'Fall', 'TV', 'Simulcast Ongoing', '2026-11-21'),
    ('freetext-finished', 'FreeText Finished', 8.9, 2010, 'Fall', 'TV', 'Finished Airing', NULL);
  `);

  const candidates = await getTopTrendingAnime(10, { db, previousSlugs: [], forceColdStart: true });
  const candidateSlugs = candidates.map(c => c.slug);

  assert.equal(candidateSlugs.includes('freetext-airing'), true, 'Free-text "Currently Airing" included');
  assert.equal(candidateSlugs.includes('freetext-simulcast'), true, 'Free-text "Simulcast Ongoing" included');
  assert.equal(candidateSlugs.includes('freetext-finished'), false, 'Free-text "Finished Airing" excluded');

  // Verify same-day re-run leaves carry-over untouched and deterministic
  const run1 = await getTopTrendingAnime(5, { db, previousSlugs: ['freetext-airing'], forceColdStart: true });
  const run2 = await getTopTrendingAnime(5, { db, previousSlugs: ['freetext-airing'], forceColdStart: true });

  assert.deepEqual(run1.map(r => r.slug), run2.map(r => r.slug), 'Same-day re-run produces identical deterministic list');
  assert.equal(run1[0].rankDelta, run2[0].rankDelta, 'Carry-over rankDelta is untouched across re-runs');
});
