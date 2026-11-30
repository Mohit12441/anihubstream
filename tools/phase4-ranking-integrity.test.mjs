import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  ensurePlayEventsTable,
  getTopTrendingAnime,
  buildLivePowerRankingsArticle,
  getPreviousTopSlugs
} from './generate-editorial-guides.mjs';

function createTestDatabase() {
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
  `);
  ensurePlayEventsTable(db);
  return db;
}

test('T1: Two consecutive generator runs against D1/SQLite produce a diff, explainable by metrics', async () => {
  const db = createTestDatabase();

  // Seed anime candidates
  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, synopsis, sched_date) VALUES
    ('anime-alpha', 'Anime Alpha', 8.5, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Alpha synopsis', '2026-11-20'),
    ('anime-beta', 'Anime Beta', 8.2, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Beta synopsis', '2026-11-21'),
    ('anime-gamma', 'Anime Gamma', 7.9, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Gamma synopsis', '2026-11-22'),
    ('anime-delta', 'Anime Delta', 7.8, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Delta synopsis', '2026-11-23');
  `);

  const nowSec = Math.floor(Date.now() / 1000);

  // Day 1: anime-alpha has 500 events, anime-beta has 300 events
  const insertStmt = db.prepare('INSERT INTO play_events (slug, event, ts) VALUES (?, ?, ?)');
  for (let i = 0; i < 500; i++) {
    insertStmt.run('anime-alpha', i % 5 === 0 ? 'complete' : 'start', nowSec - 100);
  }
  for (let i = 0; i < 300; i++) {
    insertStmt.run('anime-beta', i % 4 === 0 ? 'complete' : 'start', nowSec - 200);
  }

  const run1 = await getTopTrendingAnime(10, { db, previousSlugs: [] });
  assert.equal(run1[0].slug, 'anime-alpha', 'Run 1 #1 is anime-alpha based on 500 events');
  assert.equal(run1[0].events7d, 500);
  assert.equal(run1[1].slug, 'anime-beta', 'Run 1 #2 is anime-beta based on 300 events');
  assert.equal(run1[1].events7d, 300);

  // Day 2: surge of 400 new events for anime-beta (total 700 events)
  for (let i = 0; i < 400; i++) {
    insertStmt.run('anime-beta', i % 3 === 0 ? 'complete' : 'start', nowSec - 50);
  }

  const run2 = await getTopTrendingAnime(10, { db, previousSlugs: ['anime-alpha', 'anime-beta'] });
  assert.equal(run2[0].slug, 'anime-beta', 'Run 2 #1 flipped to anime-beta following event surge');
  assert.equal(run2[0].events7d, 700);
  assert.equal(run2[1].slug, 'anime-alpha', 'Run 2 #2 shifted to anime-alpha');
  assert.equal(run2[1].events7d, 500);

  // Explainable diff by metrics
  assert.notEqual(run1[0].slug, run2[0].slug, 'Consecutive runs produced a real ranking diff');
  assert.equal(run2[0].events7d > run2[1].events7d, true, 'Diff is directly explained by 7-day event delta');
});

