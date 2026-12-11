import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CONFIG } from '../config/env.js';
import { db } from '../db/database.js';
import { TranscriptionService } from './transcription.service.js';
import { PresenceService } from './presence.service.js';
import { CommandService } from './command.service.js';
import { ReactionService } from './reaction.service.js';
import { LiveProgressService } from './liveProgress.service.js';
import type { StoredMessage } from '../baileys/types.js';

interface BufferedMediaImage {
  filePath: string;
  mimeType: string;
  base64Data: string;
  caption?: string;
}

interface BufferedMessageItem {
  stored: StoredMessage;
  rawMessage: any;
  promptText: string;
  images: BufferedMediaImage[];
  wantsAudio: boolean;
  timestamp: number;
}

interface ChatDebounceSession {
  chatJid: string;
  conversationId: string;
  preferredSender: string;
  client: any;
  items: BufferedMessageItem[];
  timer: NodeJS.Timeout | null;
  firstTimestamp: number;
}

export class AntigravityBridgeService {
  private static debounceSessions = new Map<string, ChatDebounceSession>();
  private static DEBOUNCE_DELAY_MS = 1000; // 1 segundo estándar para textos (reducido de 3.5s)
  private static DEBOUNCE_MEDIA_DELAY_MS = 1200; // 1.2 segundos para ráfagas de fotos
  private static MAX_DEBOUNCE_WAIT_MS = 15000; // 15 segundos tope máximo de espera

