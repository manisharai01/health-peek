import React, { useState, useEffect, useRef } from 'react';
import { useAnalysis } from './context/AnalysisContext';
import { analysisService } from './services';
import {
  AnalysisHistory,
  ChatImport,
  ChatHistory,
  VoiceAnalyzer,
  AnalysisResultCard,
} from './components/analysis';
import { ErrorAlert } from './components/common';
import { LANGUAGE_OPTIONS } from './constants/languages';
import './ChatForm.css';

const MAX_CHARS = 5000;

const MODES = [
  { id: 'single', label: '✍️ Single Message' },
  { id: 'voice', label: '🎤 Voice' },
  { id: 'bulk', label: '📥 Import Chat' },
];

// Browser dictation (free, built into Chrome / Edge / Safari); the button is hidden elsewhere
const SpeechRecognitionImpl =
  typeof window !== 'undefined' ? window.SpeechRecognition || window.webkitSpeechRecognition || null : null;

const DICTATION_ERRORS = {
  'not-allowed': "Microphone access is blocked. Allow it in your browser's site settings, or type your message instead.",
  'service-not-allowed': "Dictation isn't allowed in this browser. Please type your message instead.",
  'no-speech': "We didn't hear anything. Tap the microphone and try again.",
  'audio-capture': 'No microphone was found. Please type your message instead.',
  network: "Dictation needs your browser's online speech service, which isn't reachable. Please type instead.",
  'language-not-supported': "Dictation doesn't support your browser's language. Please type instead.",
};

