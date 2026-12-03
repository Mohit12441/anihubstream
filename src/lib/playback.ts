export type PlaybackPlan =
  | { type: 'progressive' | 'hls'; src: string; sessionId?: string; mode?: never; referer?: string | null; rewriteUrl?: string }
  | { mode: 'direct-hls'; src: string; referer: string | null; rewriteUrl?: string; type?: 'hls' | 'progressive'; sessionId?: never }
  | { mode: 'mpegts'; src: string; type?: 'mpegts'; sessionId?: never }
  | { mode: 'external'; src: string; type?: 'external'; sessionId?: never };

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