  /**
   * Routes an incoming message from a WhatsApp group to the corresponding Antigravity conversation.
   * Utiliza una ventana de debounce para consolidar fotos y mensajes enviados en ráfaga.
   */
  public static async handleGroupMessage(
    client: any,
    stored: StoredMessage,
    rawMessage: any
  ): Promise<void> {
    client.constructor.processingMessageIds?.add(stored.id);
    try {
      let promptText = stored.text?.trim() || '';

      // Interceptar reacciones de stop/cancel en chats vinculados
      if (stored.type === 'reactionMessage') {
        const emoji = promptText;
        if (emoji === '🛑' || emoji === '❌') {
          const pending = AntigravityBridgeService.debounceSessions.get(stored.remoteJid);
          if (pending) {
            if (pending.timer) clearTimeout(pending.timer);
            AntigravityBridgeService.debounceSessions.delete(stored.remoteJid);
          }
          await CommandService.processMessage(client, stored, '/cancel');
        }
        return;
      }

      // Si es un audio, transcribirlo inmediatamente
      if (stored.type === 'audioMessage') {
        if (stored.text && stored.text.startsWith('[Audio transcript]:')) {
          promptText = stored.text.replace(/^\[Audio transcript\]:\s*/i, '').trim();
        } else if (CONFIG.GEMINI_API_KEY) {
          try {
            await client.sendPresence(stored.remoteJid, 'recording').catch(() => {});
            const transcript = await client.transcribeAudio(stored.id);
            if (transcript) {
              promptText = transcript;
            }
          } catch (audioErr: any) {
            console.warn(`[Antigravity Bridge] Error transcribing audio ${stored.id}: ${audioErr.message}`);
          }
        }
      }

      // Auto-detección y descarga inmediata de imágenes (sin requerir tools manuales del MCP)
      const isImage =
        stored.type === 'imageMessage' ||
        Boolean(rawMessage?.imageMessage) ||
        Boolean(rawMessage?.documentWithCaptionMessage?.message?.imageMessage) ||
        Boolean(rawMessage?.viewOnceMessage?.message?.imageMessage) ||
        Boolean(rawMessage?.viewOnceMessageV2?.message?.imageMessage) ||
        (stored.type === 'documentMessage' && rawMessage?.documentMessage?.mimetype?.startsWith('image/'));

      const imageItems: BufferedMediaImage[] = [];

      if (isImage) {
        try {
          const downloaded = await client.downloadMedia(stored.id);
          if (downloaded && downloaded.filePath && existsSync(downloaded.filePath)) {
            let base64Data = '';
            try {
              base64Data = readFileSync(downloaded.filePath).toString('base64');
            } catch {}

            // Extraer caption limpio del usuario quitando el marcador generado automáticamente
            const cleanCaption = (stored.text || '').replace(/\[Imagen adjunta - messageId: [^\]]+\]/g, '').trim();
            promptText = cleanCaption;

            imageItems.push({
              filePath: downloaded.filePath,
              mimeType: downloaded.mimeType,
              base64Data,
              caption: cleanCaption || undefined,
            });
          }
        } catch (mediaErr: any) {
          console.warn(`[Antigravity Bridge] Error auto-descargando imagen ${stored.id}: ${mediaErr.message}`);
        }
      }

      // Si no hay texto ni imágenes descargadas, ignorar
      if (!promptText && imageItems.length === 0) return;

      // Procesar comandos slash inmediatos (ej. /cancel, /status, /help, /pause)
      if (promptText.startsWith('/')) {
        const cmdResult = await CommandService.processMessage(client, stored, promptText);
        if (cmdResult.handled) {
          return;
        }
        if (cmdResult.promptText) {
          promptText = cmdResult.promptText;
        }
      }

      const link = db.getAntigravityLink(stored.remoteJid);
      const conversationId = link?.conversationId || CONFIG.ANTIGRAVITY_CONVERSATION_ID || '';
      const preferredSender = link?.senderAccount || 'secundaria';

      const wantsAudio = /(audio|nota de voz|voz|contestame en audio|mandame un audio|respondeme en audio|mandame nota de voz|hablado|por audio)/i.test(promptText);


      // Reaccionar de inmediato con ⏳ para dar feedback visual instantáneo en WhatsApp
      if (CONFIG.ENABLE_AUTO_REACTIONS) {
        const participantJid = (rawMessage as any)?.key?.participant || (stored.fromMe ? client.sock?.user?.id : undefined);
        await ReactionService.recordAndReact({
          conversationId,
          targetJid: stored.remoteJid,
          messageId: stored.id,
          participant: participantJid,
          account: preferredSender,
          emoji: '⏳',
        });
      }

      // Encolar mensaje en la ventana de debounce para agrupar ráfagas de fotos/textos
      AntigravityBridgeService.enqueueDebouncedMessage(
        client,
        stored,
        rawMessage,
        promptText,
        imageItems,
        conversationId,
        preferredSender
      );
    } catch (err: any) {
      client.constructor.processingMessageIds?.delete(stored.id);
      console.warn(`[Antigravity Bridge] Bridge request error: ${err.message}`);
    }
  }

  private static enqueueDebouncedMessage(
    client: any,
    stored: StoredMessage,
    rawMessage: any,
    promptText: string,
    images: BufferedMediaImage[],
    conversationId: string,
    preferredSender: string
  ): void {
    const chatJid = stored.remoteJid;
    const wantsAudio = /(audio|nota de voz|voz|contestame en audio|mandame un audio|respondeme en audio|mandame nota de voz|hablado|por audio)/i.test(promptText);

    const item: BufferedMessageItem = {
      stored,
      rawMessage,
      promptText,
      images,
      wantsAudio,
      timestamp: Date.now(),
    };

    let session = AntigravityBridgeService.debounceSessions.get(chatJid);

    // Adaptive delay based on message type:
    // - Audio: 0 ms (dispatch immediately, audios are complete thoughts)
    // - Media: 1200 ms (allows grouping rapid multi-photo bursts)
    // - Text: 1000 ms (fast start, still allows brief multi-line burst)
    let targetDelayMs = AntigravityBridgeService.DEBOUNCE_DELAY_MS;
    if (stored.type === 'audioMessage') {
      targetDelayMs = 0;
    } else if (images.length > 0) {
      targetDelayMs = AntigravityBridgeService.DEBOUNCE_MEDIA_DELAY_MS;
    }

    if (!session) {
      if (targetDelayMs === 0) {
        session = {
          chatJid,
          conversationId,
          preferredSender,
          client,
          items: [item],
          timer: null as any,
          firstTimestamp: Date.now(),
        };
        AntigravityBridgeService.debounceSessions.set(chatJid, session);
        AntigravityBridgeService.dispatchDebouncedSession(chatJid).catch((err) => {
          console.error(`[Antigravity Bridge] Error dispatching immediate session for ${chatJid}:`, err);
        });
        return;
      }

      const timer = setTimeout(() => {
        AntigravityBridgeService.dispatchDebouncedSession(chatJid).catch((err) => {
          console.error(`[Antigravity Bridge] Error dispatching debounced session for ${chatJid}:`, err);
        });
      }, targetDelayMs);

      session = {
        chatJid,
        conversationId,
        preferredSender,
        client,
        items: [item],
        timer,
        firstTimestamp: Date.now(),
      };
      AntigravityBridgeService.debounceSessions.set(chatJid, session);
    } else {
      session.items.push(item);
      if (session.timer) clearTimeout(session.timer);

      const elapsed = Date.now() - session.firstTimestamp;
      if (elapsed >= AntigravityBridgeService.MAX_DEBOUNCE_WAIT_MS) {
        // Tope máximo alcanzado: despachar inmediatamente
        AntigravityBridgeService.dispatchDebouncedSession(chatJid).catch((err) => {
          console.error(`[Antigravity Bridge] Error dispatching max-wait session for ${chatJid}:`, err);
        });
      } else {
        const remainingWait = Math.min(
          targetDelayMs,
          AntigravityBridgeService.MAX_DEBOUNCE_WAIT_MS - elapsed
        );
        session.timer = setTimeout(() => {
          AntigravityBridgeService.dispatchDebouncedSession(chatJid).catch((err) => {
            console.error(`[Antigravity Bridge] Error dispatching debounced session for ${chatJid}:`, err);
          });
        }, remainingWait);
      }
    }
  }

  private static async dispatchDebouncedSession(chatJid: string): Promise<void> {
    const session = AntigravityBridgeService.debounceSessions.get(chatJid);
    if (!session || session.items.length === 0) return;
    AntigravityBridgeService.debounceSessions.delete(chatJid);

    const { conversationId, preferredSender, items } = session;
    const link = db.getAntigravityLink(chatJid);
    const progressEnabled = link ? link.enableProgress !== false : true;

    // Iniciar LiveProgress tracker para la sesión consolidada únicamente si el progreso está habilitado
    if (progressEnabled) {
      LiveProgressService.startTracking({
        conversationId,
        targetJid: chatJid,
        account: preferredSender,
      }).catch((err) => {
        console.warn(`[LiveProgress] Error starting live tracker: ${err.message}`);
      });
    }

    // Unificar textos omitiendo vacíos
    const textParts = items.map((it) => it.promptText.trim()).filter(Boolean);
    let combinedText = textParts.join('\n\n');

    // Recolectar todas las imágenes descargadas
    const allImages: BufferedMediaImage[] = [];
    for (const it of items) {
      for (const img of it.images) {
        allImages.push(img);
      }
    }

    // Si el usuario envió imágenes sin texto ni caption, proveer un prompt natural
    if (allImages.length > 0 && !combinedText) {
      combinedText = allImages.length === 1 ? 'Revisá la imagen adjunta' : `Revisá las ${allImages.length} imágenes adjuntas`;
    }

    const anyWantsAudio = items.some((it) => it.wantsAudio);

    let directive = `[Instrucción del sistema: Enviá todas las respuestas a WhatsApp usando únicamente la tool de MCP whatsapp_send_to_linked_chat (pasando conversationId: "${conversationId}"). No uses whatsapp_send_text para no duplicar envíos]\n[Formato de WhatsApp: Usá formato nativo de WhatsApp. No uses # ni ### para títulos (usá *Negrita* con emojis). Usá *un solo asterisco* para negrita. No uses enlaces markdown [texto](url) (usá texto: url). No uses tablas con pipes | (usá viñetas • o formato tarjeta clave: valor)].`;

    if (!progressEnabled) {
      directive += `\n[Instrucción del sistema: En este grupo están DESACTIVADAS las actualizaciones de progreso. NO envíes mensajes intermedios ni avisos de inicio (como 🚀 o ⏳). Enviá ÚNICAMENTE tu respuesta o informe final una vez completada toda la tarea usando whatsapp_send_to_linked_chat].`;
    }

    if (anyWantsAudio) {
      directive += `\n[El usuario solicitó explícitamente respuesta en audio: enviá la respuesta habitual detallada en texto Y ADEMÁS activá sendVoiceNote: true en whatsapp_send_to_linked_chat con un voiceNoteText que resuma la respuesta en lenguaje hablado natural y conciso (la voz por defecto es Aoede de Gemini, con soporte automático para susurros si el usuario pide susurrar)].`;
    }

    const promptWithDirective = `${combinedText}\n\n${directive}`;

    const imagesPayload = allImages
      .filter((img) => img.base64Data)
      .map((img, idx) => ({
        base64Data: img.base64Data,
        mimeType: img.mimeType,
        caption: img.caption || `Imagen ${idx + 1}`,
        uri: img.filePath,
      }));

    console.log(
      `[Antigravity Bridge] Despachando lote consolidado (${items.length} msgs, ${allImages.length} fotos) de ${chatJid} a conversationId: ${conversationId}`
    );

    const bridgeUrl = `${CONFIG.ANTIGRAVITY_BRIDGE_URL}/v1/chat`;
    const res = await fetch(bridgeUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: `whatsapp-group-${chatJid}`,
        conversationId,
        turns: [{ role: 'user', content: promptWithDirective }],
        images: imagesPayload.length > 0 ? imagesPayload : undefined,
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      console.warn(`[Antigravity Bridge] Bridge returned HTTP ${res.status}: ${errText} (task processing asynchronously via MCP)`);
      return;
    }

    console.log(`[Antigravity Bridge] Lote consolidado despachado con éxito a Antigravity conv ${conversationId}`);
  }

  /**
   * Dispatches an incoming WhatsApp message notification to all Antigravity conversations subscribed to this chat/contact.
   */
  public static async handleSubscriptionsNotification(
    client: any,
    stored: StoredMessage,
    rawMessage: any,
    subscriptions: any[]
  ): Promise<void> {
    if (!subscriptions || subscriptions.length === 0) return;

    try {
      let contentText = stored.text?.trim() || '';

      if (stored.type === 'audioMessage' && CONFIG.GEMINI_API_KEY) {
        const transcript = await client.transcribeAudio(stored.id).catch(() => null);
        if (transcript) {
          contentText = `🎙️ [Audio transcrito]: ${transcript}`;
        } else {
          contentText = '🎙️ [Nota de voz recibida]';
        }
      } else if (stored.type === 'imageMessage') {
        contentText = `📷 [Foto recibida] ${stored.text ? `- ${stored.text}` : ''}`;
      } else if (stored.type === 'documentMessage') {
        contentText = `📄 [Documento recibido] ${stored.text ? `- ${stored.text}` : ''}`;
      }

      const isGroup = stored.remoteJid.endsWith('@g.us');
      const contact = db.getContact(stored.remoteJid);
      const chatTitle = contact?.name || contact?.notify || (isGroup ? 'Grupo' : stored.remoteJid.split('@')[0]);
      const senderName = stored.fromMe ? 'Owner (Tú)' : (stored.pushName || chatTitle);
      const timeStr = new Date(stored.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      for (const sub of subscriptions) {
        if (!sub.isActive) continue;

        const notificationPrompt = `🔔 [Notificación de WhatsApp - Mensaje Nuevo]
👤 De: *${senderName}* (${isGroup ? `en grupo "*${chatTitle}*"` : `chat privado`})
🕒 Hora: ${timeStr}
💬 Chat JID: \`${stored.remoteJid}\`

📝 Contenido:
"${contentText}"

[Instrucción del sistema: Esta conversación está suscrita a los mensajes de "${chatTitle}". Si necesitás responderle, usá explícitamente la tool de MCP whatsapp_send_text enviando el mensaje a "${stored.remoteJid}" desde la cuenta "${sub.senderAccount || 'secundaria'}"]`;

        console.log(`[Antigravity Subscriptions] Notifying conversation ${sub.conversationId} for message from ${stored.remoteJid}`);

        const bridgeUrl = `${CONFIG.ANTIGRAVITY_BRIDGE_URL}/v1/chat`;
        fetch(bridgeUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            channelId: `whatsapp-sub-${stored.remoteJid}`,
            conversationId: sub.conversationId,
            turns: [{ role: 'user', content: notificationPrompt }],
          }),
        }).catch((err) => {
          console.warn(`[Antigravity Subscriptions] Bridge dispatch note: ${err.message}`);
        });
      }
    } catch (err: any) {
      console.warn(`[Antigravity Subscriptions] Error processing subscription notifications: ${err.message}`);
    }
  }

  /**
   * Healthcheck test for Antigravity HTTP Bridge connectivity
   */
  public static async testBridgeHealth(): Promise<{ ok: boolean; status?: number; error?: string }> {
    try {
      const bridgeUrl = `${CONFIG.ANTIGRAVITY_BRIDGE_URL}/v1/chat`;
      const res = await fetch(bridgeUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channelId: 'ping-test',
          conversationId: 'ping-test',
          turns: [{ role: 'user', content: 'ping' }],
        }),
      });
      return { ok: res.ok, status: res.status };
    } catch (err: any) {
      return { ok: false, error: err.message };
    }
  }
}
