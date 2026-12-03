// @ts-check
import { resolveDirect } from './_direct.js';

function jsonNoStore(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
  });
}

function rewriteDirectPlaylist(text, baseUrl, referer) {
  const toProxy = (rawUri) => {
    try {
      const abs = new URL(rawUri, baseUrl).toString();
      const refPart = referer ? `&referer=${encodeURIComponent(referer)}` : '';
      return `/api/proxy?url=${encodeURIComponent(abs)}${refPart}`;
    } catch {
      return rawUri;
    }
  };

  return text
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#EXT-X-KEY') && trimmed.includes('URI="')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri) => `URI="${toProxy(uri)}"`);
      }
      if (trimmed.startsWith('#')) return line;
      return toProxy(trimmed);
    })
    .join('\n');
}

export const onRequestGet = async ({ request, env }) => {
  try {
    const reqUrl = new URL(request.url);
    const animeId = (reqUrl.searchParams.get('anime_id') || '').trim();
    const ep = (reqUrl.searchParams.get('ep') || '').trim();
    const audio = (reqUrl.searchParams.get('audio') || 'sub').trim() || 'sub';
    const slug = (reqUrl.searchParams.get('slug') || animeId).trim();
    const rewrite = reqUrl.searchParams.get('rewrite') === '1';

    if (!animeId || !ep) {
      return jsonNoStore({ error: 'anime_id and ep are required' }, 400);
    }

    const kvKey = `direct:${animeId}:${ep}:${audio}`;
    let entry = null;
    let fresh = false;

    if (env?.STREAM_KV) {
      try {
        const cached = await env.STREAM_KV.get(kvKey, 'json');
        if (cached?.url) {
          const r = await fetch(cached.url, {
            method: 'GET',
            headers: {
              ...(cached.referer ? { Referer: cached.referer } : {}),
              Range: 'bytes=0-0',
            },
            redirect: 'follow',
            signal: AbortSignal.timeout(4_000),
          });
          if (r.ok || r.status === 206) {
            entry = cached;
          }
        }
      } catch {
        entry = null;
      }
    }

    if (!entry) {
      const resolved = await resolveDirect({ slug, ep, audio, env });
      entry = {
        url: resolved.url,
        referer: resolved.referer ?? null,
        provider: resolved.provider,
        height: resolved.height || 1080,
      };
      fresh = true;
      if (env?.STREAM_KV) {
        await env.STREAM_KV
          .put(kvKey, JSON.stringify(entry), { expirationTtl: 2400 })
          .catch(() => {});
      }
    }

    if (rewrite) {
      const plRes = await fetch(entry.url, {
        headers: entry.referer ? { Referer: entry.referer } : {},
        signal: AbortSignal.timeout(8_000),
      });
      if (!plRes.ok) {
        return jsonNoStore({ error: `playlist fetch failed (${plRes.status})` }, 502);
      }
      const rewritten = rewriteDirectPlaylist(await plRes.text(), entry.url, entry.referer);
      return new Response(rewritten, {
        status: 200,
        headers: {
          'content-type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    return jsonNoStore({
      mode: 'direct-hls',
      provider: entry.provider,
      height: entry.height || 1080,
      fresh,
      url: entry.url,
      referer: entry.referer ?? null,
      expiresIn: 2400,
    });
  } catch (err) {
    return jsonNoStore({ error: err?.message || String(err) }, 502);
  }
};
