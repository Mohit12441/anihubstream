import test from 'node:test';
import assert from 'node:assert/strict';
import { onRequestGet as linkGet } from '../functions/api/pikpak/link.js';
import { onRequestGet as openGet } from '../functions/api/open.js';

test('/api/pikpak/link returns 400 when share is missing', async () => {
  const res = await linkGet({
    request: new Request('https://example.com/api/pikpak/link'),
    env: {},
  });
  assert.equal(res.status, 400);
  const body = await res.json();
  assert.equal(body.error, 'share required');
});

test('/api/pikpak/link maps cached variants to native, mpegts, and external modes', async () => {
  const kvStore = new Map();
  const cachedPayload = {
    fileId: 'f123',
    fileName: '[NEST] Episode 01.mkv',
    totalBytes: 998363511,
    variants: [
      {
        mediaName: 'Original',
        container: 'matroska,webm',
        videoCodec: 'h264',
        audioCodec: 'aac',
        height: 1080,
        width: 1920,
        browserPlayable: true,
        url: 'https://dl-z01a-0052.mypikpak.com/download/?fid=orig',
      },
      {
        mediaName: '720P',
        container: 'mpegts',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        height: 720,
        width: 1280,
        browserPlayable: false,
        url: 'https://dl-z01a-0054.mypikpak.com/download/?fid=720p',
      },
      {
        mediaName: '4K',
        container: 'matroska,webm',
        videoCodec: 'hevc',
        audioCodec: 'aac',
        height: 2160,
        width: 3840,
        browserPlayable: false,
        url: 'https://dl-z01a-0054.mypikpak.com/download/?fid=4k',
      },
    ],
  };

  const env = {
    STREAM_KV: {
      async get() {
        return cachedPayload;
      },
      async put(k, v) {
        kvStore.set(k, v);
      },
    },
  };

  const res = await linkGet({
    request: new Request('https://example.com/api/pikpak/link?share=https%3A%2F%2Fmypikpak.com%2Fs%2FVP7uLgAU1DdlfJZzhp3b4UyDo2'),
    env,
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.title, '[NEST] Episode 01.mkv');
  assert.equal(body.variants.length, 3);
  assert.equal(body.variants[0].mode, 'native');
  assert.equal(body.variants[1].mode, 'mpegts');
  assert.equal(body.variants[2].mode, 'external');
  assert.match(body.variants[0].proxied, /^\/api\/proxy\?url=/);
  assert.match(body.variants[0].proxied, /&p=pikpak$/);
});

test('/api/open returns 400 when u is missing', async () => {
  const res = await openGet({ request: new Request('https://example.com/api/open') });
  assert.equal(res.status, 400);
});

test('/api/open redirects to vlc:// when scheme=vlc', async () => {
  const res = await openGet({
    request: new Request('https://example.com/api/open?u=https%3A%2F%2Fexample.com%2Fvideo.mkv&scheme=vlc'),
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get('location'), 'vlc://https://example.com/video.mkv');
});

test('/api/open returns .m3u playlist with sanitized filename', async () => {
  const res = await openGet({
    request: new Request('https://example.com/api/open?u=https%3A%2F%2Fexample.com%2Fvideo.mkv&name=ep%201%2Ftest.mkv'),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/x-mpegurl');
  assert.equal(res.headers.get('content-disposition'), 'attachment; filename="ep1test.mkv.m3u"');
  assert.equal(await res.text(), '#EXTM3U\nhttps://example.com/video.mkv\n');
});
