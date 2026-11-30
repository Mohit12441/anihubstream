import { useEffect, useState, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Play, Film, ExternalLink, Info } from 'lucide-react';
import { cleanAnimeTitle, type Anime } from '../data/model';
import { resolveTitleLink } from './AnimeSpotlightCard';
import { soundFx } from '../lib/soundFx';
import '../styles/trailer-modal.css';

// Client-side cache to make reopening trailers 0ms
const trailerCache = new Map<string, { youtubeId: string | null; alternateYoutubeId: string | null; watchUrl: string | null }>();

/**
 * Extracts an 11-char YouTube ID from any raw string or URL
 */
function extractYoutubeId(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (/^[a-zA-Z0-9_-]{11}$/.test(trimmed)) {
    return trimmed;
  }
  const match = trimmed.match(/(?:youtu\.be\/|youtube\.com\/(?:embed\/|v\/|watch\?v=|watch\?.+&v=))([\w-]{11})/);
  return match && match[1] ? match[1] : null;
}

/**
 * Direct client-side AniList fallback if backend edge endpoint is unreachable
 */
async function fetchClientAniListTrailer(title: string): Promise<string | null> {
  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: `query ($search: String) { Media(search: $search, type: ANIME) { id trailer { id site } } }`,
        variables: { search: title },
      }),
      signal: AbortSignal.timeout(3500),
    });
    if (res.ok) {
      const data = await res.json();
      const tr = data?.data?.Media?.trailer;
      if (tr && tr.id && (!tr.site || tr.site.toLowerCase() === 'youtube')) {
        return tr.id.trim();
      }
    }
  } catch {}
  return null;
}

