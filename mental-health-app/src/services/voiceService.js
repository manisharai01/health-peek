import { Platform } from 'react-native';
import api from './api';
import { CONFIG } from '../config';

// react-native-audio-recorder-player records AAC in an MPEG-4 container on Android
// (and .m4a on iOS), so the upload must be labelled accordingly for the server.
const DEFAULT_MIME = 'audio/mp4';

const voiceService = {
  async analyzeAudio(filePath, mimeType = DEFAULT_MIME, language = null) {
    // The Android recorder resolves "file:///" + an absolute path ("file:////data/…"); normalise it.
    let uri = filePath || '';
    if (/^file:\/+/.test(uri)) {
      uri = uri.replace(/^file:\/+/, 'file:///');
    } else if (Platform.OS === 'android' && uri.startsWith('/')) {
      uri = `file://${uri}`;
    }
    const formData = new FormData();
    formData.append('file', {
      uri,
      type: mimeType,
      name: 'recording.m4a',
    });
    if (language) formData.append('language', language);
    return api.post('/api/voice/analyze', formData, { timeout: CONFIG.UPLOAD_TIMEOUT });
  },

  /** { initialized: boolean, engine: 'groq' | 'whisper-local' | null } */
  async getStatus() {
    return api.get('/api/voice/status', {}, { timeout: 15000 });
  },
};

export default voiceService;
