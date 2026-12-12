// @ts-check

export const AW_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
export const EXTRACT_CACHE_TTL_MS = 5 * 60 * 1000;
export const extractCache = new Map();

export function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8' },
  });
}

export function checkAllowedClientOrigin(request) {
  const clientOrigin = request.headers.get('origin') || '';
  const host = request.headers.get('host') || '';
  if (!clientOrigin) return true;
  try {
    const origHost = new URL(clientOrigin).host;
    if (
      origHost !== host &&
      !origHost.includes('localhost') &&
      !origHost.includes('127.0.0.1') &&
      !origHost.includes('anihubstream')
    ) {
      return false;
    }
  } catch {}
  return true;
}

export async function fetchWithRetry(url, options = {}, attempts = 2) {
  let lastErr = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fetch(url, { ...options, signal: AbortSignal.timeout(20_000) });
    } catch (err) {
      lastErr = err;
      if (i < attempts - 1) await new Promise((r) => setTimeout(r, 400));
    }
  }
  throw lastErr || new Error('fetch failed');
}

export function extractCodeAndOrigin(reqUrl, body) {
  let code = '';
  let url = '';
  if (body && typeof body === 'object') {
    code = body.code || body.id || body.embedCode || '';
    url = body.url || body.u || body.embedUrl || body.embed || '';
  }
  if (!code) code = reqUrl.searchParams.get('code') || reqUrl.searchParams.get('id') || '';
  if (!url) url = reqUrl.searchParams.get('url') || reqUrl.searchParams.get('u') || '';

  let origin = '';
  if (body && typeof body === 'object' && typeof body.origin === 'string' && body.origin.startsWith('http')) {
    origin = body.origin;
  }
  if (url) {
    try {
      const u = new URL(url);
      if (!origin) origin = u.origin;
      if (!code) code = u.pathname.split('/').filter(Boolean).pop() || '';
    } catch {}
  }
  if (!origin) origin = 'https://mfw09.org';
  if (!code) code = reqUrl.searchParams.get('code') || '';
  return { code: String(code || '').trim(), origin, url };
}

function b64urlToBytes(input) {
  const s = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 === 0 ? 0 : 4 - (s.length % 4);
  const bin = atob(s + '='.repeat(pad));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function selectPlaybackKeyParts(playback) {
  const parts = Array.isArray(playback?.key_parts) ? playback.key_parts : [];
  const version = Number(String(playback?.version || '').trim());
  if (!Number.isInteger(version) || version < 1 || version > 20) return parts;
  const a = version;
  const b = 31 - version;
  if (a < 1 || b < 1 || a > parts.length || b > parts.length) return parts;
  return [parts[a - 1], parts[b - 1]];
}

export async function decryptPlayback(playback) {
  const parts = selectPlaybackKeyParts(playback);
  if (!parts.length) return null;
  const chunks = parts.map((p) => b64urlToBytes(p));
  const total = chunks.reduce((n, c) => n + c.length, 0);
  const keyBytes = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) { keyBytes.set(c, off); off += c.length; }
  const key = await crypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['decrypt']);
  const iv = b64urlToBytes(playback.iv);
  const payload = b64urlToBytes(playback.payload);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, payload);
  return new TextDecoder().decode(plain);
}

export function m3u8FromPlaybackJson(json, origin) {
  try {
    const j = typeof json === 'string' ? JSON.parse(json) : json;
    const sources = Array.isArray(j?.sources) ? j.sources : [];
    for (const s of sources) {
      const url = s?.url || s?.src || s?.file;
      if (typeof url !== 'string' || !url) continue;
      const mime = String(s?.mime_type || s?.mimeType || '');
      if (/mpegurl/i.test(mime) || /\.m3u8(?:\?|$)/i.test(url)) {
        return url.startsWith('http') ? url : new URL(url, origin).href;
      }
    }
    for (const s of sources) {
      const url = s?.url || s?.src || s?.file;
      if (typeof url === 'string' && url) return url.startsWith('http') ? url : new URL(url, origin).href;
    }
  } catch {}
  return null;
}

