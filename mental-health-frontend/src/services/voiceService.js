import { ApiService, UPLOAD_TIMEOUT_MS } from './base';

export const MAX_AUDIO_BYTES = 15 * 1024 * 1024;

export class VoiceService extends ApiService {
  async transcribeAudio(audioFile) {
    const formData = new FormData();
    formData.append('file', audioFile);
    return this.request('/api/voice/transcribe', {
      method: 'POST',
      body: formData,
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  /** Transcribe audio and analyze emotions/sentiment (saved to history). */
  async analyzeAudio(audioFile, language = null) {
    const formData = new FormData();
    formData.append('file', audioFile);
    if (language) formData.append('language', language);
    return this.request('/api/voice/analyze', {
      method: 'POST',
      body: formData,
      timeout: UPLOAD_TIMEOUT_MS,
    });
  }

  /** { initialized: bool, engine: 'groq' | 'whisper-local' | null } */
  async getStatus() {
    return this.request('/api/voice/status', { timeout: 20000 });
  }
}

export const voiceService = new VoiceService();
