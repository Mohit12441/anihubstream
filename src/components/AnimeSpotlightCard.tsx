// @ts-check
import { Link } from 'react-router-dom';
import { Play, Star, Sparkles, Tv, ShieldCheck } from 'lucide-react';
import type { ResolvedAnime } from '../data/animeResolver';
import '../styles/news.css';

/**
 * Resolves title link and CTA label based on release status.
 * Upcoming, announced, or unreleased series route to overview instead of an empty player.
 * Missing or unknown statuses safely default to overview (never empty player).
 */
export function resolveTitleLink(status?: string | null, slug: string = ''): { href: string; label: string } {
  const cleanSlug = encodeURIComponent(slug || '');
  const s = (status || '').toLowerCase().trim();

  if (!s || !slug) {
    return { href: `/anime/${cleanSlug}`, label: 'View Overview' };
  }

  // Upcoming, announced, or unreleased titles
  if (
    s === 'upcoming' ||
    s === 'not_yet_aired' ||
    s === 'not_yet_released' ||
    s === 'announced' ||
    s.includes('upcoming') ||
    s.includes('announced') ||
    s.includes('confirmed') ||
    s.includes('not_yet_aired') ||
    s.includes('coming') ||
    s.includes('production')
  ) {
    return { href: `/anime/${cleanSlug}`, label: 'View Overview' };
  }

  // Airing, ongoing, or completed titles
  if (
    s === 'airing' ||
    s === 'ongoing' ||
    s === 'complete' ||
    s === 'completed' ||
    s === 'finished' ||
    s === 'simulcast' ||
    s === 'releasing' ||
    s.includes('airing') ||
    s.includes('ongoing') ||
    s.includes('complete') ||
    s.includes('finished') ||
    s.includes('simulcast')
  ) {
    return { href: `/watch/${cleanSlug}/1`, label: 'Watch Episode 1' };
  }

  // Missing or unknown status defaults safely to overview (never empty player)
  return { href: `/anime/${cleanSlug}`, label: 'View Overview' };
}

export type SpotlightAnime = ResolvedAnime & {
  chartSeason?: string;
  airStart?: string;
};

interface Props {
  anime: SpotlightAnime;
  variant?: 'inline-banner' | 'compact-chip' | 'live-badge';
  subtitle?: string;
  className?: string;
  chartSeason?: string;
  airStart?: string;
}

