import React, { useState, useEffect, useCallback, useRef } from 'react';
import { blogService } from '../../services';
import { useAuth } from '../../context/AuthContext';
import BlogArticleView from './BlogArticleView';
import AdminBlogForm from './AdminBlogForm';
import './BlogPage.css';

const FALLBACK_IMAGE = 'https://images.unsplash.com/photo-1544027993-37dbfe43562a?w=400&h=250&fit=crop';

const safeUrl = (url) => (typeof url === 'string' && /^https?:\/\//i.test(url.trim()) ? url.trim() : null);

const showFallbackImage = (e) => {
  const img = e.currentTarget;
  if (img.dataset.fallback) {
    img.style.visibility = 'hidden';
    return;
  }
  img.dataset.fallback = '1';
  img.src = FALLBACK_IMAGE;
};

const BlogPage = ({ initialArticleId = null }) => {
  const { user } = useAuth();
  // Article from a shared link: opened as soon as the list has loaded
  const pendingArticleId = useRef(initialArticleId);
  const [adminBlogs, setAdminBlogs] = useState([]);
  const [rssArticles, setRssArticles] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [isAdmin, setIsAdmin] = useState(!!user?.is_admin);
  const [viewingBlogId, setViewingBlogId] = useState(null);
  const [showAdminForm, setShowAdminForm] = useState(false);
  const [editingBlog, setEditingBlog] = useState(null);
  const [deleteConfirm, setDeleteConfirm] = useState(null);
  const [deleting, setDeleting] = useState(false);
  // Which posts this user has liked: reported by the server per account (`liked` on each post)
  const [likedIds, setLikedIds] = useState(() => new Set());
  const [likingId, setLikingId] = useState(null);
  // The list has no article text or full-size pictures: whole posts are fetched when opened (by id)
  const [fullPosts, setFullPosts] = useState({});
  const [postError, setPostError] = useState(null);
  const [postAttempt, setPostAttempt] = useState(0);
  const [openingEditId, setOpeningEditId] = useState(null);
  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const showToast = useCallback((message, type = 'success') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 4000);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadFailed(false);
    const [adminCheck, adminRes, rssRes] = await Promise.allSettled([
      blogService.checkAdmin(),
      blogService.getAdminBlogs(),
      blogService.getRssArticles(),
    ]);
    if (adminCheck.status === 'fulfilled') setIsAdmin(!!adminCheck.value?.is_admin);
    const blogs = adminRes.status === 'fulfilled' && Array.isArray(adminRes.value?.blogs) ? adminRes.value.blogs : [];
    const articles = rssRes.status === 'fulfilled' && Array.isArray(rssRes.value?.articles) ? rssRes.value.articles : [];
    setAdminBlogs(blogs);
    setLikedIds(new Set(blogs.filter((b) => b.liked).map((b) => b.id)));
    setRssArticles(articles);
    setLoadFailed(adminRes.status === 'rejected' && rssRes.status === 'rejected');
    setLoading(false);
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const loadFullPost = useCallback(async (id) => {
    const res = await blogService.getAdminBlog(id);
    if (!res?.blog) throw new Error("We couldn't load this article. Please try again.");
    setFullPosts((prev) => ({ ...prev, [id]: res.blog }));
    return res.blog;
  }, []);

  useEffect(() => {
    if (!viewingBlogId || fullPosts[viewingBlogId]) return undefined;
    let cancelled = false;
    setPostError(null);
    loadFullPost(viewingBlogId).catch((err) => {
      if (!cancelled) setPostError(err?.message || "We couldn't load this article. Please try again.");
    });
    return () => {
      cancelled = true;
    };
  }, [viewingBlogId, fullPosts, postAttempt, loadFullPost]);

  const openEditor = async (article) => {
    if (openingEditId) return;
    setOpeningEditId(article.id);
    try {
      setEditingBlog(fullPosts[article.id] || (await loadFullPost(article.id)));
      setShowAdminForm(true);
    } catch (err) {
      showToast(err?.message || "Couldn't open this article for editing.", 'error');
    } finally {
      setOpeningEditId(null);
    }
  };

  useEffect(() => {
    const id = pendingArticleId.current;
    if (!id || loading || loadFailed) return; // after a failed load, "Try again" still opens it
    pendingArticleId.current = null;
    if (adminBlogs.some((b) => b.id === id)) setViewingBlogId(id);
    else showToast("We couldn't find that article. It may have been removed.", 'error');
  }, [loading, loadFailed, adminBlogs, showToast]);

  const handleBlogSaved = () => {
    const wasEditing = !!editingBlog;
    setShowAdminForm(false);
    setEditingBlog(null);
    setFullPosts({});
    loadData();
    showToast(wasEditing ? 'Article updated.' : 'Article published.');
  };

  const handleDelete = async () => {
    if (!deleteConfirm || deleting) return;
    setDeleting(true);
    try {
      await blogService.deleteAdminBlog(deleteConfirm.id);
      setDeleteConfirm(null);
      setAdminBlogs((prev) => prev.filter((b) => b.id !== deleteConfirm.id));
      showToast('Article deleted.');
    } catch (err) {
      showToast(err?.message || 'Could not delete the article.', 'error');
    } finally {
      setDeleting(false);
    }
  };

  const handleLike = async (blogId) => {
    if (!blogId || likedIds.has(blogId) || likingId) return;
    setLikingId(blogId);
    try {
      const res = await blogService.likeBlog(blogId);
      setAdminBlogs((prev) =>
        prev.map((b) =>
          b.id === blogId ? { ...b, likes: typeof res?.likes === 'number' ? res.likes : (b.likes || 0) + 1 } : b
        )
      );
      setLikedIds((prev) => new Set(prev).add(blogId));
    } catch (err) {
      showToast(err?.message || 'Could not like this article. Please try again.', 'error');
    } finally {
      setLikingId(null);
    }
  };

  const openRss = (article) => {
    const url = safeUrl(article.url || article.link);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
    else showToast('This article has no link.', 'error');
  };

  const viewingBlog = viewingBlogId ? adminBlogs.find((b) => b.id === viewingBlogId) : null;

  if (viewingBlog) {
    const fullPost = fullPosts[viewingBlog.id];
    return (
      <BlogArticleView
        // Likes change on the list entry; the rest comes from the whole post once it has loaded
        blog={fullPost ? { ...fullPost, likes: viewingBlog.likes } : viewingBlog}
        loading={!fullPost && !postError}
        error={fullPost ? null : postError}
        onRetry={() => {
          setPostError(null);
          setPostAttempt((n) => n + 1);
        }}
        onClose={() => {
          setViewingBlogId(null);
          setPostError(null);
        }}
        onLike={() => handleLike(viewingBlog.id)}
        isLiked={likedIds.has(viewingBlog.id)}
        isLiking={likingId === viewingBlog.id}
      />
    );
  }

  if (showAdminForm) {
    return (
      <AdminBlogForm
        blog={editingBlog}
        onClose={() => {
          setShowAdminForm(false);
          setEditingBlog(null);
        }}
        onSuccess={handleBlogSaved}
      />
    );
  }

  // Admin posts first, then RSS (tagged so render knows the type)
  const displayArticles = [
    ...adminBlogs.map((b) => ({ ...b, _type: 'admin' })),
    ...rssArticles.map((a) => ({ ...a, _type: 'rss' })),
  ];

  return (
    <div className="blog-page">
      <div className="blog-page-header">
        <div className="blog-page-title-area">
          <h2 className="blog-page-title">Wellbeing Articles</h2>
          <p className="blog-page-subtitle">Curated articles and the latest news on mental health and wellness</p>
        </div>
        {isAdmin && (
          <button
            type="button"
            className="admin-publish-btn"
            onClick={() => {
              setEditingBlog(null);
              setShowAdminForm(true);
            }}
          >
            <span className="publish-icon">+</span>
            Publish Article
          </button>
        )}
      </div>

      {loading ? (
        <div className="blog-grid">
          {[1, 2, 3, 4, 5, 6].map((i) => (
            <div key={i} className="blog-card skeleton-card">
              <div className="skeleton-image" />
              <div className="skeleton-content">
                <div className="skeleton-line title" />
                <div className="skeleton-line" />
                <div className="skeleton-line short" />
              </div>
            </div>
          ))}
        </div>
      ) : displayArticles.length === 0 ? (
        <div className="blog-empty-state">
          <div className="empty-icon">{loadFailed ? '📡' : '📝'}</div>
          <h3>{loadFailed ? "Couldn't load articles" : 'No articles yet'}</h3>
          <p>
            {loadFailed
              ? "We couldn't reach the server. It may be waking up — please try again in a few seconds."
              : isAdmin
                ? "You haven't published any articles yet. Click 'Publish Article' to get started!"
                : 'Articles will appear here once published. Check back soon!'}
          </p>
          {loadFailed && (
            <button type="button" className="retry-btn" onClick={loadData}>
              Try again
            </button>
          )}
        </div>
      ) : (
        <>
          {adminBlogs.length > 0 && rssArticles.length > 0 && (
            <div className="rss-notice">
              <span className="rss-badge">RSS</span>
              Also showing curated articles from trusted mental health sources
            </div>
          )}

          <div className="blog-grid">
            {displayArticles.map((article, index) => {
              const isRss = article._type === 'rss';
              const imgSrc = (isRss ? article.image : article.cover_image) || FALLBACK_IMAGE;
              const open = () => (isRss ? openRss(article) : setViewingBlogId(article.id));
              const liked = !isRss && likedIds.has(article.id);

              return (
                <div
                  key={`${article._type}-${article.id || article.url || article.link || index}`}
                  className="blog-card"
                  role="link"
                  tabIndex={0}
                  onClick={open}
                  onKeyDown={(e) => {
                    if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      open();
                    }
                  }}
                >
                  <div className="blog-card-image">
                    <img src={imgSrc} alt="" loading="lazy" onError={showFallbackImage} />
                    {isRss && article.source && <span className="card-source-badge">{article.source}</span>}
                    {article.category && <span className="card-category-badge">{article.category}</span>}
                  </div>
                  <div className="blog-card-body">
                    <h3 className="blog-card-title">{article.title}</h3>
                    <p className="blog-card-desc">{truncateWords(article.description || article.summary || '', 18)}</p>
                    <div className="blog-card-footer">
                      <span className="blog-card-date">{formatDate(isRss ? article.published : article.created_at)}</span>
                      {!isRss && (
                        <div
                          className="blog-card-actions"
                          onClick={(e) => e.stopPropagation()}
                          onKeyDown={(e) => e.stopPropagation()}
                          role="presentation"
                        >
                          <button
                            type="button"
                            className={`like-btn ${liked ? 'liked' : ''}`}
                            onClick={() => handleLike(article.id)}
                            disabled={liked || likingId === article.id}
                            title={liked ? 'You liked this' : 'Like'}
                            aria-pressed={liked}
                          >
                            ❤ {article.likes || 0}
                          </button>
                          {isAdmin && (
                            <>
                              <button
                                type="button"
                                className="edit-btn"
                                onClick={() => openEditor(article)}
                                disabled={openingEditId === article.id}
                                title="Edit"
                                aria-label="Edit article"
                              >
                                ✏️
                              </button>
                              <button
                                type="button"
                                className="delete-btn"
                                onClick={() => setDeleteConfirm(article)}
                                title="Delete"
                                aria-label="Delete article"
                              >
                                🗑️
                              </button>
                            </>
                          )}
                        </div>
                      )}
                      {isRss && <span className="read-more-link">Read Article ↗</span>}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      {deleteConfirm && (
        <div className="blog-modal-overlay" onClick={() => !deleting && setDeleteConfirm(null)}>
          <div className="blog-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <h3>Delete Article</h3>
            <p>
              Are you sure you want to delete &ldquo;<strong>{deleteConfirm.title}</strong>&rdquo;? This cannot be undone.
            </p>
            <div className="blog-modal-actions">
              <button type="button" className="modal-cancel-btn" onClick={() => setDeleteConfirm(null)} disabled={deleting}>
                Cancel
              </button>
              <button type="button" className="modal-delete-btn" onClick={handleDelete} disabled={deleting}>
                {deleting ? 'Deleting…' : 'Delete'}
              </button>
            </div>
          </div>
        </div>
      )}

      {toast && (
        <div className={`blog-toast ${toast.type}`} role="status">
          {toast.type === 'success' ? '✓' : '✗'} {toast.message}
        </div>
      )}
    </div>
  );
};

function truncateWords(text, maxWords = 18) {
  if (!text) return '';
  const words = String(text).split(/\s+/);
  return words.length <= maxWords ? text : `${words.slice(0, maxWords).join(' ')}…`;
}

function formatDate(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export default BlogPage;
