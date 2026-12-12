// @ts-check
/**
 * Cloudflare Pages Function proxy for AniPM / Settlar / CNO HLS streams.
 * Egresses from Cloudflare's ASN with browser-parity headers, reads upstream
 * into a single ArrayBuffer (never double-reading the body), and rewrites
 * HLS playlist URIs through this proxy so segments load cleanly in hls.js.
 */

const ALLOWED_ANIPM_HOSTS = [
  'ani.pm',
  'cno.to',
  'settlar.io',
  'beamcube.top',
  'lumenbox.top',
];

function isAllowedHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  return ALLOWED_ANIPM_HOSTS.some((d) => host === d || host.endsWith(`.${d}`));
}

function corsHeaders(extra = {}) {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    ...extra,
  };
}

export async function onRequest(context) {
  const { request } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: corsHeaders({ 'Access-Control-Max-Age': '86400' }) });
  }

  const reqUrl = new URL(request.url);
  const target = reqUrl.searchParams.get('u') || reqUrl.searchParams.get('url');
  if (!target) {
    return new Response('Missing u parameter', { status: 400, headers: corsHeaders() });
  }

  let parsedTarget;
  try {
    parsedTarget = new URL(target);
  } catch {
    return new Response('Invalid u parameter', { status: 400, headers: corsHeaders() });
  }

  if ((parsedTarget.protocol !== 'https:' && parsedTarget.protocol !== 'http:') || !isAllowedHost(parsedTarget.hostname)) {
    return new Response('Host not allowed', { status: 403, headers: corsHeaders() });
  }

  const isSettlar = reqUrl.searchParams.get('ref') === 'settlar' || parsedTarget.hostname.toLowerCase().endsWith('settlar.io');
  const activeReferer = isSettlar ? 'https://embed.settlar.io/' : 'https://ani.pm/';
  const activeOrigin = isSettlar ? 'https://embed.settlar.io' : 'https://ani.pm';

  let upstream;
  try {
    upstream = await fetch(parsedTarget.href, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        'Accept': '*/*',
        'Accept-Language': 'en-US,en;q=0.9',
        'Referer': activeReferer,
        'Origin': activeOrigin,
        'Sec-Fetch-Dest': 'empty',
        'Sec-Fetch-Mode': 'cors',
        'Sec-Fetch-Site': 'cross-site',
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    return new Response(`Upstream fetch failed: ${err?.message || 'error'}`, {
      status: 502,
      headers: corsHeaders({ 'Content-Type': 'text/plain; charset=utf-8' }),
    });
  }

  // Read upstream body once into a buffer so status checks/logging never drain a reused stream.
  const buf = await upstream.arrayBuffer();
  const ct = upstream.headers.get('content-type') || '';
  const refSuffix = isSettlar ? '&ref=settlar' : '';
  const isPlaylist = ct.toLowerCase().includes('mpegurl') || parsedTarget.pathname.toLowerCase().endsWith('.m3u8');

  if (upstream.ok && isPlaylist) {
    const rawText = new TextDecoder().decode(buf);
    const rewritten = rawText
      .split('\n')
      .map((line) => {
        const trimmed = line.trim();
        if (!trimmed) return line;
        if (trimmed.startsWith('#')) {
          return trimmed.replace(/URI="([^"]+)"/g, (_, uri) => {
            const abs = new URL(uri, parsedTarget.href).href;
            return `URI="/api/test-proxy?u=${encodeURIComponent(abs)}${refSuffix}"`;
          });
        }
        const abs = new URL(trimmed, parsedTarget.href).href;
        return `/api/test-proxy?u=${encodeURIComponent(abs)}${refSuffix}`;
      })
      .join('\n');

    return new Response(rewritten, {
      status: 200,
      headers: corsHeaders({
        'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
        'Cache-Control': 'public, max-age=30',
      }),
    });
  }

  return new Response(buf, {
    status: upstream.status,
    headers: corsHeaders({
      'Content-Type': ct || 'application/octet-stream',
      'Cache-Control': upstream.ok ? 'public, max-age=30' : 'no-store',
    }),
  });
}