function ChatForm() {
  const { addAnalysis } = useAnalysis();
  const [mode, setMode] = useState('single');
  const [message, setMessage] = useState('');
  const [language, setLanguage] = useState('');
  const [result, setResult] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [isDictating, setIsDictating] = useState(false);
  const [chatHistoryRefresh, setChatHistoryRefresh] = useState(0);

  const recognitionRef = useRef(null);
  const dictationBaseRef = useRef('');

  // Stop dictation when leaving the page
  useEffect(() => () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.abort();
      } catch {
        /* already stopped */
      }
      recognitionRef.current = null;
    }
  }, []);

  const stopDictation = () => {
    if (recognitionRef.current) {
      try {
        recognitionRef.current.stop();
      } catch {
        /* already stopped */
      }
    }
  };

  const startDictation = () => {
    if (!SpeechRecognitionImpl || recognitionRef.current) return;
    setError(null);
    let recognition;
    try {
      recognition = new SpeechRecognitionImpl();
    } catch {
      setError("Couldn't start dictation in this browser. Please type your message instead.");
      return;
    }
    recognition.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-US';
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    dictationBaseRef.current = message;

    recognition.onresult = (event) => {
      let spoken = '';
      for (let i = 0; i < event.results.length; i++) {
        spoken += event.results[i][0].transcript;
      }
      const base = dictationBaseRef.current.trimEnd();
      const next = `${base}${base && spoken.trim() ? ' ' : ''}${spoken.trim()}`;
      setMessage(next.slice(0, MAX_CHARS));
    };
    recognition.onerror = (event) => {
      if (event.error !== 'aborted') {
        setError(DICTATION_ERRORS[event.error] || "Dictation stopped unexpectedly. You can type your message instead.");
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setIsDictating(false);
    };

    try {
      recognition.start();
      recognitionRef.current = recognition;
      setIsDictating(true);
    } catch {
      setError("Couldn't start dictation. Please try again or type your message.");
    }
  };

  const switchMode = (nextMode) => {
    if (nextMode === mode) return;
    stopDictation();
    setMode(nextMode);
    setError(null);
    setResult(null);
  };

  const handleAnalyze = async () => {
    const text = message.trim();
    if (!text) {
      setError('Please write a few words about how you feel first.');
      return;
    }
    if (text.length > MAX_CHARS) {
      setError(`Please keep your message under ${MAX_CHARS.toLocaleString()} characters.`);
      return;
    }
    stopDictation();
    setLoading(true);
    setError(null);
    setResult(null);
    try {
      const analysisResult = await analysisService.analyzeMessage(text, language || null);
      setResult(analysisResult);
      addAnalysis(text, analysisResult);
    } catch (err) {
      setError(err?.message || 'Analysis failed. Please try again.');
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !loading) {
      e.preventDefault();
      handleAnalyze();
    }
  };

  const clearAnalysis = () => {
    stopDictation();
    setMessage('');
    setResult(null);
    setError(null);
  };

  const nearLimit = message.length > MAX_CHARS * 0.9;

  return (
    <div className="chat-form">
      <div className="analysis-content">
        <div className="analysis-header">
          <h2>Message Analysis</h2>
          <div className="mode-toggle" role="tablist" aria-label="Analysis mode">
            {MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                role="tab"
                aria-selected={mode === m.id}
                className={mode === m.id ? 'mode-btn active' : 'mode-btn'}
                onClick={() => switchMode(m.id)}
                disabled={loading}
              >
                {m.label}
              </button>
            ))}
          </div>
        </div>

        {mode === 'single' && (
          <div className="single-analysis">
            <div className="input-section">
              <div className="input-header">
                <label htmlFor="message-input" className="input-label">
                  Share your thoughts
                </label>
                <span className="input-hint">Saved to your private history so you can track your mood.</span>
              </div>

              <div className="textarea-container">
                <textarea
                  id="message-input"
                  rows="6"
                  placeholder={isDictating ? 'Listening… speak now' : "How are you feeling today? Share what's on your mind…"}
                  value={message}
                  onChange={(e) => setMessage(e.target.value.slice(0, MAX_CHARS))}
                  onKeyDown={handleKeyDown}
                  className={`message-input ${isDictating ? 'recording' : ''}`}
                  disabled={loading}
                  readOnly={isDictating}
                  maxLength={MAX_CHARS}
                />
                {SpeechRecognitionImpl && (
                  <button
                    type="button"
                    className={`dictation-btn ${isDictating ? 'active' : ''}`}
                    onClick={isDictating ? stopDictation : startDictation}
                    disabled={loading}
                    aria-label={isDictating ? 'Stop dictation' : 'Dictate your message'}
                    title={isDictating ? 'Stop dictation' : 'Dictate with your microphone'}
                  >
                    {isDictating ? '⏹️' : '🎙️'}
                  </button>
                )}
              </div>

              <div className="input-footer">
                <div className="input-footer-left">
                  <span className={`char-count ${nearLimit ? 'warning' : ''}`}>
                    {message.length.toLocaleString()}/{MAX_CHARS.toLocaleString()} characters
                  </span>
                  {isDictating && (
                    <span className="recording-indicator">
                      <span className="recording-dot" aria-hidden="true"></span>
                      Listening…
                    </span>
                  )}
                </div>
                <div className="single-controls">
                  <label className="visually-hidden" htmlFor="message-language">Language</label>
                  <select
                    id="message-language"
                    className="language-select"
                    value={language}
                    onChange={(e) => setLanguage(e.target.value)}
                    disabled={loading}
                  >
                    {LANGUAGE_OPTIONS.map((opt) => (
                      <option key={opt.code} value={opt.code}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                  <div className="action-buttons">
                    <button
                      type="button"
                      onClick={handleAnalyze}
                      className="analyze-button"
                      disabled={loading || !message.trim()}
                    >
                      {loading ? (
                        <span className="button-content">
                          <span className="loading-dot-spinner"></span>
                          Analyzing…
                        </span>
                      ) : (
                        'Analyze Message'
                      )}
                    </button>
                    <button type="button" onClick={clearAnalysis} className="clear-button" disabled={loading}>
                      Clear
                    </button>
                  </div>
                </div>
              </div>
            </div>

            {error && <ErrorAlert error={error} onClose={() => setError(null)} />}
            {result && <AnalysisResultCard result={result} />}
          </div>
        )}

        {mode === 'voice' && <VoiceAnalyzer />}

        {mode === 'bulk' && (
          <>
            <ChatImport onImportSuccess={() => setChatHistoryRefresh((n) => n + 1)} />
            <ChatHistory maxItems={3} refreshTrigger={chatHistoryRefresh} />
          </>
        )}

        {mode !== 'bulk' && <AnalysisHistory maxItems={5} />}
      </div>
    </div>
  );
}

export default ChatForm;
