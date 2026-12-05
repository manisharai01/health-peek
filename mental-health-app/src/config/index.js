import { Platform } from 'react-native';

const PROD_API_URL = 'https://health-peek-2.onrender.com';

// Development: the backend runs on your computer at port 8000.
// Android (emulator or USB device): run `adb reverse tcp:8000 tcp:8000` once per
// connection so that "localhost" on the device reaches your computer.
// iOS simulator shares the host network, so localhost works directly.
const DEV_API_URL = Platform.OS === 'android'
  ? 'http://localhost:8000'
  : 'http://localhost:8000';

const API_URL = __DEV__ ? DEV_API_URL : PROD_API_URL;

export const CONFIG = {
  API_URL,
  APP_VERSION: '1.0.0',
  TOKEN_KEY: 'authToken',
  USER_KEY: 'user',
  MAX_MESSAGE_LENGTH: 5000,
  MAX_COMPANION_MESSAGE_LENGTH: 2000,
  MAX_BULK_MESSAGES: 100,
  MAX_HISTORY_ITEMS: 100,
  TIME_RANGES: ['7d', '30d', '90d'],
  REPORT_TIME_RANGES: ['7d', '30d', '90d', 'all'],

  // Network timeouts (ms)
  REQUEST_TIMEOUT: 30000,
  AUTH_TIMEOUT: 60000, // first request after the free-tier server sleeps can be slow
  UPLOAD_TIMEOUT: 120000,

  // Chat import
  CHAT_PREVIEW_CHARS: 300000, // sent to /analysis/import-chat/preview
  CHAT_DEFAULT_PART_CHARS: 1000000, // server tells us the real max_chunk_chars
  CHAT_MAX_FILE_BYTES: 60 * 1024 * 1024,
  CHAT_POLL_INTERVAL: 1500,
  CHAT_IMPORT_TIMEOUT: 60 * 60 * 1000,
};