export function extractM3u8FromText(text, origin) {
  if (!text) return null;
  let m = text.match(/https?:\/\/[^"'\s<>]+\.m3u8[^"'\s<>]*/i);
  if (m) return m[0];
  m = text.match(/["']([^"']+\.m3u8[^"']*)["']/i);
  if (m) {
    try {
      return new URL(m[1], origin).href;
    } catch {}
  }
  try {
    const j = JSON.parse(text);
    const cand = j?.m3u8 || j?.url || j?.file || j?.src || j?.data?.m3u8 || j?.data?.url || j?.data?.file || j?.playback?.url || j?.result?.url;
    if (typeof cand === 'string' && cand) {
      return cand.startsWith('http') ? cand : new URL(cand, origin).href;
    }
  } catch {}
  return null;
}

export async function getCachedAwM3u8(env, code) {
  if (!code) return null;
  const mem = extractCache.get(code);
  if (mem && mem.expiresAt > Date.now()) return mem.m3u8;
  if (env?.STREAM_KV) {
    try {
      const kvHit = await env.STREAM_KV.get(`aw:m3u8:${code}`, 'json');
      if (kvHit?.m3u8) {
        extractCache.set(code, { m3u8: kvHit.m3u8, expiresAt: Date.now() + EXTRACT_CACHE_TTL_MS });
        return kvHit.m3u8;
      }
    } catch {}
  }
  return null;
}

export async function setCachedAwM3u8(env, code, m3u8, expiresInSec = 1800) {
  if (!code || !m3u8) return;
  const ttlSec = Math.max(60, Number(expiresInSec || 1800) - 120);
  extractCache.set(code, { m3u8, expiresAt: Date.now() + Math.min(ttlSec * 1000, EXTRACT_CACHE_TTL_MS) });
  if (env?.STREAM_KV) {
    try {
      await env.STREAM_KV.put(`aw:m3u8:${code}`, JSON.stringify({ m3u8 }), { expirationTtl: ttlSec });
    } catch {}
  }
}

export async function verifyAndFetchPlayback({ code, origin, powToken, solution }) {
  const commonHeaders = {
    'User-Agent': AW_UA,
    Origin: origin,
    Referer: `${origin}/`,
    Accept: '*/*',
    'Content-Type': 'application/json',
  };

  const verifyRes = await fetchWithRetry(`${origin}/api/videos/${encodeURIComponent(code)}/embed/captcha/verify`, {
    method: 'POST',
    headers: commonHeaders,
    body: JSON.stringify({ pow_token: powToken, solution: String(solution) }),
  });
  if (!verifyRes.ok) return { m3u8: null, error: `verify:${verifyRes.status}` };
  const verifyJson = await verifyRes.json().catch(() => null);
  const vpayload = (verifyJson && (verifyJson.data || verifyJson)) || {};
  const directM3u8 = extractM3u8FromText(JSON.stringify(vpayload), origin);
  if (directM3u8) {
    return { m3u8: directM3u8, expiresIn: Number(vpayload.expires_in || 1800) };
  }

  const token = String(vpayload.token || vpayload.captchaToken || vpayload.captcha_token || '');
  if (!token) return { m3u8: null, error: vpayload.reason || 'token-missing' };

  const playbackRes = await fetchWithRetry(`${origin}/api/videos/${encodeURIComponent(code)}/embed/playback`, {
    method: 'POST',
    headers: {
      ...commonHeaders,
      'X-Captcha-Token': token,
      'X-Embed-Origin': origin,
      'X-Embed-Referer': `${origin}/e/${encodeURIComponent(code)}`,
    },
    body: JSON.stringify({ fingerprint: { token: 'x', viewer_id: 'x', device_id: 'x', confidence: 0 } }),
  });
  if (!playbackRes.ok) return { m3u8: null, error: `playback:${playbackRes.status}` };
  const playbackJson = await playbackRes.json().catch(() => null);
  const playback = playbackJson?.playback || playbackJson?.data?.playback || null;
  if (!playback) return { m3u8: null, error: 'playback-missing' };

  const decrypted = await decryptPlayback(playback).catch(() => null);
  const m3u8 = decrypted ? m3u8FromPlaybackJson(decrypted, origin) : null;
  return { m3u8, expiresIn: Number(vpayload.expires_in || 1800) };
}
