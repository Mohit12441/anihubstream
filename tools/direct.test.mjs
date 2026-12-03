import test from 'node:test';
import assert from 'node:assert/strict';

import {
  validateMedia,
  hexToStr,
  aaEncrypt,
  aaDecrypt,
} from '../functions/api/_direct.js';

function makeMockFetch(map) {
  return async (url) => {
    const entry = map[url];
    if (!entry) return new Response('not found', { status: 404 });
    return new Response(entry.body, {
      status: entry.status || 200,
      headers: entry.headers || { 'content-type': 'application/vnd.apple.mpegurl' },
    });
  };
}

test('validateMedia rejects a master playlist containing CODECS="hvc1..."', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,RESOLUTION=1920x1080,CODECS="hvc1.1.6.L120.90,mp4a.40.2"',
    'https://cdn.example.com/1080p-hevc.m3u8',
  ].join('\n');

  await assert.rejects(
    () =>
      validateMedia(
        'https://cdn.example.com/master.m3u8',
        null,
        makeMockFetch({ 'https://cdn.example.com/master.m3u8': { body: master } }),
      ),
    /HEVC|codec|variant/i,
  );
});

test('validateMedia picks 1080p variant over 720p and pins its absolute URL', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,CODECS="avc1.4d401f,mp4a.40.2"',
    '720p/index.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=3500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"',
    '1080p/index.m3u8',
  ].join('\n');

  const res = await validateMedia(
    'https://cdn.example.com/hls/master.m3u8',
    'https://allanime.day/',
    makeMockFetch({ 'https://cdn.example.com/hls/master.m3u8': { body: master } }),
  );
  assert.equal(res.url, 'https://cdn.example.com/hls/1080p/index.m3u8');
  assert.equal(res.height, 1080);
});

test('validateMedia falls back to lowest variant when all variants exceed 1080p', async () => {
  const master = [
    '#EXTM3U',
    '#EXT-X-STREAM-INF:BANDWIDTH=8000000,RESOLUTION=3840x2160,CODECS="avc1.640033,mp4a.40.2"',
    '2160p.m3u8',
    '#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=2560x1440,CODECS="avc1.640032,mp4a.40.2"',
    '1440p.m3u8',
  ].join('\n');

  const res = await validateMedia(
    'https://cdn.example.com/master.m3u8',
    null,
    makeMockFetch({ 'https://cdn.example.com/master.m3u8': { body: master } }),
  );
  assert.equal(res.url, 'https://cdn.example.com/1440p.m3u8');
  assert.equal(res.height, 1440);
});

test('validateMedia accepts a media playlist with no HEVC marker', async () => {
  const media = [
    '#EXTM3U',
    '#EXT-X-TARGETDURATION:6',
    '#EXTINF:6.0,',
    'seg0.ts',
    '#EXT-X-ENDLIST',
  ].join('\n');

  const res = await validateMedia(
    'https://cdn.example.com/media.m3u8',
    null,
    makeMockFetch({ 'https://cdn.example.com/media.m3u8': { body: media } }),
  );
  assert.equal(res.url, 'https://cdn.example.com/media.m3u8');
});

test('hexToStr decodes a known vector', () => {
  assert.equal(hexToStr('68747470733a2f2f616c6c616e696d652e646179'), 'https://allanime.day');
});

test('aaDecrypt round-trips aaEncrypt output with fixed salt', async () => {
  const fixedSalt = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
  const sample = JSON.stringify({ hello: 'allanime', ep: 8 });
  const encrypted = await aaEncrypt(sample, fixedSalt);
  const decrypted = await aaDecrypt(encrypted);
  assert.equal(decrypted, sample);
});

test('aaEncrypt prepends Salted__ + 8-byte salt in first 16 decoded bytes', async () => {
  const fixedSalt = new Uint8Array([0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88]);
  const encrypted = await aaEncrypt('test-vector', fixedSalt);
  const raw = Uint8Array.from(atob(encrypted), (c) => c.charCodeAt(0));
  assert.equal(String.fromCharCode(...raw.slice(0, 8)), 'Salted__');
  assert.deepEqual(Array.from(raw.slice(8, 16)), Array.from(fixedSalt));
});

test('validateMedia rejects direct MP4 when URL indicates HEVC', async () => {
  await assert.rejects(
    () =>
      validateMedia(
        'https://cdn.example.com/episode-hevc-x265.mp4',
        null,
        makeMockFetch({
          'https://cdn.example.com/episode-hevc-x265.mp4': {
            body: '0000ftypisom',
            headers: { 'content-type': 'video/mp4' },
          },
        }),
      ),
    /HEVC/i,
  );
});
