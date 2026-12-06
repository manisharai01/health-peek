import { dataUrlToBlob, isRenderableImage } from '../image';

describe('isRenderableImage', () => {
  it('accepts http(s) URLs and base64 image data URIs', () => {
    expect(isRenderableImage('https://example.com/a.jpg')).toBe(true);
    expect(isRenderableImage('http://example.com/a.png')).toBe(true);
    expect(isRenderableImage('data:image/png;base64,iVBORw0KGgo=')).toBe(true);
  });

  it('rejects scripts, other data types and non-strings', () => {
    expect(isRenderableImage('javascript:alert(1)')).toBe(false);
    expect(isRenderableImage('data:text/html;base64,PHNjcmlwdD4=')).toBe(false);
    expect(isRenderableImage('')).toBe(false);
    expect(isRenderableImage(null)).toBe(false);
    expect(isRenderableImage({ uri: 'https://example.com/a.jpg' })).toBe(false);
  });
});

describe('dataUrlToBlob', () => {
  it('decodes the bytes and keeps the MIME type', () => {
    const blob = dataUrlToBlob(`data:image/jpeg;base64,${btoa('abc')}`);
    expect(blob.type).toBe('image/jpeg');
    expect(blob.size).toBe(3);
  });
});
