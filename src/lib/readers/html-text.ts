/**
 * Walk an HTML/XHTML element and produce readable paragraphs. Used for EPUB
 * chapters and for Word documents (mammoth turns .docx into HTML).
 */

export interface TextBlock {
  kind: 'h1' | 'h2' | 'p' | 'li';
  text: string;
}

const BLOCK = new Set([
  'p', 'div', 'section', 'article', 'blockquote', 'pre', 'figcaption', 'li', 'dt', 'dd', 'td', 'th', 'tr',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'footer', 'main', 'aside', 'ul', 'ol', 'dl', 'table', 'body', 'hr',
]);
const SKIP = new Set(['script', 'style', 'svg', 'math', 'nav', 'noscript', 'template', 'head', 'title', 'img', 'audio', 'video', 'iframe', 'object']);

export function htmlToBlocks(root: Element): TextBlock[] {
  const blocks: TextBlock[] = [];
  let buf = '';
  let kind: TextBlock['kind'] = 'p';

  const flush = () => {
    const text = buf.replace(/\s+/g, ' ').trim();
    if (text) blocks.push({ kind, text });
    buf = '';
    kind = 'p';
  };

  const walk = (node: Node) => {
    if (node.nodeType === 3) {
      buf += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = el.localName.toLowerCase();
    if (SKIP.has(tag)) return;
    // EPUB footnote/endnote bodies and page-break markers aren't part of the reading flow.
    const epubType = el.getAttribute('epub:type') ?? el.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? '';
    if (/\b(footnote|endnote|rearnote|pagebreak|noteref)\b/.test(epubType)) return;
    if (el.getAttribute('aria-hidden') === 'true' || el.hasAttribute('hidden')) return;
    if (tag === 'br') {
      buf += '\n';
      return;
    }
    const isBlock = BLOCK.has(tag);
    if (isBlock) flush();
    if (tag === 'h1' || tag === 'h2') kind = tag;
    else if (/^h[3-6]$/.test(tag)) kind = 'p';
    else if (tag === 'li') kind = 'li';
    for (const child of Array.from(el.childNodes)) walk(child);
    if (isBlock) flush();
  };

  walk(root);
  flush();
  return blocks;
}

/**
 * Blocks → text for the document builder. Level-1 headings become "# " chapter
 * markers when `chapters` is true; list items become "- " lines.
 */
export function blocksToText(blocks: TextBlock[], opts: { chapters: boolean }): string {
  const out: string[] = [];
  for (const b of blocks) {
    if (b.kind === 'h1' && opts.chapters) out.push(`# ${b.text}`);
    else if (b.kind === 'li') out.push(`- ${b.text}`);
    else out.push(b.text);
  }
  return out.join('\n\n');
}