export function AnimeSpotlightCard({ anime, variant = 'inline-banner', subtitle, className = '', chartSeason, airStart }: Props) {
  const fallback = anime.fallbackArt || anime.art;
  const titleLink = resolveTitleLink(anime.status, anime.slug);
  const activeChartSeason = chartSeason || anime.chartSeason;
  const activeAirStart = airStart || anime.airStart;

  if (variant === 'compact-chip') {
    return (
      <Link
        to={anime.streamUrl}
        className={`anime-spotlight-chip ${className}`}
        title={`Stream ${anime.title} on AniHubStream`}
      >
        <img
          src={anime.art}
          alt={anime.title}
          className="anime-spotlight-chip__thumb"
          loading="lazy"
          decoding="async"
          referrerPolicy="no-referrer"
          onError={(e) => {
            if (e.currentTarget.src !== fallback) {
              e.currentTarget.src = fallback;
            }
          }}
        />
        <span className="anime-spotlight-chip__title">{anime.title}</span>
        {anime.rating && (
          <span className="anime-spotlight-chip__rating">
            <Star size={11} fill="currentColor" /> {anime.rating}
          </span>
        )}
      </Link>
    );
  }

  if (variant === 'live-badge') {
    return (
      <div className={`anime-live-spotlight ${className}`}>
        <div className="anime-live-spotlight__media">
          <img
            src={anime.art}
            alt={anime.title}
            className="anime-live-spotlight__poster"
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={(e) => {
              if (e.currentTarget.src !== fallback) {
                e.currentTarget.src = fallback;
              }
            }}
          />
        </div>
        <div className="anime-live-spotlight__body">
          <div className="anime-live-spotlight__header">
            <span className="pill pill--xs" style={{ background: 'rgba(255, 31, 74, 0.2)', color: 'var(--crimson-soft)', fontWeight: 700, border: '1px solid rgba(255, 31, 74, 0.4)' }}>
              FEATURED SERIES
            </span>
            {activeChartSeason && (
              <span className="pill pill--xs pill--chart-season" style={{ background: 'rgba(255, 255, 255, 0.08)', color: 'var(--text-secondary)', border: '1px solid rgba(255, 255, 255, 0.15)', fontWeight: 600 }}>
                {activeChartSeason}
              </span>
            )}
            <span className="anime-live-spotlight__rating">
              <Star size={12} fill="currentColor" style={{ color: 'var(--gold)' }} /> {anime.rating}
            </span>
          </div>

          <h4 className="anime-live-spotlight__title">
            <Link to={anime.streamUrl}>{anime.title}</Link>
          </h4>

          {anime.genres && (
            <div className="anime-live-spotlight__genres">
              {anime.genres.slice(0, 3).map((g) => (
                <span key={g} className="anime-genre-tag">{g}</span>
              ))}
            </div>
          )}

          <div className="anime-live-spotlight__footer">
            <Link to={titleLink.href} className="btn btn--xs btn--primary anime-stream-btn">
              <Play size={12} fill="currentColor" /> {titleLink.label}
            </Link>
          </div>
        </div>
      </div>
    );
  }

  // Default: 'inline-banner' (used inside articles and hero showcases)
  return (
    <div
      className={`anime-spotlight-banner ${className}`}
      data-chart-season={activeChartSeason}
      data-air-start={activeAirStart}
    >
      <div className="anime-spotlight-banner__backdrop" style={{ backgroundImage: anime.banner ? `url(${anime.banner})` : undefined }} />
      <div className="anime-spotlight-banner__overlay" />

      <div className="anime-spotlight-banner__inner">
        {/* Anime Poster Picture */}
        <Link to={anime.streamUrl} className="anime-spotlight-banner__poster-wrap">
          <img
            src={anime.art}
            alt={anime.title}
            className="anime-spotlight-banner__poster"
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={(e) => {
              if (e.currentTarget.src !== fallback) {
                e.currentTarget.src = fallback;
              }
            }}
          />
          <div className="anime-spotlight-banner__play-hover">
            <Play size={24} fill="#fff" />
          </div>
        </Link>

        {/* Anime Details & Name */}
        <div className="anime-spotlight-banner__content">
          <div className="anime-spotlight-banner__tags">
            <span className="pill pill--sm" style={{ background: 'var(--crimson)', color: '#fff', fontWeight: 800 }}>
              <Tv size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} /> {anime.format}
            </span>
            <span className="pill pill--sm" style={{ background: 'rgba(36, 211, 238, 0.15)', color: 'var(--cyan)', border: '1px solid rgba(36, 211, 238, 0.3)', fontWeight: 700 }}>
              <Sparkles size={12} style={{ marginRight: 4, verticalAlign: 'middle' }} /> {anime.status}
            </span>
            {activeChartSeason && (
              <span className="pill pill--sm pill--chart-season" style={{ background: 'rgba(255, 255, 255, 0.08)', color: 'var(--text-primary)', border: '1px solid rgba(255, 255, 255, 0.15)', fontWeight: 600 }}>
                {activeChartSeason}
              </span>
            )}
            <span className="anime-spotlight-banner__score">
              <Star size={13} fill="currentColor" style={{ color: 'var(--gold)', marginRight: 4 }} />
              <b>{anime.rating}</b> / 10
            </span>
          </div>

          <h3 className="anime-spotlight-banner__title">
            <Link to={anime.streamUrl}>{anime.title}</Link>
          </h3>

          {anime.nativeTitle && (
            <div className="anime-spotlight-banner__native">{anime.nativeTitle}</div>
          )}

          <p className="anime-spotlight-banner__desc">
            {subtitle || anime.synopsis || `Watch ${anime.title} with 1080p Ultra HD streaming, synchronized multi-language subtitles, dual Japanese and English audio, and automated skip-intro markers.`}
          </p>

          <div className="anime-spotlight-banner__actions">
            <Link to={titleLink.href} className="btn btn--sm btn--primary" style={{ display: 'inline-flex', alignItems: 'center', gap: 7, fontWeight: 700 }} title={`${titleLink.label} for ${anime.title}`}>
              <Play size={13} fill="currentColor" /> {titleLink.label === 'Watch Episode 1' ? 'Watch Ep 1' : titleLink.label}
            </Link>
            <Link to={anime.streamUrl} className="btn btn--sm btn--ghost" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontWeight: 600 }} title={`View ${anime.title} details & all episodes`}>
              Overview &amp; Episodes
            </Link>
            <div className="anime-spotlight-banner__perks">
              <span title="Full High Definition 1080p Streaming">
                <ShieldCheck size={14} style={{ color: 'var(--cyan)', verticalAlign: 'middle', marginRight: 4 }} />
                1080p Ultra HD • Sub &amp; Dub
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
