import express from 'express';
import WebTorrent from 'webtorrent';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { Readable } from 'node:stream';
import { UA, hdrArgs, decide, buildFfmpegArgs } from './lib.mjs';

const PORT = process.env.PORT || 8080;
const MAX_SESSIONS = Number(process.env.MAX_SESSIONS || 3);
const IDLE_MS = 5 * 60 * 1000;
const HLS_DIR = process.env.HLS_DIR || path.join(os.tmpdir(), 'ahls');

await fsp.mkdir(HLS_DIR, { recursive: true });

const app = express();
app.use(express.json({ limit: '32kb' }));

const cors = (res) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.set('Access-Control-Allow-Headers', '*');
  res.set('Access-Control-Expose-Headers', 'Content-Length, Content-Range, Accept-Ranges');
};

app.use((req, res, next) => {
  cors(res);
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});

const client = new WebTorrent();
client.on('error', (err) => console.error('WebTorrent client error:', err?.message || err));
const sessions = new Map();

/* ---------- session lifecycle ---------- */

function newSession(seed = {}) {
  if (sessions.size >= MAX_SESSIONS) {
    const oldest = [...sessions.values()].sort((a, b) => a.touched - b.touched)[0];
    if (oldest) kill(oldest);
  }
  const s = {
    id: randomUUID(),
    dir: path.join(HLS_DIR, randomUUID()),
    touched: Date.now(),
    started: false,
    proc: null,
    torrent: null,
    ...seed,
  };
  fs.mkdirSync(s.dir, { recursive: true });
  sessions.set(s.id, s);
  return s;
}

const touch = (s) => (s.touched = Date.now());

function kill(s) {
  try { s.proc?.kill('SIGKILL'); } catch {}
  try { s.torrent?.destroy(); } catch {}
  try { fs.rmSync(s.dir, { recursive: true, force: true }); } catch {}
  sessions.delete(s.id);
}

setInterval(() => {
  const now = Date.now();
  for (const s of sessions.values()) if (now - s.touched > IDLE_MS) kill(s);
}, 30_000).unref();

/* ---------- probing ---------- */

function probe(input, referer, extra = []) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffprobe', [
      '-v', 'error', '-hide_banner', ...extra, ...hdrArgs(referer),
      '-show_entries', 'stream=index,codec_type,codec_name,profile,pix_fmt,width,height,channels:stream_tags=language,title',
      '-of', 'json', input,
    ]);
    let out = '', err = '';
    p.stdout.on('data', (d) => (out += d));
    p.stderr.on('data', (d) => (err += d));
    p.on('close', (c) => {
      if (c !== 0) return reject(new Error(err.trim() || 'ffprobe failed'));
      try { resolve(JSON.parse(out).streams || []); } catch (e) { reject(e); }
    });
  });
}

