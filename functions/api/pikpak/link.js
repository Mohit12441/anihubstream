import { resolvePikPakShare, md5Hex } from '../_pikpak.js';

const json = (o, s = 200) =>
  new Response(JSON.stringify(o), {
    status: s,
    headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
  });

export async function onRequestGet({ request, env }) {
  const share = new URL(request.url).searchParams.get('share');
  if (!share) return json({ error: 'share required' }, 400);

  const cacheKey = `link:${md5Hex(share)}`;
  const cached = env?.STREAM_KV ? await env.STREAM_KV.get(cacheKey, 'json').catch(() => null) : null;
  const resolved = cached ?? (await resolvePikPakShare(share));
  if (!resolved) return json({ error: 'pikpak_resolve_failed' }, 502);

  if (!cached && env?.STREAM_KV) {
    await env.STREAM_KV.put(cacheKey, JSON.stringify(resolved), { expirationTtl: 7200 }).catch(() => {});
  }

  return json({
    title: resolved.fileName || resolved.title || '',
    fileId: resolved.fileId || '',
    totalBytes: resolved.totalBytes || 0,
    variants: (resolved.variants || []).map((m) => {
      const container = String(m.container || '').toLowerCase();
      return {
        kind: m.mediaName,
        label: `${m.mediaName} · ${m.container || 'video'}`,
        container: m.container,
        videoCodec: m.videoCodec,
        audioCodec: m.audioCodec,
        height: m.height,
        width: m.width,
        proxied: `/api/proxy?url=${encodeURIComponent(m.url)}&referer=https%3A%2F%2Fmypikpak.com%2F&p=pikpak`,
        mode: m.browserPlayable
          ? 'native'
          : container.includes('mpegts')
            ? 'mpegts'
            : 'external',
      };
    }),
  });
}
