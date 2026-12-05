import React, { useEffect, useRef, useState } from 'react';
import ReactMarkdown from 'react-markdown';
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

const formatLongDate = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime())
    ? d.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })
    : '';
};

const BlogArticleView = ({ blog, onClose, onLike, isLiked, isLiking = false }) => {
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
    const url = window.location.href;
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

      {blog.cover_image && (
        <div className="article-hero">
          <img
            src={blog.cover_image}
            alt=""
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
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

        <div className="article-content-body">
          <ReactMarkdown>{blog.content || ''}</ReactMarkdown>
        </div>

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
