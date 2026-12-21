// ==========================================
// UTF-8 MOJIBAKE REPAIR & HTML ENTITY DECODER
// Preserves valid Japanese / CJK / Unicode characters while fixing garbled Latin-1 mojibake
// ==========================================

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  times: '×',
  eacute: 'é',
  Eacute: 'É',
  ouml: 'ö',
  uuml: 'ü',
  auml: 'ä',
  ntilde: 'ñ',
};

export function decodeHtmlEntities(input: string): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 ? String.fromCodePoint(code) : _;
    })
    .replace(/&([a-zA-Z]+);/g, (full, name) => NAMED_ENTITIES[name] ?? full);
}

/**
 * Repairs classic UTF-8-decoded-as-Latin1 mojibake (e.g. "é²æã®å·¨äºº" -> "進撃の巨人",
 * "â€™" -> "’", "ã¯" -> "は") ONLY when the decoded string is cleaner valid UTF-8 without U+FFFD replacement chars.
 */
export function repairMojibake(input: string): string {
  if (!input || typeof input !== 'string') return '';
  // Heuristic trigger: sequences typical of UTF-8 bytes interpreted as ISO-8859-1 / Windows-1252
  const looksGarbled = /[ÃÂãåæçéèêëìíîïðñòóôõö÷øùúûüýþÿ][\u0080-\u00BF]|â[\u0080-\u00BF]{2}/u.test(input);
  if (!looksGarbled) return input;

  try {
    // Re-encode char codes <= 0xFF as bytes and decode cleanly as UTF-8
    const bytes = new Uint8Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i);
      if (code > 0xff) {
        return input;
      }
      bytes[i] = code;
    }
    const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!decoded || decoded.includes('\uFFFD')) return input;
    return decoded;
  } catch {
    return input;
  }
}

export function cleanMetadataText(input?: string | null): string {
  if (typeof input !== 'string') return '';
  const repaired = repairMojibake(input);
  const decoded = decodeHtmlEntities(repaired);
  return decoded.replace(/\s+/g, ' ').trim();
}

export function sanitizeTitleText(input?: string | null): string {
  if (typeof input !== 'string') return '';
  return cleanMetadataText(input)
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim();
}

export function sanitizeSynopsisText(input?: string | null): string {
  if (typeof input !== 'string') return '';
  return cleanMetadataText(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
