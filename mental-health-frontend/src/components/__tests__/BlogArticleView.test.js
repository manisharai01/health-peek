import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import BlogArticleView, { articleLink, preserveLineBreaks } from '../analysis/BlogArticleView';

// react-markdown ships as ESM only; a plain stand-in keeps this test about our own markup
jest.mock('react-markdown', () => ({ children }) => <div data-testid="markdown">{children}</div>);

const baseBlog = {
  id: 'b1',
  title: 'Sleep and mood',
  description: 'Why rest matters',
  content: '',
  likes: 3,
  created_at: '2026-11-02T10:00:00Z',
};

describe('BlogArticleView', () => {
  it('renders sections written in the mobile app (heading, image, text and tips)', () => {
    const blog = {
      ...baseBlog,
      sections: [
        { heading: 'Wind down', body: 'Dim the lights\nPut the phone away', image: 'https://example.com/night.jpg', tips: ['No screens after 10'] },
        { heading: 'Old format', sectionDescription: 'Legacy body', sectionImage: 'javascript:alert(1)' },
        { heading: '', body: '' },
      ],
    };
    const { container } = render(<BlogArticleView blog={blog} onClose={() => {}} onLike={() => {}} />);

    expect(screen.getByRole('heading', { name: 'Wind down' })).toBeInTheDocument();
    expect(screen.getByText('No screens after 10')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Old format' })).toBeInTheDocument();
    expect(screen.getByText('Legacy body')).toBeInTheDocument();
    const images = Array.from(container.querySelectorAll('img.article-part-image')).map((img) => img.getAttribute('src'));
    expect(images).toEqual(['https://example.com/night.jpg']);
    expect(container.querySelectorAll('section.article-part')).toHaveLength(2);
  });

  it('shows an empty-state line when there is no content or sections', () => {
    render(<BlogArticleView blog={baseBlog} onClose={() => {}} onLike={() => {}} />);
    expect(screen.getByText(/doesn't have any more content yet/i)).toBeInTheDocument();
  });

  it('shares a link that opens this article, not just the app', async () => {
    const share = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'share', { value: share, configurable: true });
    try {
      render(<BlogArticleView blog={baseBlog} onClose={() => {}} onLike={() => {}} />);
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Share article' }));
      });
      expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: 'Sleep and mood', url: articleLink('article', 'b1') }));
    } finally {
      delete navigator.share;
    }
  });
});

describe('articleLink', () => {
  it('points at this page with only the article parameter', () => {
    window.history.replaceState(null, '', '/health-peek/?article=old&x=1#top');
    try {
      const url = new URL(articleLink('article', 'a b/1'));
      expect(url.pathname).toBe('/health-peek/');
      expect(url.hash).toBe('');
      expect([...url.searchParams.entries()]).toEqual([['article', 'a b/1']]);
      expect(new URL(articleLink('guide', 7)).searchParams.get('guide')).toBe('7');
    } finally {
      window.history.replaceState(null, '', '/');
    }
  });
});

describe('preserveLineBreaks', () => {
  it('turns single new lines into markdown hard breaks and leaves paragraphs alone', () => {
    expect(preserveLineBreaks('a\nb\n\nc')).toBe('a  \nb\n\nc');
    expect(preserveLineBreaks('a\r\nb')).toBe('a  \nb');
    expect(preserveLineBreaks(null)).toBe('');
  });
});
