import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  md5Hex,
  buildPikPakCaptchaSign,
  parsePikPakShareInput,
  selectPikPakMedias,
  PIKPAK_CLIENT_ID,
  PIKPAK_SALTS,
} from '../functions/api/_pikpak.js';
import { isHostAllowed } from '../functions/api/proxy.js';

function nodeMd5(str) {
  return crypto.createHash('md5').update(str, 'utf8').digest('hex');
}

test('md5Hex matches RFC 1321 vectors', () => {
  assert.equal(md5Hex(''), 'd41d8cd98f00b204e9800998ecf8427e');
  assert.equal(md5Hex('abc'), '900150983cd24fb0d6963f7d28e17f72');
  assert.equal(md5Hex('message digest'), 'f96b697d7cb7938d525a2f31aaf161d0');
});

test('buildPikPakCaptchaSign matches 15-salt Node crypto MD5 chain', () => {
  const deviceId = '2a8654edd9c4b5093a0b2240f47bb001';
  const ts = '1796209640000';
  let expected = `${PIKPAK_CLIENT_ID}2.0.0mypikpak.com${deviceId}${ts}`;
  for (const salt of PIKPAK_SALTS) {
    expected = nodeMd5(expected + salt);
  }
  assert.equal(buildPikPakCaptchaSign(deviceId, ts), `1.${expected}`);
});

test('parsePikPakShareInput handles share URLs and structured refs', () => {
  assert.deepEqual(
    parsePikPakShareInput('https://mypikpak.com/s/VP7gtVUkvDKbk2Zp5LVJLHYxo2'),
    { shareId: 'VP7gtVUkvDKbk2Zp5LVJLHYxo2', fileId: '' },
  );
  assert.deepEqual(
    parsePikPakShareInput('https://mypikpak.com/s/VP7gtVUkvDKbk2Zp5LVJLHYxo2/VP7gsNu7s9__raUGCbd2Ev6ao2'),
    { shareId: 'VP7gtVUkvDKbk2Zp5LVJLHYxo2', fileId: 'VP7gsNu7s9__raUGCbd2Ev6ao2' },
  );
  assert.deepEqual(
    parsePikPakShareInput({ shareId: 'VP7gtVUkvDKbk2Zp5LVJLHYxo2', fileId: 'VP7gsNu7s9__raUGCbd2Ev6ao2' }),
    { shareId: 'VP7gtVUkvDKbk2Zp5LVJLHYxo2', fileId: 'VP7gsNu7s9__raUGCbd2Ev6ao2' },
  );
  assert.equal(parsePikPakShareInput('https://example.com/not-pikpak'), null);
  assert.equal(parsePikPakShareInput(''), null);
});

test('selectPikPakMedias classifies Original MKV and 720P MPEG-TS accurately', () => {
  const sampleFileInfo = {
    id: 'VP7gsNu7s9__raUGCbd2Ev6ao2',
    name: '[Group] Sample Episode - 01.mkv',
    size: '746676289',
    mime_type: 'video/x-matroska',
    medias: [
      {
        media_name: 'Original',
        is_default: false,
        link: {
          url: 'https://dl-z01a-0055.mypikpak.com/download/?fid=abc&expire=1796296040',
          expire: '2026-12-03T07:06:47.149+08:00',
        },
        video: {
          height: 1080,
          width: 1920,
          duration: 1420,
          video_codec: 'h264',
          audio_codec: 'aac',
          video_type: 'matroska,webm',
        },
      },
      {
        media_name: '720P',
        is_default: true,
        link: {
          url: 'https://dl-z01a-0027.mypikpak.com/download/?fid=def&expire=1796296040',
          expire: '2026-12-03T07:06:47.149+08:00',
        },
        video: {
          height: 720,
          width: 1280,
          duration: 1420,
          video_codec: 'hevc',
          audio_codec: 'aac',
          video_type: 'mpegts',
        },
      },
    ],
  };

  const parsed = selectPikPakMedias(sampleFileInfo);
  assert.equal(parsed.primary?.mediaName, 'Original');
  assert.equal(parsed.primary?.browserPlayable, true);
  assert.equal(parsed.variants.length, 2);
  assert.equal(parsed.variants[1].mediaName, '720P');
  assert.equal(parsed.variants[1].browserPlayable, false);
  assert.equal(parsed.variants[1].container, 'mpegts');
});

test('proxy isHostAllowed permits PikPak CDN domains and blocks SSRF', () => {
  assert.equal(
    isHostAllowed(
      'dl-z01a-0055.mypikpak.com',
      'https://dl-z01a-0055.mypikpak.com/download/?fid=abc',
      'https://mypikpak.com/',
      'pikpak',
    ),
    true,
  );
  assert.equal(isHostAllowed('127.0.0.1', 'http://127.0.0.1/test', 'https://mypikpak.com/', 'pikpak'), false);
});
