import { protectLinks } from './links.ts';
/**
 * Turn cleaned text into the unit the player works with: a list of short
 * segments (sentences, or parts of long sentences), grouped into paragraphs
 * and chapters.
 */

export type DocLanguage = 'en' | 'hi';

/** Longest segment, in characters. Kokoro's limit is 510 phoneme tokens; shorter segments also start playing sooner. */
export const MAX_SEGMENT_CHARS = 260;

export interface Segment {
  /** Index in ReadDoc.segments. */
  i: number;
  text: string;
  block: number;
  chapter: number;
  /** Silence to add after this segment, in milliseconds. */
  pauseAfterMs: number;
}

export interface Block {
  kind: 'heading' | 'paragraph';
  /** Indices of the segments in this block. */
  segments: number[];
}

export interface Chapter {
  title: string;
  first: number;
  last: number;
}

export interface ReadDoc {
  segments: Segment[];
  blocks: Block[];
  chapters: Chapter[];
}

export const PAUSE = { split: 60, sentence: 120, paragraph: 380, heading: 650 } as const;

/**
 * Words that end with a full stop but don't end a sentence. Intl.Segmenter
 * (ICU) breaks after "Mr." and "Dr." when the next word is capitalised.
 */
const ABBREVIATIONS = new Set(
  [
    'mr', 'mrs', 'ms', 'mx', 'dr', 'prof', 'sr', 'jr', 'st', 'mt', 'ft', 'gen', 'col', 'lt', 'sgt', 'capt', 'cmdr', 'adm',
    'rev', 'hon', 'pres', 'gov', 'sen', 'rep', 'vs', 'v', 'e.g', 'i.e', 'cf', 'fig', 'figs', 'no', 'nos', 'vol', 'vols',
    'pp', 'ch', 'sec', 'approx', 'dept', 'est', 'inc', 'ltd', 'co', 'corp', 'u.s', 'u.k', 'ph.d', 'a.m', 'p.m', 'smt', 'shri', 'km', 'kg',
  ],
);