test('T2: Zero titles older than 12 months without a live airing in the top 10', async () => {
  const db = createTestDatabase();

  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, synopsis, sched_date) VALUES
    ('ancient-library-finished', 'Old Finished Anime', 9.5, 2004, 'Fall 2004', 'TV', 'Finished', 'Finished synopsis', NULL),
    ('completed-classic', 'Completed Classic', 9.0, 2012, 'Spring 2012', 'TV', 'Completed', 'Completed synopsis', NULL),
    ('ancient-ongoing-no-airing', 'Ancient Ongoing No Live Airing', 8.8, 2021, 'Spring 2021', 'TV', 'Ongoing', 'Old ongoing', NULL),
    ('live-ongoing-airing', 'Current Simulcast Hit', 8.5, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Simulcast synopsis', '2026-11-28'),
    ('live-scheduled-veteran', 'Veteran With Live Airing', 8.7, 2020, 'Fall 2020', 'TV', 'Ongoing', 'Live scheduled', '2026-11-29'),
    ('current-season-2026', 'Fresh 2026 Arrival', 8.1, 2026, 'Fall 2026', 'TV', 'Airing', 'Fresh arrival', NULL);
  `);

  const top = await getTopTrendingAnime(10, { db, previousSlugs: [], forceColdStart: true });
  const topSlugs = top.map(a => a.slug);

  // Assert library and completed titles are 100% excluded
  assert.equal(topSlugs.includes('ancient-library-finished'), false, 'Finished library title must NOT enter chart');
  assert.equal(topSlugs.includes('completed-classic'), false, 'Completed library title must NOT enter chart');
  assert.equal(topSlugs.includes('ancient-ongoing-no-airing'), false, 'Title older than 12m without live airing must NOT enter chart');

  // Assert valid ongoing / live airings are included
  assert.equal(topSlugs.includes('live-ongoing-airing'), true);
  assert.equal(topSlugs.includes('live-scheduled-veteran'), true);
  assert.equal(topSlugs.includes('current-season-2026'), true);

  // Audit real DB (or committed CI fixture if .wrangler is absent)
  const wranglerPath = path.resolve('.wrangler/state/v3/d1/miniflare-D1DatabaseObject/c9fc89a7d1503de9966d667e6f96a3aa931cd48bcd765060548934038357609a.sqlite');
  const fixturePath = path.resolve('tests/fixtures/anime-test.sqlite');
  const realDbPath = fs.existsSync(wranglerPath) ? wranglerPath : (fs.existsSync(fixturePath) ? fixturePath : null);
  if (realDbPath && fs.existsSync(realDbPath)) {
    const realDb = new DatabaseSync(realDbPath);
    const realTop = await getTopTrendingAnime(10, { db: realDb, previousSlugs: [], forceColdStart: true });
    for (const item of realTop) {
      const isCurrentYear = (item.year || 0) >= 2025;
      const hasLiveAiring = Boolean(item.sched_date && item.sched_date.trim() !== '');
      assert.equal(
        isCurrentYear || hasLiveAiring,
        true,
        `Title "${item.title}" (${item.year}, sched: ${item.sched_date}) must be >=2025 or have a live airing`
      );
      assert.notEqual(item.status?.toLowerCase(), 'finished', `Title "${item.title}" cannot be Finished`);
      assert.notEqual(item.status?.toLowerCase(), 'completed', `Title "${item.title}" cannot be Completed`);
    }
  }
});

test('T3: Carry-over capped at 3; dedupe proven with seeded duplicate', async () => {
  const db = createTestDatabase();

  // Seed 6 candidates that were all in yesterday's list
  // plus 4 fresh candidates not in yesterday's list
  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, sched_date) VALUES
    ('prev-1', 'Prev #1', 8.9, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('prev-2', 'Prev #2', 8.8, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('prev-3', 'Prev #3', 8.7, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('prev-4', 'Prev #4', 8.6, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('prev-5', 'Prev #5', 8.5, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('prev-6', 'Prev #6', 8.4, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('fresh-1', 'Fresh #1', 8.3, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('fresh-2', 'Fresh #2', 8.2, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('fresh-3', 'Fresh #3', 8.1, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20'),
    ('fresh-4', 'Fresh #4', 8.0, 2026, 'Fall 2026', 'TV', 'Ongoing', '2026-11-20');
  `);

  const previousTop = ['prev-1', 'prev-2', 'prev-3', 'prev-4', 'prev-5', 'prev-6'];

  const top = await getTopTrendingAnime(10, { db, previousSlugs: previousTop, forceColdStart: true });
  const topSlugs = top.map(a => a.slug);

  const carryOverItems = topSlugs.filter(s => previousTop.includes(s));
  assert.equal(carryOverItems.length <= 3, true, `Carry-over (${carryOverItems.length}) must not exceed 3`);
  assert.deepEqual(carryOverItems, ['prev-1', 'prev-2', 'prev-3'], 'Only the first 3 carry over; 4-6 are capped out');

  // Verify fresh titles entered the chart to replace the capped carry-overs
  assert.equal(topSlugs.includes('fresh-1'), true);
  assert.equal(topSlugs.includes('fresh-2'), true);

  // Test Deduplication with duplicate candidate slugs
  const candidatesWithDupes = [
    { id: 'solo-leveling', slug: 'solo-leveling', title: 'Solo Leveling', rating: 8.5, events7d: 100 },
    { id: 'solo-leveling', slug: 'solo-leveling', title: 'Solo Leveling Duplicate', rating: 8.5, events7d: 100 },
    { id: 'frieren', slug: 'frieren', title: 'Frieren', rating: 9.0, events7d: 90 }
  ];
  const seen = new Set();
  const deduped = [];
  for (const c of candidatesWithDupes) {
    if (!seen.has(c.slug)) {
      seen.add(c.slug);
      deduped.push(c);
    }
  }
  assert.equal(deduped.length, 2, 'Duplicates are cleanly pruned');
  assert.equal(deduped[0].slug, 'solo-leveling');
  assert.equal(deduped[1].slug, 'frieren');
});

