import test from 'node:test';
import assert from 'node:assert/strict';
import { rankReleasesForEpisode, matchEpisodeFileIndex } from '../functions/api/_torrent_search.js';

test('rankReleasesForEpisode prefers H.264 + English sub group + 1080p', () => {
  const items = [
    { title: '[SomeRaw] Show - 08 [720p][HEVC].mkv', episode: 8, isHevc: true, quality: '720p', seeders: 200 },
    { title: '[ANi] Show - 08 [1080P][Baha][WEB-DL][CHT].mp4', episode: 8, isHevc: false, quality: '1080p', seeders: 0 },
    { title: '[SubsPlease] Show - 08 (1080p) [ABC123].mkv', episode: 8, isHevc: false, quality: '1080p', seeders: 50 },
  ];
  const ranked = rankReleasesForEpisode(items, { episode: 8, preferH264: true });
  assert.equal(ranked[0].title, '[SubsPlease] Show - 08 (1080p) [ABC123].mkv');
});

test('matchEpisodeFileIndex picks matching episode from batch torrent files', () => {
  const files = [
    { i: 0, name: 'Show/Show - 12 [1080p].mkv', size: 900_000_000 },
    { i: 1, name: 'Show/Show - 08 [1080p].mkv', size: 700_000_000 },
    { i: 2, name: 'Show/Show - 01 [1080p].mkv', size: 650_000_000 },
  ];
  assert.equal(matchEpisodeFileIndex(files, 8), 1);
  assert.equal(matchEpisodeFileIndex(files, 99), 0);
});
