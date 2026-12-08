import React, { useState, useEffect, useCallback, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import { blogService } from '../../services';
import { LoadingSpinner, ErrorAlert } from '../common';
import { articleLink, copyToClipboard } from './BlogArticleView';
import './BlogView.css';

const BlogView = ({ blogId, onClose }) => {
  const [blog, setBlog] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [shareStatus, setShareStatus] = useState(null);
  const timer = useRef(null);

  const loadBlog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await blogService.getBlog(blogId);
      const article = response?.blog || (response?.title ? response : null);
      if (!article) throw new Error('This article could not be found.');
      setBlog(article);
    } catch (err) {
      setBlog(null);
      setError(err?.message || 'Could not load this article.');
    } finally {
      setLoading(false);
    }
  }, [blogId]);

  useEffect(() => {
    loadBlog();
  }, [loadBlog]);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flash = (text) => {
    setShareStatus(text);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setShareStatus(null), 3000);
  };

  const handleShare = async () => {
    const url = articleLink('guide', blogId);
    if (navigator.share) {
      try {
        await navigator.share({ title: blog?.title, text: blog?.summary, url });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    flash((await copyToClipboard(url)) ? 'Link copied' : "Couldn't copy the link");
  };

  if (loading) {
    return (
      <div className="blog-view">
        <LoadingSpinner message="Loading article..." />
      </div>
    );
  }

  if (error || !blog) {
    return (
      <div className="blog-view">
        <ErrorAlert error={error || 'This article could not be found.'} />
        <div className="blog-view-error-actions">
          <button type="button" className="btn-close" onClick={loadBlog}>
            Try again
          </button>
          <button type="button" className="btn-close" onClick={onClose}>
            ← Back to Recommendations
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="blog-view">
      <div className="blog-header">
        <button type="button" className="btn-back" onClick={onClose} title="Back to Recommendations">
          ← Back
        </button>
        <div className="blog-actions">
          {shareStatus && <span className="article-share-status" role="status">{shareStatus}</span>}
          <button type="button" className="btn-icon" onClick={() => window.print()} title="Print article" aria-label="Print article">
            🖨️
          </button>
          <button type="button" className="btn-icon" onClick={handleShare} title="Share article" aria-label="Share article">
            🔗
          </button>
        </div>
      </div>

      <article className="blog-article">
        <header className="article-header">
          <div className="article-meta">
            {blog.category && <span className="category-badge">{blog.category}</span>}
            {blog.read_time && <span className="read-time">{blog.read_time}</span>}
          </div>
          <h1 className="article-title">{blog.title}</h1>
          {blog.summary && <p className="article-summary">{blog.summary}</p>}
          {blog.author && (
            <div className="article-author">
              <span>By {blog.author}</span>
            </div>
          )}
        </header>

        {blog.image && (
          <div className="article-image">
            <img
              src={blog.image}
              alt=""
              onError={(e) => {
                e.currentTarget.style.display = 'none';
              }}
            />
          </div>
        )}

        <div className="article-content">
          <ReactMarkdown>{blog.content || ''}</ReactMarkdown>
        </div>

        <footer className="article-footer">
          {Array.isArray(blog.tags) && blog.tags.length > 0 && (
            <div className="article-tags">
              <strong>Topics:</strong>
              {blog.tags.map((tag, index) => (
                <span key={index} className="tag">
                  {tag}
                </span>
              ))}
            </div>
          )}

          <div className="article-disclaimer">
            <p>
              <strong>📌 Important note:</strong> This article provides educational information based on evidence-based
              therapeutic approaches. It is not a substitute for professional mental health care. If you&apos;re
              experiencing severe symptoms or a crisis, please contact a mental health professional or call
              Tele-MANAS 14416 (India) or 988 (US).
            </p>
          </div>

          <div className="article-actions">
            <button type="button" className="btn-primary" onClick={onClose}>
              ← Back to Recommendations
            </button>
          </div>
        </footer>
      </article>
    </div>
  );
};

export default BlogView;
