import test from 'node:test';
import assert from 'node:assert/strict';
import { rankReleasesForEpisode, matchEpisodeFileIndex } from '../functions/api/_torrent_search.js';
import { decide, buildFfmpegArgs } from '../bridge/lib.mjs';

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

test('decide returns copy for H.264 yuv420p + AAC, audio-only for FLAC, transcode for HEVC', () => {
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', height: 1080 },
      { codec_type: 'audio', codec_name: 'aac' },
    ]).remuxMode,
    'copy',
  );
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', height: 1080 },
      { codec_type: 'audio', codec_name: 'flac' },
    ]).remuxMode,
    'audio-only',
  );
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p10le', height: 1080 },
      { codec_type: 'audio', codec_name: 'aac' },
    ]).remuxMode,
    'transcode',
  );
});

test('buildFfmpegArgs uses -c:v copy -c:a copy when remuxMode is copy', () => {
  const args = buildFfmpegArgs({ inputUrl: 'http://127.0.0.1:8080/torrent-raw/1/0', dir: '/tmp/hls', remuxMode: 'copy' });
  assert.ok(args.includes('-c:v') && args[args.indexOf('-c:v') + 1] === 'copy');
  assert.ok(args.includes('-c:a') && args[args.indexOf('-c:a') + 1] === 'copy');
  assert.ok(!args.includes('libx264'));
});
