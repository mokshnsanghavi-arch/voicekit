import { stripLinks } from '../text/links.ts';
import { markdownToText } from '../text/markdown.ts';
import { splitSentences, type DocLanguage } from '../text/segment.ts';

/**
 * Extractive summary: pick the sentences that carry the document's main terms,
 * avoid picking two that say the same thing, and put them back in reading order.
 * It never writes new text, so it can't invent facts, needs no model download,
 * and handles long documents instantly.
 */

export type SummaryLength = 'short' | 'medium' | 'long';

const SIZES: Record<SummaryLength, { ratio: number; min: number; max: number }> = {
  short: { ratio: 0.08, min: 2, max: 4 },
  medium: { ratio: 0.15, min: 3, max: 8 },
  long: { ratio: 0.25, min: 5, max: 15 },
};

export interface PickedSentence {
  /** Position of the sentence in the document (0-based, in reading order). */
  index: number;
  text: string;
}

export interface Summary {
  lang: DocLanguage;
  sentences: PickedSentence[];
  keywords: string[];
  totalSentences: number;
  wordsIn: number;
  wordsOut: number;
}

const EN_STOP = new Set(
  (
    'a about above after again against all also am an and any are as at be because been before being below between both but by can could did do does doing down during each few for from further had has have having he her here hers herself him himself his how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves out over own same she should so some such than that the their theirs them themselves then there these they this those through to too under until up very was we were what when where which while who whom why will with would you your yours yourself yourselves ' +
    'said says say one two may might must shall however thus therefore also etc within without among upon per via make makes made year years new use used using get gets got like many much even still well way ways take takes need needs often every each'
  ).split(' '),
);

const HI_STOP = new Set(
  (
    'का के की को से में पर और या कि है हैं था थी थे हो हूँ हुआ हुई हुए तो भी ही यह वह ये वे इस उस इन उन जो जब तब कुछ कोई नहीं ने एक कर करके करना करने किया गया गई गए लिए साथ बाद तक जैसे बहुत अपने अपना अपनी सकता सकती सकते रहा रही रहे होता होती होते पूरा द्वारा'
  ).split(' '),
);

