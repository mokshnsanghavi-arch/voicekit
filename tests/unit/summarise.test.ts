import { describe, expect, it } from 'vitest';
import { countWords, detectLang, summarise, summaryAsText } from '../../src/lib/summarise/extractive.ts';

const ARTICLE = `Solar power is growing faster than any other source of electricity. Solar panels turn sunlight into electricity, and the cost of solar panels has fallen by about ninety percent in ten years. Because solar power is now cheap, utilities build solar farms instead of new coal plants.

My neighbour has a very friendly dog called Biscuit. He barks at the postman every morning.

Batteries are the missing piece for solar power. Solar panels only make electricity when the sun shines, so batteries store the extra solar electricity for the evening. Falling battery prices make solar power with storage cheaper each year.

The weather was lovely last Thursday. We had lunch outside.

Governments support solar power with tax credits and simple permits. Solar installers say demand for solar panels keeps rising as electricity bills go up.`;

describe('summarise', () => {
  it('keeps the sentences about the main topic and drops the asides', () => {
    const s = summarise(ARTICLE, 'short');
    const out = summaryAsText(s, false);
    expect(s.sentences.length).toBeGreaterThanOrEqual(2);
    expect(s.sentences.length).toBeLessThan(s.totalSentences);
    expect(out).toMatch(/solar/i);
    expect(out).not.toMatch(/Biscuit|postman|Thursday|lunch/);
  });

  it('returns sentences in their original order, each copied exactly', () => {
    const s = summarise(ARTICLE, 'long');
    const idx = s.sentences.map((x) => x.index);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
    for (const x of s.sentences) expect(ARTICLE.replace(/\s+/g, ' ')).toContain(x.text);
  });

  it('gives longer summaries for longer settings and reports the word counts', () => {
    const short = summarise(ARTICLE, 'short');
    const long = summarise(ARTICLE, 'long');
    expect(long.sentences.length).toBeGreaterThanOrEqual(short.sentences.length);
    expect(short.wordsIn).toBe(countWords(ARTICLE));
    expect(short.wordsOut).toBeLessThan(short.wordsIn);
  });

  it('does not pick two near-identical sentences', () => {
    const text = 'The moon orbits the earth every month. The moon orbits the earth every month. Tides are caused by the moon and the sun. Mars has two small moons. Rockets need a lot of fuel to leave the earth.';
    const s = summarise(text, 'medium');
    const texts = s.sentences.map((x) => x.text);
    expect(new Set(texts).size).toBe(texts.length);
    expect(texts.filter((t) => t === 'The moon orbits the earth every month.').length).toBeLessThanOrEqual(1);
  });

  it('lists key terms, most important first, without stop words', () => {
    const s = summarise(ARTICLE, 'medium');
    expect(s.keywords[0]).toMatch(/solar/i);
    expect(s.keywords).not.toContain('the');
    expect(s.keywords.length).toBeLessThanOrEqual(8);
  });

  it('handles empty and tiny input', () => {
    expect(summarise('   \n\n ').sentences).toEqual([]);
    const one = summarise('Just one sentence here.');
    expect(one.totalSentences).toBe(1);
    expect(one.sentences.length).toBe(1);
  });

  it('works on Hindi text', () => {
    const hi =
      'भारत में सौर ऊर्जा तेज़ी से बढ़ रही है। सौर पैनल सूरज की रोशनी से बिजली बनाते हैं। सौर ऊर्जा सस्ती होने से सरकार नए सौर संयंत्र लगा रही है। मेरे पड़ोसी का कुत्ता सुबह भौंकता है। बैटरी सौर ऊर्जा को शाम के लिए जमा करती है।';
    expect(detectLang(hi)).toBe('hi');
    const s = summarise(hi, 'short');
    expect(s.lang).toBe('hi');
    expect(s.totalSentences).toBe(5);
    expect(summaryAsText(s, false)).toContain('सौर');
    expect(summaryAsText(s, false)).not.toContain('कुत्ता');
  });

  it('formats bullets and paragraphs', () => {
    const s = summarise(ARTICLE, 'short');
    expect(summaryAsText(s, true).split('\n').every((l) => l.startsWith('• '))).toBe(true);
    expect(summaryAsText(s, false)).not.toContain('•');
  });

  it('copes with a long document quickly', () => {
    const big = Array.from({ length: 400 }, (_, i) => `Paragraph ${i} talks about topic${i % 17} and the shared theme of renewable energy storage. It adds detail number ${i}.`).join('\n\n');
    const t0 = Date.now();
    const s = summarise(big, 'long');
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(s.sentences.length).toBeLessThanOrEqual(15);
  });
});
