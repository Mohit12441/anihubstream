import test from 'node:test';
import assert from 'node:assert/strict';
import { findNextFailoverServer } from '../src/lib/serverFailover.ts';

const SERVERS = [
  { id: 'hindiflix:hindi-dub', name: 'HindiFlix · Hindi Dub', provider: 'hindiflix', status: 'ready', audio: 'hindi', type: 'mp4' },
  { id: 'anikoto:HD-1', name: 'AniKoto · HD-1', provider: 'anikoto', status: 'ready', audio: 'sub', type: 'hls' },
  { id: 'anikoto:Vidstream-2', name: 'AniKoto · Vidstream-2', provider: 'anikoto', status: 'ready', audio: 'sub', type: 'hls' },
  { id: 'hianime:HD-3', name: 'HiAnime · HD-3', provider: 'hianime', status: 'ready', audio: 'sub', type: 'hls' },
  { id: 'animesalt:nekomux', name: 'AnimeSalt · Multi-Audio', provider: 'animesalt', status: 'ready', audio: 'dub', type: 'hls' },
  { id: 'torrent:P2P-1', name: 'P2P Swarm', provider: 'torrent', status: 'ready', audio: 'sub', type: 'torrent' },
];

test('Overflow on HindiFlix fails over to other providers across all servers', () => {
  const failed = new Set(['hindiflix:hindi-dub']);
  const first = findNextFailoverServer(SERVERS, 'hindiflix:hindi-dub', failed, 'hindi');
  assert.ok(first, 'should find a fallback server when HindiFlix fails');
  assert.equal(first.id, 'animesalt:nekomux', 'should prefer AnimeSalt for Hindi multi-audio first');

  failed.add(first.id);
  const second = findNextFailoverServer(SERVERS, first.id, failed, 'sub');
  assert.equal(second.id, 'anikoto:HD-1');

  failed.add(second.id);
  const third = findNextFailoverServer(SERVERS, second.id, failed, 'sub');
  assert.equal(third.id, 'anikoto:Vidstream-2', 'should try same-provider mirror before hopping');

  failed.add(third.id);
  const fourth = findNextFailoverServer(SERVERS, third.id, failed, 'sub');
  assert.equal(fourth.id, 'hianime:HD-3');

  failed.add(fourth.id);
  const fifth = findNextFailoverServer(SERVERS, fourth.id, failed, 'sub');
  assert.equal(fifth.id, 'torrent:P2P-1', 'torrent must only be used last');

  failed.add(fifth.id);
  const exhausted = findNextFailoverServer(SERVERS, fifth.id, failed, 'sub');
  assert.equal(exhausted, null, 'returns null once all servers have failed');
});

test('Skips servers marked unavailable', () => {
  const list = [
    { id: 'anikoto:HD-1', provider: 'anikoto', status: 'unavailable', audio: 'sub' },
    { id: 'hianime:HD-2', provider: 'hianime', status: 'ready', audio: 'sub' },
  ];
  const next = findNextFailoverServer(list, 'hindiflix:hindi-dub', new Set(['hindiflix:hindi-dub']), 'sub');
  assert.equal(next?.id, 'hianime:HD-2');
});

test('AniKoto DUB failure hops across providers and falls back to SUB when no DUB exists', () => {
  const mixed = [
    { id: 'anikoto:HD-1-dub', name: 'AniKoto · HD-1 (DUB)', provider: 'anikoto', status: 'ready', audio: 'dub', type: 'hls' },
    { id: 'hianime:HD-2-dub', name: 'HiAnime · HD-2 (DUB)', provider: 'hianime', status: 'ready', audio: 'dub', type: 'hls' },
    { id: 'anikoto:HD-1', name: 'AniKoto · HD-1', provider: 'anikoto', status: 'ready', audio: 'sub', type: 'hls' },
    { id: 'hianime:HD-2', name: 'HiAnime · HD-2', provider: 'hianime', status: 'ready', audio: 'sub', type: 'hls' },
  ];

  const failed = new Set(['anikoto:HD-1-dub']);
  const firstHop = findNextFailoverServer(mixed, 'anikoto:HD-1-dub', failed, 'dub');
  assert.equal(firstHop?.id, 'hianime:HD-2-dub', 'should try other DUB provider before dropping to SUB');

  failed.add('hianime:HD-2-dub');
  const subFallback = findNextFailoverServer(mixed, 'hianime:HD-2-dub', failed, 'dub');
  assert.ok(subFallback, 'should fall back to SUB when all DUB servers fail');
  assert.equal(subFallback?.audio, 'sub');
});
