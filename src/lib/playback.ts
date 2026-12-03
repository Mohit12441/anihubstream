export type PlaybackPlan =
  | { type: 'progressive' | 'hls'; src: string; sessionId?: string; mode?: never; referer?: string | null; rewriteUrl?: string }
  | { mode: 'direct-hls'; src: string; referer: string | null; rewriteUrl?: string; type?: 'hls' | 'progressive'; sessionId?: never }
  | { mode: 'mpegts'; src: string; type?: 'mpegts'; sessionId?: never }
  | { mode: 'external'; src: string; type?: 'external'; sessionId?: never };

export interface BridgeTorrentFile {
  i: number;
  name: string;
  size: number;
}

const HLS_BRIDGE =
  (import.meta as any).env?.VITE_HLS_BRIDGE_URL ||
  (import.meta as any).env?.VITE_BRIDGE_URL ||
  '';

export function getHlsBridgeBase(): string {
  return HLS_BRIDGE ? String(HLS_BRIDGE).replace(/\/+$/, '') : '';
}

export function isHlsBridgeConfigured(): boolean {
  return Boolean(getHlsBridgeBase());
}

export async function planFromDirect(
  animeId: string,
  ep: number | string,
  audio = 'sub',
  rewrite = false,
): Promise<Extract<PlaybackPlan, { mode: 'direct-hls' }>> {
  const baseQuery = `/api/direct?anime_id=${encodeURIComponent(animeId)}&ep=${encodeURIComponent(String(ep))}&audio=${encodeURIComponent(audio)}`;
  if (rewrite) {
    return {
      mode: 'direct-hls',
      src: `${baseQuery}&rewrite=1`,
      referer: null,
      rewriteUrl: `${baseQuery}&rewrite=1`,
    };
  }
  const res = await fetch(baseQuery);
  const d = await res.json();
  if (!res.ok || d?.error || !d?.url) {
    throw new Error(d?.error || `Direct resolve failed (${res.status})`);
  }
  return {
    mode: 'direct-hls',
    src: d.url,
    referer: d.referer ?? null,
    rewriteUrl: `${baseQuery}&rewrite=1`,
  };
}

export async function planFromUrl(
  url: string,
  referer = '',
  force = false,
): Promise<PlaybackPlan> {
  const base = getHlsBridgeBase() || 'http://localhost:8080';
  const res = await fetch(`${base}/info`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ url, referer, force }),
  });
  const info = await res.json();
  if (!res.ok || info.error) {
    throw new Error(info.error || `Bridge /info failed (${res.status})`);
  }
  return info.native
    ? { type: 'progressive', src: `${base}/stream/${info.id}`, sessionId: info.id }
    : { type: 'hls', src: `${base}/hls/${info.id}/index.m3u8`, sessionId: info.id };
}

export async function planFromMagnet(
  magnet: string,
  torrentUrl = '',
): Promise<{ id: string; name: string; files: BridgeTorrentFile[] }> {
  const base = getHlsBridgeBase() || 'http://localhost:8080';
  const res = await fetch(`${base}/add`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ magnet, torrentUrl }),
  });
  const data = await res.json();
  if (!res.ok || data.error) {
    throw new Error(data.error || `Bridge /add failed (${res.status})`);
  }
  return data;
}

export function magnetHlsUrl(sessionId: string, fileIndex = 0): string {
  const base = getHlsBridgeBase() || 'http://localhost:8080';
  return `${base}/hls/${encodeURIComponent(sessionId)}/index.m3u8?f=${encodeURIComponent(String(fileIndex))}`;
}
