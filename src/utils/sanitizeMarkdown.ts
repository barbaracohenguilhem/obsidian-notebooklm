const ALLOWED_LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:']);

const DANGEROUS_PAIRED_TAG_RE =
  /<(script|style|iframe|svg|object|embed|math|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi;

const HTML_COMMENT_RE = /<!--[\s\S]*?-->/g;

const HTML_TAG_RE =
  /<\/?[a-zA-Z][a-zA-Z0-9-]*(?:\s+(?:[^<>"]|"[^"]*"|'[^']*')*)?\s*\/?>/g;

const UNCLOSED_DANGEROUS_TAG_RE =
  /<(?:script|style|iframe|img|svg|object|embed|link|meta|form|input|video|audio|source|base)\b[^>\n]*/gi;

const SAFE_AUTOLINK_RE = /<((?:https?|mailto):[^\s<>]+)>/gi;
const ANY_SCHEME_AUTOLINK_RE = /<([a-zA-Z][a-zA-Z0-9+.-]*:[^\s<>]+)>/g;

const REF_DEF_LINE_RE =
  /^[ \t]{0,3}\[([^\]]+)\]:[ \t]*<?([^\s>]+)>?(?:[ \t]+(?:"[^"]*"|'[^']*'|\([^)]*\)))?[ \t]*$/;

const BARE_UNSAFE_URI_RE =
  /\b(?:obsidian:\/\/|javascript:|vbscript:|file:\/\/|data:)[^\s<>)\]"']+/gi;

const WIKI_EMBED_SCHEME_RE = /(?:^|[\s|])(?:[a-zA-Z][a-zA-Z0-9+.-]*:|\/\/)/;

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#x([0-9a-fA-F]+);?/g, (_, hex: string) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);?/g, (_, dec: string) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '\t')
    .replace(/&newline;/gi, '\n')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'");
}

function normalizeUrlForSchemeCheck(rawUrl: string): string {
  const trimmed = rawUrl.trim().replace(/^<|>$/g, '');
  const decoded = decodeHtmlEntities(trimmed);
  // Strip ASCII control characters and whitespace that browsers/parsers ignore in schemes
  return decoded.replace(/[\u0000-\u0020\u007f]+/g, '');
}

function extractUrlFromMarkdownDestination(rawDest: string): string {
  const trimmed = rawDest.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    if (closeIdx !== -1) {
      return trimmed.slice(1, closeIdx);
    }
  }
  // Remove optional trailing title ("...", '...', or (...)) without truncating
  // embedded whitespace/control characters used to obfuscate URI schemes.
  return trimmed.replace(/\s+(?:"[^"]*"|'[^']*'|\([^)]*\))\s*$/, '');
}

function isSafeLinkDestination(rawDest: string): boolean {
  const url = extractUrlFromMarkdownDestination(rawDest);
  if (!url) return true;
  const normalized = normalizeUrlForSchemeCheck(url);
  if (!normalized) return true;
  if (normalized.startsWith('//')) return false;

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*:)/.exec(normalized);
  if (!schemeMatch) {
    // Relative path or anchor (#section, ./note.md, etc.)
    return true;
  }
  return ALLOWED_LINK_SCHEMES.has(schemeMatch[1].toLowerCase());
}

function isSafeImageDestination(rawDest: string): boolean {
  const url = extractUrlFromMarkdownDestination(rawDest);
  if (!url) return false;
  const normalized = normalizeUrlForSchemeCheck(url);
  if (!normalized) return false;
  // Block protocol-relative URLs and ANY URI scheme (http:, https:, data:, file:, javascript:, obsidian:, etc.)
  if (normalized.startsWith('//')) return false;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(normalized)) return false;
  return true;
}

function normalizeRefLabel(label: string): string {
  return label.trim().replace(/\s+/g, ' ').toLowerCase();
}

interface TextSegment {
  type: 'code' | 'text';
  content: string;
}

