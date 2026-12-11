/**
 * Formatter and chunking service for optimal WhatsApp mobile rendering.
 * Conforms to the WhatsApp formatting standard:
 * - Single asterisk bold (*text*)
 * - Underscore italics (_text_)
 * - Emojis for headings (no # or ###)
 * - Unicode bullet (• ) for lists
 * - Clean URLs without markdown brackets
 * - Key-value card rendering for markdown tables
 * - Safe chunking under 3800 chars with pagination
 */

export class FormatterService {
  /**
   * Converts markdown formatted text into native WhatsApp style.
   */
  public static formatToWhatsApp(text: string): string {
    return WhatsAppFormatter.format(text);
  }

  public static chunkMessage(text: string, maxChunkSize = 3600): string[] {
    return WhatsAppFormatter.chunk(text, maxChunkSize);
  }
}

export class WhatsAppFormatter {
  public static format(text: string): string {
    if (!text) return '';

    let formatted = text;

    // 1. Convert markdown tables into card format
    formatted = this.convertMarkdownTables(formatted);

    // 2. Convert markdown headers to styled bullet headings
    // e.g. "### Subtitle" -> "🔹 *Subtitle*"
    formatted = formatted.replace(/^###+\s+(.+)$/gm, '🔹 *$1*');
    // e.g. "## Title" or "# Title" -> "📌 *Title*"
    formatted = formatted.replace(/^#+\s+(.+)$/gm, '📌 *$1*');

    // 3. Convert bold syntax: **bold** or __bold__ -> *bold*
    formatted = formatted.replace(/\*\*([^*\n]+)\*\*/g, '*$1*');
    formatted = formatted.replace(/__([^_\n]+)__/g, '*$1*');

    // 4. Convert strikethrough: ~~text~~ -> ~text~
    formatted = formatted.replace(/~~([^~\n]+)~~/g, '~$1~');

    // 5. Convert markdown links: [Title](https://...) -> Title: https://...
    formatted = formatted.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1: $2');

    // 6. Convert markdown bullets to unicode bullet point: "* item" or "- item" -> "• item"
    formatted = formatted.replace(/^[\*\-\+]\s+(.+)$/gm, '• $1');

    // 7. Convert horizontal dividers: "---" or "***" -> aesthetic separator
    formatted = formatted.replace(/^[\-\*\_]{3,}$/gm, '────────────────────');

    return formatted;
  }

  /**
   * Converts markdown tables with pipes into clean card / key-value lists.
   */
  private static convertMarkdownTables(text: string): string {
    const lines = text.split('\n');
    const result: string[] = [];
    let inTable = false;
    let tableHeaders: string[] = [];
    let tableRows: string[][] = [];

    const flushTable = () => {
      if (tableHeaders.length > 0 && tableRows.length > 0) {
        result.push('────────────────────');
        for (const row of tableRows) {
          const firstCol = row[0] || '';
          result.push(`🔹 *${firstCol}*`);
          for (let i = 1; i < row.length; i++) {
            const header = tableHeaders[i] || `Columna ${i + 1}`;
            const val = row[i] || '-';
            result.push(`   └ *${header}:* ${val}`);
          }
          result.push('');
        }
        result.push('────────────────────');
      }
      inTable = false;
      tableHeaders = [];
      tableRows = [];
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]?.trim() || '';
      const isPipeRow = line.startsWith('|') && line.endsWith('|') && line.length > 2;

      if (isPipeRow) {
        const cells = line
          .slice(1, -1)
          .split('|')
          .map((c) => c.trim());

        // Check if this is the separator row | --- | --- |
        const isSeparator = cells.every((c) => /^:?-+:?$/.test(c));

        if (!inTable) {
          // First row of table is header
          inTable = true;
          tableHeaders = cells;
        } else if (isSeparator) {
          // Ignore separator row
          continue;
        } else {
          // Regular data row
          tableRows.push(cells);
        }
      } else {
        if (inTable) {
          flushTable();
        }
        result.push(lines[i] || '');
      }
    }

    if (inTable) {
      flushTable();
    }

    return result.join('\n');
  }

  /**
   * Splits a long formatted text into safe chunks under maxChunkSize (default 3600 chars),
   * preserving paragraph and line boundaries, and adding pagination markers if split.
   */
  public static chunkMessage(text: string, maxChunkSize = 3600): string[] {
    if (!text || text.length <= maxChunkSize) {
      return [text || ''];
    }

    const rawChunks: string[] = [];
    const paragraphs = text.split(/\n\n+/);
    let currentChunk = '';

    for (const paragraph of paragraphs) {
      if ((currentChunk + '\n\n' + paragraph).length <= maxChunkSize) {
        currentChunk = currentChunk ? currentChunk + '\n\n' + paragraph : paragraph;
      } else {
        if (currentChunk) {
          rawChunks.push(currentChunk.trim());
          currentChunk = '';
        }

        // If a single paragraph is larger than maxChunkSize, split by lines
        if (paragraph.length > maxChunkSize) {
          const lines = paragraph.split('\n');
          for (const line of lines) {
            if ((currentChunk + '\n' + line).length <= maxChunkSize) {
              currentChunk = currentChunk ? currentChunk + '\n' + line : line;
            } else {
              if (currentChunk) {
                rawChunks.push(currentChunk.trim());
                currentChunk = '';
              }
              // If a single line is still larger than maxChunkSize, hard split
              if (line.length > maxChunkSize) {
                let remaining = line;
                while (remaining.length > 0) {
                  rawChunks.push(remaining.slice(0, maxChunkSize));
                  remaining = remaining.slice(maxChunkSize);
                }
              } else {
                currentChunk = line;
              }
            }
          }
        } else {
          currentChunk = paragraph;
        }
      }
    }

    if (currentChunk.trim()) {
      rawChunks.push(currentChunk.trim());
    }

    if (rawChunks.length <= 1) {
      return rawChunks;
    }

    // Add pagination prefix: "[1/3]\n\n..."
    const total = rawChunks.length;
    return rawChunks.map((chunk, idx) => `*[Parte ${idx + 1}/${total}]*\n\n${chunk}`);
  }

  public static chunk(text: string, maxChunkSize = 3600): string[] {
    return this.chunkMessage(text, maxChunkSize);
  }
}
