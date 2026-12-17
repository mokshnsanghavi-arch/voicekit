import { describe, expect, it } from 'vitest';
import { summarise } from '../../src/lib/summarise/extractive.ts';
import { stripLinks } from '../../src/lib/text/links.ts';
import { cleanPlainText } from '../../src/lib/text/normalize.ts';
import { buildDocument, splitSentences } from '../../src/lib/text/segment.ts';
import { toSpeakable } from '../../src/lib/text/speakable.ts';

// Shaped like text copied from a Google AI overview.
const GOOGLE = `Nestled along the Arabian Sea in Karnataka's Uttara Kannada district, Gokarna is a small coastal town where centuries-old temple traditions meet laid-back beach life. Om Beach (https://www.google.com/search?q=Om+Beach&kgmid=%2Fg%2F1vlqnnmz) gets its name from its twin-crescent shape resembling the sacred symbol, while Kudle Beach (https://www.google.com/search?q=Kudle+Beach&kgmid=%2Fm%2F0abc) is popular with backpackers.

The Mahabaleshwar Temple (https://www.google.com/search?q=Mahabaleshwar+Temple&kgmid=%2Fm%2F05x) houses an ancient Shiva linga and draws pilgrims year-round. Paradise Beach can only be reached by boat or a trek from Half Moon Beach. The best time to visit Gokarna is from October to March, when the weather is pleasant and the sea is calm. Monsoon months bring heavy rain and rough seas, so many beach shacks close.`;

describe('links in pasted text', () => {
  it('removes bracketed links, Markdown links and citation marks', () => {
    expect(stripLinks('Om Beach (https://www.google.com/search?q=a&b=%2F) is calm.')).toBe('Om Beach is calm.');
    expect(stripLinks('See the [IEA report](https://iea.org/x) now [1][2].')).toBe('See the IEA report now.');
    expect(stripLinks('Go to https://example.com/a?b=1 today.')).toBe('Go to today.');
  });

  it('keeps addresses and "?" inside them from ending a sentence', () => {
    const s = splitSentences('Om Beach (https://www.google.com/search?q=Om+Beach&kgmid=%2Fg) gets its name from its shape. It is calm.');
    expect(s).toHaveLength(2);
    expect(s[0]).toContain('kgmid=%2Fg) gets its name');
  });

  it('summarises without link junk in key terms or sentences', () => {
    const s = summarise(GOOGLE, 'medium');
    const junk = /https|www|kgmid|google|search|\bcom\b/i;
    expect(s.keywords.join(' ')).not.toMatch(junk);
    for (const x of s.sentences) expect(x.text).not.toMatch(junk);
    expect(s.keywords).toContain('beach');
  });

  it('reads the name, not the link', () => {
    const seg = buildDocument(GOOGLE).segments.find((x) => x.text.startsWith('Om Beach'))!;
    expect(toSpeakable(seg.text)).toBe('Om Beach gets its name from its twin-crescent shape resembling the sacred symbol, while Kudle Beach is popular with backpackers.');
  });
});

describe('lists', () => {
  const LIST = `1. First you plug in the charger\n2. then you wait for the light\n3. Finally press the button`;

  it('reads each numbered item as its own phrase, number first', () => {
    const segs = buildDocument(cleanPlainText(LIST)).segments.map((s) => s.text);
    expect(segs).toEqual(['1. First you plug in the charger.', '2. then you wait for the light.', '3. Finally press the button.']);
  });

  it('summarises Markdown bullets as separate points, without the markup', () => {
    const md = `## Key points\n\n- **Solar power** is the fastest-growing source of electricity [1].\n- Costs fell by about 90% in a decade ([IEA report](https://www.iea.org/reports/solar)).\n- Batteries store solar energy for the evening [2].\n\nSolar panels are cheap now. Solar farms replace coal plants. Solar jobs are growing fast.`;
    const s = summarise(md, 'long');
    for (const x of s.sentences) {
      expect(x.text).not.toMatch(/\*\*|^- |\[\d\]|https/);
      expect(x.text).not.toMatch(/electricity\. Costs/);
    }
  });
});
