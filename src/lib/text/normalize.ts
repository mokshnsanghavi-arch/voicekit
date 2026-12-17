/**
 * Text tidying shared by every input type. All functions are pure and
 * deterministic so they can be unit tested.
 */

const LIGATURES: Record<string, string> = {
  'ﬀ': 'ff',
  'ﬁ': 'fi',
  'ﬂ': 'fl',
  'ﬃ': 'ffi',
  'ﬄ': 'ffl',
  'ﬅ': 'st',
  'ﬆ': 'st',
};

/** Characters at the start of a line that mean "this is a list item". */
/** A numbered list item: "1. ", "2) ", "10. ". */
export const NUMBERED_RE = /^[ \t]*\d{1,3}[.)][ \t]+\S/;

export const BULLET_RE = /^[ \t]*[•◦▪▫‣⁃●○■□►▸➢➤✓✔∙·*–—-][ \t]+/;

/**
 * Normalise characters: ligatures, odd spaces, invisible characters, quote
 * marks and dashes. Keeps line breaks.
 */
export function normalizeChars(text: string): string {
  return (
    text
      .normalize('NFC')
      .replace(/[ﬀ-ﬆ]/g, (c) => LIGATURES[c] ?? c)
      // Invisible characters (zero-width space/joiners except ZWJ/ZWNJ used by Indic scripts, BOM, soft hyphen handled later)
      .replace(/[​⁠﻿]/g, '')
      // All the space-like characters become a plain space.
      .replace(/[   -   　\t]/g, ' ')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u2028\u2029]/g, '\n')
      // Quote marks: curly, low-9, guillemets, primes and backticks become plain quotes.
      .replace(/[“”„‟″«»]/g, '"')
      .replace(/[‘’‚‛′‹›]/g, "'")
      .replace(/``|''/g, '"')
      .replace(/`/g, "'")
      .replace(/…/g, '...')
      // Dashes used as punctuation get spaces so they're read as a pause.
      .replace(/\s*[—―]\s*/g, ' — ')
      .replace(/(\S)\s+[–]\s+(\S)/g, '$1 — $2')
  );
}

/** Strip list bullets and make sure each list item ends with punctuation so it's read as its own phrase. */
export function tidyBullets(text: string): string {
  return text
    .split('\n')
    .map((line) => {
      // Numbered items ("1. Plug it in") keep their number but end as their own phrase.
      if (NUMBERED_RE.test(line)) {
        const item = line.trim();
        return /[.!?:;,…"')\]]$/.test(item) ? item : `${item}.`;
      }
      if (!BULLET_RE.test(line) || /^\s*-{2,}/.test(line)) return line;
      let item = line.replace(BULLET_RE, '').trim();
      if (item && !/[.!?:;,…"')\]]$/.test(item)) item += '.';
      return item;
    })
    .join('\n');
}

/** Collapse runs of spaces, trim lines, and collapse 3+ newlines into a paragraph break. */
export function tidyWhitespace(text: string): string {
  return text
    .split('\n')
    .map((l) => l.replace(/ {2,}/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

const TERMINAL = /[.!?:;"')\]…।॥]$/;

/**
 * Join a word broken across lines with a hyphen ("infor-\nmation" → "information")
 * and soft hyphens. Only when the next line starts with a lowercase letter, so
 * a real dash before a capitalised word or number is kept.
 */
export function joinHyphenated(a: string, b: string): string | null {
  if (/­$/.test(a)) return a.slice(0, -1) + b;
  if (/\p{L}-$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b;
  return null;
}

/**
 * Within a paragraph, join lines that were wrapped mid-sentence.
 * A single newline is kept when the line ends a sentence and the next line
 * looks like a new item (starts with a capital, a digit or a quote) — that
 * covers lists, poetry and addresses. Blank lines always stay paragraph breaks.
 */
export function joinWrappedLines(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((para) => {
      const lines = para.split('\n').filter((l) => l.trim() !== '');
      if (lines.length === 0) return '';
      let out = lines[0] ?? '';
      for (let i = 1; i < lines.length; i++) {
        const next = (lines[i] ?? '').trim();
        const joined = joinHyphenated(out, next);
        if (BULLET_RE.test(next) || NUMBERED_RE.test(next)) {
          out += '\n' + next;
        } else if (joined !== null) {
          out = joined;
        } else if (TERMINAL.test(out) && /^[\p{Lu}\p{N}"'(#]/u.test(next) && !/^#/.test(out)) {
          out += '\n' + next;
        } else if (/^#/.test(next) || /^#/.test(out.split('\n').at(-1) ?? '')) {
          out += '\n' + next;
        } else {
          out += ' ' + next;
        }
      }
      return out;
    })
    .filter((p) => p !== '')
    .join('\n\n');
}

/** The full clean-up for plain text (pasted or .txt). */
export function cleanPlainText(text: string): string {
  // Join wrapped lines before removing bullets, so list items stay on their own lines.
  return tidyWhitespace(tidyBullets(joinWrappedLines(tidyWhitespace(normalizeChars(text)))));
}

/** Rough script check: is this mostly Devanagari (Hindi, Marathi, Nepali)? */
export function detectScript(text: string): 'devanagari' | 'latin' | 'other' {
  const sample = text.slice(0, 5000);
  let deva = 0;
  let latin = 0;
  let letters = 0;
  for (const ch of sample) {
    if (/\p{L}/u.test(ch)) {
      letters++;
      if (/[ऀ-ॿ]/.test(ch)) deva++;
      else if (/[A-Za-zÀ-ɏ]/.test(ch)) latin++;
    }
  }
  if (letters === 0) return 'latin';
  if (deva / letters > 0.3) return 'devanagari';
  if (latin / letters > 0.5) return 'latin';
  return 'other';
}
