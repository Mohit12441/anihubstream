// @ts-check
import React, { useState, useEffect, useMemo, Fragment } from 'react';
import { useParams, Link } from 'react-router-dom';
import { Calendar, Clock, User, ArrowLeft, Share2, Tag, Play, Star, Sparkles, Film, Bookmark, ListOrdered, ChevronDown, ChevronUp } from 'lucide-react';
import { getNewsArticleBySlug, getAllNewsArticles, convertLiveNewsToArticle, NewsArticleItem } from '../data/newsData';
import { resolveAnime, findAnimeInText } from '../data/animeResolver';
import { AnimeSpotlightCard } from '../components/AnimeSpotlightCard';
import { useSavedArticles } from '../lib/useSavedArticles';
import { useSEO } from '../lib/useSEO';
import { useToast } from '../lib/Toast';
import '../styles/news.css';

interface TocItem {
  id: string;
  title: string;
  level: 2 | 3;
}

function slugifyAnchor(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50);
}

interface ParsedBlock {
  type: 'lead' | 'h2' | 'h3' | 'entry' | 'criteria-list' | 'numbered-list' | 'bullet-list' | 'paragraph' | string;
  id?: string;
  text?: string;
  rank?: number;
  title?: string;
  heading?: string;
  slug?: string;
  body?: string;
  matchedAnime?: ReturnType<typeof resolveAnime>;
  spotlight?: any;
  items?: any[];
}

function renderMarkdown(str: string): string {
  if (!str) return '';
  return str
    .replace(/\(Source:.*?\)/gi, '')
    .replace(/\[Written by.*?\]/gi, '')
    .replace(/Note:\s*Tempai:.*?(?=(\n|$))/gi, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer" style="color:var(--cyan);text-decoration:underline;font-weight:600;">$1</a>')
    .replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(.*?)\*/g, '<em>$1</em>');
}

