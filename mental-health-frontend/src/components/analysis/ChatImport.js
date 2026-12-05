import React, { useState, useEffect, useRef } from 'react';
import { analysisService } from '../../services';
import {
  isJsonChat,
  previewTelegramJson,
  guessParticipant,
  CHAT_PART_CHARS,
} from '../../services/analysisService';
import { useAuth } from '../../context/AuthContext';
import { LoadingSpinner, ErrorAlert } from '../common';
import ChatAnalysisResults from './ChatAnalysisResults';
import { LANGUAGE_OPTIONS } from '../../constants/languages';
import './ChatImport.css';

// Larger uploaded files aren't shown in the textarea (rendering megabytes of text freezes the page)
const PREVIEW_MAX_CHARS = 100000;
const MAX_FILE_BYTES = 60 * 1024 * 1024;
const ACCEPTED_EXTENSIONS = /\.(txt|json|csv)$/i;
const PASTE_PREVIEW_DELAY_MS = 800;
const PICKER_VISIBLE = 12;
const SKIP = '__skip__';

const TOO_LARGE_JSON =
  'This Telegram export is too large to import in one go. Please export a shorter date range and try again.';
const NOT_TELEGRAM_JSON =
  "This .json file doesn't look like a Telegram chat export. In Telegram Desktop use Export chat history → JSON, or upload a .txt export instead.";

const formatFileSize = (bytes) =>
  bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

const formatShortDate = (value) => {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
};

const titleCase = (s) => String(s || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const progressMessage = (progress) => {
  if (!progress) return 'Starting the analysis… (the free server can take a few seconds to wake up)';
  if (progress.stage === 'upload') {
    return progress.total > 1 ? `Uploading part ${progress.done + 1} of ${progress.total}…` : 'Uploading your chat…';
  }
  return progress.total > 0
    ? `Analyzing ${progress.done.toLocaleString()} of ${progress.total.toLocaleString()} messages…`
    : 'Analyzing your conversation…';
};

const readFileAsText = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('read failed'));
    reader.readAsText(file);
  });

