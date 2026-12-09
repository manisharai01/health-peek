import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import { isRenderableImage } from '../../utils/image';
import './BlogPage.css';

/** Copy text to the clipboard; resolves false when the browser refuses. */
export const copyToClipboard = async (text) => {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy method */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
};

/**
 * Link that opens an article in this web app: `article` for published posts, `guide` for the built-in
 * guides. App reads it on sign-in (see readSharedLink), so a shared link lands on the article itself.
 */
export const articleLink = (param, id) => {
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set(param, String(id));
  return url.toString();
};

/** Keep single line breaks as typed (matches how the mobile app shows articles). */
export const preserveLineBreaks = (text) =>
  String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/([^\n])\n(?=[^\n])/g, '$1  \n');

const hideImage = (e) => {
  e.currentTarget.style.display = 'none';
};

/** Sections are [{heading, body, image?, tips?}]; older posts may use sectionDescription / sectionImage. */
const normalizeSections = (sections) =>
  (Array.isArray(sections) ? sections : [])
    .filter((s) => s && typeof s === 'object')
    .map((s) => ({
      heading: typeof s.heading === 'string' ? s.heading.trim() : '',
      body: String(s.body || s.sectionDescription || s.content || '').trim(),
      image: [s.image, s.sectionImage].find(isRenderableImage) || null,
      tips: Array.isArray(s.tips) ? s.tips.filter((t) => typeof t === 'string' && t.trim()) : [],
    }))
    .filter((s) => s.heading || s.body || s.image || s.tips.length);

const formatLongDate = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : '';
};

/**
 * `blog` may first be the list entry (title, description, small cover) while the whole post loads:
 * `loading` shows placeholders for the text, `error` a message with `onRetry`.
 */
const BlogArticleView = ({ blog, onClose, onLike, isLiked, isLiking = false, loading = false, error = null, onRetry }) => {
  const [shareStatus, setShareStatus] = useState(null);
  const timer = useRef(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flash = (text) => {
    setShareStatus(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShareStatus(null), 3000);
  };

  const handleShare = async () => {
    const url = blog.id ? articleLink('article', blog.id) : window.location.href;
    if (navigator.share) {
      try {
        await navigator.share({ title: blog.title, text: blog.description, url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return; // user closed the share sheet
      }
    }
    flash((await copyToClipboard(url)) ? 'Link copied' : "Couldn't copy the link");
  };

  const date = formatLongDate(blog.created_at);
  const sections = normalizeSections(blog.sections);
  const coverImage = isRenderableImage(blog.cover_image) ? blog.cover_image : null;

  return (
    <div className="blog-article-view">
      <div className="article-view-header">
        <button type="button" className="article-back-btn" onClick={onClose}>
          ← Back to Articles
        </button>
        <div className="article-view-actions">
          {shareStatus && <span className="article-share-status" role="status">{shareStatus}</span>}
          <button
            type="button"
            className="article-action-btn"
            onClick={onLike}
            disabled={isLiked || isLiking}
            title={isLiked ? 'You liked this' : 'Like'}
            aria-pressed={!!isLiked}
          >
            <span className={isLiked ? 'liked-heart' : ''}>❤</span> {blog.likes || 0}
          </button>
          <button type="button" className="article-action-btn" onClick={() => window.print()} title="Print" aria-label="Print article">
            🖨️
          </button>
          <button type="button" className="article-action-btn" onClick={handleShare} title="Share" aria-label="Share article">
            🔗
          </button>
        </div>
      </div>

      {coverImage && (
        <div className="article-hero">
          <img src={coverImage} alt="" onError={hideImage} />
        </div>
      )}

      <article className="article-body">
        <header className="article-body-header">
          {blog.category && <span className="article-category-tag">{blog.category}</span>}
          <h1 className="article-main-title">{blog.title}</h1>
          {blog.description && <p className="article-description">{blog.description}</p>}
          <div className="article-meta-row">
            <span className="article-author">{blog.author_name || 'Health Peek Team'}</span>
            {date && <span className="article-date">{date}</span>}
          </div>
        </header>

        {loading && (
          <div className="article-loading" role="status" aria-label="Loading the article">
            <div className="skeleton-line" />
            <div className="skeleton-line" />
            <div className="skeleton-line short" />
          </div>
        )}

        {!loading && error && (
          <div className="article-load-error" role="alert">
            <p>{error}</p>
            {onRetry && (
              <button type="button" className="retry-btn" onClick={onRetry}>
                Try again
              </button>
            )}
          </div>
        )}

        {blog.content && (
          <div className="article-content-body">
            <ReactMarkdown>{preserveLineBreaks(blog.content)}</ReactMarkdown>
          </div>
        )}

        {sections.map((section, index) => (
          <section key={`${index}-${section.heading}`} className="article-part">
            {section.heading && <h2 className="article-part-heading">{section.heading}</h2>}
            {section.image && (
              <img className="article-part-image" src={section.image} alt="" loading="lazy" onError={hideImage} />
            )}
            {section.body && (
              <div className="article-content-body article-part-body">
                <ReactMarkdown>{preserveLineBreaks(section.body)}</ReactMarkdown>
              </div>
            )}
            {section.tips.length > 0 && (
              <ul className="article-part-tips" aria-label="Tips">
                {section.tips.map((tip, tipIndex) => (
                  <li key={tipIndex}>
                    <span aria-hidden="true">💡</span>
                    <span>{tip}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
        ))}

        {!loading && !error && !blog.content && sections.length === 0 && (
          <p className="article-empty-body">This article doesn&apos;t have any more content yet.</p>
        )}

        <footer className="article-body-footer">
          <div className="article-disclaimer">
            <p>
              <strong>📌 Important note:</strong> This article provides educational information on mental health and
              wellness. It is not a substitute for professional care. If you&apos;re in crisis, please contact a mental
              health professional or call Tele-MANAS 14416 (India) or 988 (US).
            </p>
          </div>
          <button type="button" className="article-back-bottom-btn" onClick={onClose}>
            ← Back to Articles
          </button>
        </footer>
      </article>
    </div>
  );
};

export default BlogArticleView;
