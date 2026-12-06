import React, { useEffect, useRef, useState } from 'react';
import { blogService } from '../../services';
import { ConfirmDialog } from '../common';
import { dataUrlToBlob, isRenderableImage, readFileAsDataUrl, resizeImageToDataUrl } from '../../utils/image';
import './BlogPage.css';

// Server limits (backend routers/blogs.py), kept a little lower so we can explain the problem before uploading
const MAX_COVER_BYTES = 2 * 1024 * 1024;
const MAX_SOURCE_IMAGE_BYTES = 25 * 1024 * 1024;
const KEEP_ORIGINAL_SECTION_IMAGE_BYTES = 400 * 1024;
const MAX_SECTION_IMAGE_CHARS = 2800000;
const MAX_SECTIONS_JSON_CHARS = 8500000;
const MAX_SECTIONS = 50;
const MAX_TIPS = 20;
const MAX_TITLE = 200;
const MAX_DESCRIPTION = 1000;
const MAX_CONTENT = 100000;

// Web and mobile category lists combined, so articles from either app keep their category
const CATEGORIES = [
  'Mental Health',
  'Anxiety',
  'Depression',
  'Mindfulness',
  'Self-Care',
  'Stress',
  'Stress Management',
  'Sleep',
  'Relationships',
  'Therapy',
  'Wellness',
  'Crisis Support',
  'Cognitive Behavioral',
  'Resilience',
];

let sectionSeq = 0;

/** Editor shape for a stored section ({heading, body, image?, tips?}; older posts may use other keys). */
const toEditorSection = (section = {}) => {
  sectionSeq += 1;
  return {
    key: `section-${sectionSeq}`,
    heading: String(section.heading || ''),
    body: String(section.body || section.sectionDescription || section.content || ''),
    image: [section.image, section.sectionImage].find(isRenderableImage) || null,
    tips: Array.isArray(section.tips) ? section.tips.filter((t) => typeof t === 'string').join('\n') : '',
  };
};

/** What the server stores: empty sections are dropped, tips are one per line. */
const toPayloadSections = (sections) =>
  sections
    .map((s) => {
      const item = { heading: s.heading.trim(), body: s.body.trim(), image: s.image || null };
      const tips = s.tips
        .split('\n')
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, MAX_TIPS);
      if (tips.length) item.tips = tips;
      return item;
    })
    .filter((s) => s.heading || s.body || s.image);

const snapshotOf = (title, description, content, category, sections) =>
  JSON.stringify([title.trim(), description.trim(), content.trim(), category, toPayloadSections(sections)]);

