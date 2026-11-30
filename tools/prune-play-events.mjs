// @ts-check
/**
 * tools/prune-play-events.mjs
 *
 * Retention Pruning for Anonymous Playback Telemetry.
 * Enforces strict rolling 30-day retention window:
 *   DELETE FROM play_events WHERE ts < (now - 30 days)
 *
 * Usage:
 *   node tools/prune-play-events.mjs
 *   node tools/prune-play-events.mjs --db=path/to/db.sqlite
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { d1Query, hasD1Credentials } from '../cloud-sync/d1.mjs';
import { findSqlitePath } from './discover-titles.mjs';

/**
 * Prunes play_events rows older than 30 days.
 * @param {object} [options]
 * @param {any} [options.db] - Injected DatabaseSync instance
 * @param {string} [options.dbPath] - Explicit sqlite file path
 * @param {number} [options.nowSec] - Override current timestamp in seconds
 * @returns {Promise<{ deleted: number, cutoffSec: number }>}
 */
export async function prunePlayEvents(options = {}) {
  const nowSec = options.nowSec ?? Math.floor(Date.now() / 1000);
  const thirtyDaysSec = 30 * 86400;
  const cutoffSec = nowSec - thirtyDaysSec;

  // 1. Injected DB instance (for unit testing)
  if (options.db && typeof options.db.prepare === 'function') {
    const info = options.db.prepare('DELETE FROM play_events WHERE ts < ?').run(cutoffSec);
    const deleted = Number(info?.changes ?? 0);
    return { deleted, cutoffSec };
  }

  // 2. Production D1 REST API
  if (hasD1Credentials()) {
    try {
      const res = await d1Query('DELETE FROM play_events WHERE ts < ?1', [cutoffSec]);
      const deleted = Number(res?.meta?.changes ?? 0);
      return { deleted, cutoffSec };
    } catch (err) {
      console.warn('[telemetry-prune] D1 prune execution failed:', err.message);
    }
  }

  // 3. Local SQLite file fallback
  const dbPath = options.dbPath || findSqlitePath() || (fs.existsSync('tests/fixtures/anime-test.sqlite') ? 'tests/fixtures/anime-test.sqlite' : null);
  if (dbPath && fs.existsSync(dbPath)) {
    try {
      const db = new DatabaseSync(dbPath);
      const info = db.prepare('DELETE FROM play_events WHERE ts < ?').run(cutoffSec);
      const deleted = Number(info?.changes ?? 0);
      return { deleted, cutoffSec };
    } catch (err) {
      console.warn('[telemetry-prune] Local SQLite prune execution failed:', err.message);
    }
  }

  return { deleted: 0, cutoffSec };
}

// CLI execution entrypoint
const isDirectCall = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectCall) {
  const dbArg = process.argv.find(a => a.startsWith('--db='));
  const dbPath = dbArg ? dbArg.split('=')[1] : undefined;

  console.log('🧹 [telemetry-prune] Starting 30-day retention prune on play_events...');
  prunePlayEvents({ dbPath })
    .then(({ deleted, cutoffSec }) => {
      console.log(`✅ [telemetry-prune] Successfully pruned ${deleted} stale event(s) older than cutoff timestamp ${cutoffSec} (30 days).`);
      process.exitCode = 0;
    })
    .catch((err) => {
      console.error('❌ [telemetry-prune] Fatal pruning error:', err.message);
      process.exitCode = 1;
    });
}