export function TrailerModal() {
  const [anime, setAnime] = useState<Anime | null>(null);
  const [youtubeId, setYoutubeId] = useState<string | null>(null);
  const [alternateYoutubeId, setAlternateYoutubeId] = useState<string | null>(null);
  const [watchUrl, setWatchUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [hasSwapped, setHasSwapped] = useState(false);
  const navigate = useNavigate();

  const closeModal = useCallback(() => {
    setAnime(null);
    setYoutubeId(null);
    setAlternateYoutubeId(null);
    setWatchUrl(null);
    setLoading(false);
    setHasSwapped(false);
  }, []);

  useEffect(() => {
    const handleOpen = (e: Event) => {
      const custom = e as CustomEvent<Anime>;
      if (custom.detail) {
        setAnime(custom.detail);
        setHasSwapped(false);
        soundFx.playChime();
      }
    };

    window.addEventListener('anihub:open-trailer', handleOpen);
    return () => window.removeEventListener('anihub:open-trailer', handleOpen);
  }, []);

  // Listen for YouTube IFrame player errors (101: embed disabled, 150: restricted, 153: config error)
  useEffect(() => {
    if (!youtubeId) return;

    const onMessage = (e: MessageEvent) => {
      if (typeof e.origin === 'string' && !e.origin.includes('youtube') && e.origin !== window.location.origin) return;
      try {
        const data = typeof e.data === 'string' ? JSON.parse(e.data) : e.data;
        if (data && (data.event === 'onError' || data.info === 101 || data.info === 150 || data.info === 153 || data.info === 100 || data.info === 2 || data.info === 5)) {
          const errCode = data.info || 101;
          console.warn(`[TrailerModal] YouTube player error ${errCode} for ID ${youtubeId}`);
          if (!hasSwapped && alternateYoutubeId && alternateYoutubeId !== youtubeId) {
            console.log(`[TrailerModal] Swapping to alternate YouTube trailer ID: ${alternateYoutubeId}`);
            setHasSwapped(true);
            setYoutubeId(alternateYoutubeId);
            setWatchUrl(`https://www.youtube.com/watch?v=${alternateYoutubeId}`);
            setAlternateYoutubeId(null);
          } else {
            console.log('[TrailerModal] Fallback path engaged; unmounting iframe');
            setYoutubeId(null);
            setAlternateYoutubeId(null);
          }
        }
      } catch (_) {}
    };

    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [youtubeId, alternateYoutubeId, hasSwapped]);

  useEffect(() => {
    if (!anime) {
      setYoutubeId(null);
      setAlternateYoutubeId(null);
      setWatchUrl(null);
      setLoading(false);
      setHasSwapped(false);
      return;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };
    window.addEventListener('keydown', onKey);

    // 1. Check if anime already has an embedded valid YouTube ID or URL
    const existingId = extractYoutubeId(anime.trailer);
    if (existingId) {
      setYoutubeId(existingId);
      setWatchUrl(`https://www.youtube.com/watch?v=${existingId}`);
      setLoading(false);
      return () => window.removeEventListener('keydown', onKey);
    }

    // 2. Check client-side memory cache
    if (trailerCache.has(anime.id)) {
      const cached = trailerCache.get(anime.id);
      setYoutubeId(cached?.youtubeId || null);
      setAlternateYoutubeId(cached?.alternateYoutubeId || null);
      setWatchUrl(cached?.watchUrl || (cached?.youtubeId ? `https://www.youtube.com/watch?v=${cached.youtubeId}` : null));
      setLoading(false);
      return () => window.removeEventListener('keydown', onKey);
    }

    // 3. Resolve via API / Edge / AniList
    let cancelled = false;
    setLoading(true);

    const cleanTitle = cleanAnimeTitle(anime.title);
    const resolve = async () => {
      let resolvedId: string | null = null;
      let resolvedAlt: string | null = null;
      let resolvedWatch: string | null = null;

      try {
        const res = await fetch(`/api/trailer?id=${encodeURIComponent(anime.id)}&title=${encodeURIComponent(cleanTitle)}`, {
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const data = await res.json();
          if (data && data.youtubeId) {
            resolvedId = data.youtubeId;
            resolvedAlt = data.alternateYoutubeId || null;
            resolvedWatch = data.watchUrl || `https://www.youtube.com/watch?v=${data.youtubeId}`;
          } else if (data && data.watchUrl) {
            resolvedWatch = data.watchUrl;
          }
        }
      } catch {}

      // Fallback directly to client-side AniList GraphQL if edge endpoint didn't find or errored
      if (!resolvedId) {
        resolvedId = await fetchClientAniListTrailer(cleanTitle);
        if (resolvedId && !resolvedWatch) {
          resolvedWatch = `https://www.youtube.com/watch?v=${resolvedId}`;
        }
      }

      if (!cancelled) {
        trailerCache.set(anime.id, {
          youtubeId: resolvedId,
          alternateYoutubeId: resolvedAlt,
          watchUrl: resolvedWatch,
        });
        setYoutubeId(resolvedId);
        setAlternateYoutubeId(resolvedAlt);
        setWatchUrl(resolvedWatch);
        setLoading(false);
      }
    };

    resolve();

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [anime, closeModal]);

  if (!anime) return null;

  const cleanTitle = cleanAnimeTitle(anime.title);
  const titleLink = resolveTitleLink(anime.status, anime.id);
  const youtubeSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanTitle + ' anime official trailer')}`;
  const originParam = typeof window !== 'undefined' && window.location?.origin
    ? encodeURIComponent(window.location.origin)
    : '';
  const embedUrl = youtubeId
    ? `https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1${originParam ? `&origin=${originParam}` : ''}`
    : '';

  const handleWatchNow = () => {
    soundFx.playClick();
    closeModal();
    navigate(titleLink.href);
  };

  const handleViewDetails = () => {
    soundFx.playClick();
    closeModal();
    navigate(`/anime/${anime.id}`);
  };

  return (
    <div
      className="trailer-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${cleanTitle} Trailer`}
      onClick={closeModal}
    >
      <div className="trailer-modal" onClick={(e) => e.stopPropagation()}>
        <div className="trailer-modal__header">
          <div className="trailer-modal__title-row">
            <Film size={18} className="trailer-modal__film-icon" aria-hidden="true" />
            <h2 className="trailer-modal__title">{cleanTitle}</h2>
            <span className="trailer-modal__badge">Official Trailer</span>
          </div>
          <button
            type="button"
            className="trailer-modal__close-btn"
            onClick={closeModal}
            aria-label="Close trailer"
          >
            <X size={20} />
          </button>
        </div>

        <div className="trailer-modal__player-wrap">
          {loading ? (
            <div className="trailer-modal__state">
              <div className="trailer-modal__spinner" />
              <div className="trailer-modal__state-text">Finding official trailer...</div>
              <div className="trailer-modal__state-subtext">Connecting to official anime archives for {cleanTitle}</div>
            </div>
          ) : youtubeId ? (
            <iframe
              key={youtubeId}
              src={embedUrl}
              title={`${cleanTitle} Official Trailer`}
              className="trailer-modal__iframe"
              referrerPolicy="strict-origin-when-cross-origin"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          ) : (
            <div className="trailer-modal__state">
              <Film size={40} className="trailer-modal__film-icon" style={{ opacity: 0.6 }} />
              <div className="trailer-modal__state-text">
                {watchUrl ? 'Official Trailer on YouTube' : 'Official Trailer Not Available'}
              </div>
              <div className="trailer-modal__state-subtext">
                {watchUrl
                  ? 'Third-party embedded playback is restricted by the studio. Watch the full verified official trailer directly on YouTube.'
                  : 'An official promotional trailer was not found in verified archives. You can search for clips directly on YouTube.'}
              </div>
              <a
                href={watchUrl || youtubeSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="trailer-modal__fallback-btn"
              >
                <ExternalLink size={15} />
                <span>Watch on YouTube</span>
              </a>
            </div>
          )}
        </div>

        <div className="trailer-modal__footer">
          <div className="trailer-modal__meta">
            {anime.rating > 0 && <span className="trailer-modal__rating">★ {anime.rating.toFixed(1)}</span>}
            {anime.year > 0 && <span>{anime.year}</span>}
            {anime.kind && <span className="trailer-modal__kind">{anime.kind}</span>}
          </div>

          <div className="trailer-modal__actions">
            <a
              href={watchUrl || youtubeSearchUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="trailer-modal__btn-ext"
              title="Open in YouTube"
            >
              <ExternalLink size={15} />
              <span>YouTube</span>
            </a>

            <button
              type="button"
              className="trailer-modal__btn-details"
              onClick={handleViewDetails}
            >
              <Info size={16} />
              <span>Details</span>
            </button>

            <button
              type="button"
              className="trailer-modal__btn-watch"
              onClick={handleWatchNow}
            >
              <Play size={16} fill="currentColor" strokeWidth={0} />
              <span>{titleLink.label}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