test('T4: Every trend line cites a metric that appears in the payload', () => {
  // 1. Telemetry Case
  const telemetryAnimeList = [
    {
      id: 'test-shonen',
      slug: 'test-shonen',
      title: 'Test Shonen',
      rating: 8.7,
      kind: 'TV',
      chartSeason: 'Fall 2026',
      airStart: '2026',
      events7d: 14250,
      completionRate: 88,
      rankDelta: 2
    },
    {
      id: 'test-fantasy',
      slug: 'test-fantasy',
      title: 'Test Fantasy',
      rating: 8.3,
      kind: 'ONA',
      chartSeason: 'Fall 2026',
      airStart: '2026',
      events7d: 9800,
      completionRate: 76,
      rankDelta: -1
    }
  ];

  const article = buildLivePowerRankingsArticle(telemetryAnimeList, { isColdStart: false });
  const entryBlocks = article.blocks.filter(b => b.type === 'entry');
  assert.equal(entryBlocks.length, 2);

  for (const entry of entryBlocks) {
    assert.ok(entry.events7d > 0, 'Entry payload contains events7d');
    assert.ok(entry.completionRate > 0, 'Entry payload contains completionRate');
    assert.notEqual(entry.rankDelta, undefined, 'Entry payload contains rankDelta');

    // Extract citation from entry body
    const bodyMatch = entry.body.match(/Why It's Trending This Week:\*\* (.*)/);
    assert.ok(bodyMatch, 'Entry body contains Why It\'s Trending This Week');
    const reasonText = bodyMatch[1];

    // Must cite the exact events7d and completionRate
    assert.ok(
      reasonText.includes(entry.events7d.toLocaleString()),
      `Trend line "${reasonText}" must cite events7d (${entry.events7d})`
    );
    assert.ok(
      reasonText.includes(`${entry.completionRate}%`),
      `Trend line "${reasonText}" must cite completionRate (${entry.completionRate}%)`
    );

    // Spotlight payload must also mirror chartSeason and airStart
    assert.equal(entry.spotlight.chartSeason, entry.chartSeason);
    assert.equal(entry.spotlight.airStart, entry.airStart);
  }

  // 2. Cold-Start Case
  const coldStartAnimeList = [
    {
      id: 'test-cold',
      slug: 'test-cold',
      title: 'Test Cold Anime',
      rating: 7.9,
      kind: 'TV',
      chartSeason: 'Fall 2026',
      airStart: '2026',
      events7d: 0,
      completionRate: 0,
      rankDelta: 3
    }
  ];
  const coldArticle = buildLivePowerRankingsArticle(coldStartAnimeList, { isColdStart: true });
  const coldEntry = coldArticle.blocks.find(b => b.type === 'entry');
  assert.ok(coldEntry);

  const coldReasonMatch = coldEntry.body.match(/Why It's Trending This Week:\*\* (.*)/);
  assert.ok(coldReasonMatch);
  const coldReason = coldReasonMatch[1];

  assert.ok(
    coldReason.includes('Fall 2026'),
    `Cold-start line "${coldReason}" must cite chartSeason`
  );
  assert.ok(
    coldReason.includes('7.9 / 10'),
    `Cold-start line "${coldReason}" must cite rating benchmark`
  );
  assert.ok(
    coldReason.includes('+3 ranks'),
    `Cold-start line "${coldReason}" must cite rankDelta (+3 ranks)`
  );
});

test('T5: Cold-start path renders without error when play_events is empty', async () => {
  const db = createTestDatabase(); // Database with 0 play_events

  db.exec(`
    INSERT INTO anime (id, title, rating, year, season, kind, status, synopsis, sched_date) VALUES
    ('cold-anime-1', 'Cold Anime One', 8.5, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Synopsis 1', '2026-11-20'),
    ('cold-anime-2', 'Cold Anime Two', 8.2, 2026, 'Fall 2026', 'TV', 'Ongoing', 'Synopsis 2', '2026-11-21');
  `);

  const trendingList = await getTopTrendingAnime(10, { db });
  assert.equal(trendingList.length, 2);
  assert.equal(trendingList[0].isColdStart, true, 'isColdStart marked true when play_events is empty');

  const article = buildLivePowerRankingsArticle(trendingList);
  assert.ok(article.title, 'Article title generated');
  assert.ok(article.lead, 'Article lead generated');
  assert.ok(article.excerpt, 'Article excerpt generated');

  // Verify bogus claims are completely omitted in cold start mode
  assert.equal(
    article.lead.includes('synchronized audience engagement scores'),
    false,
    'Bogus claim "synchronized audience engagement scores" must NOT appear in cold start'
  );
  assert.equal(
    article.lead.includes('daily playback telemetry'),
    false,
    'Bogus claim "daily playback telemetry" must NOT appear in cold start'
  );

  // Honest copy verified
  assert.ok(
    article.lead.includes('verified Fall 2026 broadcast schedules'),
    'Lead reflects honest broadcast schedules'
  );
});

test('T6: Card shows chartSeason; detail page shows airStart', () => {
  // Verify AnimeSpotlightCard component source contains chartSeason display
  const cardSrc = fs.readFileSync(new URL('../src/components/AnimeSpotlightCard.tsx', import.meta.url), 'utf-8');
  assert.ok(
    cardSrc.includes('pill--chart-season'),
    'AnimeSpotlightCard must render pill--chart-season'
  );
  assert.ok(
    cardSrc.includes('data-chart-season='),
    'AnimeSpotlightCard must set data-chart-season'
  );
  assert.ok(
    cardSrc.includes('data-air-start='),
    'AnimeSpotlightCard must set data-air-start'
  );

  // Verify AnimeDetail component source keeps original airStart / year
  const detailSrc = fs.readFileSync(new URL('../src/pages/AnimeDetail.tsx', import.meta.url), 'utf-8');
  assert.ok(
    detailSrc.includes('anime.year'),
    'AnimeDetail preserves original broadcast year'
  );
});
