import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import BlogPage from '../analysis/BlogPage';
import { blogService } from '../../services';

jest.mock('react-markdown', () => ({ children }) => <div data-testid="markdown">{children}</div>);
jest.mock('../../services', () => ({
  blogService: {
    checkAdmin: jest.fn(),
    getAdminBlogs: jest.fn(),
    getAdminBlog: jest.fn(),
    getRssArticles: jest.fn(),
    likeBlog: jest.fn(),
    deleteAdminBlog: jest.fn(),
  },
}));
jest.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1', is_admin: true } }) }));
jest.mock('../analysis/AdminBlogForm', () => ({ blog }) => (
  <div data-testid="editor">{blog ? `editing: ${blog.content}` : 'new article'}</div>
));

// The list has no text or full-size pictures (the server leaves them out)
const summary = {
  id: 'p1',
  title: 'Sleep and mood',
  description: 'Why rest matters',
  cover_image: 'data:image/jpeg;base64,c21hbGw=',
  likes: 2,
  liked: false,
  created_at: '2026-11-02T10:00:00Z',
};
const fullPost = { ...summary, content: 'Go to bed at the same time every night.', sections: [], likes: 2 };

beforeEach(() => {
  jest.clearAllMocks();
  blogService.checkAdmin.mockResolvedValue({ is_admin: true });
  blogService.getAdminBlogs.mockResolvedValue({ blogs: [summary] });
  blogService.getRssArticles.mockResolvedValue({ articles: [] });
});

it('fetches the whole article when it is opened', async () => {
  blogService.getAdminBlog.mockResolvedValue({ blog: fullPost });
  render(<BlogPage />);

  fireEvent.click(await screen.findByText('Sleep and mood'));
  expect(screen.getByRole('status', { name: 'Loading the article' })).toBeInTheDocument();
  expect(await screen.findByText('Go to bed at the same time every night.')).toBeInTheDocument();
  expect(blogService.getAdminBlog).toHaveBeenCalledWith('p1');
  expect(screen.queryByRole('status', { name: 'Loading the article' })).not.toBeInTheDocument();

  // Back and open again: no second download
  fireEvent.click(screen.getAllByRole('button', { name: /back to articles/i })[0]);
  fireEvent.click(await screen.findByText('Sleep and mood'));
  expect(await screen.findByText('Go to bed at the same time every night.')).toBeInTheDocument();
  expect(blogService.getAdminBlog).toHaveBeenCalledTimes(1);
});

it('offers to try again when the article cannot be loaded', async () => {
  blogService.getAdminBlog.mockRejectedValueOnce(new Error("Can't reach the server.")).mockResolvedValue({ blog: fullPost });
  render(<BlogPage />);

  fireEvent.click(await screen.findByText('Sleep and mood'));
  expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach the server.");
  expect(screen.queryByText(/doesn't have any more content yet/i)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  expect(await screen.findByText('Go to bed at the same time every night.')).toBeInTheDocument();
  expect(blogService.getAdminBlog).toHaveBeenCalledTimes(2);
});

it('edits the whole article, not the list entry', async () => {
  blogService.getAdminBlog.mockResolvedValue({ blog: fullPost });
  render(<BlogPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Edit article' }));
  expect(await screen.findByTestId('editor')).toHaveTextContent('editing: Go to bed at the same time every night.');
});

it("says so when an article can't be opened for editing", async () => {
  blogService.getAdminBlog.mockRejectedValue(new Error('This article was deleted.'));
  render(<BlogPage />);

  fireEvent.click(await screen.findByRole('button', { name: 'Edit article' }));
  await waitFor(() => expect(screen.getByText(/This article was deleted\./)).toBeInTheDocument());
  expect(screen.queryByTestId('editor')).not.toBeInTheDocument();
});
