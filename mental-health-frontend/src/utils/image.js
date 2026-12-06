/** Browser-side image helpers: shrink photos before upload so they fit the free-tier limits. */

const loadImage = (file) =>
  new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('This image could not be read.'));
    };
    img.src = url;
  });

/**
 * Scale an image so its longest side is at most `maxPx` and re-encode it as JPEG.
 * Transparent areas become white. Resolves to a data: URL.
 */
export const resizeImageToDataUrl = async (file, { maxPx = 512, quality = 0.85 } = {}) => {
  const { img, url } = await loadImage(file);
  try {
    const naturalWidth = img.naturalWidth || 1;
    const naturalHeight = img.naturalHeight || 1;
    const scale = Math.min(1, maxPx / Math.max(naturalWidth, naturalHeight));
    const width = Math.max(1, Math.round(naturalWidth * scale));
    const height = Math.max(1, Math.round(naturalHeight * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', quality);
  } finally {
    URL.revokeObjectURL(url);
  }
};

/** Read a file as a data: URL without changing it. */
export const readFileAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error || new Error('This file could not be read.'));
    reader.readAsDataURL(file);
  });

/** Turn a base64 data: URL back into a Blob (for multipart uploads). */
export const dataUrlToBlob = (dataUrl) => {
  const [header = '', data = ''] = String(dataUrl).split(',');
  const mime = (/^data:([^;,]+)/.exec(header) || [])[1] || 'application/octet-stream';
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mime });
};

/** True for values that are safe as an <img> src: http(s) URLs or base64 image data URIs. */
export const isRenderableImage = (value) =>
  typeof value === 'string' &&
  (/^https?:\/\/\S+$/i.test(value.trim()) || /^data:image\/[a-z0-9.+-]+;base64,/i.test(value));
