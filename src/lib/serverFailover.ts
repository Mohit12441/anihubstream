import type { PlayServer } from '../components/player/PlayerInput';

function normalizeAudio(server: PlayServer): 'sub' | 'dub' | 'hindi' {
  const audio = (server.audio || '').toLowerCase();
  const id = (server.id || '').toLowerCase();
  if (audio === 'hindi' || id.includes('hindiflix') || id.includes('hindi')) return 'hindi';
  if (audio === 'dub' || id.includes('-dub')) return 'dub';
  return 'sub';
}

function isTorrentServer(server: PlayServer): boolean {
  const prov = (server.provider || '').toLowerCase();
  const id = (server.id || '').toLowerCase();
  return prov === 'torrent' || id.startsWith('torrent:') || (server.type as string) === 'torrent';
}

function providerOf(server: PlayServer): string {
  if (server.provider) return server.provider.toLowerCase();
  return server.id.includes(':') ? server.id.split(':')[0].toLowerCase() : '';
}

/**
 * Selects the best next available server when the current server errors or stalls.
 * Priority:
 *  1. Same provider, different mirror, same audio
 *  2. Other HTTP/HLS/MP4 providers, same audio
 *  3. Other HTTP/HLS/MP4 providers, any audio (e.g. HindiFlix unavailable -> AnimeSalt / AniKoto / HiAnime)
 *  4. P2P torrent fallback strictly last
 */
export function findNextFailoverServer(
  servers: PlayServer[],
  currentServerId: string | undefined | null,
  failedIds: ReadonlySet<string>,
  preferredAudio: 'sub' | 'dub' | 'hindi' = 'sub',
): PlayServer | null {
  if (!Array.isArray(servers) || servers.length === 0) return null;

  const currentLower = (currentServerId || '').toLowerCase();
  const currentServer = servers.find((s) => s.id.toLowerCase() === currentLower) || null;
  const currentProv = currentServer
    ? providerOf(currentServer)
    : (currentLower.includes(':') ? currentLower.split(':')[0] : '');

  const candidates = servers.filter((s) => {
    if (!s || !s.id) return false;
    if (s.id.toLowerCase() === currentLower) return false;
    if (failedIds.has(s.id)) return false;
    if (s.status === 'unavailable') return false;
    return true;
  });

  if (candidates.length === 0) return null;

  const scoreCandidate = (s: PlayServer): number => {
    const prov = providerOf(s);
    const audio = normalizeAudio(s);
    const torrent = isTorrentServer(s);

    if (torrent) return 1000;

    let score = 0;
    const sameProv = currentProv && prov === currentProv;
    const sameAudio = audio === preferredAudio;

    if (sameProv && sameAudio) score += 10;
    else if (!sameProv && sameAudio) score += 20;
    else if (sameProv && !sameAudio) score += 30;
    else score += 40;

    // If Hindi was requested/active and failed, prefer AnimeSalt (multi-audio Hindi) next
    if (preferredAudio === 'hindi' && prov === 'animesalt') {
      score -= 5;
    }

    // Prefer ready servers over probing/unknown
    if (s.status === 'ready') score -= 1;

    return score;
  };

  const sorted = [...candidates].sort((a, b) => scoreCandidate(a) - scoreCandidate(b));
  return sorted[0] || null;
}
