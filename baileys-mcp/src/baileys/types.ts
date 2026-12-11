export type ConnectionStateStatus = 'disconnected' | 'connecting' | 'connected' | 'qr_ready' | 'pairing_code_ready';

export interface WhatsAppStatus {
  status: ConnectionStateStatus;
  isConnected: boolean;
  user?: {
    id: string;
    name?: string;
  };
  qrCode?: string;
  qrCodeDataUrl?: string;
  pairingCode?: string;
  lastDisconnectReason?: string;
  updatedAt: string;
}

export interface ChatSummary {
  id: string;
  name?: string;
  unreadCount: number;
  lastMessageTimestamp?: number;
  lastMessageText?: string;
  isGroup: boolean;
  accountId?: string;
}

export interface StoredMessage {
  id: string;
  remoteJid: string;
  fromMe: boolean;
  pushName?: string;
  text?: string;
  timestamp: number;
  type: string;
  status?: string;
  accountId?: string;
}

export interface SendMediaOptions {
  to: string;
  type: 'image' | 'video' | 'audio' | 'document';
  url?: string;
  base64?: string;
  caption?: string;
  fileName?: string;
  mimetype?: string;
  ptt?: boolean; // Push to talk (for audio)
  waveform?: Uint8Array;
}
