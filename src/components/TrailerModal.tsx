import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { X, Play, Film, ExternalLink, Info, Search } from 'lucide-react';
import { cleanAnimeTitle, type Anime } from '../data/model';
import { soundFx } from '../lib/soundFx';
import '../styles/trailer-modal.css';

// Client-side cache to make reopening trailers 0ms
const trailerCache = new Map<string, string | null>();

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
  const [loading, setLoading] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    const handleOpen = (e: Event) => {
      const custom = e as CustomEvent<Anime>;
      if (custom.detail) {
        setAnime(custom.detail);
        soundFx.playChime();
      }
    };

    window.addEventListener('anihub:open-trailer', handleOpen);
    return () => window.removeEventListener('anihub:open-trailer', handleOpen);
  }, []);

  useEffect(() => {
    if (!anime) {
      setYoutubeId(null);
      setLoading(false);
      return;
    }

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setAnime(null);
    };
    window.addEventListener('keydown', onKey);

    // 1. Check if anime already has an embedded valid YouTube ID or URL
    const existingId = extractYoutubeId(anime.trailer);
    if (existingId) {
      setYoutubeId(existingId);
      setLoading(false);
      return () => window.removeEventListener('keydown', onKey);
    }

    // 2. Check client-side memory cache
    if (trailerCache.has(anime.id)) {
      setYoutubeId(trailerCache.get(anime.id) || null);
      setLoading(false);
      return () => window.removeEventListener('keydown', onKey);
    }

    // 3. Resolve via API / Edge / AniList
    let cancelled = false;
    setLoading(true);

    const cleanTitle = cleanAnimeTitle(anime.title);
    const resolve = async () => {
      let resolvedId: string | null = null;
      try {
        const res = await fetch(`/api/trailer?id=${encodeURIComponent(anime.id)}&title=${encodeURIComponent(cleanTitle)}`, {
          signal: AbortSignal.timeout(4000),
        });
        if (res.ok) {
          const data = await res.json();
          if (data && data.youtubeId) {
            resolvedId = data.youtubeId;
          }
        }
      } catch {}

      // Fallback directly to client-side AniList GraphQL if edge endpoint didn't find or errored
      if (!resolvedId) {
        resolvedId = await fetchClientAniListTrailer(cleanTitle);
      }

      if (!cancelled) {
        trailerCache.set(anime.id, resolvedId);
        setYoutubeId(resolvedId);
        setLoading(false);
      }
    };

    resolve();

    return () => {
      cancelled = true;
      window.removeEventListener('keydown', onKey);
    };
  }, [anime]);

  if (!anime) return null;

  const cleanTitle = cleanAnimeTitle(anime.title);
  const isUpcoming = anime.status === 'Upcoming' || anime.status === 'NOT_YET_RELEASED';
  const youtubeSearchUrl = `https://www.youtube.com/results?search_query=${encodeURIComponent(cleanTitle + ' anime official trailer')}`;

  const handleWatchNow = () => {
    soundFx.playClick();
    setAnime(null);
    navigate(isUpcoming ? `/anime/${anime.id}` : `/watch/${anime.id}/1`);
  };

  const handleViewDetails = () => {
    soundFx.playClick();
    setAnime(null);
    navigate(`/anime/${anime.id}`);
  };

  return (
    <div
      className="trailer-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${cleanTitle} Trailer`}
      onClick={() => setAnime(null)}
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
            onClick={() => setAnime(null)}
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
              src={`https://www.youtube-nocookie.com/embed/${youtubeId}?autoplay=1&rel=0&modestbranding=1&enablejsapi=1`}
              title={`${cleanTitle} Official Trailer`}
              className="trailer-modal__iframe"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
              allowFullScreen
            />
          ) : (
            <div className="trailer-modal__state">
              <Film size={40} className="trailer-modal__film-icon" style={{ opacity: 0.6 }} />
              <div className="trailer-modal__state-text">Official Trailer Not Available</div>
              <div className="trailer-modal__state-subtext">
                An official promotional trailer was not found in verified archives. You can search for clips directly on YouTube.
              </div>
              <a
                href={youtubeSearchUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="trailer-modal__fallback-btn"
              >
                <Search size={15} />
                <span>Search YouTube for Trailers</span>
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
              href={youtubeSearchUrl}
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
              <span>{isUpcoming ? 'View Series' : 'Watch Episode 1'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
