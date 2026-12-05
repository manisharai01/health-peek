import api from './api';
import { CONFIG } from '../config';

const blogService = {
  async getAllBlogs() {
    return api.get('/blogs/');
  },

  async getBlog(id) {
    return api.get(`/blogs/${id}`);
  },

  async getBlogsByCategory(category) {
    return api.get('/blogs/', { category });
  },

  async getBlogsByTag(tag) {
    return api.get('/blogs/', { tag });
  },

  async getRssArticles() {
    return api.get('/blogs/rss');
  },

  async getAdminBlogs() {
    return api.get('/blogs/admin-posts');
  },

  async getAdminBlog(id) {
    return api.get(`/blogs/admin-posts/${id}`);
  },

  async createAdminBlog(formData) {
    return api.post('/blogs/admin-posts', formData, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  async updateAdminBlog(id, formData) {
    return api.put(`/blogs/admin-posts/${id}`, formData, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  async deleteAdminBlog(id) {
    return api.delete(`/blogs/admin-posts/${id}`);
  },

  /** Requires sign-in; one like per user, so repeating it is harmless. → { likes, liked } */
  async likeBlog(id) {
    return api.post(`/blogs/admin-posts/${id}/like`);
  },

  async checkAdmin() {
    return api.get('/blogs/check-admin');
  },
};

export default blogService;
