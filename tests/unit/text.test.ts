import { describe, expect, it } from 'vitest';
import { markdownToText } from '../../src/lib/text/markdown.ts';
import {
  cleanPlainText,
  detectScript,
  joinWrappedLines,
  normalizeChars,
  tidyBullets,
  tidyWhitespace,
} from '../../src/lib/text/normalize.ts';
import { cleanPdfPages, stripHeadersFooters, type PdfLine, type PdfPage } from '../../src/lib/text/pdf-clean.ts';
import { buildDocument, MAX_SEGMENT_CHARS, PAUSE, splitLong, splitSentences } from '../../src/lib/text/segment.ts';

describe('normalizeChars', () => {
  it('fixes ligatures, odd spaces, invisible characters, quotes and ellipses', () => {
    expect(normalizeChars('eﬃcient ﬁle​')).toBe('efficient file');
    expect(normalizeChars('“Hi,” she said. ‘Yes’ «non»')).toBe('"Hi," she said. \'Yes\' "non"');
    expect(normalizeChars('Wait…')).toBe('Wait...');
    expect(normalizeChars('a\r\nb\rc')).toBe('a\nb\nc');
  });

  it('spaces out em dashes so they are read as a pause', () => {
    expect(normalizeChars('word—word')).toBe('word — word');
    expect(normalizeChars('word – word')).toBe('word — word');
    expect(normalizeChars('pages 10–20')).toBe('pages 10–20');
  });
});

describe('tidyBullets', () => {
  it('removes bullet characters and ends items with punctuation', () => {
    expect(tidyBullets('Shopping:\n• Milk\n- Eggs\n* Bread.\n◦ Tea')).toBe('Shopping:\nMilk.\nEggs.\nBread.\nTea.');
  });
  it('keeps numbered items (ending each as its own phrase) and a minus sign in text', () => {
    expect(tidyBullets('1. First step\n2. Second step')).toBe('1. First step.\n2. Second step.');
    expect(tidyBullets('It was -5 degrees')).toBe('It was -5 degrees');
  });
});

describe('tidyWhitespace', () => {
  it('collapses spaces and extra blank lines', () => {
    expect(tidyWhitespace('  a   b  \n\n\n\n  c ')).toBe('a b\n\nc');
  });
});

describe('joinWrappedLines', () => {
  it('rejoins lines wrapped mid-sentence and keeps paragraph breaks', () => {
    const wrapped = 'The quick brown fox\njumps over the lazy\ndog.\n\nA new paragraph\nstarts here.';
    expect(joinWrappedLines(wrapped)).toBe('The quick brown fox jumps over the lazy dog.\n\nA new paragraph starts here.');
  });
  it('rejoins words hyphenated across a line break', () => {
    expect(joinWrappedLines('This is impor-\ntant infor-\nmation.')).toBe('This is important information.');
    expect(joinWrappedLines('soft­\nhyphen')).toBe('softhyphen');
  });
  it('keeps a hyphen before a capital letter or number', () => {
    expect(joinWrappedLines('the Franco-\nPrussian war')).toBe('the Franco- Prussian war');
  });
  it('keeps line breaks in lists and short lines that end sentences', () => {
    expect(joinWrappedLines('Milk.\nEggs.\nBread.')).toBe('Milk.\nEggs.\nBread.');
  });
});

describe('cleanPlainText', () => {
  it('runs every step', () => {
    expect(cleanPlainText('“Hello”   world,\nhow are\nyou?\n\n\n\n• one\n• two')).toBe('"Hello" world, how are you?\n\none.\ntwo.');
  });
});

describe('detectScript', () => {
  it('spots Hindi', () => {
    expect(detectScript('यह एक परीक्षण है। हिन्दी पाठ।')).toBe('devanagari');
    expect(detectScript('This is English with one शब्द.')).toBe('latin');
  });
});

// ---------------------------------------------------------------- PDF

/** Build a page from simple line specs: [text, y, x?, width?, height?]. */
function page(lines: [string, number, number?, number?, number?][]): PdfPage {
  return {
    height: 792,
    lines: lines.map(([text, y, x = 72, width = 450, height = 11]): PdfLine => ({ text, y, x, width, height })),
  };
}

