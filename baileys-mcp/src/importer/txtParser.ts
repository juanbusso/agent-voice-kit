import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { StoredMessage } from '../baileys/types.js';

export interface ParsedWhatsAppChat {
  chatName: string;
  targetJid: string;
  messages: StoredMessage[];
  totalParsed: number;
}

export interface ParseChatOptions {
  filePath?: string;
  rawText?: string;
  chatName?: string;
  targetJid?: string;
  myNames?: string[]; // Names that correspond to "me" (e.g. ['Tú', 'You', 'Juan'])
}

/**
 * Generates a deterministic message ID from chat, sender, timestamp and text
 * so that re-importing the same chat never duplicates records.
 */
function createDeterministicId(targetJid: string, timestamp: number, sender: string, text: string, seq = 0): string {
  const hash = crypto
    .createHash('sha256')
    .update(`${targetJid}|${timestamp}|${sender}|${text.trim()}|${seq}`)
    .digest('hex')
    .substring(0, 16);
  return seq === 0 ? `import_${timestamp}_${hash}` : `import_${timestamp}_${hash}_${seq}`;
}

/**
 * Parses exported WhatsApp chat .txt files (iOS, Android, Spanish, English).
 */
export function parseWhatsAppTxt(options: ParseChatOptions): ParsedWhatsAppChat {
  let content = options.rawText || '';

  if (options.filePath) {
    if (!fs.existsSync(options.filePath)) {
      throw new Error(`File not found: ${options.filePath}`);
    }
    content = fs.readFileSync(options.filePath, 'utf-8');
  }

  // Remove BOM and clean carriage returns
  content = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  const lines = content.split('\n');

  // Determine chat name from file name if not provided
  let chatName = options.chatName;
  if (!chatName && options.filePath) {
    const baseName = path.basename(options.filePath, path.extname(options.filePath));
    chatName = baseName
      .replace(/^Chat de WhatsApp con\s*/i, '')
      .replace(/^WhatsApp Chat with\s*/i, '')
      .replace(/^_chat$/i, 'Chat Exportado');
  }
  chatName = chatName || 'Chat Exportado';

  const targetJid =
    options.targetJid ||
    (chatName.replace(/\D/g, '').length >= 8
      ? `${chatName.replace(/\D/g, '')}@s.whatsapp.net`
      : `${chatName.toLowerCase().replace(/\s+/g, '_')}@s.whatsapp.net`);

  const myNames = new Set(
    (options.myNames || ['tú', 'tu', 'you', 'yo', 'me']).map((n) => n.toLowerCase())
  );

  const rawMessages: { dateStr: string; timeStr: string; sender: string; text: string }[] = [];
  let currentRaw: { dateStr: string; timeStr: string; sender: string; text: string } | null = null;

  // Regex patterns for WhatsApp timestamps
  // Pattern 1: iOS [DD/MM/YY(YY), HH:mm:ss] or [DD/MM/YY(YY), HH:mm:ss a.m./p.m.] Sender: Message
  const iosRegex = /^\[(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?)\]\s*([^:]+?):\s*(.*)$/i;

  // Pattern 2: Android DD/MM/YY(YY) [,] HH:mm - Sender: Message
  const androidRegex = /^(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s*(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]\.?\s*m\.?)?)\s*-\s*([^:]+?):\s*(.*)$/i;

  // System message patterns (no sender colon)
  const iosSystemRegex = /^\[(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s*(\d{1,2}:\d{2}(?::\d{2})?)\]\s*(.*)$/i;
  const androidSystemRegex = /^(\d{1,2}\/\d{1,2}\/\d{2,4}),?\s*(\d{1,2}:\d{2}(?::\d{2})?)\s*-\s*(.*)$/i;

  function parseDate(dateStr: string, timeStr: string): number {
    try {
      const dateParts = dateStr.split('/').map(Number);
      let day = dateParts[0];
      let month = dateParts[1] - 1; // 0-indexed
      let year = dateParts[2];
      if (year < 100) {
        year += year < 70 ? 2000 : 1900;
      }

      let isPm = false;
      let isAm = false;
      const lowerTime = timeStr.toLowerCase();
      if (lowerTime.includes('p') || lowerTime.includes('pm')) isPm = true;
      if (lowerTime.includes('a') || lowerTime.includes('am')) isAm = true;

      const cleanTime = timeStr.replace(/[^0-9:]/g, '');
      const timeParts = cleanTime.split(':').map(Number);
      let hours = timeParts[0] || 0;
      const minutes = timeParts[1] || 0;
      const seconds = timeParts[2] || 0;

      if (isPm && hours < 12) hours += 12;
      if (isAm && hours === 12) hours = 0;

      const dateObj = new Date(year, month, day, hours, minutes, seconds);
      return dateObj.getTime() || Date.now();
    } catch {
      return Date.now();
    }
  }

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;

    const match = line.match(iosRegex) || line.match(androidRegex);

    if (match) {
      if (currentRaw) {
        rawMessages.push(currentRaw);
      }

      currentRaw = {
        dateStr: match[1],
        timeStr: match[2],
        sender: match[3].trim(),
        text: match[4],
      };
    } else {
      const sysMatch = line.match(iosSystemRegex) || line.match(androidSystemRegex);
      if (sysMatch && !line.includes(':')) {
        if (currentRaw) {
          rawMessages.push(currentRaw);
          currentRaw = null;
        }
        continue;
      }

      if (currentRaw) {
        currentRaw.text = `${currentRaw.text}\n${line}`;
      }
    }
  }

  if (currentRaw) {
    rawMessages.push(currentRaw);
  }

  const occurrenceCount = new Map<string, number>();
  const messages: StoredMessage[] = rawMessages.map((r) => {
    const timestamp = parseDate(r.dateStr, r.timeStr);
    const fromMe = myNames.has(r.sender.toLowerCase());
    const baseKey = `${targetJid}|${timestamp}|${r.sender}|${r.text.trim()}`;
    const seq = occurrenceCount.get(baseKey) || 0;
    occurrenceCount.set(baseKey, seq + 1);
    const id = createDeterministicId(targetJid, timestamp, r.sender, r.text, seq);

    return {
      id,
      remoteJid: targetJid,
      fromMe,
      pushName: r.sender,
      text: r.text,
      timestamp,
      type: 'conversation',
      status: 'IMPORTED',
    };
  });

  return {
    chatName,
    targetJid,
    messages,
    totalParsed: messages.length,
  };
}
