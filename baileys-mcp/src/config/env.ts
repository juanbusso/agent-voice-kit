import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');

dotenv.config({ path: path.resolve(PROJECT_ROOT, '.env') });

export const CONFIG = {
  PROJECT_ROOT,
  PORT: Number(process.env.PORT) || 3333,
  HOST: process.env.HOST || '0.0.0.0',
  DATA_DIR: process.env.DATA_DIR || path.resolve(PROJECT_ROOT, 'data'),
  MEDIA_DIR: process.env.MEDIA_DIR || path.resolve(PROJECT_ROOT, 'data', 'media'),
  AUTH_DIR: process.env.AUTH_DIR || path.resolve(PROJECT_ROOT, 'auth_info'),
  LOG_LEVEL: (process.env.LOG_LEVEL || 'info') as 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'trace',
  AUTO_RECONNECT: process.env.AUTO_RECONNECT !== 'false',
  PHONE_NUMBER: process.env.PHONE_NUMBER || '', // For pairing code (optional)
  USE_PAIRING_CODE: process.env.USE_PAIRING_CODE === 'true',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || process.env.gemini_api_key || '',
  ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY || process.env.elevenlabs_api_key || '',
  ANTIGRAVITY_BRIDGE_URL: process.env.ANTIGRAVITY_BRIDGE_URL || 'http://127.0.0.1:4040',
  ANTIGRAVITY_GROUP_JID: process.env.ANTIGRAVITY_GROUP_JID || '',
  TRANSCRIPTION_GROUP_JID: process.env.TRANSCRIPTION_GROUP_JID || '',
  ANTIGRAVITY_CONVERSATION_ID: process.env.ANTIGRAVITY_CONVERSATION_ID || '',
  TTS_PROVIDER: process.env.TTS_PROVIDER || 'gemini',
  TTS_VOICE: process.env.TTS_VOICE || 'gemini:Aoede',
  ENABLE_AUTO_REACTIONS: process.env.ENABLE_AUTO_REACTIONS === 'true',
  ENABLE_PRESENCE: false,
  AUTO_START_ANTIGRAVITY: process.env.AUTO_START_ANTIGRAVITY !== 'false',
};