const AdminBlogForm = ({ blog, onClose, onSuccess }) => {
  const isEditing = !!blog;
  const [title, setTitle] = useState(blog?.title || '');
  const [description, setDescription] = useState(blog?.description || '');
  const [content, setContent] = useState(blog?.content || '');
  const [category, setCategory] = useState(blog?.category || 'Mental Health');
  const [sections, setSections] = useState(() =>
    (Array.isArray(blog?.sections) ? blog.sections : [])
      .filter((s) => s && typeof s === 'object')
      .map(toEditorSection)
  );
  // file: new upload (File/Blob) · preview: what is shown · removed: drop the saved cover on update
  const [cover, setCover] = useState({ file: null, name: '', preview: blog?.cover_image || null, removed: false });
  const [processing, setProcessing] = useState(null); // 'cover' | section key while an image is prepared
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [initialSnapshot] = useState(() => snapshotOf(title, description, content, category, sections));

  const coverInputRef = useRef(null);
  const sectionInputRefs = useRef({});
  const errorRef = useRef(null);

  useEffect(() => {
    if (error && errorRef.current && typeof errorRef.current.scrollIntoView === 'function') {
      errorRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [error]);

  const categories = CATEGORIES.includes(category) ? CATEGORIES : [category, ...CATEGORIES];
  const busy = submitting || processing !== null;

  const isDirty = () =>
    !!cover.file ||
    cover.removed ||
    snapshotOf(title, description, content, category, sections) !== initialSnapshot;

  const requestClose = () => {
    if (submitting) return;
    if (isDirty()) setConfirmDiscard(true);
    else onClose();
  };

  const checkImageFile = (file) => {
    if (!file.type || !file.type.startsWith('image/')) return 'Please choose an image file (JPG, PNG, WebP or GIF).';
    if (file.size > MAX_SOURCE_IMAGE_BYTES) return 'That image is too large. Please choose one under 25 MB.';
    return null;
  };

  // ─── Cover image ──────────────────────────────────────────────
  const handleCoverChange = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setProcessing('cover');
    try {
      if (file.size <= MAX_COVER_BYTES) {
        const preview = await readFileAsDataUrl(file);
        setCover({ file, name: file.name, preview, removed: false });
      } else {
        // Large phone photos are shrunk here instead of being rejected by the server
        const dataUrl = await resizeImageToDataUrl(file, { maxPx: 1600, quality: 0.85 });
        const resized = dataUrlToBlob(dataUrl);
        if (resized.size > MAX_COVER_BYTES) throw new Error('too large');
        setCover({ file: resized, name: 'cover.jpg', preview: dataUrl, removed: false });
      }
    } catch {
      setError("We couldn't use that image. Please try a JPG or PNG under 2 MB.");
    } finally {
      setProcessing(null);
    }
  };

  const removeCover = () => {
    setCover({ file: null, name: '', preview: null, removed: isEditing && !!blog?.cover_image });
  };

  // ─── Sections ─────────────────────────────────────────────────
  const updateSection = (key, field, value) => {
    setSections((prev) => prev.map((s) => (s.key === key ? { ...s, [field]: value } : s)));
  };

  const addSection = () => {
    setSections((prev) => (prev.length >= MAX_SECTIONS ? prev : [...prev, toEditorSection()]));
  };

  const removeSection = (key) => {
    setSections((prev) => prev.filter((s) => s.key !== key));
    delete sectionInputRefs.current[key];
  };

  const moveSection = (key, delta) => {
    setSections((prev) => {
      const from = prev.findIndex((s) => s.key === key);
      const to = from + delta;
      if (from < 0 || to < 0 || to >= prev.length) return prev;
      const next = [...prev];
      [next[from], next[to]] = [next[to], next[from]];
      return next;
    });
  };

  const handleSectionImage = async (key, e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const problem = checkImageFile(file);
    if (problem) {
      setError(problem);
      return;
    }
    setError(null);
    setProcessing(key);
    try {
      // Section images are stored inside the article, so anything but small files is shrunk first
      const dataUrl =
        file.size <= KEEP_ORIGINAL_SECTION_IMAGE_BYTES
          ? await readFileAsDataUrl(file)
          : await resizeImageToDataUrl(file, { maxPx: 1280, quality: 0.82 });
      if (!isRenderableImage(dataUrl) || dataUrl.length > MAX_SECTION_IMAGE_CHARS) throw new Error('too large');
      updateSection(key, 'image', dataUrl);
    } catch {
      setError("We couldn't use that image. Please try a smaller JPG or PNG.");
    } finally {
      setProcessing(null);
    }
  };

  // ─── Save ─────────────────────────────────────────────────────
  const handleSubmit = async (e) => {
    e.preventDefault();
    if (busy) return;

    const cleanTitle = title.trim();
    const cleanDescription = description.trim();
    if (!cleanTitle || !cleanDescription) {
      setError('Please add a title and a short description.');
      return;
    }
    const sectionsJson = JSON.stringify(toPayloadSections(sections));
    if (sectionsJson.length > MAX_SECTIONS_JSON_CHARS) {
      setError('This article is too large to save. Please use fewer or smaller section images.');
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append('title', cleanTitle);
      formData.append('description', cleanDescription);
      formData.append('content', content.trim());
      formData.append('category', category);
      formData.append('sections_json', sectionsJson);
      if (cover.file) {
        formData.append('cover_image', cover.file, cover.name || 'cover.jpg');
      } else if (isEditing && cover.removed) {
        formData.append('remove_cover', 'true');
      }

      if (isEditing) {
        await blogService.updateAdminBlog(blog.id, formData);
      } else {
        await blogService.createAdminBlog(formData);
      }
      onSuccess(); // the parent closes this form
    } catch (err) {
      setError(err?.message || 'Could not save the article. Please try again.');
      setSubmitting(false);
    }
  };

  return (
    <div className="admin-blog-form">
      <div className="admin-form-header">
        <button type="button" className="article-back-btn" onClick={requestClose} disabled={submitting}>
          ← Back
        </button>
        <h2>{isEditing ? 'Edit Article' : 'Publish New Article'}</h2>
      </div>

      <form onSubmit={handleSubmit} className="admin-form-body" noValidate>
        {error && (
          <div className="admin-form-error" role="alert" ref={errorRef}>
            {error}
          </div>
        )}

        <div className="form-group">
          <span className="form-group-label" id="cover-image-label">
            Cover Image <span className="label-hint">(optional · large photos are resized automatically)</span>
          </span>
          <button
            type="button"
            className="image-upload-area"
            onClick={() => coverInputRef.current && coverInputRef.current.click()}
            disabled={busy}
            aria-describedby="cover-image-label"
          >
            {cover.preview ? (
              <img src={cover.preview} alt="Cover preview" className="cover-preview" />
            ) : (
              <span className="upload-placeholder">
                <span className="upload-icon" aria-hidden="true">📷</span>
                <span>{processing === 'cover' ? 'Preparing image…' : 'Click to upload a cover image'}</span>
              </span>
            )}
          </button>
          <input ref={coverInputRef} type="file" accept="image/*" onChange={handleCoverChange} hidden />
          {cover.preview && (
            <div className="cover-actions">
              <button
                type="button"
                className="admin-secondary-btn"
                onClick={() => coverInputRef.current && coverInputRef.current.click()}
                disabled={busy}
              >
                {processing === 'cover' ? 'Preparing…' : 'Change cover'}
              </button>
              <button type="button" className="admin-secondary-btn danger" onClick={removeCover} disabled={busy}>
                Remove cover
              </button>
            </div>
          )}
          {cover.removed && !cover.preview && <small className="form-hint">The cover will be removed when you save.</small>}
        </div>

        <div className="form-group">
          <label htmlFor="blog-title">Title *</label>
          <input
            id="blog-title"
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Enter article title..."
            maxLength={MAX_TITLE}
            disabled={submitting}
            required
          />
        </div>

        <div className="form-group">
          <label htmlFor="blog-desc">Short Description *</label>
          <textarea
            id="blog-desc"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Brief summary shown on the article card..."
            rows={3}
            maxLength={MAX_DESCRIPTION}
            disabled={submitting}
            required
          />
          <small className="admin-char-count">
            {description.length}/{MAX_DESCRIPTION}
          </small>
        </div>

        <div className="form-group">
          <label htmlFor="blog-category">Category</label>
          <select id="blog-category" value={category} onChange={(e) => setCategory(e.target.value)} disabled={submitting}>
            {categories.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="form-group">
          <label htmlFor="blog-content">
            Content <span className="label-hint">(Markdown supported: # heading, **bold**, - list)</span>
          </label>
          <textarea
            id="blog-content"
            value={content}
            onChange={(e) => setContent(e.target.value)}
            placeholder="Write your article here..."
            rows={12}
            maxLength={MAX_CONTENT}
            disabled={submitting}
          />
        </div>

        <div className="admin-parts">
          <div className="admin-parts-header">
            <h3>Sections</h3>
            <span className="label-hint">Optional parts with their own heading, image and tips (shown after the content)</span>
          </div>

          {sections.length === 0 && <p className="admin-parts-empty">No sections yet.</p>}

          {sections.map((section, index) => {
            const n = index + 1;
            return (
              <fieldset key={section.key} className="admin-part" disabled={submitting}>
                <legend className="admin-part-legend">Section {n}</legend>
                <div className="admin-part-top">
                  <span className="admin-part-title" aria-hidden="true">
                    Section {n}
                  </span>
                  <div className="admin-part-tools">
                    <button
                      type="button"
                      className="admin-icon-btn"
                      onClick={() => moveSection(section.key, -1)}
                      disabled={index === 0}
                      aria-label={`Move section ${n} up`}
                      title="Move up"
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="admin-icon-btn"
                      onClick={() => moveSection(section.key, 1)}
                      disabled={index === sections.length - 1}
                      aria-label={`Move section ${n} down`}
                      title="Move down"
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="admin-icon-btn danger"
                      onClick={() => removeSection(section.key)}
                      aria-label={`Remove section ${n}`}
                      title="Remove section"
                    >
                      ✕
                    </button>
                  </div>
                </div>

                <div className="form-group">
                  <label htmlFor={`${section.key}-heading`}>Heading</label>
                  <input
                    id={`${section.key}-heading`}
                    type="text"
                    value={section.heading}
                    onChange={(e) => updateSection(section.key, 'heading', e.target.value)}
                    placeholder="Section heading"
                    maxLength={MAX_TITLE}
                  />
                </div>

                <div className="form-group">
                  <label htmlFor={`${section.key}-body`}>Text</label>
                  <textarea
                    id={`${section.key}-body`}
                    value={section.body}
                    onChange={(e) => updateSection(section.key, 'body', e.target.value)}
                    placeholder="What this section is about..."
                    rows={5}
                    maxLength={MAX_CONTENT}
                  />
                </div>

                <div className="form-group">
                  <span className="form-group-label">Image</span>
                  {section.image && <img src={section.image} alt="" className="admin-part-image" />}
                  <div className="cover-actions">
                    <button
                      type="button"
                      className="admin-secondary-btn"
                      onClick={() => sectionInputRefs.current[section.key] && sectionInputRefs.current[section.key].click()}
                      disabled={busy}
                    >
                      {processing === section.key ? 'Preparing…' : section.image ? 'Change image' : 'Add image'}
                    </button>
                    {section.image && (
                      <button
                        type="button"
                        className="admin-secondary-btn danger"
                        onClick={() => updateSection(section.key, 'image', null)}
                        disabled={busy}
                      >
                        Remove image
                      </button>
                    )}
                  </div>
                  <input
                    ref={(el) => {
                      if (el) sectionInputRefs.current[section.key] = el;
                    }}
                    type="file"
                    accept="image/*"
                    onChange={(e) => handleSectionImage(section.key, e)}
                    hidden
                  />
                </div>

                <div className="form-group">
                  <label htmlFor={`${section.key}-tips`}>
                    Tips <span className="label-hint">(optional, one per line)</span>
                  </label>
                  <textarea
                    id={`${section.key}-tips`}
                    value={section.tips}
                    onChange={(e) => updateSection(section.key, 'tips', e.target.value)}
                    placeholder={'Take three slow breaths\nWrite down one thing you are grateful for'}
                    rows={3}
                  />
                </div>
              </fieldset>
            );
          })}

          <button
            type="button"
            className="add-part-btn"
            onClick={addSection}
            disabled={submitting || sections.length >= MAX_SECTIONS}
          >
            + Add section
          </button>
        </div>

        <div className="admin-form-actions">
          <button type="button" className="admin-cancel-btn" onClick={requestClose} disabled={submitting}>
            Cancel
          </button>
          <button type="submit" className="admin-submit-btn" disabled={busy}>
            {submitting ? (
              <>
                <span className="submit-spinner"></span>
                {isEditing ? 'Updating...' : 'Publishing...'}
              </>
            ) : isEditing ? (
              'Update Article'
            ) : (
              'Publish Article'
            )}
          </button>
        </div>
      </form>

      <ConfirmDialog
        isOpen={confirmDiscard}
        title="Discard changes?"
        message="Your changes to this article haven't been saved."
        confirmText="Discard"
        cancelText="Keep editing"
        type="danger"
        onConfirm={() => {
          setConfirmDiscard(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscard(false)}
      />
    </div>
  );
};

export default AdminBlogForm;
