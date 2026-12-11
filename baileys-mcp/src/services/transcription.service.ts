import { GoogleGenerativeAI } from '@google/generative-ai';
import fs from 'node:fs';
import { CONFIG } from '../config/env.js';
import { db } from '../db/database.js';
import type { StoredMessage } from '../baileys/types.js';

export class TranscriptionService {
  private static genAI: GoogleGenerativeAI | null = null;
  public static processedAudioIds = new Set<string>();
  public static botAudioIds = new Set<string>();

  private static getGenAI(): GoogleGenerativeAI {
    if (!this.genAI) {
      if (!CONFIG.GEMINI_API_KEY) {
        throw new Error('GEMINI_API_KEY is not configured in .env');
      }
      this.genAI = new GoogleGenerativeAI(CONFIG.GEMINI_API_KEY);
    }
    return this.genAI;
  }


  /**
   * Corre un transcriptor local (por ejemplo mlx-whisper) sobre el audio.
   *
   * El comando recibe la ruta de un archivo temporal y escribe la transcripción por stdout. Se borra
   * el temporal siempre, incluso si falla: son notas de voz, no hace falta que queden en disco.
   * Devuelve null ante cualquier problema, para que el llamador pueda caer a la nube.
   */
  private static async transcribeLocal(
    buffer: Buffer,
    mimeType: string,
    cmd: string
  ): Promise<string | null> {
    const { execFile } = await import('node:child_process');
    const { promisify } = await import('node:util');
    const os = await import('node:os');
    const path = await import('node:path');
    const ext = mimeType.includes('mp4') ? '.mp4' : mimeType.includes('mpeg') ? '.mp3' : '.ogg';
    const tmp = path.join(os.tmpdir(), `nota-${Date.now()}${ext}`);
    try {
      fs.writeFileSync(tmp, buffer);
      const { stdout } = await promisify(execFile)(cmd, [tmp], {
        timeout: 120_000,
        maxBuffer: 10 * 1024 * 1024,
      });
      const texto = (stdout || '').trim();
      return texto.length > 0 ? texto : null;
    } catch (err) {
      console.warn('[Transcripción] Falló el transcriptor local:', (err as Error).message);
      return null;
    } finally {
      try { fs.unlinkSync(tmp); } catch { /* el temporal ya no está: da igual */ }
    }
  }

  /**
   * Transcribes an audio buffer with optional intelligent summary
   */
  public static async transcribeBuffer(
    buffer: Buffer,
    mimeType: string,
    options: { withSummary?: boolean } = {}
  ): Promise<string> {
    // Transcriptor local primero: si TRANSCRIBE_CMD apunta a un binario, el audio se transcribe en
    // esta máquina y no sale a ninguna nube. Es más rápido que la API (no hay subida ni ida y vuelta)
    // y las notas de voz sobre sueldos o márgenes no viajan. Si no está configurado, sigue con Gemini.
    const cmd = process.env.TRANSCRIBE_CMD?.trim();
    if (cmd) {
      const local = await this.transcribeLocal(buffer, mimeType, cmd);
      if (local) return local;
      console.warn('[Transcripción] El transcriptor local no devolvió texto; sigo con Gemini.');
    }
    const genAI = this.getGenAI();
    const model = genAI.getGenerativeModel({ model: 'gemini-2.5-flash' });

    let prompt = 'Transcribe this WhatsApp audio voice note accurately in Spanish/original language. Return only the transcription.';

    if (options.withSummary) {
      prompt = `Transcribe this WhatsApp voice note in its original language (Spanish).
If the audio is short and simple (less than ~25-30 words or a single quick sentence), provide ONLY the literal transcription with NO headers or summaries.
If the audio is long, contains multiple ideas, instructions, lists or is complex:
Start with:
📌 *Resumen:*
(A concise bulleted or 2-line summary of key points/decisions/tasks)

Then provide:
📝 *Transcripción Literal:*
(The exact word-for-word transcription)`;
    }

    const response = await model.generateContent([
      {
        inlineData: {
          data: buffer.toString('base64'),
          mimeType: mimeType.split(';')[0],
        },
      },
      prompt,
    ]);

    return response.response.text().trim();
  }

  /**
   * Transcribes a downloaded audio message from disk
   */
  public static async transcribeMessage(
    filePath: string,
    mimeType: string,
    messageId?: string,
    options: { withSummary?: boolean } = {}
  ): Promise<string> {
    const buffer = fs.readFileSync(filePath);
    const transcript = await this.transcribeBuffer(buffer, mimeType, options);

    if (transcript && messageId) {
      db.updateMessageText(messageId, `[Audio transcript]: ${transcript}`);
    }

    return transcript;
  }