function matchEpisodeInFiles(files, episode) {
  const ep = Number(episode);
  if (!Number.isFinite(ep) || ep <= 0) return files[0]?.i ?? 0;
  const patterns = [
    /\bS\d{1,2}E(\d{1,4})\b/i,
    /\s-\s(\d{1,4})(?:v\d+)?(?:\s|\[|\(|$)/,
    /\bEP?\s*(\d{1,4})\b/i,
    /\[(\d{1,4})(?:v\d+)?\]/,
  ];
  for (const f of files) {
    for (const re of patterns) {
      const m = f.name.match(re);
      if (m && Number.parseInt(m[1], 10) === ep) return f.i;
    }
  }
  return files[0]?.i ?? 0;
}

/* ---------- transcoder ---------- */

function startHls(s) {
  if (s.started) return;
  s.started = true;

  const inputUrl = s.magnet
    ? `http://127.0.0.1:${PORT}/torrent-raw/${encodeURIComponent(s.id)}/${encodeURIComponent(String(s.fileIdx ?? 0))}`
    : '';

  const args = buildFfmpegArgs({
    url: s.url,
    referer: s.referer,
    dir: s.dir,
    magnet: Boolean(s.magnet),
    inputUrl,
    remuxMode: s.remuxMode || 'transcode',
  });

  s.proc = spawn('ffmpeg', args, { stdio: ['ignore', 'ignore', 'pipe'] });
  s.proc.stderr.on('data', (d) => { s.lastErr = d.toString().slice(-500); });
  s.proc.on('close', () => { s.done = true; });
  s.proc.on('error', (e) => { s.lastErr = String(e); s.done = true; });
}

async function waitForSegments(s, min = 2, timeout = 45_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const segs = (await fsp.readdir(s.dir).catch(() => [])).filter((f) => f.endsWith('.ts')).length;
    if (segs >= min) return segs;
    if (s.done && segs > 0) return segs;
    if (s.done && segs === 0) throw new Error(s.lastErr || 'transcode failed');
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('transcode timeout');
}

/* ---------- routes ---------- */

app.get('/health', (_req, res) => res.json({ ok: true, sessions: sessions.size }));

app.post('/info', async (req, res) => {
  const { url, referer, force } = req.body || {};
  if (!url) return res.status(400).json({ error: 'url required' });

  try {
    const streams = await probe(url, referer);
    const verdict = decide(streams);
    const s = newSession({ url, referer, verdict });
    if (!verdict.native && !force) startHls(s);
    res.json({ id: s.id, native: verdict.native && !force, ...verdict });
  } catch (e) {
    res.status(502).json({ error: String(e.message || e) });
  }
});

app.post('/add', async (req, res) => {
  const { magnet, torrentUrl, episode } = req.body || {};
  let source = magnet?.startsWith('magnet:?')
    ? magnet
    : torrentUrl && /^https?:\/\//i.test(torrentUrl)
      ? torrentUrl
      : '';
  if (!source) return res.status(400).json({ error: 'magnet or torrentUrl required' });

  const hashMatch = String(magnet || torrentUrl || '').match(/btih:([a-f0-9]{40})|([a-f0-9]{40})/i);
  const reqHash = (hashMatch?.[1] || hashMatch?.[2] || '').toLowerCase();
  if (reqHash) {
    for (const existing of sessions.values()) {
      if (existing.infoHash === reqHash && existing.files?.length) {
        touch(existing);
        const selIdx = matchEpisodeInFiles(existing.files, episode);
        return res.json({
          id: existing.id,
          name: existing.torrent?.name || '',
          files: existing.files,
          selectedFileIndex: selIdx,
          subtitles: existing.subtitles || [],
          remuxMode: existing.remuxMode || 'transcode',
          reused: true,
        });
      }
    }
  }

  const s = newSession({ magnet: source, infoHash: reqHash, subsCache: new Map() });
  try {
    if (torrentUrl && /^https?:\/\//i.test(torrentUrl)) {
      try {
        const tRes = await fetch(torrentUrl, {
          headers: { 'User-Agent': UA },
          signal: AbortSignal.timeout(8000),
        });
        if (tRes.ok) {
          source = Buffer.from(await tRes.arrayBuffer());
        }
      } catch {}
    }

    s.torrent = client.add(source, { path: s.dir, destroyStore: true });
    await new Promise((resolve, reject) => {
      s.torrent.once('ready', resolve);
      s.torrent.once('error', reject);
      setTimeout(() => reject(new Error('metadata timeout')), 60_000);
    });

    const files = s.torrent.files
      .map((f, i) => ({ i, name: f.name, size: f.length }))
      .filter((f) => /\.(mkv|mp4|m4v|webm|ts|m2ts)$/i.test(f.name))
      .sort((a, b) => b.size - a.size);

    if (!files.length) { kill(s); return res.status(422).json({ error: 'no video file in torrent' }); }
    s.files = files;
    s.infoHash = s.infoHash || (s.torrent.infoHash || '').toLowerCase();

    const topIdx = matchEpisodeInFiles(files, episode);
    const topFile = s.torrent.files[topIdx];
    s.torrent.files.forEach((f) => { if (f !== topFile) f.deselect(); });
    s.fileIdx = topIdx;

    // Quick probe for smart remux (copy vs transcode) + embedded subtitle tracks
    const rawUrl = `http://127.0.0.1:${PORT}/torrent-raw/${encodeURIComponent(s.id)}/${encodeURIComponent(String(topIdx))}`;
    try {
      const streams = await Promise.race([
        probe(rawUrl, ''),
        new Promise((_, rej) => setTimeout(() => rej(new Error('probe timeout')), 6000)),
      ]);
      const decision = decide(streams);
      s.remuxMode = decision.remuxMode || 'transcode';
      const subStreams = streams.filter((st) => st.codec_type === 'subtitle');
      s.subtitles = subStreams.map((st, idx) => {
        const lang = st.tags?.language || 'eng';
        const title = st.tags?.title || lang.toUpperCase();
        return {
          id: `sub-${idx}`,
          language: lang,
          label: title,
          url: `/hls/${encodeURIComponent(s.id)}/sub/${idx}.vtt`,
        };
      });
    } catch {
      s.remuxMode = 'transcode';
      s.subtitles = [];
    }

    if (req.body?.autoStart !== false) {
      startHls(s);
    }

    res.json({
      id: s.id,
      name: s.torrent.name,
      files,
      selectedFileIndex: topIdx,
      subtitles: s.subtitles || [],
      remuxMode: s.remuxMode,
    });
  } catch (e) {
    kill(s);
    res.status(502).json({ error: String(e.message || e) });
  }
});

app.get('/torrent-raw/:id/:f', (req, res) => {
  const s = sessions.get(req.params.id);
  const file = s?.torrent?.files?.[Number(req.params.f)];
  if (!file) return res.status(404).end();
  touch(s);

  const total = file.length;
  const range = req.headers.range;
  if (range) {
    const m = range.match(/bytes=(\d+)-(\d*)/);
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
    res.status(206);
    res.set('Accept-Ranges', 'bytes');
    res.set('Content-Range', `bytes ${start}-${end}/${total}`);
    res.set('Content-Length', String(end - start + 1));
    const stream = file.createReadStream({ start, end });
    stream.on('error', () => res.end());
    req.on('close', () => stream.destroy());
    return stream.pipe(res);
  }

  res.set('Accept-Ranges', 'bytes');
  res.set('Content-Length', String(total));
  const stream = file.createReadStream();
  stream.on('error', () => res.end());
  req.on('close', () => stream.destroy());
  return stream.pipe(res);
});

app.get('/hls/:id/index.m3u8', async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).end();
  touch(s);

  try {
    if (s.magnet && !s.started) {
      const idx = Number(req.query.f ?? 0);
      const file = s.torrent.files[idx];
      if (!file) return res.status(400).end();
      s.torrent.files.forEach((f) => { if (f !== file) f.deselect(); });
      s.fileIdx = idx;
      startHls(s);
    } else if (!s.started) {
      startHls(s);
    }

    await waitForSegments(s, 1, 90_000);
    res.set('Cache-Control', 'no-store');
    res.type('application/vnd.apple.mpegurl');
    res.send(await fsp.readFile(path.join(s.dir, 'index.m3u8')));
  } catch (e) {
    res.status(504).json({ error: String(e.message || e) });
  }
});

