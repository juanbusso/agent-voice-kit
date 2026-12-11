import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';
import { promisify } from 'node:util';
import { MsEdgeTTS, OUTPUT_FORMAT } from 'msedge-tts';
import { CONFIG } from '../config/env.js';

const execAsync = promisify(exec);

export class TtsService {
  private static defaultVoice = process.env.TTS_VOICE || 'gemini:Aoede';

  public static getDefaultVoice(): string {
    return this.defaultVoice;
  }

  public static setDefaultVoice(voice: string): void {
    this.defaultVoice = voice;
    process.env.TTS_VOICE = voice;
  }

  /**
   * Cleans markdown and technical formatting to produce natural spoken speech.
   */
  public static cleanTextForSpeech(text: string): string {
    if (!text) return '';

    return text
      // Remove code blocks
      .replace(/```[\s\S]*?```/g, ' [bloque de código omitido] ')
      // Inline code
      .replace(/`([^`]+)`/g, '$1')
      // Markdown links: [title](url) -> title
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      // Remove URLs
      .replace(/https?:\/\/\S+/g, '')
      // Bold/Italic: **text** or *text* or _text_
      .replace(/[*_~]+/g, '')
      // Headers: # Header -> Header
      .replace(/^#{1,6}\s+/gm, '')
      // Bullet points: * or -
      .replace(/^[\s*•-]+/gm, '')
      // Remove multiple whitespace/newlines
      .replace(/\n+/g, '. ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Synthesizes audio using ElevenLabs API.
   */
  public static async synthesizeWithElevenLabs(
    text: string,
    voiceId = 'JBFqnCBsd6RMkjVDRZzb'
  ): Promise<{ buffer: Buffer; mimetype: string }> {
    const apiKey = CONFIG.ELEVENLABS_API_KEY || process.env.ELEVENLABS_API_KEY;
    if (!apiKey) throw new Error('ELEVENLABS_API_KEY not configured');

    const url = `https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'xi-api-key': apiKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        text,
        model_id: 'eleven_multilingual_v2',
        voice_settings: {
          stability: 0.5,
          similarity_boost: 0.8,
        },
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`ElevenLabs API error (${res.status}): ${errText}`);
    }

    const mp3Buf = Buffer.from(await res.arrayBuffer());
    const tempId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const tempMp3 = path.join(os.tmpdir(), `eleven_${tempId}.mp3`);
    const tempOgg = path.join(os.tmpdir(), `eleven_${tempId}.ogg`);

    await fs.promises.writeFile(tempMp3, mp3Buf);
    try {
      const ffmpegPath = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
      await execAsync(`"${ffmpegPath}" -y -i "${tempMp3}" -c:a libopus -b:a 32k "${tempOgg}"`);
      const oggBuf = await fs.promises.readFile(tempOgg);
      return {
        buffer: oggBuf,
        mimetype: 'audio/ogg; codecs=opus',
      };
    } finally {
      fs.promises.unlink(tempMp3).catch(() => {});
      fs.promises.unlink(tempOgg).catch(() => {});
    }
  }

  /**
   * Synthesizes audio using Google Gemini 2.5 Flash Native Audio.
   * Supports natural expressive speech and breathy whisper mode.
   */
  public static async synthesizeWithGemini(
    text: string,
    voiceName = 'Aoede',
    forceWhisper = false
  ): Promise<{ buffer: Buffer; mimetype: string }> {
    const apiKey = CONFIG.GEMINI_API_KEY || process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY not configured');

    const isWhisper =
      forceWhisper ||
      voiceName?.toLowerCase().includes('whisper') ||
      /susurr[aoeóá]|en un susurro|whisper/i.test(text);

    // Clean stage directions like "[susurrando]" or "(susurrando)" or "susurrando:"
    let cleanSpokenText = text
      .replace(/^\[?\s*susurr(?:o|ando|á)\s*\]?:?\s*/i, '')
      .replace(/^\(?\s*susurr(?:o|ando|á)\s*\)?:?\s*/i, '')
      .trim();
    if (!cleanSpokenText) cleanSpokenText = text;

    let targetVoice = voiceName.replace(/:whisper/i, '').trim();
    if (!targetVoice || targetVoice === 'gemini' || targetVoice === 'whisper') {
      targetVoice = 'Aoede';
    }

    const promptText = isWhisper
      ? `Whisper in a quiet, breathy, gentle whisper in Spanish: "${cleanSpokenText}"`
      : `Read: "${cleanSpokenText}"`;

    const model = 'gemini-2.5-flash-preview-tts';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;

    const body = JSON.stringify({
      contents: [{ parts: [{ text: promptText }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: targetVoice,
            },
          },
        },
      },
    });

    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Gemini Audio API error (${res.status}): ${errText}`);
    }

    const json = (await res.json()) as any;
    const part = json.candidates?.[0]?.content?.parts?.[0];
    if (!part?.inlineData?.data) {
      throw new Error('No audio data in Gemini response');
    }

    const pcmBuf = Buffer.from(part.inlineData.data, 'base64');
    const tempId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const tempPcm = path.join(os.tmpdir(), `gemini_${tempId}.pcm`);
    const tempOgg = path.join(os.tmpdir(), `gemini_${tempId}.ogg`);

    await fs.promises.writeFile(tempPcm, pcmBuf);
    try {
      const ffmpegPath = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
      await execAsync(`"${ffmpegPath}" -y -f s16le -ar 24000 -ac 1 -i "${tempPcm}" -c:a libopus -b:a 32k "${tempOgg}"`);
      const oggBuf = await fs.promises.readFile(tempOgg);
      return {
        buffer: oggBuf,
        mimetype: 'audio/ogg; codecs=opus',
      };
    } finally {
      fs.promises.unlink(tempPcm).catch(() => {});
      fs.promises.unlink(tempOgg).catch(() => {});
    }
  }

  /**
   * Synthesizes text into an OGG Opus buffer formatted for WhatsApp Voice Notes (PTT).
   * Engine priority: Gemini (Aoede default) -> Edge TTS (es-UY-MateoNeural) -> macOS say.
   * Explicit overrides: elevenlabs, elevenlabs:<voiceId>, whisper, gemini:<voice>, etc.
   */
  public static async synthesizeVoiceNote(
    text: string,
    voice: string = TtsService.defaultVoice
  ): Promise<{ buffer: Buffer; mimetype: string }> {
    const cleanText = this.cleanTextForSpeech(text);
    if (!cleanText) {
      throw new Error('Text is empty after cleaning for speech');
    }

    const chosenVoice = voice || TtsService.defaultVoice;

    // 1. ElevenLabs (if explicitly requested or configured)
    if (chosenVoice.startsWith('elevenlabs') || (process.env.TTS_PROVIDER === 'elevenlabs' && !voice)) {
      const voiceId = chosenVoice.startsWith('elevenlabs:')
        ? chosenVoice.split(':')[1]
        : (process.env.ELEVENLABS_VOICE_ID || 'JBFqnCBsd6RMkjVDRZzb');
      try {
        return await this.synthesizeWithElevenLabs(cleanText, voiceId);
      } catch (err: any) {
        console.warn(`[TtsService] ElevenLabs audio failed (${err.message}), falling back to Gemini/Edge...`);
      }
    }

    // 2. Google Gemini 2.5 Flash Native TTS (Default: Aoede, supports Whisper)
    const isEdgeSpecific = chosenVoice.includes('Neural') || chosenVoice.startsWith('say:');
    if (!isEdgeSpecific || chosenVoice.startsWith('gemini') || chosenVoice === 'whisper') {
      let voiceName = 'Aoede';
      if (chosenVoice.startsWith('gemini:')) {
        voiceName = chosenVoice.split(':')[1] || 'Aoede';
      } else if (['Aoede', 'Kore', 'Fenrir', 'Puck', 'Charon'].some((v) => chosenVoice.toLowerCase().includes(v.toLowerCase()))) {
        voiceName = chosenVoice;
      }
      try {
        return await this.synthesizeWithGemini(cleanText, voiceName);
      } catch (err: any) {
        console.warn(`[TtsService] Gemini audio failed (${err.message}), falling back to Edge TTS...`);
      }
    }

    const edgeVoice = chosenVoice.includes('Neural') ? chosenVoice : 'es-UY-MateoNeural';
    const tempId = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const tempMp3 = path.join(os.tmpdir(), `tts_${tempId}.mp3`);
    const tempOgg = path.join(os.tmpdir(), `tts_${tempId}.ogg`);

    try {
      // 1. Synthesize MP3 using msedge-tts with slight natural pacing (-4% rate)
      const tts = new MsEdgeTTS();
      await tts.setMetadata(edgeVoice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3);
      const { audioStream } = tts.toStream(cleanText, { rate: '-4%' });

      const chunks: Buffer[] = [];
      await new Promise<void>((resolve, reject) => {
        audioStream.on('data', (chunk: Buffer) => chunks.push(chunk));
        audioStream.on('end', () => resolve());
        audioStream.on('error', (err: any) => reject(err));
      });

      const mp3Buf = Buffer.concat(chunks);
      await fs.promises.writeFile(tempMp3, mp3Buf);

      // 2. Convert to OGG Opus via ffmpeg
      const ffmpegPath = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
      await execAsync(`"${ffmpegPath}" -y -i "${tempMp3}" -c:a libopus -b:a 32k -vbr on "${tempOgg}"`);

      const oggBuf = await fs.promises.readFile(tempOgg);
      return {
        buffer: oggBuf,
        mimetype: 'audio/ogg; codecs=opus',
      };
    } catch (err: any) {
      console.warn(`[TtsService] MsEdgeTTS failed (${err.message}), attempting macOS say fallback...`);
      return this.synthesizeWithMacFallback(cleanText, tempOgg);
    } finally {
      // Cleanup temp files
      fs.promises.unlink(tempMp3).catch(() => {});
      fs.promises.unlink(tempOgg).catch(() => {});
    }
  }

  /**
   * Fallback using macOS built-in say command if offline
   */
  private static async synthesizeWithMacFallback(
    text: string,
    outputOgg: string
  ): Promise<{ buffer: Buffer; mimetype: string }> {
    const tempAiff = outputOgg.replace(/\.ogg$/, '.aiff');
    try {
      const ffmpegPath = fs.existsSync('/opt/homebrew/bin/ffmpeg') ? '/opt/homebrew/bin/ffmpeg' : 'ffmpeg';
      await execAsync(`say -v "Diego" -o "${tempAiff}" "${text.replace(/"/g, '\\"')}" || say -o "${tempAiff}" "${text.replace(/"/g, '\\"')}"`);
      await execAsync(`"${ffmpegPath}" -y -i "${tempAiff}" -c:a libopus -b:a 32k "${outputOgg}"`);
      const oggBuf = await fs.promises.readFile(outputOgg);
      return {
        buffer: oggBuf,
        mimetype: 'audio/ogg; codecs=opus',
      };
    } finally {
      fs.promises.unlink(tempAiff).catch(() => {});
    }
  }
}
