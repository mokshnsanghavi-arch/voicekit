import { joinHyphenated, normalizeChars, tidyBullets, tidyWhitespace } from './normalize.ts';

/**
 * One line of text on a PDF page, in the order the PDF draws it (which keeps
 * columns together). y is measured from the top of the page.
 */
export interface PdfLine {
  text: string;
  x: number;
  y: number;
  width: number;
  /** Font size, roughly. */
  height: number;
}

export interface PdfPage {
  lines: PdfLine[];
  /** Page height in the same units as y. When known, only lines near the top or bottom count as headers/footers. */
  height?: number;
}

export interface PdfCleanResult {
  text: string;
  /** How many page numbers and repeated header/footer lines were removed. */
  removedLines: number;
}

const PAGE_NUMBER_RE = [
  /^(?:page|p\.|pg\.?)?\s*\d{1,4}(?:\s*(?:of|\/)\s*\d{1,4})?$/i,
  /^[-–—|•·]?\s*\d{1,4}\s*[-–—|•·]?$/,
  /^[ivxlcdm]{1,7}$/i,
];
const TERMINAL = /[.!?:"')\]…।॥]$/;
const BULLET_START = /^[•◦▪▫‣⁃●○■□►▸➢➤✓✔∙·*–—-]\s/;
/** How many lines at the top and bottom of a page count as the header/footer zone. */
const EDGE = 2;

const median = (xs: number[]): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)] ?? 0;
};

/**
 * Normal line spacing inside a paragraph: the low end of the gaps between lines
 * (gaps between paragraphs are bigger), ignoring tiny gaps from superscripts.
 */
const lowGap = (gaps: number[], fontSize: number): number => {
  const xs = gaps.filter((g) => g >= fontSize * 0.6).sort((a, b) => a - b);
  return xs[Math.floor(xs.length * 0.2)] ?? 0;
};

/** Text with digits replaced, so "Chapter 3 · 41" and "Chapter 3 · 42" match. */
const edgeKey = (t: string) => t.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const isPageNumber = (t: string) => PAGE_NUMBER_RE.some((re) => re.test(t.trim()));

/** Remove page numbers and lines repeated at the top or bottom of most pages. */
export function stripHeadersFooters(pages: PdfPage[]): { pages: PdfPage[]; removed: number } {
  /** Lines in the header/footer zone: the first and last two, and (when the page height is known) within 8% of the edge. */
  const edgeIndexes = (page: PdfPage) => {
    const n = page.lines.length;
    const idx = new Set<number>();
    for (let i = 0; i < Math.min(EDGE, n); i++) idx.add(i);
    for (let i = Math.max(0, n - EDGE); i < n; i++) idx.add(i);
    if (page.height) {
      const h = page.height;
      for (const i of [...idx]) {
        const y = page.lines[i]?.y ?? 0;
        if (y > h * 0.08 && y < h * 0.92) idx.delete(i);
      }
    } else if (n > 2) {
      // Without the page height, only trust the very first and last lines.
      idx.clear();
      idx.add(0);
      idx.add(n - 1);
    }
    return idx;
  };

  const counts = new Map<string, number>();
  for (const page of pages) {
    const seen = new Set<string>();
    for (const i of edgeIndexes(page)) {
      const key = edgeKey(page.lines[i]?.text ?? '');
      if (key && !seen.has(key)) {
        seen.add(key);
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
  }
  const threshold = Math.max(2, Math.ceil(pages.length * 0.4));
  const repeated = new Set([...counts].filter(([, n]) => pages.length >= 3 && n >= threshold).map(([k]) => k));

  let removed = 0;
  const out = pages.map((page) => {
    const edges = edgeIndexes(page);
    const lines = page.lines.filter((line, i) => {
      if (!edges.has(i)) return true;
      if (isPageNumber(line.text) || repeated.has(edgeKey(line.text))) {
        removed++;
        return false;
      }
      return true;
    });
    return page.height === undefined ? { lines } : { lines, height: page.height };
  });
  return { pages: out, removed };
}

export interface LayoutStats {
  lineGap: number;
  fontSize: number;
  left: number;
  right: number;
}

/** Typical line spacing, font size and margins. Measured over the whole document, so short pages are judged fairly. */
export function layoutStats(pages: PdfPage[]): LayoutStats {
  const lines = pages.flatMap((p) => p.lines.filter((l) => l.text.trim() !== ''));
  const gaps: number[] = [];
  for (const p of pages) {
    for (let i = 1; i < p.lines.length; i++) {
      const g = (p.lines[i]?.y ?? 0) - (p.lines[i - 1]?.y ?? 0);
      if (g > 0) gaps.push(g);
    }
  }
  const fontSize = median(lines.map((l) => l.height));
  return {
    lineGap: lowGap(gaps, fontSize),
    fontSize,
    left: median(lines.map((l) => l.x)),
    right: lines.length ? Math.max(...lines.map((l) => l.x + l.width)) : 0,
  };
}

/** Group a page's lines into paragraphs using spacing, indentation, line length and font size. */
export function pageParagraphs(page: PdfPage, stats: LayoutStats = layoutStats([page])): string[] {
  const lines = page.lines.filter((l) => l.text.trim() !== '');
  if (lines.length === 0) return [];
  const { lineGap, fontSize, left, right } = stats;
  const textWidth = Math.max(1, right - left);

  const paragraphs: string[] = [];
  let current = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] as PdfLine;
    const text = line.text.trim();
    if (i === 0) {
      current = text;
      continue;
    }
    const prev = lines[i - 1] as PdfLine;
    const gap = line.y - prev.y;
    const prevText = prev.text.trim();
    const prevShort = prev.x + prev.width < right - textWidth * 0.15;
    const isHeading = line.height > fontSize * 1.25 || prev.height > fontSize * 1.25;
    const indented = line.x > left + fontSize * 1.2 && Math.abs(prev.x - left) < fontSize;
    const breakHere =
      gap < -fontSize || // jumped back up: a new column
      (lineGap > 0 && gap > lineGap * 1.5) ||
      isHeading ||
      BULLET_START.test(text) ||
      (TERMINAL.test(prevText) && (prevShort || indented));

    if (breakHere) {
      paragraphs.push(current);
      current = text;
    } else {
      current = joinHyphenated(current, text) ?? `${current} ${text}`;
    }
  }
  paragraphs.push(current);
  return paragraphs;
}

/** Full PDF clean-up: strip headers/footers, rebuild paragraphs, and join paragraphs split across pages. */
export function cleanPdfPages(pages: PdfPage[]): PdfCleanResult {
  const { pages: stripped, removed } = stripHeadersFooters(pages);
  const stats = layoutStats(stripped);
  const all: string[] = [];
  for (const page of stripped) {
    const paras = pageParagraphs(page, stats);
    if (paras.length === 0) continue;
    const last = all.at(-1);
    const first = paras[0] as string;
    // A paragraph that runs over the page break: previous page didn't end a
    // sentence, and this page doesn't start with a bullet.
    if (last !== undefined && !TERMINAL.test(last.trim()) && !BULLET_START.test(first)) {
      all[all.length - 1] = joinHyphenated(last, first) ?? `${last} ${first}`;
      all.push(...paras.slice(1));
    } else {
      all.push(...paras);
    }
  }
  const text = tidyWhitespace(tidyBullets(normalizeChars(all.join('\n\n'))));
  return { text, removedLines: removed };
}