const ChatImport = ({ onImportSuccess }) => {
  const { user } = useAuth();
  const fullName = user?.full_name || user?.name || '';

  const [chatContent, setChatContent] = useState('');
  const [fileInfo, setFileInfo] = useState(null);
  const [formatType, setFormatType] = useState('');
  const [language, setLanguage] = useState(''); // '' = auto-detect
  const [preview, setPreview] = useState(null);
  const [previewState, setPreviewState] = useState('idle'); // idle | loading | ready | invalid | unavailable
  const [previewMessage, setPreviewMessage] = useState('');
  const [selectedName, setSelectedName] = useState(''); // participant name, SKIP or ''
  const [manualName, setManualName] = useState('');
  const [showAllParticipants, setShowAllParticipants] = useState(false);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isReadingFile, setIsReadingFile] = useState(false);
  const [analysis, setAnalysis] = useState(null);
  const [error, setError] = useState(null);
  const [progress, setProgress] = useState(null);

  const previewSeq = useRef(0);
  const mountedRef = useRef(true);
  const fileInputRef = useRef(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Find the participants ("Which one is you?") whenever the chat or format changes
  useEffect(() => {
    const seq = ++previewSeq.current;
    const text = chatContent;

    if (!text.trim()) {
      setPreview(null);
      setPreviewState('idle');
      setPreviewMessage('');
      return undefined;
    }

    const apply = (result) => {
      const participants = (Array.isArray(result?.participants) ? result.participants : [])
        .filter((p) => p && typeof p.name === 'string' && p.name.trim());
      setPreview({ ...result, participants });
      setPreviewState('ready');
      setPreviewMessage('');
      setSelectedName((current) => {
        if (current === SKIP) return current;
        if (current && participants.some((p) => p.name === current)) return current;
        const suggested = participants.some((p) => p.name === result?.suggested_user) ? result.suggested_user : null;
        return suggested || guessParticipant(participants, fullName) || '';
      });
    };

    const fileName = fileInfo?.name || '';
    if (isJsonChat(text, fileName)) {
      if (text.length > CHAT_PART_CHARS) {
        setPreview(null);
        setPreviewState('invalid');
        setPreviewMessage(TOO_LARGE_JSON);
        return undefined;
      }
      const result = previewTelegramJson(text);
      if (result) {
        apply(result);
      } else {
        setPreview(null);
        setPreviewState('invalid');
        setPreviewMessage(NOT_TELEGRAM_JSON);
      }
      return undefined;
    }

    setPreviewState('loading');
    const timer = setTimeout(async () => {
      try {
        const result = await analysisService.previewChat(text, formatType || null);
        if (seq === previewSeq.current && mountedRef.current) apply(result);
      } catch (err) {
        if (seq !== previewSeq.current || !mountedRef.current) return;
        setPreview(null);
        if (err?.status === 400 || err?.status === 422) {
          setPreviewState('invalid');
          setPreviewMessage(
            err.message ||
              "We couldn't find any chat messages here. Upload a WhatsApp, Telegram or Discord export, or paste lines like “Name: message”."
          );
        } else {
          // Preview not available (older server, network hiccup): the import still works with a typed name
          setPreviewState('unavailable');
          setPreviewMessage('');
        }
      }
    }, fileInfo ? 0 : PASTE_PREVIEW_DELAY_MS);

    return () => clearTimeout(timer);
  }, [chatContent, formatType, fileInfo, fullName]);

  const isLargeFile = !!fileInfo && chatContent.length > PREVIEW_MAX_CHARS;
  const participants = preview?.participants || [];
  const visibleParticipants = showAllParticipants ? participants : participants.slice(0, PICKER_VISIBLE);
  const busy = isAnalyzing || isReadingFile;

  const resetPreviewChoice = () => {
    setSelectedName('');
    setShowAllParticipants(false);
  };

  const handleFileUpload = async (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = ''; // let the same file be chosen again later
    if (!file) return;

    setError(null);
    if (/\.zip$/i.test(file.name)) {
      setError('This is a .zip file. Please unzip it first and upload the .txt chat file inside it.');
      return;
    }
    if (!ACCEPTED_EXTENSIONS.test(file.name)) {
      setError('Please choose a .txt, .json or .csv chat export.');
      return;
    }
    if (file.size === 0) {
      setError('That file is empty.');
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      setError(`That file is ${formatFileSize(file.size)}. Please export a shorter date range (max ${formatFileSize(MAX_FILE_BYTES)}).`);
      return;
    }

    setIsReadingFile(true);
    try {
      const text = await readFileAsText(file);
      if (!mountedRef.current) return;
      if (!text.trim()) {
        setError('That file has no readable text.');
        return;
      }
      resetPreviewChoice();
      setFileInfo({ name: file.name, size: formatFileSize(file.size) });
      setChatContent(text);
    } catch {
      if (mountedRef.current) setError("Couldn't read that file. Please try again or paste the chat instead.");
    } finally {
      if (mountedRef.current) setIsReadingFile(false);
    }
  };

  const handleTextInput = (e) => {
    setChatContent(e.target.value);
    if (fileInfo) {
      setFileInfo(null);
      resetPreviewChoice();
    }
  };

  const handleAnalyze = async (e) => {
    e.preventDefault();
    if (busy) return;

    if (!chatContent.trim()) {
      setError('Please choose a chat export file or paste a conversation first.');
      return;
    }
    if (previewState === 'invalid') {
      setError(previewMessage || "We couldn't read any messages from this chat.");
      return;
    }

    const usePicker = previewState === 'ready' && participants.length > 0;
    const currentUserName = usePicker
      ? (selectedName && selectedName !== SKIP ? selectedName : null)
      : (manualName.trim() || null);

    setIsAnalyzing(true);
    setError(null);
    setAnalysis(null);
    setProgress(null);

    try {
      // Uploaded in parts and analyzed in the background, so chats of any size work
      const result = await analysisService.importChatInParts(
        chatContent,
        {
          format_type: formatType || null,
          current_user_name: currentUserName,
          language: language || null, // null = auto-detect
        },
        (p) => {
          if (mountedRef.current) setProgress(p);
        },
        { fileName: fileInfo?.name || '' }
      );
      if (!mountedRef.current) return;
      setAnalysis(result);
      if (onImportSuccess) onImportSuccess(result);
    } catch (err) {
      if (mountedRef.current) setError(err?.message || 'Chat analysis failed. Please try again.');
    } finally {
      if (mountedRef.current) setIsAnalyzing(false);
    }
  };

  const handleClear = () => {
    previewSeq.current += 1;
    setChatContent('');
    setFormatType('');
    setLanguage('');
    setManualName('');
    setFileInfo(null);
    setAnalysis(null);
    setError(null);
    setProgress(null);
    resetPreviewChoice();
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const analyzeDisabled = !chatContent.trim() || busy || previewState === 'invalid' || previewState === 'loading';
  const dateStart = formatShortDate(preview?.date_range?.start);
  const dateEnd = formatShortDate(preview?.date_range?.end);

  return (
    <div className="chat-import">
      <div className="import-header">
        <h2>Import Chat History</h2>
        <p>Analyze conversations exported from WhatsApp, Telegram or Discord — or paste them below.</p>
      </div>

      {!analysis && (
        <div className="import-form">
          <form onSubmit={handleAnalyze}>
            <div className="upload-section">
              <label className="file-upload-label">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".txt,.json,.csv,text/plain,application/json,text/csv"
                  onChange={handleFileUpload}
                  disabled={busy}
                />
                <span className="upload-button">
                  {isReadingFile ? '⏳ Reading file…' : '📁 Choose Chat Export File'}
                </span>
              </label>

              {fileInfo && (
                <div className="file-info">
                  <span>✓ {fileInfo.name}</span>
                  <span className="file-size">{fileInfo.size}</span>
                </div>
              )}
              <p className="preview-meta">
                WhatsApp: Chat → More → Export chat → Without media (.txt). Telegram Desktop: Export chat history → JSON.
              </p>
            </div>

            <div className="divider">
              <span>OR</span>
            </div>

            <div className="input-group">
              <label htmlFor="chat-paste">Paste chat content:</label>
              <textarea
                id="chat-paste"
                value={isLargeFile ? '' : chatContent}
                onChange={handleTextInput}
                placeholder={isLargeFile
                  ? `${fileInfo.name} is loaded (too large to preview). Type or paste here to use text instead.`
                  : `Paste your chat history here...

Examples:
• WhatsApp: 12/31/23, 10:30 PM - John: Hello!
• Telegram: [31.12.2023 22:30] Jane: Hi there!
• Generic: John: Hello!`}
                rows={10}
                disabled={busy}
              />
              <div className="char-count">{chatContent.length.toLocaleString()} characters</div>
            </div>

            {previewState === 'loading' && <p className="preview-status">🔎 Reading the participants…</p>}
            {previewState === 'invalid' && <p className="preview-status error" role="alert">⚠️ {previewMessage}</p>}

            {previewState === 'ready' && participants.length > 0 && (
              <div className="participant-picker" role="radiogroup" aria-labelledby="picker-title">
                <h4 id="picker-title">Which one is you?</h4>
                <p className="picker-hint">
                  Your messages are added to your mood dashboard. Choose “skip” to analyze the chat without tracking anyone.
                </p>
                <div className="picker-options">
                  {visibleParticipants.map((p) => (
                    <label key={p.name} className={`picker-option ${selectedName === p.name ? 'selected' : ''}`}>
                      <input
                        type="radio"
                        name="chat-you"
                        value={p.name}
                        checked={selectedName === p.name}
                        onChange={() => setSelectedName(p.name)}
                        disabled={busy}
                      />
                      <span className="picker-name">{p.name}</span>
                      {typeof p.message_count === 'number' && <small>{p.message_count.toLocaleString()} msgs</small>}
                    </label>
                  ))}
                  <label className={`picker-option skip ${selectedName === SKIP ? 'selected' : ''}`}>
                    <input
                      type="radio"
                      name="chat-you"
                      value={SKIP}
                      checked={selectedName === SKIP}
                      onChange={() => setSelectedName(SKIP)}
                      disabled={busy}
                    />
                    <span className="picker-name">I&apos;m not in this chat / skip</span>
                  </label>
                </div>
                {participants.length > PICKER_VISIBLE && (
                  <button
                    type="button"
                    className="clear-button"
                    style={{ marginTop: 10 }}
                    onClick={() => setShowAllParticipants((v) => !v)}
                  >
                    {showAllParticipants ? 'Show fewer' : `Show all ${participants.length} participants`}
                  </button>
                )}
                <p className="preview-meta">
                  {preview.format_detected && <>Detected: {titleCase(preview.format_detected)} · </>}
                  {typeof preview.total_messages === 'number' && <>{preview.total_messages.toLocaleString()} messages found{fileInfo && chatContent.length > 300000 ? ' in the first part' : ''}</>}
                  {dateStart && <> · {dateStart} → {dateEnd || dateStart}</>}
                </p>
              </div>
            )}

            <div className="options-row">
              <div className="input-group small">
                <label htmlFor="chat-format">Chat format</label>
                <select
                  id="chat-format"
                  value={formatType}
                  onChange={(e) => setFormatType(e.target.value)}
                  disabled={busy}
                >
                  <option value="">Auto-detect</option>
                  <option value="whatsapp">WhatsApp</option>
                  <option value="telegram">Telegram</option>
                  <option value="discord">Discord</option>
                  <option value="generic">Generic (Name: message)</option>
                </select>
              </div>

              <div className="input-group small">
                <label htmlFor="chat-language">Language</label>
                <select
                  id="chat-language"
                  value={language}
                  onChange={(e) => setLanguage(e.target.value)}
                  disabled={busy}
                >
                  {LANGUAGE_OPTIONS.map((opt) => (
                    <option key={opt.code} value={opt.code}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </div>

              {previewState === 'unavailable' && (
                <div className="input-group small">
                  <label htmlFor="chat-your-name">Your name in the chat (optional)</label>
                  <input
                    id="chat-your-name"
                    type="text"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                    placeholder="Exactly as it appears in the chat"
                    maxLength={100}
                    disabled={busy}
                  />
                </div>
              )}
            </div>

            <div className="form-actions">
              <button type="button" onClick={handleClear} className="clear-button" disabled={busy}>
                Clear
              </button>
              <button type="submit" disabled={analyzeDisabled} className="analyze-button">
                {isAnalyzing ? (
                  <>
                    <div className="button-spinner"></div>
                    Analyzing…
                  </>
                ) : previewState === 'loading' ? (
                  'Reading chat…'
                ) : (
                  '🔍 Analyze Chat'
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {isAnalyzing && (
        <div className="analysis-loading">
          <LoadingSpinner message={progressMessage(progress)} />
        </div>
      )}

      {error && <ErrorAlert error={error} onClose={() => setError(null)} />}

      {analysis && (
        <div className="chat-analysis-results">
          <div className="results-header">
            <h3>📊 Chat Analysis Results</h3>
            <button type="button" onClick={handleClear} className="new-analysis-btn">
              ➕ New Analysis
            </button>
          </div>
          <ChatAnalysisResults analysis={analysis} />
        </div>
      )}
    </div>
  );
};

export default ChatImport;
