import React, { useState, useRef, useEffect, useCallback } from 'react';
import { voiceService } from '../../services';
import { MAX_AUDIO_BYTES } from '../../services/voiceService';
import { useAnalysis } from '../../context/AnalysisContext';
import { LoadingSpinner, ErrorAlert } from '../common';
import AnalysisResultCard from './AnalysisResultCard';
import './MessageAnalyzer.css';

const MAX_RECORDING_SECONDS = 120;
const AUDIO_EXTENSIONS = /\.(webm|ogg|oga|opus|mp4|m4a|mp3|mpeg|mpga|wav|aac|flac)$/i;

// Formats in order of preference; Safari only records audio/mp4
const RECORDER_FORMATS = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
  'audio/mpeg',
];

const recordingSupported = () =>
  typeof window !== 'undefined' &&
  typeof window.MediaRecorder !== 'undefined' &&
  !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);

const pickRecorderMime = () => {
  if (!recordingSupported() || typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  return RECORDER_FORMATS.find((mime) => window.MediaRecorder.isTypeSupported(mime)) || '';
};

// File type + extension matching what the recorder actually produced
const fileFormatFor = (mime) => {
  const m = (mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('aac')) return { type: 'audio/mp4', ext: 'm4a' };
  if (m.includes('ogg')) return { type: 'audio/ogg', ext: 'ogg' };
  if (m.includes('mpeg') || m.includes('mp3')) return { type: 'audio/mpeg', ext: 'mp3' };
  if (m.includes('wav')) return { type: 'audio/wav', ext: 'wav' };
  return { type: 'audio/webm', ext: 'webm' };
};

const micErrorMessage = (err) => {
  switch (err && err.name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return "Microphone access is blocked. Allow the microphone in your browser's site settings, then try again.";
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No microphone was found. Connect one, or upload an audio file instead.';
    case 'NotReadableError':
      return 'Your microphone is being used by another app. Close it and try again.';
    default:
      return "Couldn't start recording. You can upload an audio file instead.";
  }
};

const formatClock = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
const formatMb = (bytes) => `${Math.round(bytes / (1024 * 1024))} MB`;

const VoiceAnalyzer = () => {
  const { addAnalysis } = useAnalysis();
  const [engine, setEngine] = useState({ state: 'checking', name: null }); // checking | ready | unavailable | unknown
  const [isRecording, setIsRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [isProcessing, setIsProcessing] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState(null);
  const [info, setInfo] = useState(null);

  const mountedRef = useRef(true);
  const recorderRef = useRef(null);
  const streamRef = useRef(null);
  const chunksRef = useRef([]);
  const tickRef = useRef(null);
  const discardRef = useRef(false);
  const fileInputRef = useRef(null);
  const canRecord = recordingSupported();

  const stopTracks = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (tickRef.current) {
      clearInterval(tickRef.current);
      tickRef.current = null;
    }
  };

  const checkEngine = useCallback(() => {
    setEngine({ state: 'checking', name: null });
    voiceService
      .getStatus()
      .then((status) => {
        if (!mountedRef.current) return;
        if (status && status.initialized === false) setEngine({ state: 'unavailable', name: null });
        else setEngine({ state: 'ready', name: status?.engine || null });
      })
      .catch((err) => {
        if (!mountedRef.current) return;
        // 503 = no engine configured; anything else (asleep / offline) shouldn't block trying
        setEngine({ state: err?.status === 503 ? 'unavailable' : 'unknown', name: null });
      });
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    checkEngine();

    return () => {
      mountedRef.current = false;
      discardRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch {
          /* already stopped */
        }
      }
      if (streamRef.current) streamRef.current.getTracks().forEach((track) => track.stop());
      if (tickRef.current) clearInterval(tickRef.current);
    };
  }, [checkEngine]);

  const analyzeFile = async (file) => {
    if (file.size > MAX_AUDIO_BYTES) {
      setError(`That recording is too large (max ${formatMb(MAX_AUDIO_BYTES)}). Please use a shorter clip.`);
      return;
    }
    setIsProcessing(true);
    setError(null);
    setInfo(null);
    setResult(null);
    try {
      const response = await voiceService.analyzeAudio(file);
      if (!mountedRef.current) return;
      const text = (response?.text || '').trim();
      if (!text) {
        setInfo(response?.message || "We couldn't hear any speech in that recording. Try again a little closer to the microphone.");
        return;
      }
      setResult(response);
      addAnalysis(text, response, { source: 'voice' });
    } catch (err) {
      if (!mountedRef.current) return;
      if (err?.status === 503) setEngine({ state: 'unavailable', name: null });
      setError(err?.message || 'Voice analysis failed. Please try again.');
    } finally {
      if (mountedRef.current) setIsProcessing(false);
    }
  };

  const startRecording = async () => {
    setError(null);
    setInfo(null);
    setResult(null);
    if (!canRecord) {
      setError('Recording is not supported in this browser. Please upload an audio file instead.');
      return;
    }

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setError(micErrorMessage(err));
      return;
    }
    if (!mountedRef.current) {
      stream.getTracks().forEach((track) => track.stop());
      return;
    }

    let recorder;
    try {
      const mime = pickRecorderMime();
      recorder = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
    } catch {
      stream.getTracks().forEach((track) => track.stop());
      setError("Couldn't start recording in this browser. Please upload an audio file instead.");
      return;
    }

    streamRef.current = stream;
    recorderRef.current = recorder;
    chunksRef.current = [];
    discardRef.current = false;

    recorder.ondataavailable = (e) => {
      if (e.data && e.data.size > 0) chunksRef.current.push(e.data);
    };
    recorder.onstop = () => {
      const mime = recorder.mimeType || pickRecorderMime();
      stopTracks();
      recorderRef.current = null;
      if (!mountedRef.current || discardRef.current) return;
      setIsRecording(false);
      const { type, ext } = fileFormatFor(mime);
      const blob = new Blob(chunksRef.current, { type });
      chunksRef.current = [];
      if (blob.size === 0) {
        setError('No audio was recorded. Please try again.');
        return;
      }
      analyzeFile(new File([blob], `recording.${ext}`, { type }));
    };

    recorder.start(1000);
    setElapsed(0);
    setIsRecording(true);
    const startedAt = Date.now();
    tickRef.current = setInterval(() => {
      const seconds = Math.floor((Date.now() - startedAt) / 1000);
      setElapsed(seconds);
      const active = recorderRef.current;
      if (seconds >= MAX_RECORDING_SECONDS && active && active.state === 'recording') active.stop();
    }, 500);
  };

  const stopRecording = () => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      stopTracks();
      setIsRecording(false);
    }
  };

  const handleFileUpload = (e) => {
    const input = e.target;
    const file = input.files && input.files[0];
    input.value = '';
    if (!file) return;
    const looksLikeAudio = (file.type && (file.type.startsWith('audio/') || file.type === 'video/mp4' || file.type === 'video/webm'))
      || AUDIO_EXTENSIONS.test(file.name);
    if (!looksLikeAudio) {
      setError('Please choose an audio file (webm, ogg, mp3, m4a or wav).');
      return;
    }
    analyzeFile(file);
  };

  const handleClear = () => {
    setResult(null);
    setError(null);
    setInfo(null);
  };

  const unavailable = engine.state === 'unavailable';
  const busy = isProcessing || isRecording;

  return (
    <div className="message-analyzer voice-analyzer">
      <div className="analyzer-form">
        <h3 className="voice-title">🎤 Voice Emotion Analysis</h3>
        <p className="voice-subtitle">
          Record up to {MAX_RECORDING_SECONDS / 60} minutes or upload an audio file. We transcribe it and analyze how you&apos;re feeling.
        </p>

        {engine.state === 'checking' && <p className="voice-note">Checking voice analysis…</p>}
        {unavailable && (
          <div className="voice-unavailable">
            <ErrorAlert
              type="info"
              error="Voice analysis isn't available right now. You can still type how you feel in Single Message mode."
            />
            <button type="button" className="retry-btn" onClick={checkEngine}>
              Check again
            </button>
          </div>
        )}

        <div className="voice-actions">
          {canRecord ? (
            <button
              type="button"
              onClick={isRecording ? stopRecording : startRecording}
              disabled={isProcessing || unavailable}
              className={isRecording ? 'clear-button voice-btn' : 'analyze-button voice-btn'}
            >
              {isRecording ? '⏹️ Stop & analyze' : '🎙️ Record voice'}
            </button>
          ) : (
            <p className="voice-note">Recording isn&apos;t supported in this browser — upload an audio file instead.</p>
          )}

          <button
            type="button"
            className="analyze-button voice-btn"
            onClick={() => fileInputRef.current && fileInputRef.current.click()}
            disabled={busy || unavailable}
          >
            📁 Upload audio
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.webm,.ogg,.mp3,.m4a,.mp4,.wav"
            onChange={handleFileUpload}
            style={{ display: 'none' }}
          />

          {(result || info) && (
            <button type="button" onClick={handleClear} className="clear-button voice-btn" disabled={isProcessing}>
              Clear
            </button>
          )}
        </div>

        {isRecording && (
          <div className="voice-recording" role="status">
            <span className="voice-recording-dot" aria-hidden="true" />
            <span>Recording… {formatClock(elapsed)} / {formatClock(MAX_RECORDING_SECONDS)}</span>
          </div>
        )}
      </div>

      {isProcessing && <LoadingSpinner message="Transcribing and analyzing your voice…" />}
      {error && <ErrorAlert error={error} onClose={() => setError(null)} />}
      {info && <ErrorAlert type="info" error={info} onClose={() => setInfo(null)} />}

      {result && (
        <AnalysisResultCard result={result} title="Voice Analysis Results" transcript={result.text} />
      )}
    </div>
  );
};

export default VoiceAnalyzer;
