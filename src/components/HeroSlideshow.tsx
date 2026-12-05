import { useEffect, useRef, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import { Play, Pause, Info, ChevronLeft, ChevronRight, Flame, Star, Sparkles, Plus, Check, Film, Calendar, Clock, Tag } from 'lucide-react';
import { artKeyUrl } from '../data/model';
import type { Anime } from '../data/model';
import { usePrefersReducedMotion } from '../lib/motion';
import { useLibrary } from '../state/library';
import { soundFx } from '../lib/soundFx';

interface Props {
  items: Anime[];
}

const AUTOPLAY_DELAY_MS = 6000;

const HERO_CUSTOM_ART: Record<string, string> = {
  'kusuriya-no-hitorigoto-3rd-season': '/hero/kusuriya-no-hitorigoto-3rd-season.jpg',
  'steel-ball-run-jojos-bizarre-adventure-2nd-3rd-stage': '/hero/steel-ball-run-jojos-bizarre-adventure-2nd-3rd-stage.jpg',
  'firefly-wedding': '/hero/firefly-wedding.jpg',
  'one-piece': '/hero/one-piece.jpg',
};

function getHeroBgUrl(anime: Anime): string {
  if (HERO_CUSTOM_ART[anime.id]) return HERO_CUSTOM_ART[anime.id];
  return anime.key ? artKeyUrl(anime.key) : anime.poster ? artKeyUrl(anime.poster) : '';
}

export function HeroSlideshow({ items }: Props) {
  const reduced = usePrefersReducedMotion();
  const { has, toggle: toggleWatchlist } = useLibrary();
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPaused, setIsPaused] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const containerRef = useRef<HTMLElement>(null);
  const touchStartX = useRef<number | null>(null);

  const activeItems = items.length > 0 ? items.slice(0, 8) : [];
  const count = activeItems.length;

  const nextSlide = useCallback(() => {
    if (count <= 1) return;
    setCurrentIndex((prev) => (prev + 1) % count);
  }, [count]);

  const prevSlide = useCallback(() => {
    if (count <= 1) return;
    setCurrentIndex((prev) => (prev - 1 + count) % count);
  }, [count]);

  // Autoplay timer
  useEffect(() => {
    if (reduced || isPaused || count <= 1) return;

    timerRef.current = setInterval(() => {
      nextSlide();
    }, AUTOPLAY_DELAY_MS);

    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [reduced, isPaused, count, nextSlide, currentIndex]);

  // Pause when document is hidden (user switched tabs) or hero is scrolled out of viewport
  useEffect(() => {
    const onVisibilityChange = () => {
      setIsPaused(document.hidden);
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsPaused(!entry.isIntersecting);
        }
      },
      { threshold: 0.15 }
    );

    if (containerRef.current) {
      observer.observe(containerRef.current);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      observer.disconnect();
    };
  }, []);

  // Keyboard navigation
  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      prevSlide();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      nextSlide();
    }
  };

  // Touch swipe support for mobile
  const handleTouchStart = (e: React.TouchEvent) => {
    touchStartX.current = e.touches[0].clientX;
  };

  const handleTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null) return;
    const touchEndX = e.changedTouches[0].clientX;
    const diff = touchStartX.current - touchEndX;
    if (Math.abs(diff) > 40) {
      if (diff > 0) nextSlide();
      else prevSlide();
    }
    touchStartX.current = null;
  };

  // Preload next slide backdrop for instantaneous transition
  useEffect(() => {
    if (count <= 1) return;
    const nextIdx = (currentIndex + 1) % count;
    const nextAnime = activeItems[nextIdx];
    if (nextAnime) {
      const imgUrl = getHeroBgUrl(nextAnime);
      if (imgUrl) {
        const img = new Image();
        img.src = imgUrl;
      }
    }
  }, [currentIndex, count, activeItems]);

  if (count === 0) {
    return (
      <section className="hero-slideshow hero-slideshow--empty" aria-label="Featured Anime Slideshow">
        <div className="hero-slideshow__inner shell">
          <div className="hero-slideshow__skeleton">
            <div className="hero-slideshow__skeleton-pill" />
            <div className="hero-slideshow__skeleton-title" />
            <div className="hero-slideshow__skeleton-meta" />
            <div className="hero-slideshow__skeleton-copy" />
            <div className="hero-slideshow__skeleton-actions">
              <div className="hero-slideshow__skeleton-btn" />
              <div className="hero-slideshow__skeleton-btn hero-slideshow__skeleton-btn--sm" />
            </div>
          </div>
        </div>
        <div className="hero-slideshow__genre-strip">
          <div className="shell">
            <div className="hero-slideshow__skeleton-strip" />
          </div>
        </div>
      </section>
    );
  }

  const current = activeItems[currentIndex];
  const accentColor = current.accent || '#ff1f4a';
  const isUpcoming = current.status === 'Upcoming' || current.status === 'NOT_YET_RELEASED';
  const hasNoEpisodes = isUpcoming || (current.status === 'Ongoing' && (current.episodeCount ?? 0) === 0);
  const isSaved = current ? has(current.id) : false;

  const handleToggleSaved = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!current) return;
    soundFx.playClick();
    toggleWatchlist(current.id);
  };

  const handleQuickView = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!current) return;
    soundFx.playChime();
    window.dispatchEvent(new CustomEvent('anihub:quick-view', { detail: current }));
  };

  const handleOpenTrailer = (e: React.MouseEvent) => {
    e.preventDefault();
    if (!current) return;
    soundFx.playChime();
    window.dispatchEvent(new CustomEvent('anihub:open-trailer', { detail: current }));
  };

  const togglePause = () => {
    soundFx.playClick();
    setIsPaused((prev) => !prev);
  };

  return (
    <section
      ref={containerRef}
      className="hero-slideshow"
      aria-label="Trending Anime Slideshow"
      onMouseEnter={() => setIsPaused(true)}
      onMouseLeave={() => setIsPaused(false)}
      onFocus={() => setIsPaused(true)}
      onBlur={() => setIsPaused(false)}
      onKeyDown={handleKeyDown}
      onTouchStart={handleTouchStart}
      onTouchEnd={handleTouchEnd}
      tabIndex={0}
      style={{ '--hero-accent': accentColor } as React.CSSProperties}
    >
      {/* Background slide backdrops */}
      <div className="hero-slideshow__backdrop-layer">
        {activeItems.map((anime, idx) => {
          const isActive = idx === currentIndex;
          const bgUrl = getHeroBgUrl(anime);
          return (
            <div
              key={anime.id}
              className={`hero-slideshow__bg-slide ${isActive ? 'hero-slideshow__bg-slide--active' : ''}`}
              aria-hidden={!isActive}
            >
              {bgUrl && (
                <img
                  src={bgUrl}
                  alt=""
                  aria-hidden="true"
                  fetchPriority={idx === 0 ? 'high' : 'low'}
                  decoding="async"
                  className="hero-slideshow__bg-img"
                />
              )}
            </div>
          );
        })}
      </div>

      {/* Cinematic gradient overlays & vignettes */}
      <div className="hero-slideshow__scrim" />
      <div className="hero-slideshow__vignette" />

      {/* Japanese typography background branding */}
      <div className="vj hero-slideshow__vj" aria-hidden="true">
        <span className="vj__jp" lang="ja">
          {current.native || '人気アニメ'}
        </span>
        <span className="vj__en">{current.title}</span>
      </div>

      {/* Main Slide Content */}
      <div className="hero-slideshow__inner shell">
        <div className="hero-slideshow__content" key={current.id}>
          {/* Trending rank badge */}
          <div className="hero-slideshow__badge-row">
            <span className="hero-slideshow__rank-badge">
              <Flame size={15} aria-hidden="true" className="hero-slideshow__rank-icon" />
              <span>#{current.trendRank || (currentIndex + 1)} Trending This Week</span>
            </span>
            {current.status === 'Ongoing' && (
              <span className="hero-slideshow__status-badge">ONGOING</span>
            )}
            {isUpcoming && (
              <span className="hero-slideshow__status-badge hero-slideshow__status-badge--upcoming">UPCOMING</span>
            )}
          </div>

          {/* Title */}
          <h1 className="hero-slideshow__title">
            <Link
              to={hasNoEpisodes ? `/anime/${current.id}` : `/watch/${current.id}/1`}
              className="hero-slideshow__title-link"
            >
              {current.title}
            </Link>
          </h1>

          {/* Metadata badges (Rating, Year, Format, Episode Count - fli.cx style) */}
          <div className="hero-slideshow__meta">
            {current.rating > 0 && (
              <span className="hero-slideshow__meta-item hero-slideshow__meta-item--rating">
                <Star size={13} fill="currentColor" aria-hidden="true" />
                <span>{current.rating.toFixed(1)}</span>
              </span>
            )}
            {current.year > 0 && (
              <span className="hero-slideshow__meta-item">
                <Calendar size={13} aria-hidden="true" />
                <span>{current.year}</span>
              </span>
            )}
            <span className="hero-slideshow__meta-item">
              <Clock size={13} aria-hidden="true" />
              <span>
                {isUpcoming
                  ? 'Coming Soon'
                  : current.episodeCount > 0
                  ? `${current.episodeCount} ${current.episodeCount === 1 ? 'Ep' : 'Eps'}`
                  : current.episodeTotal
                  ? `${current.episodeTotal} Eps`
                  : 'Full Season'}
              </span>
            </span>
            {current.kind && (
              <span className="hero-slideshow__meta-item hero-slideshow__meta-item--kind">
                {current.kind}
              </span>
            )}
            {current.genres && current.genres.length > 0 && (
              <div className="hero-slideshow__tags">
                <Tag size={13} aria-hidden="true" className="hero-slideshow__tag-icon" />
                {current.genres.slice(0, 3).map((g) => (
                  <Link
                    key={g}
                    to={`/anime?genre=${encodeURIComponent(g.toLowerCase())}`}
                    className="hero-slideshow__tag-pill"
                  >
                    {g}
                  </Link>
                ))}
              </div>
            )}
          </div>

          {/* Synopsis */}
          <p className="hero-slideshow__synopsis">{current.synopsis}</p>

          {/* Action CTA Buttons */}
          <div className="hero-slideshow__actions">
            {hasNoEpisodes ? (
              <Link
                to={`/anime/${current.id}`}
                className="hero-slideshow__btn-play"
                onClick={() => soundFx.playClick()}
              >
                <Info size={18} aria-hidden="true" />
                <span>View Details</span>
              </Link>
            ) : (
              <Link
                to={`/watch/${current.id}/1`}
                className="hero-slideshow__btn-play"
                onClick={() => soundFx.playClick()}
              >
                <Play size={18} fill="currentColor" strokeWidth={0} aria-hidden="true" />
                <span>Watch Now</span>
              </Link>
            )}
            {/* Trailer CTA button (fli.cx inspired) */}
            <button
              type="button"
              className="hero-slideshow__btn-trailer"
              onClick={handleOpenTrailer}
              aria-label={`Watch trailer for ${current.title}`}
            >
              <Film size={17} aria-hidden="true" />
              <span>Trailer</span>
            </button>

            <Link
              to={hasNoEpisodes ? '/schedule' : `/anime/${current.id}`}
              className="hero-slideshow__btn-details"
              onClick={() => soundFx.playClick()}
            >
              {hasNoEpisodes ? <Sparkles size={17} aria-hidden="true" /> : <Info size={17} aria-hidden="true" />}
              <span>{hasNoEpisodes ? 'Release Schedule' : 'Details'}</span>
            </Link>

            {/* Quick Overview button */}
            <button
              type="button"
              className="hero-slideshow__icon-btn"
              onClick={handleQuickView}
              aria-label={`Quick overview of ${current.title}`}
              title="Quick Overview"
            >
              <Info size={18} aria-hidden="true" />
            </button>

            {/* Direct My List Toggle button (fli.cx style Plus / Check) */}
            <button
              type="button"
              className={`hero-slideshow__icon-btn ${isSaved ? 'hero-slideshow__icon-btn--saved' : ''}`}
              onClick={handleToggleSaved}
              aria-label={isSaved ? `Remove ${current.title} from My List` : `Add ${current.title} to My List`}
              title={isSaved ? 'Saved in My List' : 'Add to My List'}
            >
              {isSaved ? <Check size={18} aria-hidden="true" /> : <Plus size={18} aria-hidden="true" />}
            </button>
          </div>
        </div>

        {/* Carousel controls & segmented progress (fli.cx inspired) */}
        <div className="hero-slideshow__controls">
          <div className="hero-slideshow__arrows">
            <button
              type="button"
              className="hero-slideshow__arrow-btn"
              onClick={prevSlide}
              aria-label="Previous trending anime"
            >
              <ChevronLeft size={20} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="hero-slideshow__arrow-btn"
              onClick={nextSlide}
              aria-label="Next trending anime"
            >
              <ChevronRight size={20} aria-hidden="true" />
            </button>
          </div>

          {/* Frosted glass capsule with pause toggle and segmented slide bars */}
          <div className="hero-slideshow__progress-capsule" role="tablist" aria-label="Slideshow pages">
            <button
              type="button"
              className="hero-slideshow__pause-btn"
              onClick={togglePause}
              aria-label={isPaused ? 'Resume slideshow' : 'Pause slideshow'}
              title={isPaused ? 'Resume slideshow' : 'Pause slideshow'}
            >
              {isPaused ? (
                <Play size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              ) : (
                <Pause size={13} fill="currentColor" strokeWidth={0} aria-hidden="true" />
              )}
            </button>

            <div className="hero-slideshow__segments">
              {activeItems.map((item, idx) => {
                const isActive = idx === currentIndex;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-label={`Go to slide ${idx + 1}: ${item.title}`}
                    className={`hero-slideshow__segment ${isActive ? 'hero-slideshow__segment--active' : ''}`}
                    onClick={() => {
                      soundFx.playClick();
                      setCurrentIndex(idx);
                    }}
                  >
                    {isActive && (
                      <span
                        className={`hero-slideshow__segment-fill ${isPaused ? 'hero-slideshow__segment-fill--paused' : ''}`}
                        style={{ animationDuration: `${AUTOPLAY_DELAY_MS}ms` }}
                      />
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
