import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Compass, Menu, Moon, Search, Sun, UserRound, X } from 'lucide-react';
import { Logo } from './Logo';
import { useTheme } from '../lib/useTheme';
import { useToast } from '../lib/Toast';
import { useLibrary } from '../state/library';
import { searchInstant } from '../data/api';
import { SoundToggle } from './SoundToggle';
import { MotionToggle } from './MotionToggle';
import { ScrollProgress } from './ScrollProgress';
import { soundFx } from '../lib/soundFx';
import '../styles/header.css';

const NAV = [
  { label: 'Home', to: '/' },
  { label: 'Anime', to: '/anime' },
  { label: 'Genres', to: '/genres' },
  { label: 'Ongoing', to: '/anime?status=Ongoing' },
  { label: 'My List', to: '/my-list' },
  { label: 'Episode Schedule', shortLabel: 'Schedule', to: '/schedule' },
  { label: 'News & Guides', shortLabel: 'News', to: '/news', extra: true },
  { label: 'Request Anime', shortLabel: 'Requests', to: '/requests', extra: true },
];

function isActive(to: string, pathname: string, search: string) {
  const [path, query] = to.split('?');
  if (path === '/') return pathname === '/';
  if (pathname !== path && !pathname.startsWith(`${path}/`)) return false;
  if (query) return search.includes(query);
  return !search || search === '?';
}