app.get('/hls/:id/sub/:subIdx.vtt', async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).end();
  touch(s);
  const subIdx = Math.max(0, Number.parseInt(req.params.subIdx, 10) || 0);
  if (s.subsCache?.has(subIdx)) {
    res.type('text/vtt');
    return res.send(s.subsCache.get(subIdx));
  }
  const rawUrl = `http://127.0.0.1:${PORT}/torrent-raw/${encodeURIComponent(s.id)}/${encodeURIComponent(String(s.fileIdx ?? 0))}`;
  try {
    const vtt = await new Promise((resolve, reject) => {
      const p = spawn('ffmpeg', [
        '-hide_banner', '-loglevel', 'error',
        '-i', rawUrl,
        '-map', `0:s:${subIdx}`,
        '-f', 'webvtt', 'pipe:1',
      ]);
      let out = '', err = '';
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (err += d));
      p.on('close', (c) => (c === 0 && out ? resolve(out) : reject(new Error(err || 'no subtitle'))));
      setTimeout(() => { try { p.kill('SIGKILL'); } catch {} reject(new Error('sub timeout')); }, 20_000);
    });
    s.subsCache?.set(subIdx, vtt);
    res.type('text/vtt');
    res.send(vtt);
  } catch {
    res.status(404).end();
  }
});

app.get('/hls/:id/:file', (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).end();
  touch(s);

  const name = req.params.file.replace(/[^\w.-]/g, '');
  const full = path.join(s.dir, name);
  if (!fs.existsSync(full)) return res.status(404).end();

  res.set('Cache-Control', 'public, max-age=31536000, immutable');
  res.type(name.endsWith('.ts') ? 'video/mp2t' : 'application/octet-stream');
  fs.createReadStream(full).pipe(res);
});

/* direct passthrough for already-native sources, with Range + headers */
app.get('/stream/:id', async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s?.url) return res.status(404).end();
  touch(s);

  const range = req.headers.range;
  const upstream = await fetch(s.url, {
    headers: {
      ...(s.referer ? { Referer: s.referer, 'User-Agent': UA } : {}),
      ...(range ? { Range: range } : {}),
    },
  });

  res.status(upstream.status);
  for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
    const v = upstream.headers.get(h);
    if (v) res.set(h, v);
  }
  res.set('Cache-Control', 'private, max-age=60');
  if (!upstream.body) return res.end();

  Readable.fromWeb(upstream.body).pipe(res);
});

app.delete('/:id', (req, res) => {
  const s = sessions.get(req.params.id);
  if (s) kill(s);
  res.status(204).end();
});

app.listen(PORT, () => console.log(`bridge on :${PORT}`));