  /**
   * Processes an incoming/outgoing audio note, generates smart transcription,
   * and forwards it with quoted reply to the dedicated transcription group.
   */
  public static async handleAudioTranscriptionAndForward(
    client: any,
    stored: StoredMessage,
    rawMsg: any
  ): Promise<void> {
    if (!CONFIG.TRANSCRIPTION_GROUP_JID || !CONFIG.GEMINI_API_KEY) return;
    if (stored.remoteJid === CONFIG.TRANSCRIPTION_GROUP_JID) return;

    // Ignore audio notes sent by owner (outgoing)
    const participantJid = rawMsg?.key?.participant || (stored as any).participant || (stored.fromMe ? client.sock?.user?.id || '' : stored.remoteJid);
    const ownerPhone = process.env.OWNER_PHONE || '';
    const ownerLid = process.env.OWNER_LID || '';
    const isSenderOwner = (stored.fromMe && client.sessionId === 'default') ||
      stored.fromMe ||
      rawMsg?.key?.fromMe ||
      (ownerPhone ? participantJid.includes(ownerPhone) : false) ||
      (ownerLid ? participantJid.includes(ownerLid) : false);
    if (isSenderOwner) {
      console.log(`[Audio Transcriber] Skipping auto-transcription for outgoing audio: ${stored.id}`);
      return;
    }

    // Ignore bot's own synthesized voice notes from Antigravity / Baileys
    if (
      this.botAudioIds.has(stored.id) ||
      client.botMessageIds?.has(stored.id) ||
      client.constructor?.globalBotMessageIds?.has(stored.id) ||
      (stored.fromMe && client.sessionId === 'secundaria')
    ) {
      console.log(`[Audio Transcriber] Skipping auto-transcription for bot-generated voice note: ${stored.id}`);
      return;
    }

    // Prevent duplicate processing across multiple account socket sessions
    if (this.processedAudioIds.has(stored.id)) {
      return;
    }
    this.processedAudioIds.add(stored.id);

    // Keep set bounded to prevent memory growth
    if (this.processedAudioIds.size > 5000) {
      const firstEntries = Array.from(this.processedAudioIds).slice(0, 1000);
      for (const id of firstEntries) this.processedAudioIds.delete(id);
    }
    if (this.botAudioIds.size > 5000) {
      const firstEntries = Array.from(this.botAudioIds).slice(0, 1000);
      for (const id of firstEntries) this.botAudioIds.delete(id);
    }

    try {
      const downloaded = await client.downloadMedia(stored.id);
      const transcript = await this.transcribeMessage(
        downloaded.filePath,
        downloaded.mimeType,
        stored.id,
        { withSummary: true }
      );

      if (!transcript) return;

      const isGroup = stored.remoteJid.endsWith('@g.us');
      const contact = db.getContact(stored.remoteJid);
      const chatTitle = contact?.name || contact?.notify || (isGroup ? 'Grupo' : stored.remoteJid.split('@')[0]);
      const senderName = stored.fromMe ? 'Owner (Tú)' : (stored.pushName || chatTitle);
      const contextLabel = isGroup ? `en grupo *${chatTitle}*` : `con *${chatTitle}*`;
      const timeStr = new Date(stored.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

      let formattedBody = '';
      if (transcript.includes('📌 *Resumen:*') || transcript.includes('*Transcripción Literal:*')) {
        formattedBody = transcript;
      } else {
        formattedBody = `📝 "${transcript}"`;
      }

      const text = `🎙️ *Nota de Voz* (${timeStr})\n👤 *${senderName}* ${contextLabel}\n\n${formattedBody}`;

      const quotedPayload = {
        key: {
          remoteJid: stored.remoteJid,
          id: stored.id,
          fromMe: stored.fromMe,
          participant: rawMsg.key?.participant || (isGroup ? stored.remoteJid : undefined),
        },
        message: rawMsg.message,
      };

      // Send via Olivia Busso (secundaria) if connected
      let senderClient = client;
      if (client.constructor.sessionManager) {
        try {
          const sec = client.constructor.sessionManager.getSession('secundaria');
          if (sec && sec.getStatus().isConnected) {
            senderClient = sec;
          }
        } catch {}
      }

      await senderClient.sendQuotedText(CONFIG.TRANSCRIPTION_GROUP_JID, text, quotedPayload);
      console.log(`[Audio Transcriber] Forwarded audio transcript for message ${stored.id} to transcription group`);
    } catch (err: any) {
      console.error('[Audio Transcriber] Error forwarding transcript to group:', err?.message || err);
    }
  }
}
