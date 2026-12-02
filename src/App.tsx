import { Component, Suspense, lazy, useEffect, type ErrorInfo, type ReactNode } from 'react';
import { Link, Route, Routes, useLocation } from 'react-router-dom';
import { Header } from './components/Header';
import { MobileTabBar } from './components/MobileTabBar';
import { Footer } from './components/Footer';
import { Home } from './pages/Home';
import { AmbientBackground } from './components/AmbientBackground';
import { SakuraEasterEgg } from './components/SakuraEasterEgg';
import { DomainExpansion } from './components/DomainExpansion';
import { CommandPalette } from './components/CommandPalette';
import { QuickViewModal } from './components/QuickViewModal';
import { TrailerModal } from './components/TrailerModal';
import { BackToTop } from './components/BackToTop';
import { checkAiringAlerts } from './lib/notifications';
import { useMouseGlow } from './lib/useMouseGlow';
import { useScrollReveal } from './lib/motion';
import './styles/interactive-effects.css';

class RouteErrorBoundary extends Component<{ children: ReactNode; resetKey: string }, { hasError: boolean }> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[RouteErrorBoundary]', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="page shell" style={{ padding: '80px 20px', textAlign: 'center', minHeight: '60vh' }}>
          <h1>Something went wrong loading this page</h1>
          <p style={{ opacity: 0.78, margin: '12px auto 24px', maxWidth: '460px' }}>
            A temporary display error occurred. Reload the page or head back home.
          </p>
          <div style={{ display: 'flex', gap: '12px', justifyContent: 'center', flexWrap: 'wrap' }}>
            <button type="button" className="btn btn--primary" onClick={() => window.location.reload()}>
              Reload Page
            </button>
            <Link className="btn btn--ghost" to="/" onClick={() => this.setState({ hasError: false })}>
              Back Home
            </Link>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const Watch = lazy(() => import('./pages/Watch').then((m) => ({ default: m.Watch })));
const AnimeDetail = lazy(() => import('./pages/AnimeDetail').then((m) => ({ default: m.AnimeDetail })));
const AnimeCatalogue = lazy(() => import('./pages/AnimeCatalogue').then((m) => ({ default: m.AnimeCatalogue })));
const Genres = lazy(() => import('./pages/Genres').then((m) => ({ default: m.Genres })));
const MyList = lazy(() => import('./pages/MyList').then((m) => ({ default: m.MyList })));
const Schedule = lazy(() => import('./pages/Schedule').then((m) => ({ default: m.Schedule })));
const Requests = lazy(() => import('./pages/Requests').then((m) => ({ default: m.Requests })));
const Discover = lazy(() => import('./pages/Discover').then((m) => ({ default: m.Discover })));
const About = lazy(() => import('./pages/About').then((m) => ({ default: m.About })));
const Dmca = lazy(() => import('./pages/Dmca').then((m) => ({ default: m.Dmca })));
const Privacy = lazy(() => import('./pages/Privacy').then((m) => ({ default: m.Privacy })));
const Terms = lazy(() => import('./pages/Terms').then((m) => ({ default: m.Terms })));
const Contact = lazy(() => import('./pages/Contact').then((m) => ({ default: m.Contact })));
const Search = lazy(() => import('./pages/Search').then((m) => ({ default: m.Search })));
const News = lazy(() => import('./pages/News').then((m) => ({ default: m.News })));
const NewsArticle = lazy(() => import('./pages/NewsArticle').then((m) => ({ default: m.NewsArticle })));
const Embed = lazy(() => import('./pages/Embed').then((m) => ({ default: m.Embed })));
const NotFound = lazy(() => import('./pages/NotFound').then((m) => ({ default: m.NotFound })));

function ScrollToTop() {
  const { pathname } = useLocation();
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [pathname]);
  return null;
}

export function App() {
  const { pathname } = useLocation();
  const isEmbed = pathname.startsWith('/embed');
  const bare = pathname === '/discover' || isEmbed;

  useMouseGlow();
  useScrollReveal();

  useEffect(() => {
    // Airing notification polling
    const initialTimer = setTimeout(() => {
      checkAiringAlerts().catch(() => {});
    }, 3000);
    const intervalTimer = setInterval(() => {
      checkAiringAlerts().catch(() => {});
    }, 60000);

    return () => {
      clearTimeout(initialTimer);
      clearInterval(intervalTimer);
    };
  }, []);

  return (
    <>
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <ScrollToTop />
      {!isEmbed && (
        <>
          <AmbientBackground />
          <SakuraEasterEgg />
          <DomainExpansion />
          <CommandPalette />
          <QuickViewModal />
          <TrailerModal />
          <BackToTop />
        </>
      )}
      {!bare && <Header />}
      <main id="main">
        <div className="page-transition-wrap" key={pathname}>
          <RouteErrorBoundary resetKey={pathname}>
          <Suspense fallback={<div className="page-loading" style={{ minHeight: '60vh' }} />}>
            <Routes>
              <Route path="/" element={<Home />} />
              <Route path="/watch/:id" element={<Watch />} />
              <Route path="/watch/:id/:ep" element={<Watch />} />
              <Route path="/embed/:id" element={<Embed />} />
              <Route path="/embed/:id/:ep" element={<Embed />} />
              <Route path="/anime" element={<AnimeCatalogue />} />
              <Route path="/anime/:id" element={<AnimeDetail />} />
              <Route path="/genres" element={<Genres />} />
              <Route path="/my-list" element={<MyList />} />
              <Route path="/watchlist" element={<MyList />} />
              <Route path="/schedule" element={<Schedule />} />
              <Route path="/requests" element={<Requests />} />
              <Route path="/discover" element={<Discover />} />
              <Route path="/search" element={<Search />} />
              <Route path="/news" element={<News />} />
              <Route path="/news/:slug" element={<NewsArticle />} />
              <Route path="/about" element={<About />} />
              <Route path="/dmca" element={<Dmca />} />
              <Route path="/privacy" element={<Privacy />} />
              <Route path="/terms" element={<Terms />} />
              <Route path="/contact" element={<Contact />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
          </RouteErrorBoundary>
        </div>
      </main>
      {!bare && <Footer />}
      {!bare && <MobileTabBar />}
    </>
  );
}