describe('PDF clean-up', () => {
  const body = (n: number): PdfPage =>
    page([
      ['The Annual Report 2025', 30],
      [`This is the body of page ${n} and it`, 80],
      ['continues on the next line without', 94],
      ['stopping here.', 108, 72, 120],
      [String(n), 760],
    ]);

  it('removes page numbers and running headers', () => {
    const { pages, removed } = stripHeadersFooters([body(1), body(2), body(3), body(4)]);
    expect(removed).toBe(8);
    for (const p of pages) {
      expect(p.lines.map((l) => l.text)).not.toContain('The Annual Report 2025');
      expect(p.lines.some((l) => /^\d+$/.test(l.text))).toBe(false);
    }
  });

  it('matches headers that differ only by a number', () => {
    const pages = [1, 2, 3].map((n) => page([[`Chapter 2 · ${n + 40}`, 30], ['Body text here.', 80]]));
    expect(stripHeadersFooters(pages).removed).toBe(3);
  });

  it('removes "Page 3 of 10" and roman numerals', () => {
    const pages = [page([['Intro text.', 80], ['Page 3 of 10', 760]]), page([['More text.', 80], ['iv', 760]])];
    expect(cleanPdfPages(pages).text).toBe('Intro text.\n\nMore text.');
  });

  it('does not remove a short real line just because it repeats once', () => {
    const pages = [page([['Summary', 30], ['Text one.', 80]]), page([['Different', 30], ['Text two.', 80]]), page([['Other', 30], ['Text.', 80]])];
    expect(cleanPdfPages(pages).text).toContain('Summary');
  });

  it('joins wrapped lines into paragraphs and splits at short last lines', () => {
    const p = page([
      ['First paragraph starts here and', 80],
      ['ends on this short line.', 94, 72, 150],
      ['Second paragraph begins and goes', 108],
      ['on to finish.', 122, 72, 90],
    ]);
    expect(cleanPdfPages([p]).text).toBe('First paragraph starts here and ends on this short line.\n\nSecond paragraph begins and goes on to finish.');
  });

  it('splits paragraphs at larger vertical gaps and at headings', () => {
    const p = page([
      ['Line one of a paragraph that', 80],
      ['keeps going', 94],
      ['Results', 130, 72, 80, 18],
      ['New text after the heading.', 160],
    ]);
    expect(cleanPdfPages([p]).text).toBe('Line one of a paragraph that keeps going\n\nResults\n\nNew text after the heading.');
  });

  it('judges paragraph gaps on short pages by the whole document', () => {
    const p1 = page([
      ['A full page of text that runs', 80],
      ['on and on across many lines', 94],
      ['without stopping at all until', 108],
      ['the very end of it.', 122, 72, 150],
    ]);
    const p2 = page([
      ['A short page ends with this long line of text here.', 80],
      ['Then a new paragraph after a gap.', 106],
    ]);
    expect(cleanPdfPages([p1, p2]).text.split('\n\n')).toEqual([
      'A full page of text that runs on and on across many lines without stopping at all until the very end of it.',
      'A short page ends with this long line of text here.',
      'Then a new paragraph after a gap.',
    ]);
  });

  it('uses the most common line spacing even when many paragraphs are one line long', () => {
    const pages = [
      page([['First line of a paragraph and', 80], ['it continues here.', 94, 72, 200], ['One-line paragraph.', 136, 72, 200]]),
      page([['Another one-line paragraph here.', 80], ['And another after a gap.', 122]]),
    ];
    expect(cleanPdfPages(pages).text.split('\n\n')).toHaveLength(4);
  });

  it('rejoins hyphenated words and paragraphs split across pages', () => {
    const p1 = page([['This sentence is split across a page and the word infor-', 700]]);
    const p2 = page([['mation continues here.', 80, 72, 200]]);
    expect(cleanPdfPages([p1, p2]).text).toBe('This sentence is split across a page and the word information continues here.');
  });

  it('turns bullet lines into separate items', () => {
    const p = page([
      ['Things to bring:', 80, 72, 120],
      ['• A water bottle', 94, 80, 120],
      ['• Comfortable shoes', 108, 80, 140],
    ]);
    expect(cleanPdfPages([p]).text).toBe('Things to bring:\n\nA water bottle.\n\nComfortable shoes.');
  });

  it('keeps columns apart when the text jumps back up the page', () => {
    const p = page([
      ['Left column text that ends.', 80, 72, 200],
      ['Right column starts here.', 80, 320, 200],
    ]);
    expect(cleanPdfPages([p]).text.split('\n\n')).toHaveLength(2);
  });
});

// ---------------------------------------------------------------- Markdown

describe('markdownToText', () => {
  it('keeps level-1 headings as chapter markers and strips formatting', () => {
    const md = [
      '---',
      'title: x',
      '---',
      '# Getting started',
      '',
      'Read **this** _carefully_ and see [the docs](https://example.com).',
      '',
      '## Install',
      '',
      '```sh',
      'npm install',
      '```',
      '',
      '- one',
      '+ two',
      '',
      '> A quote.',
      '',
      '| Name | Age |',
      '|------|-----|',
      '| Asha | 30 |',
      '',
      '![a diagram](x.png)',
    ].join('\n');
    expect(markdownToText(md)).toBe(
      '# Getting started\n\nRead this carefully and see the docs.\n\nInstall\n\none.\ntwo.\n\nA quote.\n\nName, Age.\nAsha, 30.\n\na diagram',
    );
  });
  it('handles setext headings', () => {
    expect(markdownToText('Title\n=====\n\nBody.')).toBe('# Title\n\nBody.');
  });
});

