import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { decide, demuxerHint, hdrArgs, buildFfmpegArgs } from '../bridge/lib.mjs';

test('decide marks H.264 8-bit <=1080p + AAC as native=true', () => {
  const verdict = decide([
    { codec_type: 'video', codec_name: 'h264', profile: 'High', pix_fmt: 'yuv420p', width: 1920, height: 1080 },
    { codec_type: 'audio', codec_name: 'aac', channels: 2 },
  ]);
  assert.equal(verdict.native, true);
});

test('decide marks HEVC, 10-bit H.264, >1080p, and FLAC audio as native=false', () => {
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'hevc', pix_fmt: 'yuv420p', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'aac', channels: 2 },
    ]).native,
    false,
  );
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p10le', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'aac', channels: 2 },
    ]).native,
    false,
  );
  assert.equal(
    decide([
      { codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 1920, height: 1080 },
      { codec_type: 'audio', codec_name: 'flac', channels: 2 },
    ]).native,
    false,
  );
});

test('demuxerHint and hdrArgs return expected ffmpeg flags', () => {
  assert.deepEqual(demuxerHint('episode.mkv'), ['-f', 'matroska']);
  assert.deepEqual(demuxerHint('episode.mp4'), ['-f', 'mov']);
  assert.deepEqual(demuxerHint('episode.ts'), ['-f', 'mpegts']);
  assert.deepEqual(demuxerHint('stream'), []);

  assert.deepEqual(hdrArgs(''), []);
  const headers = hdrArgs('https://mypikpak.com/');
  assert.equal(headers[0], '-headers');
  assert.ok(headers[1].includes('Referer: https://mypikpak.com/'));
});

test('buildFfmpegArgs builds valid HLS transcode arguments for URL and magnet pipe', () => {
  const urlArgs = buildFfmpegArgs({
    url: 'https://cdn.example.com/ep1.mkv',
    referer: 'https://mypikpak.com/',
    dir: '/tmp/hls/1',
    magnet: false,
  });
  assert.ok(urlArgs.includes('libx264'));
  assert.ok(urlArgs.includes('hls'));
  assert.ok(urlArgs.includes(path.join('/tmp/hls/1', 'index.m3u8')));

  const magnetArgs = buildFfmpegArgs({
    dir: '/tmp/hls/2',
    magnet: true,
  });
  const pipeIdx = magnetArgs.indexOf('pipe:0');
  assert.ok(pipeIdx > 0);
  assert.equal(magnetArgs[pipeIdx - 1], '-i');
});
