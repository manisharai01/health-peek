import { ApiService, UPLOAD_TIMEOUT_MS } from './base';

export class BlogService extends ApiService {
  // ─── Built-in articles (used by recommendations) ───────────────
  async getBlog(blogId) {
    return this.request(`/blogs/${encodeURIComponent(blogId)}`);
  }

  async getAllBlogs() {
    return this.request('/blogs/');
  }

  async getBlogsByCategory(category) {
    return this.get('/blogs/', { category });
  }

  async getBlogsByTag(tag) {
    return this.get('/blogs/', { tag });
  }

  // ─── Admin-published articles ──────────────────────────────────
  async getAdminBlogs() {
    return this.request('/blogs/admin-posts');
  }

  async getAdminBlog(blogId) {
    return this.request(`/blogs/admin-posts/${encodeURIComponent(blogId)}`);
  }

  async createAdminBlog(formData) {
    return this.request('/blogs/admin-posts', {
      method: 'POST',
      body: formData,
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  async updateAdminBlog(blogId, formData) {
    return this.request(`/blogs/admin-posts/${encodeURIComponent(blogId)}`, {
      method: 'PUT',
      body: formData,
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  async deleteAdminBlog(blogId) {
    return this.request(`/blogs/admin-posts/${encodeURIComponent(blogId)}`, { method: 'DELETE' });
  }

  /** One like per user; returns { likes, liked }. */
  async likeBlog(blogId) {
    return this.request(`/blogs/admin-posts/${encodeURIComponent(blogId)}/like`, { method: 'POST' });
  }

  // ─── RSS feed ──────────────────────────────────────────────────
  async getRssArticles() {
    return this.request('/blogs/rss');
  }

  // ─── Admin status ──────────────────────────────────────────────
  async checkAdmin() {
    return this.request('/blogs/check-admin');
  }

  async makeAdmin(email) {
    const formData = new FormData();
    formData.append('target_email', email);
    return this.request('/blogs/make-admin', { method: 'POST', body: formData });
  }
}

export const blogService = new BlogService();
export default blogService;