function splitFencedCodeBlocks(markdown: string): TextSegment[] {
  const lines = markdown.split('\n');
  const segments: TextSegment[] = [];
  let currentLines: string[] = [];
  let inFence = false;
  let fenceChar = '';
  let fenceLen = 0;

  for (const line of lines) {
    if (!inFence) {
      const openMatch = /^[ ]{0,3}(`{3,}|~{3,})/.exec(line);
      if (openMatch) {
        if (currentLines.length > 0) {
          segments.push({ type: 'text', content: currentLines.join('\n') });
          currentLines = [];
        }
        inFence = true;
        fenceChar = openMatch[1][0];
        fenceLen = openMatch[1].length;
        currentLines.push(line);
      } else {
        currentLines.push(line);
      }
    } else {
      currentLines.push(line);
      const closeRe = new RegExp(`^[ ]{0,3}${fenceChar}{${fenceLen},}[ \\t]*$`);
      if (closeRe.test(line)) {
        segments.push({ type: 'code', content: currentLines.join('\n') });
        currentLines = [];
        inFence = false;
        fenceChar = '';
        fenceLen = 0;
      }
    }
  }

  if (currentLines.length > 0) {
    segments.push({
      type: inFence ? 'code' : 'text',
      content: currentLines.join('\n'),
    });
  }

  return segments;
}

function extractInlineCodeSpans(text: string): {
  masked: string;
  spans: string[];
  sentinel: string;
} {
  let sentinel = '\uE000IC';
  while (text.includes(sentinel)) {
    sentinel += '_';
  }

  const spans: string[] = [];
  let result = '';
  let i = 0;

  while (i < text.length) {
    if (text[i] === '`') {
      let tickCount = 0;
      while (i + tickCount < text.length && text[i + tickCount] === '`') {
        tickCount++;
      }
      const closingMarker = '`'.repeat(tickCount);
      let closeIdx = text.indexOf(closingMarker, i + tickCount);
      // Ensure closing marker is an exact tickCount run (not part of a longer run)
      while (closeIdx !== -1) {
        const beforeOk = closeIdx === 0 || text[closeIdx - 1] !== '`';
        const afterOk =
          closeIdx + tickCount >= text.length || text[closeIdx + tickCount] !== '`';
        if (beforeOk && afterOk) {
          break;
        }
        closeIdx = text.indexOf(closingMarker, closeIdx + 1);
      }

      if (closeIdx !== -1) {
        const span = text.slice(i, closeIdx + tickCount);
        const token = `${sentinel}${spans.length}\uE001`;
        spans.push(span);
        result += token;
        i = closeIdx + tickCount;
        continue;
      }
    }

    result += text[i];
    i++;
  }

  return { masked: result, spans, sentinel };
}

function restoreInlineCodeSpans(
  text: string,
  spans: string[],
  sentinel: string
): string {
  if (spans.length === 0) return text;
  const escapedSentinel = sentinel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const tokenRe = new RegExp(`${escapedSentinel}(\\d+)\uE001`, 'g');
  return text.replace(tokenRe, (_, idxStr: string) => {
    const idx = Number(idxStr);
    return spans[idx] ?? '';
  });
}

function stripRawHtml(text: string): string {
  let current = text;

  // Preserve safe http(s)/mailto autolinks as plain URLs and strip unsafe scheme autolinks
  current = current.replace(SAFE_AUTOLINK_RE, '$1');
  current = current.replace(ANY_SCHEME_AUTOLINK_RE, '');

  // Strip HTML comments, dangerous paired blocks, and all remaining HTML tags until fixed point
  for (let pass = 0; pass < 10; pass++) {
    const next = current
      .replace(HTML_COMMENT_RE, '')
      .replace(DANGEROUS_PAIRED_TAG_RE, '')
      .replace(HTML_TAG_RE, '')
      .replace(UNCLOSED_DANGEROUS_TAG_RE, '');
    if (next === current) {
      break;
    }
    current = next;
  }

  return current;
}

function findClosingBracket(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    if (text[i] === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (text[i] === '[') {
      depth++;
    } else if (text[i] === ']') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function findClosingParen(text: string, openIdx: number): number {
  let depth = 0;
  let inAngle = false;
  let inQuote: string | null = null;

  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && i + 1 < text.length) {
      i++;
      continue;
    }
    if (inQuote) {
      if (ch === inQuote) {
        inQuote = null;
      }
      continue;
    }
    if (inAngle) {
      if (ch === '>') {
        inAngle = false;
      }
      continue;
    }
    if (ch === '<') {
      inAngle = true;
    } else if (ch === '"' || ch === "'") {
      inQuote = ch;
    } else if (ch === '(') {
      depth++;
    } else if (ch === ')') {
      depth--;
      if (depth === 0) {
        return i;
      }
    }
  }
  return -1;
}

function sanitizeInlineConstructs(
  text: string,
  definedRefLabels: Set<string>,
  imageRefLabels: Set<string>
): string {
  let out = '';
  let i = 0;

  while (i < text.length) {
    // Preserve escaped characters
    if (text[i] === '\\' && i + 1 < text.length) {
      out += text[i] + text[i + 1];
      i += 2;
      continue;
    }

    // Obsidian wiki-embed: ![[...]]
    if (text[i] === '!' && text[i + 1] === '[' && text[i + 2] === '[') {
      const closeWiki = text.indexOf(']]', i + 3);
      if (closeWiki !== -1) {
        const inner = text.slice(i + 3, closeWiki);
        if (WIKI_EMBED_SCHEME_RE.test(decodeHtmlEntities(inner))) {
          // Strip unsafe/external wiki-embed
          i = closeWiki + 2;
          continue;
        }
        out += text.slice(i, closeWiki + 2);
        i = closeWiki + 2;
        continue;
      }
    }

    // Obsidian wiki-link: [[...]]
    if (text[i] === '[' && text[i + 1] === '[') {
      const closeWiki = text.indexOf(']]', i + 2);
      if (closeWiki !== -1) {
        out += text.slice(i, closeWiki + 2);
        i = closeWiki + 2;
        continue;
      }
    }

    // Markdown image: ![alt](dest) or ![alt][ref] or ![alt][] or ![ref]
    if (text[i] === '!' && text[i + 1] === '[') {
      const closeBracket = findClosingBracket(text, i + 1);
      if (closeBracket !== -1) {
        const alt = text.slice(i + 2, closeBracket);
        const afterBracket = closeBracket + 1;

        // Inline image: ![alt](dest)
        if (text[afterBracket] === '(') {
          const closeParen = findClosingParen(text, afterBracket);
          if (closeParen !== -1) {
            const dest = text.slice(afterBracket + 1, closeParen);
            if (isSafeImageDestination(dest)) {
              out += text.slice(i, closeParen + 1);
            } else {
              out += alt;
            }
            i = closeParen + 1;
            continue;
          }
        }

        // Reference-style image: ![alt][ref] or ![alt][]
        if (text[afterBracket] === '[') {
          const closeRef = findClosingBracket(text, afterBracket);
          if (closeRef !== -1) {
            const rawRef = text.slice(afterBracket + 1, closeRef);
            const label = normalizeRefLabel(rawRef || alt);
            if (label) {
              imageRefLabels.add(label);
            }
            out += alt;
            i = closeRef + 1;
            continue;
          }
        }

        // Shortcut reference-style image: ![ref] where [ref]: ... is defined
        const normalizedAlt = normalizeRefLabel(alt);
        if (normalizedAlt && definedRefLabels.has(normalizedAlt)) {
          imageRefLabels.add(normalizedAlt);
          out += alt;
          i = afterBracket;
          continue;
        }
      }
    }

    // Markdown inline link: [text](dest)
    if (text[i] === '[') {
      const closeBracket = findClosingBracket(text, i);
      if (closeBracket !== -1 && text[closeBracket + 1] === '(') {
        const closeParen = findClosingParen(text, closeBracket + 1);
        if (closeParen !== -1) {
          const rawLabel = text.slice(i + 1, closeBracket);
          const sanitizedLabel = sanitizeInlineConstructs(
            rawLabel,
            definedRefLabels,
            imageRefLabels
          );
          const dest = text.slice(closeBracket + 2, closeParen);
          if (isSafeLinkDestination(dest)) {
            out += `[${sanitizedLabel}](${dest})`;
          } else {
            out += sanitizedLabel;
          }
          i = closeParen + 1;
          continue;
        }
      }
    }

    out += text[i];
    i++;
  }

  return out;
}

function sanitizeTextSegment(text: string): string {
  const { masked, spans, sentinel } = extractInlineCodeSpans(text);

  // 1. Collect all reference link definitions so shortcut reference images can be detected
  const definedRefLabels = new Set<string>();
  for (const line of masked.split('\n')) {
    const match = REF_DEF_LINE_RE.exec(line);
    if (match) {
      definedRefLabels.add(normalizeRefLabel(match[1]));
    }
  }

  // 2. Strip raw HTML tags, comments, dangerous blocks, and unsafe autolinks
  let sanitized = stripRawHtml(masked);

  // 3. Sanitize inline images, reference-style images, and unsafe links
  const imageRefLabels = new Set<string>();
  sanitized = sanitizeInlineConstructs(sanitized, definedRefLabels, imageRefLabels);

  // 4. Filter out reference-style image definitions and reference definitions with unsafe schemes
  sanitized = sanitized
    .split('\n')
    .filter((line) => {
      const match = REF_DEF_LINE_RE.exec(line);
      if (!match) return true;
      const label = normalizeRefLabel(match[1]);
      const url = match[2];
      if (imageRefLabels.has(label)) return false;
      if (!isSafeLinkDestination(url)) return false;
      return true;
    })
    .join('\n');

  // 5. Neutralize any bare unsafe URI schemes in plain text
  sanitized = sanitized.replace(BARE_UNSAFE_URI_RE, '');

  return restoreInlineCodeSpans(sanitized, spans, sentinel);
}

/**
 * Sanitizes LLM-generated Markdown locally and synchronously before rendering
 * or saving to the vault. Strips external Markdown images, reference-style
 * image definitions, raw HTML tags, and non-allowlisted URI schemes while
 * preserving safe Markdown formatting, code blocks, Mermaid blocks, and
 * Obsidian wiki-links.
 */
export function sanitizeMarkdown(markdown: string): string {
  if (!markdown) return '';

  const segments = splitFencedCodeBlocks(markdown);
  return segments
    .map((segment) =>
      segment.type === 'code'
        ? segment.content
        : sanitizeTextSegment(segment.content)
    )
    .join('\n');
}
