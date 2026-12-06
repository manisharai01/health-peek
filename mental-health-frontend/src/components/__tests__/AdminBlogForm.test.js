import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import AdminBlogForm from '../analysis/AdminBlogForm';
import { blogService } from '../../services';

jest.mock('../../services', () => ({
  blogService: { createAdminBlog: jest.fn(), updateAdminBlog: jest.fn() },
}));

const existing = {
  id: 'p1',
  title: 'Breathing basics',
  description: 'A short guide',
  content: 'Intro',
  category: 'Sleep',
  cover_image: 'https://example.com/cover.jpg',
  sections: [{ heading: 'Box breathing', body: 'In 4, hold 4', image: 'https://example.com/s1.jpg', tips: ['Sit upright'] }],
};

beforeEach(() => {
  jest.clearAllMocks();
});

it('keeps existing sections and sends remove_cover when the cover is removed', async () => {
  blogService.updateAdminBlog.mockResolvedValue({ success: true });
  const onSuccess = jest.fn();
  render(<AdminBlogForm blog={existing} onClose={() => {}} onSuccess={onSuccess} />);

  // Mobile-only categories stay selected instead of silently changing
  expect(screen.getByLabelText('Category')).toHaveValue('Sleep');

  fireEvent.click(screen.getByRole('button', { name: 'Remove cover' }));
  fireEvent.click(screen.getByRole('button', { name: 'Update Article' }));

  await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  const [id, formData] = blogService.updateAdminBlog.mock.calls[0];
  expect(id).toBe('p1');
  expect(formData.get('remove_cover')).toBe('true');
  expect(formData.get('cover_image')).toBeNull();
  expect(JSON.parse(formData.get('sections_json'))).toEqual([
    { heading: 'Box breathing', body: 'In 4, hold 4', image: 'https://example.com/s1.jpg', tips: ['Sit upright'] },
  ]);
});

it('adds a section with tips and drops empty ones when publishing', async () => {
  blogService.createAdminBlog.mockResolvedValue({ success: true });
  const onSuccess = jest.fn();
  render(<AdminBlogForm blog={null} onClose={() => {}} onSuccess={onSuccess} />);

  fireEvent.change(screen.getByLabelText('Title *'), { target: { value: '  Calm  ' } });
  fireEvent.change(screen.getByLabelText('Short Description *'), { target: { value: 'Five minutes a day' } });
  fireEvent.click(screen.getByRole('button', { name: '+ Add section' }));
  fireEvent.click(screen.getByRole('button', { name: '+ Add section' }));
  fireEvent.change(screen.getAllByLabelText('Heading')[0], { target: { value: 'Start small' } });
  fireEvent.change(screen.getAllByLabelText(/^Tips/)[0], { target: { value: 'One\n\n  Two  \n' } });
  fireEvent.click(screen.getByRole('button', { name: 'Publish Article' }));

  await waitFor(() => expect(onSuccess).toHaveBeenCalled());
  const [formData] = blogService.createAdminBlog.mock.calls[0];
  expect(formData.get('title')).toBe('Calm');
  expect(formData.get('remove_cover')).toBeNull();
  expect(JSON.parse(formData.get('sections_json'))).toEqual([
    { heading: 'Start small', body: '', image: null, tips: ['One', 'Two'] },
  ]);
});

it('requires a title and description before saving', () => {
  render(<AdminBlogForm blog={null} onClose={() => {}} onSuccess={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Publish Article' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Please add a title and a short description.');
  expect(blogService.createAdminBlog).not.toHaveBeenCalled();
});

it('asks before discarding unsaved changes', () => {
  const onClose = jest.fn();
  render(<AdminBlogForm blog={existing} onClose={onClose} onSuccess={() => {}} />);

  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(onClose).toHaveBeenCalledTimes(1); // nothing changed yet

  fireEvent.change(screen.getByLabelText('Title *'), { target: { value: 'Breathing basics, revised' } });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.getByRole('alertdialog')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
  expect(onClose).toHaveBeenCalledTimes(2);
});
