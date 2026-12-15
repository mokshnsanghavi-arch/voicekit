import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { toDocx } from '../../src/lib/stt/docx.ts';

const segs = [
  { start: 0, end: 2, text: 'Hello & welcome.' },
  { start: 65, end: 70, text: 'Second <part>.' },
];

describe('toDocx', () => {
  it('writes a valid Word package with the text, escaped', async () => {
    const zip = await JSZip.loadAsync(await (await toDocx(segs, 'Talk', false)).arrayBuffer());
    expect(Object.keys(zip.files)).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml']));
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('Hello &amp; welcome. Second &lt;part&gt;.');
    expect(xml).not.toContain('[1:05]');
  });

  it('adds start times when asked', async () => {
    const zip = await JSZip.loadAsync(await (await toDocx(segs, 'Talk', true)).arrayBuffer());
    const xml = await zip.file('word/document.xml')!.async('string');
    expect(xml).toContain('[1:05] ');
    expect(xml).toContain('[0:00] ');
  });
});
