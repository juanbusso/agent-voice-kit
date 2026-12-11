import * as baileys from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import qrcodeTerminal from 'qrcode-terminal';
import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import { CONFIG } from '../config/env.js';
import { store } from './store.js';
import { db } from '../db/database.js';
import { TranscriptionService } from '../services/transcription.service.js';
import { AntigravityBridgeService } from '../services/bridge.service.js';
import { MediaService } from '../services/media.service.js';
import { TtsService } from '../services/tts.service.js';
import type { WhatsAppStatus, SendMediaOptions, StoredMessage } from './types.js';

import crypto from 'node:crypto';
import { exec } from 'node:child_process';

const {
  DisconnectReason,
  useMultiFileAuthState,
  fetchLatestBaileysVersion,
  makeCacheableSignalKeyStore,
  Browsers,
  getContentType,
  downloadMediaMessage,
  generateForwardMessageContent,
} = baileys as any;

const proto = (baileys as any).proto || (baileys as any).default?.proto;

// Monkey patch proto.Message.encode to support Meta AI rich responses (field 104 botForwardedMessage & field 97 richResponseMessage)
const origEncode = proto.Message.encode;
proto.Message.encode = function encode(message: any, writer?: any) {
  if (!writer) writer = (origEncode as any)(message, writer);
  else origEncode(message, writer);

  if (message.botForwardedMessage) {
    if (message.botForwardedMessage.raw) {
      writer.uint32((104 << 3) | 2).bytes(message.botForwardedMessage.raw);
    } else if (message.botForwardedMessage.message) {
      const futureProofWriter = proto.Message.FutureProofMessage.encode({
        message: message.botForwardedMessage.message
      });
      writer.uint32((104 << 3) | 2).bytes(futureProofWriter.finish());
    }
  }

  if (message.richResponseMessage) {
    const rich = message.richResponseMessage;
    if (rich.raw) {
      writer.uint32((97 << 3) | 2).bytes(rich.raw);
    } else {
      const richWriter = new (writer as any).constructor();
      richWriter.uint32(8).uint32(rich.messageType || 1);

      if (rich.unifiedResponse && rich.unifiedResponse.data) {
        const unifiedWriter = new (writer as any).constructor();
        unifiedWriter.uint32(10).bytes(rich.unifiedResponse.data);
        richWriter.uint32(26).bytes(unifiedWriter.finish());
      }

      if (rich.contextInfo) {
        const ctxWriter = proto.ContextInfo.encode(rich.contextInfo);
        richWriter.uint32(34).bytes(ctxWriter.finish());
      }

      writer.uint32((97 << 3) | 2).bytes(richWriter.finish());
    }
  }

  return writer;
};

// Monkey patch proto.Message.prototype.toJSON and proto.Message.toObject to retain Meta AI fields when storing to SQLite
const origToJSON = proto.Message.prototype.toJSON;
proto.Message.prototype.toJSON = function () {
  const json = origToJSON ? origToJSON.call(this) : {};
  if ((this as any).botForwardedMessage) {
    json.botForwardedMessage = (this as any).botForwardedMessage;
  }
  if ((this as any).richResponseMessage) {
    json.richResponseMessage = (this as any).richResponseMessage;
  }
  return json;
};

const origToObject = proto.Message.toObject;
proto.Message.toObject = function (message: any, options: any) {
  const obj = origToObject ? origToObject.call(this, message, options) : {};
  if (message?.botForwardedMessage) {
    obj.botForwardedMessage = message.botForwardedMessage;
  }
  if (message?.richResponseMessage) {
    obj.richResponseMessage = message.richResponseMessage;
  }
  return obj;
};

const makeWASocket = (baileys as any).makeWASocket || (baileys as any).default;

export class BaileysClient {
  public static sessionManager?: any;
  public static globalBotMessageIds = new Set<string>();
  public sock: baileys.WASocket | null = null;
  private logger: pino.Logger;
  private status: WhatsAppStatus = {
    status: 'disconnected',
    isConnected: false,
    updatedAt: new Date().toISOString(),
  };
  private isInitializing = false;
  private reconnectAttempts = 0;
  private reconnectTimeout: NodeJS.Timeout | null = null;
  private listeners: ((status: WhatsAppStatus) => void)[] = [];
  public botMessageIds = new Set<string>();
  public static processingMessageIds = new Set<string>();
  private static antigravityLaunched = false;
  public readonly authDir: string;
  private groupMetadataCache = new Map<string, { data: any; expiresAt: number }>();