export function Header() {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  const { theme, toggle } = useTheme();
  const { notify } = useToast();
  const { items } = useLibrary();
  const count = items.length;
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const [q, setQ] = useState('');
  const panelRef = useRef<HTMLDivElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);
  const mobileSearchRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (!ticking) {
        window.requestAnimationFrame(() => {
          const y = window.scrollY;
          // Hysteresis deadband: scroll down past 35px triggers scrolled state,
          // scroll back above 10px reverts it. Prevents oscillation/jitter at boundary.
          setScrolled((prev) => {
            if (!prev && y > 35) return true;
            if (prev && y < 10) return false;
            return prev;
          });
          ticking = false;
        });
        ticking = true;
      }
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => setOpen(false), [pathname, search]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  const [suggestions, setSuggestions] = useState<any[]>([]);
  const [selectedIndex, setSelectedIndex] = useState<number>(-1);
  const [loading, setLoading] = useState(false);
  const abortControllerRef = useRef<AbortController | null>(null);

  // Close suggestions on outside click (check both desktop and mobile search containers)
  useEffect(() => {
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      const inDesktop = searchWrapRef.current?.contains(target);
      const inMobile = mobileSearchRef.current?.contains(target);
      if (!inDesktop && !inMobile) {
        clearSuggestions();
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, []);

  // Debounced fetch for instant suggestions
  useEffect(() => {
    const trimmed = q.trim();
    if (!trimmed) {
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
        abortControllerRef.current = null;
      }
      setSuggestions([]);
      setLoading(false);
      return;
    }
    const handler = setTimeout(() => {
      // Abort previous request
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      setLoading(true);
      searchInstant(trimmed, 8, { signal: controller.signal })
        .then(data => {
          if (controller.signal.aborted) return;
          setSuggestions(data.hits || []);
          setSelectedIndex(-1);
          setLoading(false);
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          setSuggestions([]);
          setSelectedIndex(-1);
          setLoading(false);
        });
    }, 150);
    return () => clearTimeout(handler);
  }, [q]);

  const clearSuggestions = () => {
    setSuggestions([]);
    setSelectedIndex(-1);
    setLoading(false);
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setQ(e.target.value);
  };

  const handleSuggestionClick = (hit: any) => {
    navigate(`/watch/${encodeURIComponent(hit.id)}/1`);
    setQ('');
    setOpen(false);
    clearSuggestions();
  };

  const renderSuggestions = () => {
    const trimmed = q.trim();
    if (!trimmed) return null;

    if (loading && !suggestions.length) {
      return (
        <div className="suggestions-loading" role="status" aria-live="polite">
          <span className="suggestions-spinner" aria-hidden="true" />
          <span>Searching anime…</span>
        </div>
      );
    }

    if (!loading && !suggestions.length) {
      return (
        <div className="suggestions-empty" role="status" aria-live="polite">
          <span>No anime found for "{trimmed}"</span>
        </div>
      );
    }

    return (
      <ul className="instant-suggestions" role="listbox" aria-label="Suggestions">
        {suggestions.map((hit: any, index: number) => (
          <li
            key={hit.id}
            className={`suggestion-item${selectedIndex === index ? ' is-selected' : ''}`}
            role="option"
            aria-selected={selectedIndex === index}
            tabIndex={0}
            onClick={() => handleSuggestionClick(hit)}
            onMouseEnter={() => setSelectedIndex(index)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                handleSuggestionClick(hit);
              }
            }}
          >
            {hit.art ? (
              <img src={hit.art} alt="" className="suggestion-thumb" loading="lazy" />
            ) : (
              <div className="suggestion-thumb-placeholder" aria-hidden="true" />
            )}
            <div className="suggestion-info">
              <span className="suggestion-title">{hit.title}</span>
              <span className="suggestion-meta">
                {hit.year ? <span className="suggestion-year">{hit.year}</span> : null}
                {hit.kind ? <span className="suggestion-kind">{hit.kind}</span> : null}
                {hit.rating > 0 ? <span className="suggestion-rating">★ {hit.rating}</span> : null}
              </span>
            </div>
          </li>
        ))}
      </ul>
    );
  };

  // Adjust submit to also clear suggestions
  const submit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) {
      notify('Please enter an anime title, character, or genre to search.');
      return;
    }
    navigate(`/search?q=${encodeURIComponent(term)}`);
    setQ('');
    setOpen(false);
    clearSuggestions();
  };

  const isMac = typeof navigator !== 'undefined' && /Mac|iPod|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
  const kbdShortcut = isMac ? '⌘K' : 'Ctrl+K';

  return (
    <header className={`site-header${scrolled ? ' is-scrolled' : ''}`}>
      <ScrollProgress />
      <div className="site-header__inner shell">
        <Logo />

        <nav className="site-nav" aria-label="Primary">
          <ul>
            {NAV.map((item) => (
              <li key={item.label} className={item.extra ? 'site-nav__item--extra' : undefined}>
                <Link
                  to={item.to}
                  className={isActive(item.to, pathname, search) ? 'is-current' : undefined}
                >
                  <span className={item.shortLabel ? 'site-nav__label-full' : undefined}>
                    {item.label}
                  </span>
                  {item.shortLabel && (
                    <span className="site-nav__label-short" aria-hidden="true">
                      {item.shortLabel}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="site-header__tools">
          <div className="site-header__search-wrap" ref={searchWrapRef}>
            <form className="site-header__search" onSubmit={submit} role="search">
              <label className="sr-only" htmlFor="hdr-search">
                Search anime
              </label>
              <Search size={15} className="site-header__search-icon" aria-hidden="true" />
              <input
                id="hdr-search"
                type="search"
                placeholder="Search..."
                value={q}
                onChange={handleInputChange}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    clearSuggestions();
                  } else if (e.key === 'ArrowDown') {
                    if (suggestions.length > 0) {
                      e.preventDefault();
                      setSelectedIndex((prev) => (prev < suggestions.length - 1 ? prev + 1 : 0));
                    }
                  } else if (e.key === 'ArrowUp') {
                    if (suggestions.length > 0) {
                      e.preventDefault();
                      setSelectedIndex((prev) => (prev > 0 ? prev - 1 : suggestions.length - 1));
                    }
                  } else if (e.key === 'Enter' && selectedIndex >= 0 && selectedIndex < suggestions.length) {
                    e.preventDefault();
                    handleSuggestionClick(suggestions[selectedIndex]);
                  }
                }}
                autoComplete="off"
              />
              <button
                type="button"
                className="site-header__kbd-btn"
                onClick={() => window.dispatchEvent(new CustomEvent('anihub:open-command-palette'))}
                title={`Open Command Palette (${kbdShortcut})`}
                aria-label="Open Command Palette"
              >
                <kbd>{kbdShortcut}</kbd>
              </button>
            </form>
            {renderSuggestions()}
          </div>

          <button
            type="button"
            className="icon-btn site-header__mobile-search-btn"
            onClick={() => {
              soundFx.playClick();
              window.dispatchEvent(new CustomEvent('anihub:open-command-palette'));
            }}
            aria-label="Search anime"
            title="Search anime"
          >
            <Search size={18} />
          </button>

          <Link
            to="/discover"
            className={`icon-btn site-header__discover${isActive('/discover', pathname, search) ? ' is-current' : ''}`}
            aria-label="Open Discover"
            title="Discover"
          >
            <Compass size={18} />
          </Link>

          <SoundToggle />
          <MotionToggle />

          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              soundFx.playClick();
              toggle();
            }}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
            title={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? <Moon size={18} /> : <Sun size={18} />}
          </button>

          <Link
            to="/my-list"
            className="icon-btn site-header__profile"
            aria-label={count ? `My list — ${count} saved` : 'My list'}
            title="My list"
          >
            <UserRound size={18} />
            {count > 0 && (
              <span className="site-header__count" aria-hidden="true">
                {count > 99 ? '99+' : count}
              </span>
            )}
          </Link>

          <button
            type="button"
            className="icon-btn site-header__burger"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            aria-controls="mobile-nav"
            aria-label={open ? 'Close menu' : 'Open menu'}
          >
            {open ? <X size={20} /> : <Menu size={20} />}
          </button>
        </div>
      </div>

      <div
        id="mobile-nav"
        ref={panelRef}
        className={`mobile-nav${open ? ' is-open' : ''}`}
        aria-hidden={!open}
      >
        <div ref={mobileSearchRef}>
          <form className="mobile-nav__search" onSubmit={submit} role="search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              placeholder="Search anime, movies, or genres..."
              value={q}
              onChange={handleInputChange}
              aria-label="Search anime"
              tabIndex={open ? 0 : -1}
            />
          </form>
          {open && q.trim().length > 0 && (
            <div className="mobile-nav__suggestions">
              {renderSuggestions()}
            </div>
          )}
        </div>
        <ul>
          {[...NAV, { label: 'Discover', to: '/discover' }].map((item) => (
            <li key={item.label}>
              <Link
                to={item.to}
                className={isActive(item.to, pathname, search) ? 'is-current' : undefined}
                tabIndex={open ? 0 : -1}
              >
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </header>
  );
}