function endsWithAbbreviation(s: string): boolean {
  const m = /(?:^|[\s("'])((?:[A-Za-z]\.){1,3}[A-Za-z]?|[A-Za-z]+)\.$/.exec(s.trimEnd());
  if (!m) return false;
  const word = (m[1] ?? '').toLowerCase().replace(/\.$/, '');
  // A single capital letter is usually an initial ("J. R. R. Tolkien").
  if (/^[a-z]$/.test(word) && /[A-Z]\.$/.test(s.trimEnd())) return true;
  return ABBREVIATIONS.has(word);
}

const segmenters = new Map<string, Intl.Segmenter>();
function segmenter(lang: DocLanguage): Intl.Segmenter {
  let s = segmenters.get(lang);
  if (!s) {
    s = new Intl.Segmenter(lang, { granularity: 'sentence' });
    segmenters.set(lang, s);
  }
  return s;
}

/** Split a paragraph into sentences with Intl.Segmenter, then repair breaks after abbreviations and initials. */
export function splitSentences(text: string, lang: DocLanguage = 'en'): string[] {
  // "?" and "." inside a web address don't end a sentence.
  const links = protectLinks(text);
  const raw = [...segmenter(lang).segment(links.text)].map((s) => links.restore(s.segment));
  const out: string[] = [];
  for (const piece of raw) {
    const prev = out.at(-1);
    if (prev !== undefined && (endsWithAbbreviation(prev) || /^\s*[\p{Ll}\d]/u.test(piece) && !/[.!?।]\s*$/.test(prev))) {
      out[out.length - 1] = prev + piece;
    } else {
      out.push(piece);
    }
  }
  // A list number on its own ("1.") belongs to the item after it.
  const merged: string[] = [];
  for (const piece of out.map((s) => s.trim())) {
    const prev = merged.at(-1);
    if (prev !== undefined && /^\d{1,3}[.)]$/.test(prev)) merged[merged.length - 1] = `${prev} ${piece}`;
    else merged.push(piece);
  }
  return merged.filter((s) => /[\p{L}\p{N}]/u.test(s));
}

/** Places to split a long sentence, best first. */
const SPLIT_POINTS: RegExp[] = [
  /[;:]\s+/g,
  /,\s+/g,
  /\s+[—–-]\s+/g,
  /\s+(?=(?:and|but|or|because|which|who|while|when|where|although|though|so|then)\s)/g,
  /\s+/g,
];

/** Split a sentence that's too long for the model at the most natural point nearest its middle. */
export function splitLong(sentence: string, max: number = MAX_SEGMENT_CHARS): string[] {
  const s = sentence.trim();
  if (s.length <= max) return [s];
  const mid = s.length / 2;
  for (const re of SPLIT_POINTS) {
    let best = -1;
    for (const m of s.matchAll(re)) {
      const cut = (m.index ?? 0) + m[0].length;
      // Keep both halves a sensible length.
      if (cut < 25 || s.length - cut < 25) continue;
      if (best === -1 || Math.abs(cut - mid) < Math.abs(best - mid)) best = cut;
    }
    if (best !== -1) {
      return [...splitLong(s.slice(0, best), max), ...splitLong(s.slice(best), max)];
    }
  }
  // One enormous "word" (a URL, say): cut it.
  return [s.slice(0, max), ...splitLong(s.slice(max), max)];
}

/**
 * Builds a ReadDoc piece by piece. Text can be added in batches (see
 * batch.ts); segment indexes, block numbers and chapters stay stable as more
 * arrives, so a player and a reader can start on the first batch while the
 * rest is still being prepared. `buildDocument` is the one-shot form.
 *
 * Paragraphs are separated by blank lines; "# Title" lines are headings that
 * start a new chapter.
 */
export class DocumentBuilder {
  readonly doc: ReadDoc = { segments: [], blocks: [], chapters: [] };

  constructor(
    private readonly lang: DocLanguage = 'en',
    private readonly untitled = 'Start',
  ) {}

  private startChapter(title: string): void {
    const { segments, chapters } = this.doc;
    const prev = chapters.at(-1);
    if (prev) prev.last = segments.length - 1;
    chapters.push({ title, first: segments.length, last: segments.length - 1 });
  }

  private add(t: string, kind: Block['kind'], pause: number): void {
    const { segments, blocks, chapters } = this.doc;
    const block = blocks.length;
    const indices: number[] = [];
    const sentences = kind === 'heading' ? [t] : splitSentences(t, this.lang);
    sentences.forEach((sentence, si) => {
      const parts = splitLong(sentence);
      parts.forEach((part, pi) => {
        const lastInSentence = pi === parts.length - 1;
        const lastInBlock = lastInSentence && si === sentences.length - 1;
        indices.push(segments.length);
        segments.push({
          i: segments.length,
          text: part,
          block,
          chapter: Math.max(0, chapters.length - 1),
          pauseAfterMs: lastInBlock ? pause : lastInSentence ? PAUSE.sentence : PAUSE.split,
        });
      });
    });
    if (indices.length) blocks.push({ kind, segments: indices });
  }

  /** Add more text. Each batch should end at a paragraph boundary (batch.ts makes sure it does where it can). */
  addText(text: string): void {
    const { segments, chapters } = this.doc;
    for (const para of text.split(/\n{2,}/)) {
      const lines = para.split('\n');
      let buffer: string[] = [];
      const flush = () => {
        const p = buffer.join('\n').trim();
        buffer = [];
        if (p) {
          if (chapters.length === 0) this.startChapter(this.untitled);
          this.add(p, 'paragraph', PAUSE.paragraph);
        }
      };
      for (const line of lines) {
        const h = /^#\s+(.+)$/.exec(line.trim());
        if (h) {
          flush();
          const title = (h[1] ?? '').trim();
          // Content before the first heading stays in an untitled first chapter.
          if (chapters.length === 0 && segments.length === 0) chapters.push({ title, first: 0, last: -1 });
          else this.startChapter(title);
          this.add(title, 'heading', PAUSE.heading);
        } else {
          buffer.push(line);
        }
      }
      flush();
    }
    const last = chapters.at(-1);
    if (last) last.last = segments.length - 1;
  }

  /** Call once, after the last batch. Drops chapters that ended up empty. */
  finish(): ReadDoc {
    const { chapters } = this.doc;
    const kept = chapters.filter((c) => c.last >= c.first);
    chapters.splice(0, chapters.length, ...kept);
    return this.doc;
  }
}

export function buildDocument(text: string, lang: DocLanguage = 'en', untitled = 'Start'): ReadDoc {
  const b = new DocumentBuilder(lang, untitled);
  b.addText(text);
  return b.finish();
}