  constructor(
    public readonly sessionId: string = 'default',
    public sessionName: string = 'Principal'
  ) {
    this.authDir = this.sessionId === 'default' ? CONFIG.AUTH_DIR : path.join(CONFIG.AUTH_DIR, this.sessionId);

    if (!fs.existsSync(this.authDir)) {
      fs.mkdirSync(this.authDir, { recursive: true });
    }
    if (!fs.existsSync(CONFIG.MEDIA_DIR)) {
      fs.mkdirSync(CONFIG.MEDIA_DIR, { recursive: true });
    }

    this.logger = pino({
      level: CONFIG.LOG_LEVEL,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, ignore: 'pid,hostname' },
      },
    });
  }

  public onStatusChange(callback: (status: WhatsAppStatus) => void) {
    this.listeners.push(callback);
  }

  private updateStatus(newStatus: Partial<WhatsAppStatus>) {
    this.status = {
      ...this.status,
      ...newStatus,
      updatedAt: new Date().toISOString(),
    };
    for (const listener of this.listeners) {
      try {
        listener(this.status);
      } catch (err) {
        this.logger.error({ err }, `Error in status listener for session ${this.sessionId}`);
      }
    }
  }

  public getStatus(): WhatsAppStatus {
    return this.status;
  }

  public async start(): Promise<void> {
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.isInitializing) return;
    this.isInitializing = true;
    this.updateStatus({ status: 'connecting', isConnected: false });

    try {
      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      const { version, isLatest } = await fetchLatestBaileysVersion();
      this.logger.info(`[${this.sessionId}] Using Baileys version ${version.join('.')}, isLatest: ${isLatest}`);

      const socketLogger = pino({ level: 'warn' });

      const sock = makeWASocket({
        version,
        auth: {
          creds: state.creds,
          keys: makeCacheableSignalKeyStore(state.keys, socketLogger),
        },
        logger: socketLogger,
        printQRInTerminal: false,
        browser: Browsers.macOS(`Desktop (${this.sessionName})`),
        syncFullHistory: false,
        generateHighQualityLinkPreview: true,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000,
        keepAliveIntervalMs: 25000,
        getMessage: async (key: any) => {
          if (key?.id) {
            const msg = db.getMessageById(key.id);
            if (msg) {
              if (msg.rawJson) {
                const raw = typeof msg.rawJson === 'string' ? JSON.parse(msg.rawJson) : msg.rawJson;
                return (raw?.message || raw) as any;
              }
              if (msg.text) {
                return {
                  conversation: msg.text,
                } as any;
              }
            }
          }
          return undefined;
        },
        cachedGroupMetadata: async (groupId: string) => {
          try {
            return await this.getRawGroupMetadata(groupId);
          } catch {
            return undefined;
          }
        },
      });

      this.sock = sock;

      // Handle Pairing Code if requested
      if (CONFIG.USE_PAIRING_CODE && CONFIG.PHONE_NUMBER && !sock.authState.creds.registered) {
        setTimeout(async () => {
          try {
            if (this.sock && !this.sock.authState.creds.registered) {
              const sanitizedPhone = CONFIG.PHONE_NUMBER.replace(/\D/g, '');
              const code = await this.sock.requestPairingCode(sanitizedPhone);
              this.logger.info(`[${this.sessionId}] Pairing code for ${sanitizedPhone}: ${code}`);
              this.updateStatus({
                status: 'pairing_code_ready',
                pairingCode: code,
              });
            }
          } catch (err) {
            this.logger.error({ err }, `[${this.sessionId}] Failed to request pairing code`);
          }
        }, 3000);
      }

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('connection.update', async (update: any) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.logger.info(`[${this.sessionId}] New QR code received`);
          try {
            const qrDataUrl = await QRCode.toDataURL(qr, { margin: 2, scale: 6 });
            this.updateStatus({
              status: 'qr_ready',
              isConnected: false,
              qrCode: qr,
              qrCodeDataUrl: qrDataUrl,
            });

            console.log(`\n================== SCAN WHATSAPP QR CODE [${this.sessionName}] ==================\n`);
            qrcodeTerminal.generate(qr, { small: true });
            console.log('\nOr open web dashboard: http://localhost:' + CONFIG.PORT);
            console.log('===================================================================================\n');
          } catch (err) {
            this.logger.error({ err }, `[${this.sessionId}] Failed to generate QR data URL`);
          }
        }

        if (connection === 'close') {
          const statusCode = (lastDisconnect?.error as any)?.output?.statusCode;
          const shouldReconnect = statusCode !== DisconnectReason.loggedOut && CONFIG.AUTO_RECONNECT;
          const reason = DisconnectReason[statusCode] || (lastDisconnect?.error as any)?.message || 'Unknown';

          this.logger.warn(`[${this.sessionId}] Connection closed due to: ${reason} (code: ${statusCode}). Reconnect: ${shouldReconnect}`);

          this.updateStatus({
            status: 'disconnected',
            isConnected: false,
            qrCode: undefined,
            qrCodeDataUrl: undefined,
            pairingCode: undefined,
            lastDisconnectReason: `${reason} (${statusCode})`,
          });

          db.upsertAccount(this.sessionId, this.sessionName, undefined, 0);

          this.sock = null;
          this.isInitializing = false;

          if (statusCode === DisconnectReason.loggedOut) {
            this.logger.error(`[${this.sessionId}] Logged out from WhatsApp. Clearing session...`);
            await this.clearAuthSession();
            this.start();
          } else if (shouldReconnect) {
            if (this.reconnectTimeout) {
              clearTimeout(this.reconnectTimeout);
            }
            this.reconnectAttempts++;
            const delay = Math.min(1000 * Math.pow(2, this.reconnectAttempts), 30000);
            this.logger.info(`[${this.sessionId}] Reconnecting in ${delay / 1000}s (attempt ${this.reconnectAttempts})...`);
            this.reconnectTimeout = setTimeout(() => {
              this.reconnectTimeout = null;
              this.start();
            }, delay);
          }
        } else if (connection === 'open') {
          if (this.reconnectTimeout) {
            clearTimeout(this.reconnectTimeout);
            this.reconnectTimeout = null;
          }
          this.reconnectAttempts = 0;
          const user = this.sock?.user;
          this.logger.info(`[${this.sessionId}] Connected to WhatsApp successfully! User: ${user?.id || 'Unknown'} (${user?.name || ''})`);

          this.updateStatus({
            status: 'connected',
            isConnected: true,
            user: user ? { id: user.id, name: user.name } : undefined,
            qrCode: undefined,
            qrCodeDataUrl: undefined,
            pairingCode: undefined,
          });

          const phoneNum = user?.id ? user.id.split(':')[0] : null;
          db.upsertAccount(this.sessionId, this.sessionName, phoneNum, 1);

          this.isInitializing = false;

          // Sync groups on connection
          this.syncAllGroups().catch((err) => {
            this.logger.warn({ err: err?.message }, `[${this.sessionId}] Background group sync warning`);
          });

          // Auto-launch Antigravity on confirmed internet connection if not already running
          this.checkAndAutoStartAntigravity().catch((err) => {
            this.logger.warn({ err: err?.message }, `[${this.sessionId}] Error during Antigravity autostart check`);
          });
        }
      });

      // Listen for message history sync
      sock.ev.on('messaging-history.set', ({ chats, contacts, messages }: any) => {
        this.logger.info(
          `[${this.sessionId}] Syncing message history to SQLite: ${chats?.length || 0} chats, ${contacts?.length || 0} contacts, ${messages?.length || 0} messages`
        );

        if (contacts && contacts.length > 0) {
          store.setContactsBatch(
            contacts.map((c: any) => ({
              id: c.id,
              name: c.name || undefined,
              notify: c.notify || undefined,
            })),
            this.sessionId
          );
        }

        if (chats && chats.length > 0) {
          store.upsertChatsBatch(
            chats.map((c: any) => ({
              id: c.id,
              name: c.name || undefined,
              unreadCount: c.unreadCount || 0,
            })),
            this.sessionId
          );
        }

        if (messages && messages.length > 0) {
          const valid = messages
            .map((m: any) => {
              const stored = this.extractMessageDetails(m);
              return stored ? { msg: stored, rawJson: m.message } : null;
            })
            .filter((m: any): m is { msg: StoredMessage; rawJson: any } => m !== null);

          if (valid.length > 0) {
            store.addMessagesBatch(valid, this.sessionId);
          }
        }
      });

      // Invalidate group cache on updates
      sock.ev.on('groups.update', (updates: any) => {
        for (const update of updates) {
          if (update?.id) this.groupMetadataCache.delete(update.id);
        }
      });
      sock.ev.on('group-participants.update', (update: any) => {
        if (update?.id) this.groupMetadataCache.delete(update.id);
      });

      // Listen for incoming and outgoing messages
      sock.ev.on('messages.upsert', async (m: any) => {
        if (!m.messages || m.messages.length === 0) return;

        for (const msg of m.messages) {
          if (msg.messageStubType === (proto.WebMessageInfo?.StubType?.CIPHERTEXT || 2)) {
            this.handleDecryptionFailure(msg);
            continue;
          }

          if (!msg.message || !msg.key.remoteJid) continue;
          if (msg.key.remoteJid === 'status@broadcast') continue;

          const stored = this.extractMessageDetails(msg);
          if (stored) {
            if (stored.type === 'richResponseMessage' || (msg.message as any).botForwardedMessage) {
              this.logger.info(`[${this.sessionId}] CAPTURED META AI TABLE MESSAGE: ${JSON.stringify(msg.message)}`);
            }
            store.addMessage(stored, msg.message, this.sessionId);

            // Auto-transcribe incoming voice notes only (exclude outgoing voice notes sent by owner)
            const participantJid = msg.key?.participant || (stored.fromMe ? this.sock?.user?.id || '' : stored.remoteJid);
            const ownerPhone = process.env.OWNER_PHONE || '';
            const ownerLid = process.env.OWNER_LID || '';
            const isSenderOwner = (stored.fromMe && this.sessionId === 'default') ||
              stored.fromMe ||
              msg.key?.fromMe ||
              (ownerPhone ? participantJid.includes(ownerPhone) : false) ||
              (ownerLid ? participantJid.includes(ownerLid) : false);
            const isBotAudio =
              this.botMessageIds.has(stored.id) ||
              BaileysClient.globalBotMessageIds.has(stored.id) ||
              TranscriptionService.botAudioIds.has(stored.id) ||
              (stored.fromMe && this.sessionId === 'secundaria');

            if (
              stored.type === 'audioMessage' &&
              !isBotAudio &&
              !isSenderOwner &&
              CONFIG.GEMINI_API_KEY &&
              stored.remoteJid !== CONFIG.TRANSCRIPTION_GROUP_JID
            ) {
              this.handleAudioTranscriptionAndForward(stored, msg).catch((err) => {
                this.logger.warn({ err }, '[Audio Transcriber] Auto-transcription error');
              });
            }

            // Check if message is for a linked Antigravity AI Group
            const link = db.getAntigravityLink(stored.remoteJid);
            const isAntigravityGroup =
              (link && link.isActive) ||
              (CONFIG.ANTIGRAVITY_GROUP_JID && stored.remoteJid === CONFIG.ANTIGRAVITY_GROUP_JID) ||
              (stored.remoteJid.endsWith('@g.us') && (
                db.getContact(stored.remoteJid)?.name?.includes('Antigravity') ||
                db.getContact(stored.remoteJid)?.name?.includes('🤖')
              ));

            const designatedAccount = link?.senderAccount || 'secundaria';

            const isFromBot =
              (stored.fromMe && this.sessionId === designatedAccount) ||
              BaileysClient.globalBotMessageIds.has(stored.id) ||
              this.botMessageIds.has(stored.id);

            // Allow live 'notify' messages, as well as recent 'append' messages delivered during reconnection catch-up
            const isRecent = (Date.now() - stored.timestamp) < 15 * 60 * 1000;
            const isStale = !isRecent;
            const isLiveOrRecentCatchup = m.type === 'notify' || (m.type === 'append' && isRecent);

            if (
              this.sessionId === designatedAccount &&
              isAntigravityGroup &&
              !isFromBot &&
              isLiveOrRecentCatchup &&
              !isStale &&
              !BaileysClient.processingMessageIds.has(stored.id)
            ) {
              BaileysClient.processingMessageIds.add(stored.id);
              // Trigger Antigravity Auto-Responder in background
              this.handleAntigravityGroupMessage(stored, msg).catch((err) => {
                this.logger.error({ err }, '[Antigravity Bridge] Error processing group message');
              });
            } else if (isAntigravityGroup && isStale && !isFromBot && !stored.fromMe) {
              this.logger.warn(
                `[Antigravity Bridge] Ignoring stale message ${stored.id} from ${new Date(stored.timestamp).toISOString()} (age: ${Math.round((Date.now() - stored.timestamp) / 1000)}s)`
              );
            }

            // Check if there are active Antigravity subscriptions for this chat/contact
            const subscriptions = db.getSubscriptions(stored.remoteJid).filter((s) => {
              if (!s.isActive) return false;
              const subAccount = s.senderAccount || 'secundaria';
              return subAccount === this.sessionId;
            });

            if (subscriptions.length > 0 && !isFromBot && !stored.fromMe && isLiveOrRecentCatchup && !isStale) {
              AntigravityBridgeService.handleSubscriptionsNotification(this, stored, msg.message, subscriptions).catch((err) => {
                this.logger.warn({ err }, '[Antigravity Subscriptions] Error dispatching subscription notification');
              });
            }
          }
        }
      });

      // Listen for message status updates (delivery/read receipts)
      sock.ev.on('messages.update', (updates: any[]) => {
        for (const update of updates) {
          if (update.key?.id && typeof update.update?.status !== 'undefined') {
            db.updateMessageStatus(update.key.id, String(update.update.status));
          }
        }
      });

      // Listen for contacts updates
      sock.ev.on('contacts.upsert', (contacts: any[]) => {
        for (const contact of contacts) {
          store.setContact(contact.id, contact.name, contact.notify, this.sessionId);
        }
      });

      // Listen for chats updates
      sock.ev.on('chats.upsert', (chats: any[]) => {
        for (const chat of chats) {
          store.upsertChat(
            {
              id: chat.id,
              name: chat.name || undefined,
              unreadCount: chat.unreadCount || 0,
            },
            this.sessionId
          );
        }
      });
    } catch (err) {
      this.logger.error({ err }, `[${this.sessionId}] Error during WhatsApp socket initialization`);
      this.isInitializing = false;
      this.updateStatus({
        status: 'disconnected',
        isConnected: false,
        lastDisconnectReason: (err as any)?.message || 'Init error',
      });
    }
  }

  private handleDecryptionFailure(msg: any): void {
    try {
      const remoteJid = msg.key?.remoteJid || '';
      const participant = msg.key?.participant || '';
      const errorParam = msg.messageStubParameters?.[0] || 'Unknown error';

      this.logger.warn(
        `[${this.sessionId}] Decryption error (CIPHERTEXT) from ${remoteJid}${participant ? ` (participant: ${participant})` : ''}: ${errorParam}`
      );

      // Auto-recover if session or counter is desynchronized/corrupted
      const isCorruptSession =
        typeof errorParam === 'string' &&
        (errorParam.includes('Session') ||
          errorParam.includes('Key used') ||
          errorParam.includes('MAC') ||
          errorParam.includes('counter') ||
          errorParam.includes('old counter'));

      if (isCorruptSession && this.authDir && fs.existsSync(this.authDir)) {
        const rawTarget = participant || remoteJid;
        const userId = rawTarget.split('@')[0].split(':')[0];

        if (userId && /^\d+$/.test(userId)) {
          const files = fs.readdirSync(this.authDir);
          const sessionFiles = files.filter(
            (f) =>
              f.startsWith(`session-${userId}`) ||
              f.includes(`--${userId}--`) ||
              (remoteJid.endsWith('@g.us') && f.startsWith(`sender-key-${remoteJid.replace(/:/g, '-')}`))
          );

          if (sessionFiles.length > 0) {
            const backupDir = path.join(path.dirname(CONFIG.AUTH_DIR), 'data', 'corrupted_sessions_backup');
            if (!fs.existsSync(backupDir)) {
              fs.mkdirSync(backupDir, { recursive: true });
            }

            for (const file of sessionFiles) {
              const srcPath = path.join(this.authDir, file);
              const destPath = path.join(backupDir, `${Date.now()}_${file}`);
              try {
                if (fs.existsSync(srcPath)) {
                  fs.copyFileSync(srcPath, destPath);
                  fs.unlinkSync(srcPath);
                  this.logger.info(`[${this.sessionId}] Auto-healed corrupted session by clearing ${file} (backed up)`);
                }
              } catch (e: any) {
                this.logger.error(`[${this.sessionId}] Error removing corrupted session file ${file}: ${e?.message}`);
              }
            }
          }
        }
      }
    } catch (err: any) {
      this.logger.error(`[${this.sessionId}] Error in handleDecryptionFailure: ${err?.message}`);
    }
  }

  public async syncChatHistory(chatJid: string, count = 50): Promise<string | null> {
    if (!this.sock || !(this.sock as any).fetchMessageHistory) {
      throw new Error(`Socket not connected or fetchMessageHistory not supported for session ${this.sessionId}`);
    }

    const messages = db.getMessages(chatJid, 1, 0, this.sessionId);
    const lastMsg = messages[0];

    const oldestKey = {
      remoteJid: chatJid,
      id: lastMsg?.id || ('3EB0' + crypto.randomBytes(8).toString('hex').toUpperCase()),
      fromMe: lastMsg ? Boolean(lastMsg.fromMe) : false,
    };
    const oldestTimestamp = lastMsg?.timestamp || (Date.now() - (7 * 24 * 60 * 60 * 1000));

    this.logger.info(`[${this.sessionId}] Requesting history sync for ${chatJid} (count: ${count}, anchor: ${oldestKey.id})...`);
    return await (this.sock as any).fetchMessageHistory(count, oldestKey, oldestTimestamp);
  }

  public async requestPlaceholderResend(key: { remoteJid: string; id: string; fromMe?: boolean; participant?: string }): Promise<any> {
    if (!this.sock || !(this.sock as any).requestPlaceholderResend) {
      throw new Error(`Socket not connected or requestPlaceholderResend not supported for session ${this.sessionId}`);
    }
    this.logger.info(`[${this.sessionId}] Requesting placeholder resend for message ${key.id} in ${key.remoteJid}...`);
    return await (this.sock as any).requestPlaceholderResend({
      remoteJid: key.remoteJid,
      id: key.id,
      fromMe: Boolean(key.fromMe),
      participant: key.participant,
    });
  }

  private async handleAntigravityGroupMessage(stored: StoredMessage, rawMessage: any) {
    return AntigravityBridgeService.handleGroupMessage(this, stored, rawMessage);
  }

  private async checkAndAutoStartAntigravity(): Promise<void> {
    if (!CONFIG.AUTO_START_ANTIGRAVITY) return;
    if (BaileysClient.antigravityLaunched) return;

    exec('pgrep -f "Antigravity.app" || pgrep -f "language_server" || true', (err, stdout) => {
      if (stdout && stdout.trim().length > 0) {
        this.logger.info(`[${this.sessionId}] Internet confirmed via WhatsApp. Antigravity is already running.`);
        BaileysClient.antigravityLaunched = true;
        return;
      }

      this.logger.info(`[${this.sessionId}] Internet confirmed via WhatsApp. Launching Antigravity in background...`);
      // -g flag launches the application in background without stealing screen focus
      exec('open -g -a "/Applications/Antigravity.app"', (openErr) => {
        if (openErr) {
          this.logger.warn({ err: openErr }, `[${this.sessionId}] Error auto-starting Antigravity`);
        } else {
          BaileysClient.antigravityLaunched = true;
          this.logger.info(`[${this.sessionId}] Antigravity launched successfully in background.`);
        }
      });
    });
  }

  private extractMessageDetails(msg: baileys.WAMessage): StoredMessage | null {
    const remoteJid = msg.key.remoteJid;
    if (!remoteJid || !msg.message) return null;

    let messageContent: any = msg.message;
    while (
      messageContent?.ephemeralMessage?.message ||
      messageContent?.viewOnceMessage?.message ||
      messageContent?.viewOnceMessageV2?.message ||
      messageContent?.documentWithCaptionMessage?.message ||
      messageContent?.botForwardedMessage?.message ||
      messageContent?.editedMessage?.message?.protocolMessage?.editedMessage
    ) {
      messageContent =
        messageContent.ephemeralMessage?.message ||
        messageContent.viewOnceMessage?.message ||
        messageContent.viewOnceMessageV2?.message ||
        messageContent.documentWithCaptionMessage?.message ||
        messageContent.botForwardedMessage?.message ||
        messageContent.editedMessage?.message?.protocolMessage?.editedMessage;
    }

    const type = getContentType(messageContent) || 'unknown';
    const messageId = msg.key.id || Math.random().toString(36).substring(7);
    let text = '';

    if (messageContent.conversation) {
      text = messageContent.conversation;
    } else if (messageContent.extendedTextMessage?.text) {
      text = messageContent.extendedTextMessage.text;
    } else if (messageContent.imageMessage) {
      text = messageContent.imageMessage.caption || `[Imagen adjunta - messageId: ${messageId}]`;
    } else if (messageContent.videoMessage) {
      text = (messageContent.videoMessage.caption ? messageContent.videoMessage.caption + ' ' : '') + `[Video adjunto - messageId: ${messageId}]`;
    } else if (messageContent.documentMessage) {
      const fileName = messageContent.documentMessage.fileName || 'documento';
      text = (messageContent.documentMessage.caption ? messageContent.documentMessage.caption + ' ' : '') + `[Documento adjunto (${fileName}) - messageId: ${messageId}]`;
    } else if (messageContent.audioMessage) {
      text = `[Audio adjunto - messageId: ${messageId}]`;
    } else if (messageContent.stickerMessage) {
      text = `[Sticker adjunto - messageId: ${messageId}]`;
    } else if (messageContent.reactionMessage) {
      text = messageContent.reactionMessage.text || '';
    }

    const timestamp = typeof msg.messageTimestamp === 'number'
      ? msg.messageTimestamp * 1000
      : (msg.messageTimestamp ? Number(msg.messageTimestamp) * 1000 : Date.now());

    return {
      id: messageId,
      remoteJid,
      fromMe: !!msg.key.fromMe,
      pushName: msg.pushName || undefined,
      text,
      timestamp,
      type,
      status: msg.status !== undefined ? String(msg.status) : undefined,
    };
  }

  public formatJid(to: string): string {
    let clean = to.trim();
    if (clean.includes('@')) {
      return clean;
    }
    clean = clean.replace(/\D/g, '');
    return `${clean}@s.whatsapp.net`;
  }

  public resolveTargetJid(to: string): string {
    const jid = this.formatJid(to);
    if (jid.endsWith('@s.whatsapp.net')) {
      const preferredLid = db.findMatchingLidChat(jid, this.sessionId);
      if (preferredLid) {
        this.logger.info(`[${this.sessionId}] Auto-routing message from ${jid} to active LID chat ${preferredLid}`);
        return preferredLid;
      }
    }
    return jid;
  }

  public ensureTargetAllowed(to: string): string {
    const jid = this.resolveTargetJid(to);
    if (this.sessionId === 'default') {
      const link = db.getAntigravityLink(jid) || db.getAntigravityLink(to);
      if (link && link.senderAccount && link.senderAccount !== 'default') {
        throw new Error(
          `[Antigravity Shield Blocked] Attempted to send from personal account "default" to Antigravity linked chat "${jid}" (designated account: "${link.senderAccount}"). Operation aborted.`
        );
      }
    }
    return jid;
  }


  public async checkNumber(phone: string): Promise<{ exists: boolean; jid?: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const clean = phone.replace(/\D/g, '');
    const results = await this.sock.onWhatsApp(clean);
    if (results && results.length > 0 && results[0].exists) {
      return { exists: true, jid: results[0].jid };
    }
    return { exists: false };
  }

  public async createGroup(title: string, participants: string[] = []): Promise<any> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const cleanParticipants = participants.map((p) => this.formatJid(p));
    // If no participants specified, use own user JID
    if (cleanParticipants.length === 0 && this.sock.user?.id) {
      const ownJid = this.formatJid(this.sock.user.id.split(':')[0]);
      cleanParticipants.push(ownJid);
    }

    const group = await this.sock.groupCreate(title, cleanParticipants);
    this.logger.info(`Created WhatsApp group "${title}" (ID: ${group.id})`);

    // Auto-register chat and contact in SQLite
    db.upsertContact(group.id, title, title, this.sessionId);
    db.upsertChat(
      {
        id: group.id,
        name: title,
      },
      this.sessionId
    );

    // Send initial welcome message
    const welcomeText = '🤖 *Antigravity AI Bridge Conectado*\n\n¡Hola Juan! Este grupo está vinculado en tiempo real con tu sesión de Antigravity.\n\nCualquier mensaje de texto o nota de voz que envíes por acá será procesado por el agente y te responderá directamente aquí.';
    const sent = await this.sendText(group.id, welcomeText);
    this.botMessageIds.add(sent.messageId);

    return group;
  }

  public cleanCorruptedSenderKeys(remoteJid: string): void {
    if (!this.authDir || !fs.existsSync(this.authDir)) return;
    try {
      const files = fs.readdirSync(this.authDir);
      const safeJid = remoteJid.replace(/:/g, '-');
      const targetFiles = files.filter(f => f.startsWith(`sender-key-${safeJid}`) || (f.startsWith('sender-key-') && f.includes(safeJid)));
      if (targetFiles.length === 0) return;

      const backupDir = path.join(path.dirname(CONFIG.AUTH_DIR), 'data', 'corrupted_sessions_backup');
      if (!fs.existsSync(backupDir)) {
        fs.mkdirSync(backupDir, { recursive: true });
      }

      for (const file of targetFiles) {
        const srcPath = path.join(this.authDir, file);
        const destPath = path.join(backupDir, `${Date.now()}_${file}`);
        try {
          if (fs.existsSync(srcPath)) {
            fs.copyFileSync(srcPath, destPath);
            fs.unlinkSync(srcPath);
            this.logger.warn(`[${this.sessionId}] Auto-purged corrupted sender key file: ${file}`);
          }
        } catch {}
      }
    } catch (e: any) {
      this.logger.error(`[${this.sessionId}] Failed cleaning sender keys for ${remoteJid}: ${e?.message}`);
    }
  }

  private async safeSendMessage(jid: string, content: any, options?: any): Promise<any> {
    if (!this.sock) {
      throw new Error('WhatsApp client is not connected');
    }
    try {
      return await this.sock.sendMessage(jid, content, options);
    } catch (err: any) {
      const errMsg = err?.message || String(err);
      if (
        errMsg.includes('Expected Buffer') ||
        errMsg.includes('senderMessageKeys') ||
        errMsg.includes('Bad MAC') ||
        errMsg.includes('Key used')
      ) {
        this.logger.warn(`[${this.sessionId}] Error sending to ${jid} (${errMsg}). Auto-purging corrupted sender keys and retrying once...`);
        this.cleanCorruptedSenderKeys(jid);
        if (!this.sock) throw new Error('WhatsApp client disconnected during retry');
        return await this.sock.sendMessage(jid, content, options);
      }
      throw err;
    }
  }

  public async sendText(to: string, text: string): Promise<{ success: boolean; messageId: string; timestamp: number }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);
    const sent = await this.safeSendMessage(jid, { text });

    const messageId = sent?.key?.id || 'unknown';
    const timestamp = Date.now();

    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text,
        timestamp,
        type: 'conversation',
      },
      sent?.message || { conversation: text },
      this.sessionId
    );

    return { success: true, messageId, timestamp };
  }

  public async editText(
    to: string,
    messageId: string,
    newText: string
  ): Promise<{ success: boolean; messageId: string; timestamp: number }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);
    const key = {
      remoteJid: jid,
      id: messageId,
      fromMe: true,
    };

    const sent = await this.safeSendMessage(jid, {
      text: newText,
      edit: key,
    });

    const timestamp = Date.now();
    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text: newText,
        timestamp,
        type: 'conversation',
      },
      sent?.message || { conversation: newText },
      this.sessionId
    );

    return { success: true, messageId, timestamp };
  }

  public async sendQuotedText(
    to: string,
    text: string,
    quotedMsg?: any
  ): Promise<{ success: boolean; messageId: string; timestamp: number }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);
    const options: any = {};
    if (quotedMsg) {
      options.quoted = quotedMsg;
    }

    const sent = await this.safeSendMessage(jid, { text }, options);
    const messageId = sent?.key?.id || 'unknown';
    const timestamp = Date.now();

    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text,
        timestamp,
        type: 'conversation',
      },
      sent?.message || { extendedTextMessage: { text } },
      this.sessionId
    );

    return { success: true, messageId, timestamp };
  }

  public async sendTable(
    to: string,
    title: string,
    headers: string[],
    rows: string[][]
  ): Promise<{ success: boolean; messageId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);

    const tableRows = [
      {
        is_header: true,
        cells: headers,
        markdown_cells: headers.map((h) => ({ text: `*${h}*` })),
      },
      ...rows.map((row) => ({
        is_header: false,
        cells: row.map((c) => String(c)),
        markdown_cells: row.map((c) => ({ text: String(c) })),
      })),
    ];

    const unifiedData = {
      response_id: '00000000-0000-0000-0000-000000000000',
      sections: [
        {
          view_model: {
            primitive: {
              rows: tableRows,
              __typename: 'GenATableUXPrimitive',
            },
            __typename: 'GenAISingleLayoutViewModel',
          },
        },
      ],
    };

    const jsonBuf = Buffer.from(JSON.stringify(unifiedData));

    function writeVarint(val: number) {
      const bytes: number[] = [];
      while (val > 0x7f) {
        bytes.push((val & 0x7f) | 0x80);
        val >>>= 7;
      }
      bytes.push(val & 0x7f);
      return Buffer.from(bytes);
    }

    // Field 1: messageType = 1
    const f1 = Buffer.from([0x08, 0x01]);

    // Field 2: submessage (Text fallback)
    const fallbackText = Buffer.from(
      `*${title || 'Tabla'}*\n` +
      headers.join(' | ') + '\n' +
      rows.map((r) => r.join(' | ')).join('\n')
    );
    const submsgContent = Buffer.concat([
      Buffer.from([0x08, 0x02]),
      Buffer.from([0x1a]),
      writeVarint(fallbackText.length),
      fallbackText,
    ]);
    const f2 = Buffer.concat([
      Buffer.from([0x12]),
      writeVarint(submsgContent.length),
      submsgContent,
    ]);

    // Field 3: unifiedResponse
    const unifiedInner = Buffer.concat([
      Buffer.from([0x0a]),
      writeVarint(jsonBuf.length),
      jsonBuf,
    ]);
    const f3 = Buffer.concat([
      Buffer.from([0x1a]),
      writeVarint(unifiedInner.length),
      unifiedInner,
    ]);

    // Field 4: contextInfo (exact verified bytes containing botJid, isForwarded, forwardingScore, forwardOrigin)
    const f4 = Buffer.from('2221a80101b00101c20315121337313835383434393730303835303940626f74980404', 'hex');

    const richBuf = Buffer.concat([f1, f2, f3, f4]);

    const rawMessage = {
      messageContextInfo: {
        messageSecret: Buffer.from('XKxIOs7DMW14rGVCBGrvjo8YegQB1REsnJQxpTKd7wM=', 'base64'),
        botMetadata: {},
      },
      botForwardedMessage: {
        message: {
          richResponseMessage: {
            raw: richBuf,
          },
        },
      },
    };

    const messageId = (this.sock as any).generateMessageTag?.() || 'TBL_' + Date.now();
    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);

    await (this.sock as any).relayMessage(jid, rawMessage, { messageId });

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text: `[Tabla Meta AI: ${title || 'Tabla'}]`,
        timestamp: Date.now(),
        type: 'botForwardedMessage',
      },
      rawMessage,
      this.sessionId
    );

    return { success: true, messageId };
  }

  public async forwardMessage(
    to: string,
    messageId: string,
    options: { score?: number; forceForward?: boolean } = {}
  ): Promise<{ success: boolean; messageId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);

    const msg = db.getMessageById(messageId);
    if (!msg) {
      throw new Error(`Message with ID ${messageId} not found in database`);
    }

    const rawMessage = msg.rawJson;
    if (!rawMessage) {
      throw new Error(`Message with ID ${messageId} has no raw message payload`);
    }

    // Restore Buffer objects if serialized as { type: 'Buffer', data: [...] } or object { '0': ..., '1': ... }
    const toBuffer = (r: any) => {
      if (!r) return undefined;
      if (Buffer.isBuffer(r)) return r;
      if (r.data && Array.isArray(r.data)) return Buffer.from(r.data);
      if (typeof r === 'object') return Buffer.from(Object.values(r) as any);
      return undefined;
    };

    if (rawMessage.richResponseMessage?.raw) {
      rawMessage.richResponseMessage.raw = toBuffer(rawMessage.richResponseMessage.raw);
    }
    if (rawMessage.botForwardedMessage?.message?.richResponseMessage?.raw) {
      rawMessage.botForwardedMessage.message.richResponseMessage.raw = toBuffer(
        rawMessage.botForwardedMessage.message.richResponseMessage.raw
      );
    }

    // Wrap in standard WAMessage structure required by Baileys forward generator
    const waMessage: any = {
      key: {
        id: msg.id,
        fromMe: msg.fromMe,
        remoteJid: msg.remoteJid,
        participant: (msg as any).participant || (rawMessage as any)?.key?.participant,
      },
      message: rawMessage,
    };

    let forwardedContent: any;
    try {
      forwardedContent = generateForwardMessageContent(waMessage, options.forceForward !== false);
    } catch {
      // Fallback: manually ensure isForwarded and forwardingScore
      forwardedContent = { ...rawMessage };
      const key = Object.keys(forwardedContent)[0];
      if (key === 'conversation') {
        forwardedContent.extendedTextMessage = {
          text: forwardedContent.conversation,
          contextInfo: { isForwarded: true, forwardingScore: options.score || 1 },
        };
        delete forwardedContent.conversation;
      } else if (key && forwardedContent[key]) {
        forwardedContent[key] = {
          ...forwardedContent[key],
          contextInfo: {
            ...(forwardedContent[key].contextInfo || {}),
            isForwarded: true,
            forwardingScore: Math.max(options.score || 1, (forwardedContent[key].contextInfo?.forwardingScore || 0) + 1),
          },
        };
      }
    }

    if (options.score && options.score > 1) {
      const key = Object.keys(forwardedContent)[0];
      if (key && forwardedContent[key]?.contextInfo) {
        forwardedContent[key].contextInfo.forwardingScore = options.score;
        forwardedContent[key].contextInfo.isForwarded = true;
      }
    }

    const messageIdTag = (this.sock as any).generateMessageTag?.() || 'FWD_' + Date.now();
    this.botMessageIds.add(messageIdTag);
    BaileysClient.globalBotMessageIds.add(messageIdTag);

    await (this.sock as any).relayMessage(jid, forwardedContent, { messageId: messageIdTag });

    return { success: true, messageId: messageIdTag };
  }

  public async sendTableFromMessage(to: string, sourceMessageId: string): Promise<{ success: boolean; messageId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);

    const msg = db.getMessageById(sourceMessageId);
    if (!msg) {
      throw new Error(`Message with ID ${sourceMessageId} not found in database`);
    }

    const rawMessage = msg.rawJson;
    if (!rawMessage) {
      throw new Error(`Message with ID ${sourceMessageId} has no raw message payload`);
    }

    const rawObj = rawMessage.botForwardedMessage?.message?.richResponseMessage?.raw || rawMessage.richResponseMessage?.raw;
    if (!rawObj) {
      throw new Error('No richResponseMessage.raw found in source message');
    }

    const toBuffer = (r: any) => {
      if (Buffer.isBuffer(r)) return r;
      if (r.data && Array.isArray(r.data)) return Buffer.from(r.data);
      if (typeof r === 'object') return Buffer.from(Object.values(r) as any);
      return undefined;
    };

    const buf = toBuffer(rawObj);
    if (!buf) throw new Error('Failed to restore raw buffer');

    const str = buf.toString('utf8');
    const jsonStart = str.indexOf('{"response_id"');
    if (jsonStart === -1) throw new Error('No unifiedData JSON found in raw buffer');

    let depth = 0, jsonEnd = -1;
    for (let i = jsonStart; i < str.length; i++) {
      if (str[i] === '{') depth++;
      else if (str[i] === '}') {
        depth--;
        if (depth === 0) { jsonEnd = i + 1; break; }
      }
    }
    const unifiedData = JSON.parse(str.slice(jsonStart, jsonEnd));

    const tableSection = unifiedData.sections.find((s: any) => s.view_model?.primitive?.__typename === 'GenATableUXPrimitive');
    if (!tableSection) throw new Error('No GenATableUXPrimitive found in unifiedData');
    unifiedData.sections = [tableSection];

    const jsonBuf = Buffer.from(JSON.stringify(unifiedData));

    function writeVarint(val: number) {
      const bytes: number[] = [];
      while (val > 0x7f) {
        bytes.push((val & 0x7f) | 0x80);
        val >>>= 7;
      }
      bytes.push(val & 0x7f);
      return Buffer.from(bytes);
    }

    // Field 1: messageType = 1
    const f1 = Buffer.from([0x08, 0x01]);

    // Field 2: submessage (Text fallback)
    const fallbackText = Buffer.from('Tabla comparativa Haya, Sáuco y Roble');
    const submsgContent = Buffer.concat([
      Buffer.from([0x08, 0x02]),
      Buffer.from([0x1a]), writeVarint(fallbackText.length), fallbackText
    ]);
    const f2 = Buffer.concat([
      Buffer.from([0x12]), writeVarint(submsgContent.length), submsgContent
    ]);

    // Field 3: unifiedResponse
    const unifiedInner = Buffer.concat([
      Buffer.from([0x0a]), writeVarint(jsonBuf.length), jsonBuf
    ]);
    const f3 = Buffer.concat([
      Buffer.from([0x1a]), writeVarint(unifiedInner.length), unifiedInner
    ]);

    // Field 4: contextInfo (exact bytes from original)
    const lastField4Pos = buf.lastIndexOf(0x22);
    const f4 = lastField4Pos !== -1 ? buf.subarray(lastField4Pos) : Buffer.alloc(0);

    const newRichBuf = Buffer.concat([f1, f2, f3, f4]);

    const newRawMessage = {
      messageContextInfo: rawMessage.messageContextInfo,
      botForwardedMessage: {
        message: {
          richResponseMessage: {
            raw: newRichBuf
          }
        }
      }
    };

    const messageIdTag = (this.sock as any).generateMessageTag?.() || 'TABLE_' + Date.now();
    this.botMessageIds.add(messageIdTag);
    BaileysClient.globalBotMessageIds.add(messageIdTag);

    await (this.sock as any).relayMessage(jid, newRawMessage, { messageId: messageIdTag });

    return { success: true, messageId: messageIdTag };
  }

  public async sendVoiceNote(
    to: string,
    text: string,
    voice?: string
  ): Promise<{ success: boolean; messageId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);

    const { buffer: oggBuffer, mimetype } = await TtsService.synthesizeVoiceNote(text, voice);

    // Generate 64-sample amplitude waveform for WhatsApp voice note player
    const waveform = new Uint8Array(64);
    for (let i = 0; i < 64; i++) {
      const val = Math.floor(20 + Math.sin(i * 0.3) * 35 + Math.random() * 25);
      waveform[i] = Math.min(100, Math.max(5, val));
    }

    const sent = await this.safeSendMessage(jid, {
      audio: oggBuffer,
      mimetype,
      ptt: true,
      waveform,
    } as any);

    const messageId = sent?.key?.id || 'VN_' + Date.now();
    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);
    TranscriptionService.botAudioIds.add(messageId);

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text: `[Nota de voz: "${text.slice(0, 100)}..."]`,
        timestamp: Date.now(),
        type: 'audioMessage',
      },
      sent?.message,
      this.sessionId
    );

    return { success: true, messageId };
  }

  public async getGroupInviteLink(groupId: string): Promise<string> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const jid = this.formatJid(groupId);
    const code = await this.sock.groupInviteCode(jid);
    return `https://chat.whatsapp.com/${code}`;
  }

  public async syncAllGroups(): Promise<number> {
    if (!this.sock || !this.status.isConnected) {
      return 0;
    }
    try {
      this.logger.info(`[${this.sessionId}] Fetching participating groups directly from WhatsApp servers...`);
      const groups = await this.sock.groupFetchAllParticipating();
      const groupList = Object.entries(groups).map(([jid, g]: [string, any]) => ({
        id: jid,
        name: g.subject || undefined,
        isGroup: true,
        lastMessageTimestamp: g.creation ? g.creation * 1000 : undefined,
      }));

      store.upsertChatsBatch(groupList, this.sessionId);

      const contactList = Object.entries(groups).map(([jid, g]: [string, any]) => ({
        id: jid,
        name: g.subject || undefined,
      }));
      store.setContactsBatch(contactList, this.sessionId);

      this.logger.info(`[${this.sessionId}] Successfully synced ${groupList.length} groups from WhatsApp into SQLite`);
      return groupList.length;
    } catch (err: any) {
      this.logger.warn({ err: err.message }, `[${this.sessionId}] Failed to sync participating groups from WhatsApp`);
      return 0;
    }
  }

  public async markChatAsRead(chatId: string): Promise<void> {
    const jid = this.formatJid(chatId);
    store.markChatAsRead(jid, this.sessionId);
    if (this.sock && this.status.isConnected) {
      try {
        const lastMsgs = store.getMessages(jid, 1, 0, this.sessionId);
        if (lastMsgs.length > 0) {
          await this.sock.readMessages([
            {
              remoteJid: jid,
              id: lastMsgs[0].id,
              fromMe: lastMsgs[0].fromMe,
            },
          ]);
        }
      } catch {}
    }
  }

  public async sendReaction(to: string, messageId: string, emoji: string, participant?: string): Promise<{ success: boolean }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(to);
    let resolvedParticipant = participant;
    if (!resolvedParticipant && jid.endsWith('@g.us')) {
      try {
        const existing = db.getMessageById(messageId);
        if (existing?.rawJson?.key?.participant) {
          resolvedParticipant = existing.rawJson.key.participant;
        }
      } catch {}
    }

    const key: any = {
      id: messageId,
      remoteJid: jid,
      fromMe: false,
    };
    if (resolvedParticipant) {
      key.participant = resolvedParticipant;
    }

    await this.safeSendMessage(jid, {
      react: {
        text: emoji,
        key,
      },
    });

    return { success: true };
  }

  public async sendMedia(options: SendMediaOptions): Promise<{ success: boolean; messageId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }

    const jid = this.ensureTargetAllowed(options.to);
    let payload: any = {};
    let mediaBuffer: Buffer | null = null;

    if (options.base64) {
      const base64Data = options.base64.replace(/^data:.*?;base64,/, '');
      mediaBuffer = Buffer.from(base64Data, 'base64');
    } else if (options.url) {
      if (options.url.startsWith('http://') || options.url.startsWith('https://')) {
        payload = { url: options.url };
      } else if (fs.existsSync(options.url)) {
        mediaBuffer = fs.readFileSync(options.url);
      } else {
        throw new Error(`File path not found: ${options.url}`);
      }
    } else {
      throw new Error('Either url or base64 must be provided for media message');
    }

    const mediaContent = mediaBuffer || payload;

    switch (options.type) {
      case 'image':
        payload = { image: mediaContent, caption: options.caption, mimetype: options.mimetype || 'image/jpeg' };
        break;
      case 'video':
        payload = { video: mediaContent, caption: options.caption, mimetype: options.mimetype || 'video/mp4' };
        break;
      case 'audio': {
        const isOgg = options.mimetype?.includes('ogg') || options.url?.endsWith('.ogg');
        const isPtt = options.ptt !== undefined ? options.ptt : isOgg;

        let waveform = options.waveform;
        if (isPtt && !waveform) {
          waveform = new Uint8Array(64);
          for (let i = 0; i < 64; i++) {
            const val = Math.floor(20 + Math.sin(i * 0.3) * 35 + Math.random() * 25);
            waveform[i] = Math.min(100, Math.max(5, val));
          }
        }

        payload = {
          audio: mediaContent,
          mimetype: options.mimetype || (isOgg ? 'audio/ogg; codecs=opus' : 'audio/mp4'),
          ptt: isPtt,
          waveform: isPtt ? waveform : undefined,
        };
        break;
      }
      case 'document':
        payload = {
          document: mediaContent,
          mimetype: options.mimetype || 'application/octet-stream',
          fileName: options.fileName || path.basename(options.url || 'document.bin'),
          caption: options.caption,
        };
        break;
      default:
        throw new Error(`Unsupported media type: ${options.type}`);
    }

    const sent = await this.safeSendMessage(jid, payload);
    const messageId = sent?.key?.id || 'unknown';
    this.botMessageIds.add(messageId);
    BaileysClient.globalBotMessageIds.add(messageId);
    if (options.type === 'audio') {
      TranscriptionService.botAudioIds.add(messageId);
    }

    store.addMessage(
      {
        id: messageId,
        remoteJid: jid,
        fromMe: true,
        text: options.caption || `[${options.type} enviado]`,
        timestamp: Date.now(),
        type: `${options.type}Message`,
      },
      sent?.message,
      this.sessionId
    );

    return { success: true, messageId };
  }

  public async getRawGroupMetadata(groupId: string): Promise<any> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const clean = groupId.includes('@') ? groupId : `${groupId}@g.us`;
    const cached = this.groupMetadataCache.get(clean);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    const data = await this.sock.groupMetadata(clean);
    this.groupMetadataCache.set(clean, { data, expiresAt: Date.now() + 5 * 60 * 1000 });
    return data;
  }

  public async getGroupMetadata(groupId: string): Promise<any> {
    const raw = await this.getRawGroupMetadata(groupId);
    if (!raw) return raw;
    // Deep clone so external consumers never mutate the raw/cached object
    const metadata = JSON.parse(JSON.stringify(raw));

    if (metadata && Array.isArray(metadata.participants)) {
      metadata.participants = metadata.participants.map((p: any) => {
        if (p.id.endsWith('@lid')) {
          // Optional custom LID -> phone JID mapping via env if needed
        }
        return p;
      });
    }

    return metadata;
  }

  public async downloadMedia(messageId: string): Promise<{ filePath: string; mimeType: string; size: number }> {
    const msgRecord = db.getMessageById(messageId);
    if (!msgRecord || !msgRecord.rawJson) {
      throw new Error(`Message ${messageId} not found or contains no media payload in database`);
    }

    let rawMessage = msgRecord.rawJson;
    if (rawMessage.documentWithCaptionMessage?.message) {
      rawMessage = rawMessage.documentWithCaptionMessage.message;
    } else if (rawMessage.viewOnceMessage?.message) {
      rawMessage = rawMessage.viewOnceMessage.message;
    } else if (rawMessage.viewOnceMessageV2?.message) {
      rawMessage = rawMessage.viewOnceMessageV2.message;
    } else if (rawMessage.ephemeralMessage?.message) {
      rawMessage = rawMessage.ephemeralMessage.message;
    }

    const type = getContentType(rawMessage) || '';

    const mediaMsg =
      rawMessage.imageMessage ||
      rawMessage.videoMessage ||
      rawMessage.audioMessage ||
      rawMessage.documentMessage ||
      rawMessage.stickerMessage;

    if (!mediaMsg) {
      throw new Error(`Message ${messageId} is not a supported media message (type: ${type})`);
    }

    const mimeType = mediaMsg.mimetype || 'application/octet-stream';
    const ext = (mime.extension(mimeType) as string) || 'bin';

    const chatMediaDir = path.join(CONFIG.MEDIA_DIR, msgRecord.remoteJid.replace(/[^a-zA-Z0-9_-]/g, '_'));
    if (!fs.existsSync(chatMediaDir)) {
      fs.mkdirSync(chatMediaDir, { recursive: true });
    }

    const targetFile = path.join(chatMediaDir, `${messageId}.${ext}`);

    if (fs.existsSync(targetFile)) {
      const stats = fs.statSync(targetFile);
      return { filePath: targetFile, mimeType, size: stats.size };
    }

    const buffer = await downloadMediaMessage(
      {
        key: {
          id: messageId,
          remoteJid: msgRecord.remoteJid,
          fromMe: msgRecord.fromMe,
        },
        message: rawMessage,
      },
      'buffer',
      {},
      {
        logger: this.logger,
        reuploadRequest: this.sock?.updateMediaMessage,
      }
    );

    fs.writeFileSync(targetFile, buffer);
    return { filePath: targetFile, mimeType, size: buffer.length };
  }

  public async handleAudioTranscriptionAndForward(stored: StoredMessage, rawMsg: any) {
    return TranscriptionService.handleAudioTranscriptionAndForward(this, stored, rawMsg);
  }

  public async transcribeAudio(messageId: string): Promise<string> {
    const downloaded = await this.downloadMedia(messageId);
    return TranscriptionService.transcribeMessage(downloaded.filePath, downloaded.mimeType, messageId);
  }

  public async sendPresence(to: string, presence: baileys.WAPresence): Promise<void> {
    if (!CONFIG.ENABLE_PRESENCE && (presence === 'composing' || presence === 'recording')) {
      return;
    }
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const jid = this.ensureTargetAllowed(to);
    await this.sock.sendPresenceUpdate(presence, jid);
  }

  public async clearAuthSession(): Promise<void> {
    if (fs.existsSync(this.authDir)) {
      const files = fs.readdirSync(this.authDir);
      for (const file of files) {
        const filePath = path.join(this.authDir, file);
        if (fs.statSync(filePath).isFile()) {
          fs.unlinkSync(filePath);
        }
      }
    }
  }

  public async chatModify(mod: any, jid: string): Promise<any> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const formattedJid = this.formatJid(jid);
    return await this.sock.chatModify(mod, formattedJid);
  }

  public async addLabel(name: string, color: number = 1): Promise<{ success: boolean; labelId: string }> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const labelId = String(Date.now());
    await this.sock.chatModify(
      {
        addLabel: {
          id: labelId,
          name,
          color,
          deleted: false,
        },
      } as any,
      ''
    );
    return { success: true, labelId };
  }

  public async addChatLabel(chatId: string, labelId: string): Promise<any> {
    if (!this.sock || !this.status.isConnected) {
      throw new Error('WhatsApp client is not connected');
    }
    const jid = this.formatJid(chatId);
    return await this.sock.chatModify(
      {
        addChatLabel: {
          chatId: jid,
          labelId,
        },
      } as any,
      jid
    );
  }

  public async restart(): Promise<void> {
    this.logger.info(`[${this.sessionId}] Restarting WhatsApp connection...`);
    if (this.reconnectTimeout) {
      clearTimeout(this.reconnectTimeout);
      this.reconnectTimeout = null;
    }
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch (err) {
        // ignore
      }
      this.sock = null;
    }
    this.isInitializing = false;
    await this.start();
  }

  public async logout(): Promise<void> {
    this.logger.info(`[${this.sessionId}] Logging out from WhatsApp...`);
    if (this.sock) {
      try {
        await this.sock.logout();
      } catch (err) {
        // ignore
      }
      this.sock = null;
    }
    await this.clearAuthSession();
    this.updateStatus({
      status: 'disconnected',
      isConnected: false,
      user: undefined,
      qrCode: undefined,
      qrCodeDataUrl: undefined,
      pairingCode: undefined,
    });
    db.upsertAccount(this.sessionId, this.sessionName, undefined, 0);
  }
}

export const whatsappClient = new BaileysClient('default', 'Principal');
