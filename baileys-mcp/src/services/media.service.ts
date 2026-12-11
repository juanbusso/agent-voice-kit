import fs from 'node:fs';
import path from 'node:path';
import mime from 'mime-types';
import * as baileys from '@whiskeysockets/baileys';
import { CONFIG } from '../config/env.js';

const { downloadMediaMessage, getContentType } = baileys as any;

export class MediaService {
  /**
   * Resolves a media buffer from URL, base64, or local file path
   */
  public static async resolveMediaBuffer(options: {
    url?: string;
    base64?: string;
    filePath?: string;
  }): Promise<{ buffer: Buffer; mimeType?: string }> {
    if (options.base64) {
      const clean = options.base64.replace(/^data:[^;]+;base64,/, '');
      return { buffer: Buffer.from(clean, 'base64') };
    }

    if (options.filePath) {
      if (!fs.existsSync(options.filePath)) {
        throw new Error(`Local media file not found: ${options.filePath}`);
      }
      const buffer = fs.readFileSync(options.filePath);
      const mimeType = mime.lookup(options.filePath) || undefined;
      return { buffer, mimeType };
    }

    if (options.url) {
      if (options.url.startsWith('http://') || options.url.startsWith('https://')) {
        const res = await fetch(options.url);
        if (!res.ok) throw new Error(`Failed to fetch media from URL: ${res.statusText}`);
        const arrayBuf = await res.arrayBuffer();
        const mimeType = res.headers.get('content-type') || undefined;
        return { buffer: Buffer.from(arrayBuf), mimeType };
      }
      // Check if it's a local path passed as url
      if (fs.existsSync(options.url)) {
        const buffer = fs.readFileSync(options.url);
        const mimeType = mime.lookup(options.url) || undefined;
        return { buffer, mimeType };
      }
    }

    throw new Error('Must provide either url, base64, or filePath');
  }

  /**
   * Downloads a media message from WhatsApp and persists it to disk
   */
  public static async downloadAndSaveMedia(
    rawMessage: any,
    messageId: string
  ): Promise<{ filePath: string; mimeType: string; fileName: string; fileSize: number }> {
    const msgType = getContentType(rawMessage.message);
    const mediaContent = rawMessage.message[msgType];

    const buffer = await downloadMediaMessage(
      rawMessage,
      'buffer',
      {},
      {
        logger: undefined,
        reuploadRequest: () => Promise.resolve({} as any),
      }
    );

    const mimeType = mediaContent?.mimetype || 'application/octet-stream';
    const ext = mime.extension(mimeType) || 'bin';
    const fileName = `${messageId}.${ext}`;
    const filePath = path.join(CONFIG.MEDIA_DIR, fileName);

    fs.writeFileSync(filePath, buffer);

    return {
      filePath,
      mimeType,
      fileName,
      fileSize: buffer.length,
    };
  }
}
