import test from 'node:test';
import assert from 'node:assert/strict';

import {
  parseNyaaRss,
  parseMikanRss,
  extractEpisodeMetadata,
  rankReleasesForEpisode,
  PUBLIC_TRACKERS,
} from '../functions/api/_torrent_search.js';

const SAMPLE_NYAA_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:nyaa="https://nyaa.si/xmlns/nyaa">
  <channel>
    <item>
      <title>[SubsPlease] Black Clover - 08 (1080p) [1234ABCD].mkv</title>
      <link>https://nyaa.si/download/100001.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/100001</guid>
      <pubDate>Wed, 02 Dec 2026 10:00:00 -0000</pubDate>
      <nyaa:seeders>42</nyaa:seeders>
      <nyaa:leechers>5</nyaa:leechers>
      <nyaa:infoHash>c793b381d006129975cc5abe6e4fe9d3f29f65d8</nyaa:infoHash>
      <nyaa:size>1.4 GiB</nyaa:size>
    </item>
    <item>
      <title>[EMBER] Black Clover - 08 (1080p) [HEVC x265 10bit].mkv</title>
      <link>https://nyaa.si/download/100002.torrent</link>
      <guid isPermaLink="true">https://nyaa.si/view/100002</guid>
      <pubDate>Wed, 02 Dec 2026 11:00:00 -0000</pubDate>
      <nyaa:seeders>60</nyaa:seeders>
      <nyaa:leechers>3</nyaa:leechers>
      <nyaa:infoHash>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa</nyaa:infoHash>
      <nyaa:size>450.0 MiB</nyaa:size>
    </item>
  </channel>
</rss>`;

const SAMPLE_MIKAN_RSS = `<?xml version="1.0" encoding="utf-8"?>
<rss version="2.0">
  <channel>
    <item>
      <guid isPermaLink="false">[ANi] Tantei wa Mou, Shindeiru. S2 - 08 [1080P][Baha][WEB-DL][AAC AVC][CHT].mp4</guid>
      <link>https://mikanani.me/Home/Episode/bb3b2231a4b689b10a3b97193f56e8355cf00bc8</link>
      <title>[ANi] Tantei wa Mou, Shindeiru. S2 - 08 [1080P][Baha][WEB-DL][AAC AVC][CHT].mp4</title>
      <torrent xmlns="https://mikanani.me/0.1/">
        <link>https://mikanani.me/Home/Episode/bb3b2231a4b689b10a3b97193f56e8355cf00bc8</link>
        <contentLength>256586547</contentLength>
        <pubDate>2026-11-25T21:30:00</pubDate>
      </torrent>
      <enclosure type="application/x-bittorrent" length="256586547" url="https://mikanani.me/Download/20261125/bb3b2231a4b689b10a3b97193f56e8355cf00bc8.torrent" />
    </item>
  </channel>
</rss>`;

test('extractEpisodeMetadata parses group, episode, quality, and codec', () => {
  const m1 = extractEpisodeMetadata('[SubsPlease] Black Clover - 08 (1080p) [1234ABCD].mkv');
  assert.equal(m1.group, 'SubsPlease');
  assert.equal(m1.episode, 8);
  assert.equal(m1.quality, '1080p');
  assert.equal(m1.isHevc, false);

  const m2 = extractEpisodeMetadata('[EMBER] Show - S02E12 [720p HEVC x265].mkv');
  assert.equal(m2.group, 'EMBER');
  assert.equal(m2.episode, 12);
  assert.equal(m2.quality, '720p');
  assert.equal(m2.isHevc, true);
});

test('parseNyaaRss extracts magnet, infoHash, seeders, size, and metadata', () => {
  const items = parseNyaaRss(SAMPLE_NYAA_RSS);
  assert.equal(items.length, 2);
  assert.equal(items[0].source, 'nyaa');
  assert.equal(items[0].infoHash, 'c793b381d006129975cc5abe6e4fe9d3f29f65d8');
  assert.ok(items[0].magnet.startsWith('magnet:?xt=urn:btih:c793b381d006129975cc5abe6e4fe9d3f29f65d8'));
  assert.equal(items[0].seeders, 42);
  assert.equal(items[0].episode, 8);
  assert.equal(items[0].quality, '1080p');
  assert.equal(items[1].isHevc, true);
});

test('parseMikanRss extracts enclosure torrentUrl, infoHash, magnet, and episode', () => {
  const items = parseMikanRss(SAMPLE_MIKAN_RSS);
  assert.equal(items.length, 1);
  assert.equal(items[0].source, 'mikan');
  assert.equal(items[0].infoHash, 'bb3b2231a4b689b10a3b97193f56e8355cf00bc8');
  assert.ok(items[0].magnet.startsWith('magnet:?xt=urn:btih:bb3b2231a4b689b10a3b97193f56e8355cf00bc8'));
  assert.equal(items[0].torrentUrl, 'https://mikanani.me/Download/20261125/bb3b2231a4b689b10a3b97193f56e8355cf00bc8.torrent');
  assert.equal(items[0].episode, 8);
  assert.equal(items[0].quality, '1080p');
  assert.equal(items[0].isHevc, false);
});

test('rankReleasesForEpisode filters to target episode and prefers browser-friendly H.264 1080p', () => {
  const items = parseNyaaRss(SAMPLE_NYAA_RSS);
  const ranked = rankReleasesForEpisode(items, { episode: 8, preferH264: true });
  assert.equal(ranked.length, 2);
  assert.equal(ranked[0].group, 'SubsPlease');
  assert.equal(ranked[0].isHevc, false);
});

test('parsed magnets include public trackers for DHT-free peer discovery', () => {
  assert.ok(Array.isArray(PUBLIC_TRACKERS) && PUBLIC_TRACKERS.length >= 2);
  const items = parseMikanRss(SAMPLE_MIKAN_RSS);
  assert.ok(items[0].magnet.includes('&tr='));
});