export function cleanHeadingText(str: string): string {
  if (!str) return '';
  return str
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // Extract link text from [Title](url)
    .replace(/\*\*(.*?)\*\*/g, '$1')           // Strip bold **
    .replace(/\*(.*?)\*/g, '$1')               // Strip italics *
    .replace(/^#+\s*/, '')                     // Strips markdown hashtags (###)
    .replace(/^#?(?=\d)/, '')                  // Strips '#' before a digit
    .replace(/^\d+[\.\:\s-]+/, '')             // NEW: Strips numbers and dots (e.g., "3. " or "10: ")
    .replace(/^#+\s*/, '')                     // Extra safety pass
    .trim();
}

function parseArticleBlocks(content: string): ParsedBlock[] {
  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const blocks: ParsedBlock[] = [];
  let i = 0;
  let hasFoundLead = false;

  while (i < lines.length) {
    const line = lines[i].trim();

    if (!line) {
      i++;
      continue;
    }

    // Heading 3 or numbered anime entry heading (e.g. '### 1. Title', '### #1. Title', '#1. Title', '#2. Title')
    const h3Match = line.match(/^###\s+(.*)/) || line.match(/^#+(\d+[\.:\s-].*)/);
    if (h3Match) {
      const rawText = h3Match[1].trim();
      const text = cleanHeadingText(rawText);
      const matched = resolveAnime(text) || resolveAnime(rawText);
      const rankMatch = rawText.match(/^#?(\d+)[\.:\s-]+/);
      const rank = rankMatch ? parseInt(rankMatch[1], 10) : undefined;
      const id = slugifyAnchor(text) || `entry-${blocks.length}`;

      i++;
      const bodyLines: string[] = [];
      while (i < lines.length) {
        const next = lines[i].trim();
        if (!next) {
          i++;
          continue;
        }
        if (next.startsWith('#') || next === '---' || next === '===') {
          break;
        }
        bodyLines.push(next);
        i++;
      }

      blocks.push({
        type: 'entry',
        id,
        rank,
        title: text,
        heading: rank ? `#${rank}. ${text}` : text,
        body: bodyLines.join('\n') || undefined,
        matchedAnime: matched
      });
      continue;
    }

    // Heading 2 (e.g. '## Section Title')
    if (line.startsWith('## ')) {
      const rawText = line.replace('## ', '').trim();
      const text = cleanHeadingText(rawText);
      const id = slugifyAnchor(text) || `section-${blocks.length}`;
      blocks.push({ type: 'h2', id, text });
      i++;

      // Check if this section represents evaluation criteria
      if (/criteria|evaluation/i.test(text)) {
        while (i < lines.length && !lines[i].trim()) i++;
        if (i < lines.length && !lines[i].trim().startsWith('#')) {
          if (!lines[i].trim().match(/^\d+\.\s+/) && !lines[i].trim().startsWith('- ') && !lines[i].trim().startsWith('* ')) {
            blocks.push({
              type: 'paragraph',
              id: `p-${blocks.length}`,
              text: lines[i].trim()
            });
            i++;
            while (i < lines.length && !lines[i].trim()) i++;
          }

          if (i < lines.length && lines[i].trim().match(/^\d+\.\s+/)) {
            const items: ParsedBlock['items'] = [];
            while (i < lines.length) {
              const curr = lines[i].trim();
              const m = curr.match(/^\d+\.\s+(.*)/);
              if (!m) break;
              items.push({ raw: m[2] });
              i++;
            }
            if (items.length > 0) {
              blocks.push({
                type: 'criteria-list',
                id: 'evaluation-criteria-list',
                items
              });
            }
            continue;
          }
        }
      }
      continue;
    }

    // Standalone numbered entry with link (e.g. "1. [Mushoku Tensei: Jobless Reincarnation](/anime/...)")
    const standaloneEntryMatch = line.match(/^(\d+)\.\s+\[([^\]]+)\]\(([^)]+)\)$/);
    if (standaloneEntryMatch) {
      const rank = parseInt(standaloneEntryMatch[1], 10);
      const title = standaloneEntryMatch[2];
      const text = cleanHeadingText(title);
      const matched = resolveAnime(title) || resolveAnime(text);
      const id = slugifyAnchor(text) || `entry-${blocks.length}`;

      i++;
      const bodyLines: string[] = [];
      while (i < lines.length) {
        const next = lines[i].trim();
        if (!next) {
          i++;
          continue;
        }
        if (next.startsWith('#') || next === '---' || next === '===') {
          break;
        }
        bodyLines.push(next);
        i++;
      }

      blocks.push({
        type: 'entry',
        id,
        rank,
        title: text,
        heading: `#${rank}. ${text}`,
        body: bodyLines.join('\n') || undefined,
        matchedAnime: matched
      });
      continue;
    }

    // Numbered List
    const numMatch = line.match(/^(\d+)\.\s+(.*)/);
    if (numMatch) {
      const items: ParsedBlock['items'] = [];
      while (i < lines.length) {
        const curr = lines[i].trim();
        const m = curr.match(/^\d+\.\s+(.*)/);
        if (!m) break;
        const rank = parseInt(m[1], 10);
        const textContent = m[2];

        const boldMatch = textContent.match(/^\*\*(.*?)\*\*(.*)/);
        let title = '';
        let body = textContent;
        if (boldMatch) {
          title = boldMatch[1];
          body = boldMatch[2].replace(/^[:\s-]+/, '').trim();
        } else {
          const linkMatch = textContent.match(/^\[([^\]]+)\]\(([^)]+)\)(.*)/);
          if (linkMatch) {
            title = linkMatch[1];
            body = linkMatch[3].replace(/^[:\s-]+/, '').trim();
          }
        }

        const cleanTitle = title ? cleanHeadingText(title) : '';
        const matchedAnime = resolveAnime(cleanTitle) || resolveAnime(textContent);

        items.push({
          rank,
          raw: cleanHeadingText(textContent),
          title: cleanTitle || undefined,
          body: body || undefined,
          matchedAnime: matchedAnime || undefined,
        });
        i++;
      }
      blocks.push({ type: 'numbered-list', id: `numbered-list-${blocks.length}`, items });
      continue;
    }

    // Bullet List
    if (line.startsWith('- ') || line.startsWith('* ')) {
      const items: ParsedBlock['items'] = [];
      while (i < lines.length) {
        const curr = lines[i].trim();
        if (!curr.startsWith('- ') && !curr.startsWith('* ')) break;
        items.push({ raw: curr.replace(/^[-*]\s+/, '') });
        i++;
      }
      blocks.push({ type: 'bullet-list', id: `bullet-list-${blocks.length}`, items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const curr = lines[i].trim();
      if (!curr || curr.startsWith('#') || curr.match(/^\d+\.\s+/) || curr.startsWith('- ') || curr.startsWith('* ') || curr === '---' || curr === '===') {
        break;
      }
      paraLines.push(curr);
      i++;
    }

    if (paraLines.length > 0) {
      const paraText = paraLines.join(' ');
      if (!hasFoundLead && blocks.length === 0) {
        blocks.push({ type: 'lead', id: 'lead', text: paraText });
        hasFoundLead = true;
      } else {
        blocks.push({ type: 'paragraph', id: `p-${blocks.length}`, text: paraText });
      }
    } else {
      i++;
    }
  }

  return blocks;
}

export function NewsArticle() {
  const { slug } = useParams<{ slug: string }>();
  const { notify } = useToast();
  const initialArticle = slug ? getNewsArticleBySlug(slug) : undefined;
  const [article, setArticle] = useState<NewsArticleItem | undefined>(initialArticle);
  const [loading, setLoading] = useState(!initialArticle);
  const [scrollProgress, setScrollProgress] = useState(0);
  const [tocOpen, setTocOpen] = useState(true);
  const [activeTocId, setActiveTocId] = useState<string>('');

  const { isSaved, toggleSave } = useSavedArticles();
  const bookmarked = article ? isSaved(article.slug) : false;

  useEffect(() => {
    if (!slug) return;
    const found = getNewsArticleBySlug(slug);
    if (found) {
      setArticle(found);
      setLoading(false);
      return;
    }

    setLoading(true);
    const normalizedSlug = slug.replace(/--+/g, '-').replace(/-+$/, '');
    Promise.all([
      fetch('/editorial.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
      fetch('/news-feed.json').then((r) => (r.ok ? r.json() : [])).catch(() => []),
    ]).then(([editorials, liveFeed]) => {
      if (Array.isArray(editorials)) {
        const match = editorials.find((e: any) => e.slug === slug || e.slug === normalizedSlug);
        if (match) {
          setArticle(match);
          setLoading(false);
          return;
        }
      }
      if (Array.isArray(liveFeed)) {
        const match = liveFeed.find((l: any) => l.slug === slug || l.slug === normalizedSlug);
        if (match) {
          setArticle(convertLiveNewsToArticle(match));
          setLoading(false);
          return;
        }
      }
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });
  }, [slug]);

  useEffect(() => {
    const onScroll = () => {
      const totalHeight = document.documentElement.scrollHeight - window.innerHeight;
      if (totalHeight > 0) {
        const progress = Math.min(100, Math.max(0, (window.scrollY / totalHeight) * 100));
        setScrollProgress(progress);
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Structured Block Parser for Rankings, Lists, Headings, and Spotlights
  const blocks = useMemo(() => {
    if (!article) return [];
    const customBlocks = (article as any).blocks;
    if (customBlocks && Array.isArray(customBlocks) && customBlocks.length > 0) {
      return customBlocks as ParsedBlock[];
    }
    return parseArticleBlocks(article.content);
  }, [article]);

  // Generate Table of Contents items (Phase 2: promote entry blocks only)
  const tocItems = useMemo(() => {
    if (!article) return [];
    const items: TocItem[] = [];

    // Check if blocks has explicit entry blocks
    const entryBlocks = blocks.filter((b) => b.type === 'entry');
    if (entryBlocks.length > 0) {
      entryBlocks.forEach((block, bIdx) => {
        const cleanTitle = cleanHeadingText(block.title || block.heading || '');
        const id = block.id || slugifyAnchor(cleanTitle) || `entry-${bIdx}`;
        const title = block.rank ? `#${block.rank} ${cleanTitle}` : cleanTitle;
        items.push({ id, title, level: 3 });
      });
    } else {
      // Fallback for markdown-only articles where entries are h3 blocks
      blocks.forEach((block, bIdx) => {
        if (block.type === 'h3' && block.text) {
          const cleanTitle = cleanHeadingText(block.text);
          const id = block.id || slugifyAnchor(cleanTitle) || `entry-${bIdx}`;
          const rankMatch = block.text.match(/^#?(\d+)[\.:\s-]+/);
          const title = rankMatch ? `#${rankMatch[1]} ${cleanTitle}` : cleanTitle;
          items.push({ id, title, level: 3 });
        }
      });
    }

    return items;
  }, [article, blocks]);

  const tocInsertIndex = useMemo(() => {
    const firstEntryIdx = blocks.findIndex((b) => b.type === 'entry' || b.type === 'h3');
    if (firstEntryIdx === -1) {
      return blocks.length > 0 ? 1 : 0;
    }
    // If the block immediately preceding the first entry is an H2, insert ToC before that H2
    // so the H2 heading sits immediately above Entry #1 rather than having ToC between them.
    if (firstEntryIdx > 0 && blocks[firstEntryIdx - 1]?.type === 'h2') {
      return firstEntryIdx - 1;
    }
    return firstEntryIdx;
  }, [blocks]);

  useEffect(() => {
    if (tocItems.length === 0) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            setActiveTocId(entry.target.id);
            break;
          }
        }
      },
      { rootMargin: '-80px 0px -60% 0px', threshold: 0 }
    );

    tocItems.forEach((item) => {
      const el = document.getElementById(item.id);
      if (el) observer.observe(el);
    });

    return () => observer.disconnect();
  }, [tocItems]);

  // Extract FAQs if present for Google FAQPage Rich Results Schema
  const faqEntities: Array<{ '@type': 'Question'; name: string; acceptedAnswer: { '@type': 'Answer'; text: string } }> = [];
  if (article) {
    const faqSection = article.content.match(/### Frequently Asked Questions[\s\S]*?(?=###|$)/i);
    if (faqSection) {
      const qBlocks = faqSection[0].split(/- \*\*(.*?)\*\*/g);
      for (let j = 1; j < qBlocks.length; j += 2) {
        const question = (qBlocks[j] || '').replace(/\?$/, '').trim() + '?';
        const answer = (qBlocks[j + 1] || '').trim();
        if (question.length > 5 && answer.length > 5) {
          faqEntities.push({
            '@type': 'Question',
            name: question,
            acceptedAnswer: {
              '@type': 'Answer',
              text: answer,
            },
          });
        }
      }
    }
  }

  useSEO({
    title: article ? `${article.title} | AniHubStream News` : 'Article Not Found | AniHubStream',
    description: article ? article.excerpt : 'The requested article could not be found.',
    image: article ? (article.coverImage.startsWith('http') ? article.coverImage : `https://anihubstream.com${article.coverImage}`) : undefined,
    imageAlt: article ? `${article.title} — Official Visual` : undefined,
    type: 'article',
    publishedTime: article ? `${article.date}T10:00:00+00:00` : undefined,
    author: article ? article.author : undefined,
    jsonLd: article
      ? {
          '@context': 'https://schema.org',
          '@graph': [
            {
              '@type': 'NewsArticle',
              headline: article.title,
              description: article.excerpt,
              articleSection: article.category,
              keywords: [
                ...(article.tags || []),
                ...(article.targetKeywords || [])
              ].filter(Boolean).join(', ') || 'anime news, anime stream, anihubstream',
              inLanguage: 'en-US',
              image: [article.coverImage.startsWith('http') ? article.coverImage : `https://anihubstream.com${article.coverImage}`],
              datePublished: `${article.date}T10:00:00+00:00`,
              dateModified: `${article.date}T10:00:00+00:00`,
              author: [
                {
                  '@type': 'Person',
                  name: article.author,
                  jobTitle: article.authorRole,
                  url: 'https://anihubstream.com/about#editorial',
                },
              ],
              publisher: {
                '@type': 'Organization',
                name: 'AniHubStream',
                url: 'https://anihubstream.com',
                logo: {
                  '@type': 'ImageObject',
                  url: 'https://anihubstream.com/og.png',
                  width: 1200,
                  height: 630,
                },
              },
              mainEntityOfPage: {
                '@type': 'WebPage',
                '@id': `https://anihubstream.com/news/${article.slug}`,
              },
              ...(article.relatedAnimeSlugs?.length
                ? {
                    about: article.relatedAnimeSlugs.map((slug) => ({
                      '@type': 'Thing',
                      name: slug,
                      url: `https://anihubstream.com/anime/${slug}`,
                    })),
                    mentions: article.relatedAnimeSlugs.map((slug) => ({
                      '@type': 'Thing',
                      name: slug,
                      url: `https://anihubstream.com/anime/${slug}`,
                    })),
                  }
                : {}),
            },
            {
              '@type': 'BreadcrumbList',
              itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://anihubstream.com/' },
                { '@type': 'ListItem', position: 2, name: 'Anime News', item: 'https://anihubstream.com/news' },
                { '@type': 'ListItem', position: 3, name: article.title, item: `https://anihubstream.com/news/${article.slug}` },
              ],
            },
            ...(faqEntities.length > 0
              ? [
                  {
                    '@type': 'FAQPage',
                    mainEntity: faqEntities,
                  },
                ]
              : []),
          ],
        }
      : undefined,
  });

  if (loading && !article) {
    return (
      <div className="page shell" style={{ padding: '80px 0', textAlign: 'center', color: 'rgba(255,255,255,0.7)' }}>
        <div style={{ display: 'inline-block', width: 32, height: 32, border: '3px solid rgba(255,255,255,0.2)', borderTopColor: 'var(--crimson)', borderRadius: '50%', animation: 'spin 1s linear infinite' }} />
        <p style={{ marginTop: 16, fontSize: '1.05rem' }}>Loading anime article...</p>
      </div>
    );
  }

  if (!article) {
    return (
      <div className="page shell" style={{ padding: '60px 0', textAlign: 'center' }}>
        <h2>Article Not Found</h2>
        <p style={{ color: 'rgba(255,255,255,0.6)', marginTop: 12 }}>
          The editorial piece you are looking for does not exist or may have moved.
        </p>
        <Link to="/news" className="btn btn--sm btn--primary" style={{ marginTop: 24, display: 'inline-flex', gap: 8 }}>
          <ArrowLeft size={16} /> Back to News Hub
        </Link>
      </div>
    );
  }

  const handleShare = async () => {
    const shareData = {
      title: article.title,
      text: article.excerpt,
      url: window.location.href,
    };
    if (navigator.share && navigator.canShare && navigator.canShare(shareData)) {
      try {
        await navigator.share(shareData);
        return;
      } catch (err: any) {
        if (err.name === 'AbortError') return;
      }
    }
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      notify('Article link copied to clipboard!');
    }
  };

  const handleCopyReddit = () => {
    if (article?.social?.reddit && navigator.clipboard) {
      const text = `${article.social.reddit.title}\n\n${article.social.reddit.markdown}`;
      navigator.clipboard.writeText(text);
      notify('Reddit discussion post copied to clipboard!');
    }
  };

  const handleCopyTwitter = () => {
    if (article?.social?.twitter && navigator.clipboard) {
      const text = `${article.social.twitter.hook}\n\nRead more: https://anihubstream.com/news/${article.slug}\n\n${article.social.twitter.tags.join(' ')}`;
      navigator.clipboard.writeText(text);
      notify('Twitter / X post copied to clipboard!');
    }
  };

  const related = getAllNewsArticles().filter((a) => a.slug !== article.slug).slice(0, 3);

  // Picture Logic: Resolve anime mentioned in article or metadata
  const explicitAnime = (article.relatedAnimeSlugs || [])
    .map((s) => resolveAnime(s))
    .filter((a): a is NonNullable<typeof a> => Boolean(a));

  const textAnime = findAnimeInText(article.content);
  const allMentionedAnime = Array.from(new Map([...explicitAnime, ...textAnime].map((a) => [a.slug, a])).values());

  const renderTableOfContents = () => {
    if (tocItems.length < 3) return null;
    return (
      <nav className="article-toc" aria-label="Table of Contents">
        <div
          className="article-toc__header"
          onClick={() => setTocOpen(!tocOpen)}
          role="button"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              setTocOpen(!tocOpen);
            }
          }}
          aria-expanded={tocOpen}
        >
          <div className="article-toc__title">
            <ListOrdered size={16} style={{ color: 'var(--cyan)' }} />
            <span>Table of Contents</span>
            <span className="article-toc__count">{tocItems.length} entries</span>
          </div>
          <button
            type="button"
            className="btn btn--xs btn--ghost"
            style={{ padding: '2px 8px', display: 'inline-flex', alignItems: 'center', gap: 4 }}
            aria-label={tocOpen ? 'Collapse Table of Contents' : 'Expand Table of Contents'}
          >
            {tocOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            <span>{tocOpen ? 'Hide' : 'Show'}</span>
          </button>
        </div>

        {tocOpen && (
          <div className="article-toc__body">
            <div className="article-toc__grid">
              {tocItems.map((item) => (
                <a
                  key={item.id}
                  href={`#${item.id}`}
                  className={`article-toc__link ${activeTocId === item.id ? 'is-active' : ''}`}
                  onClick={(e) => {
                    e.preventDefault();
                    const target = document.getElementById(item.id);
                    if (target) {
                      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
                      window.history.replaceState(null, '', `#${item.id}`);
                      setActiveTocId(item.id);
                    }
                  }}
                  title={item.title}
                >
                  {item.title}
                </a>
              ))}
            </div>
          </div>
        )}
      </nav>
    );
  };

  const renderBlock = (block: ParsedBlock, idx: number) => {
    if (block.type === 'lead') {
      return (
        <p
          key={block.id || idx}
          id={block.id}
          className="article-lead"
          style={{ fontSize: '1.12rem', lineHeight: 1.72, color: 'rgba(255, 255, 255, 0.92)', marginBottom: 24, fontWeight: 450 }}
          dangerouslySetInnerHTML={{ __html: renderMarkdown(block.text || '') }}
        />
      );
    }

    if (block.type === 'criteria-list') {
      return (
        <ul key={block.id || idx} id={block.id || 'criteria-list'} className="article-criteria-list" style={{ margin: '16px 0 24px 0', paddingLeft: 24, listStyleType: 'disc' }}>
          {Array.isArray(block.items) && block.items.map((item: any, itemIdx: number) => {
            const itemText = typeof item === 'string'
              ? item
              : (item.raw || `${item.title ? `**${item.title}**: ` : ''}${item.description || item.body || ''}`);
            return (
              <li
                key={itemIdx}
                style={{ marginBottom: 10, lineHeight: 1.6, color: 'rgba(255, 255, 255, 0.85)' }}
                dangerouslySetInnerHTML={{ __html: renderMarkdown(itemText) }}
              />
            );
          })}
        </ul>
      );
    }

    if (block.type === 'entry') {
      const cleanTitle = cleanHeadingText(block.title || block.heading || '');
      const entryId = block.id || slugifyAnchor(cleanTitle) || `entry-${idx}`;
      const matched = block.matchedAnime || (block.slug ? resolveAnime(block.slug) : undefined) || resolveAnime(cleanTitle);
      const headingText = block.heading || (block.rank ? `#${block.rank}. ${cleanTitle}` : cleanTitle);

      return (
        <div key={block.id || idx} id={entryId} style={{ marginTop: 28, marginBottom: 14 }}>
          <h3>{headingText}</h3>
          {matched && (
            <AnimeSpotlightCard
              anime={matched}
              variant="inline-banner"
              subtitle={`Featured in this section: Stream ${matched.title} with high-definition multi-source playback, synchronized subtitles, and zero ad takeovers on AniHubStream.`}
            />
          )}
          {block.body && (
            <div
              style={{ marginTop: 14 }}
              dangerouslySetInnerHTML={{ __html: renderMarkdown(block.body) }}
            />
          )}
        </div>
      );
    }

    if (block.type === 'h3') {
      const cleanTitle = cleanHeadingText(block.text || '');
      const h3Id = block.id || slugifyAnchor(cleanTitle) || `entry-${idx}`;
      const matched = block.matchedAnime || resolveAnime(cleanTitle);

      return (
        <div key={block.id || idx} id={h3Id} style={{ marginTop: 28, marginBottom: 14 }}>
          <h3>{block.text}</h3>
          {matched && (
            <AnimeSpotlightCard
              anime={matched}
              variant="inline-banner"
              subtitle={`Featured in this section: Stream ${matched.title} with high-definition multi-source playback, synchronized subtitles, and zero ad takeovers on AniHubStream.`}
            />
          )}
        </div>
      );
    }

    if (block.type === 'h2') {
      const h2Id = block.id || slugifyAnchor(cleanHeadingText(block.text || '')) || `section-${idx}`;
      return <h2 key={block.id || idx} id={h2Id}>{block.text}</h2>;
    }

    if (block.type === 'numbered-list') {
      return (
        <ol key={block.id || idx} className="article-numbered-list">
          {block.items?.map((item: any, itemIdx: number) => {
            const cleanTitle = item.title ? cleanHeadingText(item.title) : '';
            const matched = item.matchedAnime || (cleanTitle ? resolveAnime(cleanTitle) : undefined);
            const anchorId = `rank-${item.rank || itemIdx + 1}`;

            return (
              <li key={itemIdx} id={anchorId} className="article-numbered-item">
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: '1.05rem', color: '#fff' }}>
                        {item.title || item.raw}
                      </strong>
                      {matched?.status && (
                        <span style={{ padding: '2px 7px', borderRadius: 4, fontSize: '0.7rem', background: matched.status.toLowerCase().includes('ongoing') || matched.status.toLowerCase().includes('simulcast') ? 'rgba(34, 197, 94, 0.15)' : 'rgba(255,255,255,0.08)', color: matched.status.toLowerCase().includes('ongoing') || matched.status.toLowerCase().includes('simulcast') ? '#4ade80' : 'rgba(255,255,255,0.7)', fontWeight: 700, border: '1px solid rgba(255,255,255,0.1)' }}>
                          {matched.status}
                        </span>
                      )}
                    </div>
                    {matched && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <Link
                          to={`/watch/${encodeURIComponent(matched.slug)}/1`}
                          className="btn btn--xs btn--primary"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 10px', fontSize: '0.74rem', fontWeight: 700 }}
                          title={`Watch ${matched.title} Episode 1`}
                        >
                          <Play size={10} fill="currentColor" /> Watch Ep 1
                        </Link>
                        <Link
                          to={matched.streamUrl}
                          className="btn btn--xs btn--ghost"
                          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, padding: '3px 8px', fontSize: '0.74rem' }}
                          title={`View ${matched.title} Hub`}
                        >
                          Hub
                        </Link>
                      </div>
                    )}
                  </div>
                  {item.body && (
                    <p style={{ margin: 0, color: 'rgba(255, 255, 255, 0.8)', fontSize: '0.94rem', lineHeight: 1.6 }}>
                      {item.body}
                    </p>
                  )}
                </div>
              </li>
            );
          })}
        </ol>
      );
    }

    if (block.type === 'bullet-list') {
      return (
        <ul key={block.id || idx} className="article-bullet-list">
          {block.items?.map((item: any, itemIdx: number) => (
            <li
              key={itemIdx}
              dangerouslySetInnerHTML={{
                __html: renderMarkdown(typeof item === 'string' ? item : item.raw),
              }}
            />
          ))}
        </ul>
      );
    }

    // Default: unknown block type renders as paragraph rather than throwing
    return (
      <p
        key={block.id || idx}
        id={block.id}
        dangerouslySetInnerHTML={{
          __html: renderMarkdown(block.text || (typeof block === 'string' ? block : '')),
        }}
      />
    );
  };

  return (
    <article className="page news-article-view shell">
      <div
        className="news-reading-progress"
        style={{
          position: 'fixed',
          top: 0,
          left: 0,
          height: 3,
          width: `${scrollProgress}%`,
          background: 'linear-gradient(90deg, var(--crimson), var(--cyan))',
          zIndex: 9999,
          transition: 'width 0.1s linear',
          pointerEvents: 'none',
        }}
        aria-hidden="true"
      />
      <div className="article-hero">
        <nav className="article-breadcrumb" aria-label="Breadcrumb">
          <Link to="/">Home</Link>
          <span>/</span>
          <Link to="/news">News</Link>
          <span>/</span>
          <span style={{ color: 'rgba(255,255,255,0.9)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '300px' }}>
            {article.title}
          </span>
        </nav>

        {article.badge && (
          <div style={{ marginTop: 8, marginBottom: 8 }}>
            <span
              style={{
                display: 'inline-block',
                background: 'rgba(36, 211, 238, 0.15)',
                color: 'var(--cyan)',
                border: '1px solid rgba(36, 211, 238, 0.35)',
                padding: '4px 12px',
                borderRadius: 'var(--r-xs)',
                fontSize: '0.75rem',
                fontWeight: 700,
                letterSpacing: '0.04em',
                textTransform: 'uppercase',
              }}
            >
              {article.badge}
            </span>
          </div>
        )}

        <h1 className="article-header__title">{article.title}</h1>

        <div className="article-header__meta" style={{ flexWrap: 'wrap', gap: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <User size={15} style={{ color: 'var(--crimson)' }} />
            <b>{article.author}</b> ({article.authorRole})
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Calendar size={15} />
            <time dateTime={`${article.date}T10:00:00Z`}>{article.date}</time>
          </span>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <Clock size={15} />
            {article.readTime}
          </span>
          
          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            {article.social?.reddit && (
              <button
                type="button"
                onClick={handleCopyReddit}
                className="btn btn--xs btn--ghost"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  color: 'var(--orange)',
                  borderColor: 'rgba(249, 115, 22, 0.3)',
                }}
                title="Copy ready-to-post Reddit discussion Markdown"
              >
                Copy Reddit Post
              </button>
            )}
            {article.social?.twitter && (
              <button
                type="button"
                onClick={handleCopyTwitter}
                className="btn btn--xs btn--ghost"
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  color: 'var(--cyan)',
                  borderColor: 'rgba(36, 211, 238, 0.3)',
                }}
                title="Copy ready-to-post Twitter / X thread hook"
              >
                Copy Twitter Hook
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                const added = toggleSave(article.slug);
                notify(added ? 'Saved to reading list!' : 'Removed from reading list');
              }}
              className={`btn btn--xs ${bookmarked ? 'btn--primary' : 'btn--ghost'}`}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              aria-label={bookmarked ? 'Remove article from reading list' : 'Save article for later'}
              title={bookmarked ? 'Saved to reading list' : 'Save article for later'}
            >
              <Bookmark size={14} fill={bookmarked ? 'currentColor' : 'none'} />
              {bookmarked ? 'Saved' : 'Save'}
            </button>
            <button
              type="button"
              onClick={handleShare}
              className="btn btn--xs btn--ghost"
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
              aria-label="Share article link"
            >
              <Share2 size={14} /> Share
            </button>
          </div>
        </div>

        <div className="article-cover-wrap">
          <div
            className="hero-image-wrapper"
            style={{ '--bg-image-url': `url(${article.coverImage})` } as React.CSSProperties}
          >
            <img
              src={article.coverImage}
              alt={article.title}
              className="hero-image-front"
              width={1200}
              height={675}
              loading="eager"
              decoding="async"
              onError={(e) => {
                const target = e.currentTarget;
                if (!target.getAttribute('data-fallback-tried')) {
                  target.setAttribute('data-fallback-tried', 'true');
                  target.src = '/images/banners/banner-spring-2026.jpg';
                }
              }}
            />
          </div>
        </div>
      </div>

      <div className="article-content" style={{ margin: '0 auto' }}>
        {blocks.map((block, idx) => (
          <Fragment key={block.id || idx}>
            {idx === tocInsertIndex && renderTableOfContents()}
            {renderBlock(block, idx)}
          </Fragment>
        ))}
        {tocInsertIndex >= blocks.length && renderTableOfContents()}

        {/* Featured Series Showcase Bar (Only for non-ranking articles to avoid duplication) */}
        {allMentionedAnime.length > 0 && !article.title.includes('Power Rankings') && !article.title.includes('Top 10') && (
          <section className="mentioned-anime-section">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
              <h2 style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.98rem', fontWeight: 800, color: '#fff', margin: 0 }}>
                <Film size={18} style={{ color: 'var(--crimson)' }} />
                Featured Anime In This Guide ({allMentionedAnime.length})
              </h2>
              <span style={{ fontSize: '0.78rem', color: 'rgba(255,255,255,0.5)' }}>
                Click any series to start streaming in 1080p
              </span>
            </div>

            <div className="mentioned-anime-grid">
              {allMentionedAnime.map((anime) => {
                const fallback = anime.fallbackArt || '/art/poster-shadow-hunter.jpg';
                return (
                  <Link
                    key={anime.slug}
                    to={anime.streamUrl}
                    className="mentioned-anime-card"
                    title={`Stream ${anime.title} on AniHub`}
                  >
                    <img
                      src={anime.art}
                      alt={anime.title}
                      className="mentioned-anime-card__poster"
                      loading="lazy"
                      decoding="async"
                      referrerPolicy="no-referrer"
                      onError={(e) => {
                        if (e.currentTarget.src !== fallback) {
                          e.currentTarget.src = fallback;
                        }
                      }}
                    />
                    <div className="mentioned-anime-card__info">
                      <span className="mentioned-anime-card__title">{anime.title}</span>
                      <span className="mentioned-anime-card__sub">
                        <Star size={11} fill="currentColor" style={{ color: 'var(--gold)' }} />
                        {anime.rating} • {anime.format}
                        {anime.status && (
                          <span style={{ marginLeft: 4, padding: '1px 6px', borderRadius: 4, fontSize: '0.68rem', background: anime.status.toLowerCase().includes('ongoing') || anime.status.toLowerCase().includes('simulcast') ? 'rgba(34, 197, 94, 0.2)' : 'rgba(255,255,255,0.1)', color: anime.status.toLowerCase().includes('ongoing') || anime.status.toLowerCase().includes('simulcast') ? '#4ade80' : 'rgba(255,255,255,0.7)', fontWeight: 600 }}>
                            {anime.status}
                          </span>
                        )}
                      </span>
                      <span style={{ fontSize: '0.72rem', color: 'var(--crimson-soft)', display: 'inline-flex', alignItems: 'center', gap: 3, fontWeight: 700, marginTop: 2 }}>
                        <Play size={10} fill="currentColor" /> Stream Now
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          </section>
        )}

        {/* Tags */}
        <div className="article-tags">
          <Tag size={15} style={{ color: 'var(--cyan)', marginRight: 4, alignSelf: 'center' }} />
          {article.tags.map((t) => (
            <Link key={t} to={`/anime?search=${encodeURIComponent(t)}`} className="article-tag" title={`Search for ${t} on AniHub`}>
              #{t}
            </Link>
          ))}
        </div>



        {/* Backlink & Internal Streaming Call-to-Action */}
        <div
          style={{
            marginTop: 36,
            padding: 24,
            background: 'linear-gradient(135deg, rgba(255, 31, 74, 0.1) 0%, rgba(36, 211, 238, 0.1) 100%)',
            border: '1px solid rgba(255, 255, 255, 0.15)',
            borderRadius: 'var(--r-lg)',
            boxShadow: '0 12px 28px rgba(0,0,0,0.3)',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
            <Sparkles size={20} style={{ color: 'var(--cyan)' }} />
            <h3 style={{ margin: 0, fontSize: '1.15rem', color: '#fff', fontWeight: 800 }}>
              Ready to Stream on AniHubStream?
            </h3>
          </div>
          <p style={{ margin: '0 0 16px 0', fontSize: '0.92rem', color: 'rgba(255,255,255,0.8)', lineHeight: 1.6 }}>
            Stream all featured episodes in high-definition 1080p with subbed and dubbed audio, accurate schedules, skip-intro markers, and community ratings.
          </p>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
            <Link to="/anime" className="btn btn--sm btn--primary" style={{ fontWeight: 700 }}>
              Browse Anime Catalogue
            </Link>
            <Link to="/schedule" className="btn btn--sm btn--ghost">
              Check Airing Schedule
            </Link>
          </div>
        </div>
      </div>

      {/* Related Articles with Anime Chips */}
      {related.length > 0 && (
        <section style={{ marginTop: 60, paddingTop: 30, borderTop: '1px solid rgba(255,255,255,0.08)' }}>
          <h2 style={{ fontSize: '1.3rem', marginBottom: 20, color: '#fff' }}>More Anime Guides</h2>
          <div className="news-grid">
            {related.map((rel) => {
              const relEntities = (rel.relatedAnimeSlugs || [])
                .map((s) => resolveAnime(s))
                .filter((a): a is NonNullable<typeof a> => Boolean(a));

              return (
                <article key={rel.slug} className="news-card">
                  <Link to={`/news/${rel.slug}`} className="news-card__thumb-link">
                    <img src={rel.coverImage} alt={rel.title} className="news-card__thumb" width={400} height={225} loading="lazy" />
                    <span className="news-card__category">{rel.category}</span>
                  </Link>
                  <div className="news-card__body">
                    <h3 className="news-card__title" style={{ fontSize: '1rem', lineHeight: 1.4 }}>
                      <Link to={`/news/${rel.slug}`}>{rel.title}</Link>
                    </h3>
                    <p className="news-card__excerpt">{rel.excerpt}</p>

                    {relEntities.length > 0 && (
                      <div style={{ margin: '10px 0 14px 0', display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        {relEntities.slice(0, 2).map((a) => (
                          <AnimeSpotlightCard key={a.slug} anime={a} variant="compact-chip" />
                        ))}
                      </div>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}
    </article>
  );
}
