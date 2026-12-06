import React from 'react';
import { render, screen } from '@testing-library/react';
import BlogArticleView, { preserveLineBreaks } from '../analysis/BlogArticleView';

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
});

describe('preserveLineBreaks', () => {
  it('turns single new lines into markdown hard breaks and leaves paragraphs alone', () => {
    expect(preserveLineBreaks('a\nb\n\nc')).toBe('a  \nb\n\nc');
    expect(preserveLineBreaks('a\r\nb')).toBe('a  \nb');
    expect(preserveLineBreaks(null)).toBe('');
  });
});