// ---------------------------------------------------------------- Sentences

describe('splitSentences', () => {
  it('splits on sentence ends', () => {
    expect(splitSentences('Hello there. How are you? I am fine!')).toEqual(['Hello there.', 'How are you?', 'I am fine!']);
  });
  it('does not split after titles, initials and common abbreviations', () => {
    expect(splitSentences('Mr. Smith met Dr. Rao at 5 p.m. on Monday. They talked.')).toEqual([
      'Mr. Smith met Dr. Rao at 5 p.m. on Monday.',
      'They talked.',
    ]);
    expect(splitSentences('J. R. R. Tolkien wrote it. See Fig. 3 for details.')).toEqual(['J. R. R. Tolkien wrote it.', 'See Fig. 3 for details.']);
    expect(splitSentences('Bring snacks, e.g. fruit or nuts. Then go.')).toEqual(['Bring snacks, e.g. fruit or nuts.', 'Then go.']);
  });
  it('keeps decimals and quoted sentences together', () => {
    expect(splitSentences('Pi is 3.14 roughly. "Is it?" she asked.')).toEqual(['Pi is 3.14 roughly.', '"Is it?" she asked.']);
  });
  it('splits Hindi at the danda', () => {
    expect(splitSentences('यह पहला वाक्य है। यह दूसरा वाक्य है।', 'hi')).toEqual(['यह पहला वाक्य है।', 'यह दूसरा वाक्य है।']);
  });
  it('drops fragments with no letters or digits', () => {
    expect(splitSentences('... !')).toEqual([]);
  });
});

describe('splitLong', () => {
  it('leaves short sentences alone', () => {
    expect(splitLong('A short sentence.')).toEqual(['A short sentence.']);
  });
  it('prefers semicolons, then commas, near the middle', () => {
    const a = 'word '.repeat(30).trim();
    const b = 'other '.repeat(30).trim();
    expect(splitLong(`${a}; ${b}.`, 200)).toEqual([`${a};`, `${b}.`]);
    expect(splitLong(`${a}, ${b}.`, 200)).toEqual([`${a},`, `${b}.`]);
  });
  it('always ends with parts no longer than the limit', () => {
    const long = 'This sentence just keeps going with lots of words and no commas at all '.repeat(12) + 'until it ends.';
    const parts = splitLong(long);
    expect(parts.length).toBeGreaterThan(1);
    for (const p of parts) expect(p.length).toBeLessThanOrEqual(MAX_SEGMENT_CHARS);
    expect(parts.join(' ')).toBe(long);
  });
  it('cuts a giant word if it has to', () => {
    const parts = splitLong('x'.repeat(600), 260);
    expect(parts.map((p) => p.length)).toEqual([260, 260, 80]);
  });
});

describe('buildDocument', () => {
  it('groups segments into paragraphs and chapters', () => {
    const doc = buildDocument('Intro line. Second.\n\n# Chapter One\n\nIt begins. It goes on.\n\n# Chapter Two\n\nThe end.', 'en', 'Start');
    expect(doc.segments.map((s) => s.text)).toEqual([
      'Intro line.',
      'Second.',
      'Chapter One',
      'It begins.',
      'It goes on.',
      'Chapter Two',
      'The end.',
    ]);
    expect(doc.chapters).toEqual([
      { title: 'Start', first: 0, last: 1 },
      { title: 'Chapter One', first: 2, last: 4 },
      { title: 'Chapter Two', first: 5, last: 6 },
    ]);
    expect(doc.blocks.map((b) => b.kind)).toEqual(['paragraph', 'heading', 'paragraph', 'heading', 'paragraph']);
    expect(doc.segments.map((s) => s.chapter)).toEqual([0, 0, 1, 1, 1, 2, 2]);
  });

  it('starts with the first heading when there is nothing before it', () => {
    const doc = buildDocument('# Only\n\nText.');
    expect(doc.chapters).toEqual([{ title: 'Only', first: 0, last: 1 }]);
  });

  it('sets pauses: short within sentences, longer after paragraphs and headings', () => {
    const doc = buildDocument('# Title\n\nOne. Two.\n\nThree.');
    expect(doc.segments.map((s) => s.pauseAfterMs)).toEqual([PAUSE.heading, PAUSE.sentence, PAUSE.paragraph, PAUSE.paragraph]);
  });

  it('numbers segments in order', () => {
    const doc = buildDocument('One. Two. Three.\n\nFour.');
    expect(doc.segments.map((s) => s.i)).toEqual([0, 1, 2, 3]);
  });
});