const WORD = /[\p{L}\p{M}][\p{L}\p{M}\p{N}'’]*/gu;

/** Crude English stemmer: enough to treat "model", "models" and "modelling" as one term. */
function stem(w: string, lang: DocLanguage): string {
  if (lang !== 'en' || w.length < 5) return w;
  return w
    .replace(/(?:ational|ization|isation)$/, 'ate')
    .replace(/ies$/, 'y')
    .replace(/(?:ing|ed|ly|es|s)$/, '')
    .replace(/(.)\1$/, '$1');
}

export function detectLang(text: string): DocLanguage {
  const dev = (text.match(/[ऀ-ॿ]/g) ?? []).length;
  const latin = (text.match(/[A-Za-z]/g) ?? []).length;
  return dev > latin ? 'hi' : 'en';
}

export function countWords(text: string): number {
  return (text.match(WORD) ?? []).length;
}

interface Sentence {
  index: number;
  text: string;
  words: number;
  /** First sentence of a paragraph. */
  lead: boolean;
  terms: Map<string, number>;
}

function sentencesOf(text: string, lang: DocLanguage): Sentence[] {
  const out: Sentence[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    // Chapter and heading markers ("# Title") are not sentences.
    // Lines left after clean-up are list items or headings: each is split on its own.
    let k = 0;
    for (const line of para.split('\n')) {
      const clean = line.replace(/^#+\s*/, '').replace(/\s+/g, ' ').trim();
      if (!clean) continue;
      for (const s of splitSentences(clean, lang)) {
        out.push({ index: out.length, text: s, words: countWords(s), lead: k++ === 0, terms: new Map() });
      }
    }
  }
  return out;
}

function cosine(a: Map<string, number>, b: Map<string, number>, na: number, nb: number): number {
  if (na === 0 || nb === 0) return 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  let dot = 0;
  for (const [t, w] of small) {
    const o = large.get(t);
    if (o !== undefined) dot += w * o;
  }
  return dot / (na * nb);
}

export function summarise(input: string, length: SummaryLength = 'medium', langHint?: DocLanguage): Summary {
  // Links and citation marks are not content: keep them out of sentences and key terms.
  // Markdown (from ChatGPT, notes apps) becomes plain text, one list item per sentence.
  const text = markdownToText(stripLinks(input)).replace(/^[ \t]*\d{1,3}[.)][ \t]+/gm, '');
  const lang = langHint ?? detectLang(text);
  const stop = lang === 'hi' ? HI_STOP : EN_STOP;
  const sentences = sentencesOf(text, lang);
  const wordsIn = sentences.reduce((n, s) => n + s.words, 0);
  const empty: Summary = { lang, sentences: [], keywords: [], totalSentences: sentences.length, wordsIn, wordsOut: 0 };
  if (sentences.length === 0) return empty;

  // Term counts per sentence, document counts and the best-looking spelling of each term.
  const docTf = new Map<string, number>();
  const df = new Map<string, number>();
  const surface = new Map<string, Map<string, number>>();
  for (const s of sentences) {
    for (const m of s.text.toLowerCase().matchAll(WORD)) {
      const raw = m[0].replace(/['’]s$/, '');
      if (raw.length < (lang === 'hi' ? 2 : 3) || stop.has(raw) || /^\p{N}+$/u.test(raw)) continue;
      const t = stem(raw, lang);
      s.terms.set(t, (s.terms.get(t) ?? 0) + 1);
      docTf.set(t, (docTf.get(t) ?? 0) + 1);
      const forms = surface.get(t) ?? new Map<string, number>();
      forms.set(raw, (forms.get(raw) ?? 0) + 1);
      surface.set(t, forms);
    }
    for (const t of s.terms.keys()) df.set(t, (df.get(t) ?? 0) + 1);
  }

  const n = sentences.length;
  const idf = (t: string) => Math.log(1 + n / (df.get(t) ?? 1));
  // Term weight across the document: frequent but not everywhere.
  const weight = new Map<string, number>();
  for (const [t, tf] of docTf) weight.set(t, tf * idf(t));

  // Score each sentence by the weight of the terms it carries, not its length.
  const scores = sentences.map((s) => {
    if (s.terms.size === 0) return 0;
    let sum = 0;
    for (const t of s.terms.keys()) sum += weight.get(t) ?? 0;
    let score = sum / Math.sqrt(s.terms.size + 3);
    if (s.index === 0) score *= 1.3;
    else if (s.lead) score *= 1.1;
    if (s.words < 5) score *= 0.4;
    else if (s.words > 60) score *= 0.7;
    return score;
  });

  // Sparse vectors for the "don't say the same thing twice" check.
  const vecs = sentences.map((s) => {
    const v = new Map<string, number>();
    for (const [t, c] of s.terms) v.set(t, c * idf(t));
    let norm = 0;
    for (const w of v.values()) norm += w * w;
    return { v, norm: Math.sqrt(norm) };
  });

  const { ratio, min, max } = SIZES[length];
  const want = Math.min(n, Math.max(min, Math.min(max, Math.round(n * ratio))));
  const top = Math.max(...scores, 1e-9);
  const picked: number[] = [];
  const LAMBDA = 0.72;
  while (picked.length < want) {
    let best = -1;
    let bestVal = -Infinity;
    for (let i = 0; i < n; i++) {
      if (picked.includes(i) || scores[i] === 0) continue;
      let sim = 0;
      for (const p of picked) sim = Math.max(sim, cosine(vecs[i]!.v, vecs[p]!.v, vecs[i]!.norm, vecs[p]!.norm));
      const val = LAMBDA * (scores[i]! / top) - (1 - LAMBDA) * sim;
      if (val > bestVal) {
        bestVal = val;
        best = i;
      }
    }
    if (best === -1) break;
    picked.push(best);
  }
  picked.sort((a, b) => a - b);

  const keywords = [...weight.entries()]
    .filter(([t]) => (docTf.get(t) ?? 0) >= 2 || n < 4)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
    .map(([t]) => [...(surface.get(t) ?? new Map([[t, 1]])).entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]![0]);

  // A list item can start in lower case ("then wait…"); as a summary bullet it reads better capitalised.
  const chosen = picked.map((i) => ({ index: i, text: sentences[i]!.text.replace(/^[a-z]/, (c) => c.toUpperCase()) }));
  return {
    lang,
    sentences: chosen,
    keywords,
    totalSentences: n,
    wordsIn,
    wordsOut: chosen.reduce((c, s) => c + countWords(s.text), 0),
  };
}

export function summaryAsText(s: Summary, asBullets: boolean): string {
  return s.sentences.map((x) => (asBullets ? `• ${x.text}` : x.text)).join(asBullets ? '\n' : ' ');
}
