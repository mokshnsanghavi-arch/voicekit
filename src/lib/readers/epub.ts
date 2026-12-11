import { blocksToText, htmlToBlocks } from './html-text.ts';

/**
 * Read an EPUB (a zip of XHTML files) in reading order, one chapter per
 * spine item, using the table of contents for chapter titles.
 * Content is parsed with DOMParser, which never runs scripts.
 */
export interface EpubChapter {
  title: string;
  text: string;
}

export async function readEpub(data: ArrayBuffer): Promise<{ title: string; chapters: EpubChapter[]; text: string }> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(data);
  const read = async (path: string) => {
    const f = zip.file(path) ?? zip.file(decodeURIComponent(path));
    if (!f) throw new Error(`Missing ${path} in EPUB`);
    return f.async('string');
  };
  const xml = (s: string) => new DOMParser().parseFromString(s, 'application/xml');

  const container = xml(await read('META-INF/container.xml'));
  const opfPath = container.getElementsByTagNameNS('*', 'rootfile')[0]?.getAttribute('full-path');
  if (!opfPath) throw new Error('This EPUB has no package file.');
  const base = opfPath.includes('/') ? opfPath.slice(0, opfPath.lastIndexOf('/') + 1) : '';
  const opf = xml(await read(opfPath));

  const bookTitle = opf.getElementsByTagNameNS('*', 'title')[0]?.textContent?.trim() || 'Untitled book';
  const manifest = new Map<string, { href: string; type: string; props: string }>();
  for (const item of Array.from(opf.getElementsByTagNameNS('*', 'item'))) {
    manifest.set(item.getAttribute('id') ?? '', {
      href: item.getAttribute('href') ?? '',
      type: item.getAttribute('media-type') ?? '',
      props: item.getAttribute('properties') ?? '',
    });
  }

  const tocTitles = await readToc(opf, manifest, base, read);

  const chapters: EpubChapter[] = [];
  const spine = Array.from(opf.getElementsByTagNameNS('*', 'itemref')).filter((r) => r.getAttribute('linear') !== 'no');
  for (const ref of spine) {
    const item = manifest.get(ref.getAttribute('idref') ?? '');
    if (!item || !/html|xml/.test(item.type)) continue;
    const path = resolvePath(base, item.href);
    let doc: Document;
    try {
      const src = await read(path);
      doc = new DOMParser().parseFromString(src, 'application/xhtml+xml');
      if (doc.getElementsByTagName('parsererror').length) doc = new DOMParser().parseFromString(src, 'text/html');
    } catch {
      continue;
    }
    const body = doc.getElementsByTagName('body')[0] ?? doc.documentElement;
    const blocks = htmlToBlocks(body);
    if (!blocks.some((b) => /[\p{L}\p{N}]/u.test(b.text))) continue;

    const firstHeading = blocks.find((b) => b.kind === 'h1' || b.kind === 'h2');
    const title = tocTitles.get(path) ?? firstHeading?.text ?? `Chapter ${chapters.length + 1}`;
    // Don't read the title twice when the chapter starts with it.
    const first = blocks[0];
    if (first && (first.kind === 'h1' || first.kind === 'h2') && normalize(first.text) === normalize(title)) blocks.shift();
    // Inside a chapter, headings are read as ordinary paragraphs.
    const text = blocksToText(blocks.map((b) => (b.kind === 'h1' ? { ...b, kind: 'h2' as const } : b)), { chapters: false });
    chapters.push({ title, text });
  }

  if (chapters.length === 0) throw new Error('No readable text was found in this EPUB.');
  const text = chapters.map((c) => `# ${c.title}\n\n${c.text}`).join('\n\n');
  return { title: bookTitle, chapters, text };
}

const normalize = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

function resolvePath(base: string, href: string): string {
  const clean = href.split('#')[0] ?? '';
  const parts = (base + clean).split('/');
  const out: string[] = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p !== '.' && p !== '') out.push(p);
  }
  return out.join('/');
}

/** Map spine file paths to titles from the EPUB 3 nav document or the EPUB 2 NCX. */
async function readToc(
  opf: Document,
  manifest: Map<string, { href: string; type: string; props: string }>,
  base: string,
  read: (p: string) => Promise<string>,
): Promise<Map<string, string>> {
  const titles = new Map<string, string>();
  const add = (fromDir: string, href: string | null, title: string | null | undefined) => {
    const t = title?.replace(/\s+/g, ' ').trim();
    if (!href || !t) return;
    const path = resolvePath(fromDir, href);
    if (!titles.has(path)) titles.set(path, t);
  };
  const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/') + 1) : '');

  const nav = [...manifest.values()].find((m) => m.props.split(/\s+/).includes('nav'));
  if (nav) {
    try {
      const navPath = resolvePath(base, nav.href);
      const doc = new DOMParser().parseFromString(await read(navPath), 'application/xhtml+xml');
      const tocNav = Array.from(doc.getElementsByTagName('nav')).find((n) => /\btoc\b/.test(n.getAttribute('epub:type') ?? n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ?? '')) ?? doc.getElementsByTagName('nav')[0];
      for (const a of Array.from(tocNav?.getElementsByTagName('a') ?? [])) add(dirOf(navPath), a.getAttribute('href'), a.textContent);
    } catch {
      /* fall through to NCX */
    }
  }
  if (titles.size === 0) {
    const ncxId = opf.getElementsByTagNameNS('*', 'spine')[0]?.getAttribute('toc');
    const ncx = (ncxId && manifest.get(ncxId)) || [...manifest.values()].find((m) => m.type === 'application/x-dtbncx+xml');
    if (ncx) {
      try {
        const ncxPath = resolvePath(base, ncx.href);
        const doc = new DOMParser().parseFromString(await read(ncxPath), 'application/xml');
        for (const point of Array.from(doc.getElementsByTagNameNS('*', 'navPoint'))) {
          const label = point.getElementsByTagNameNS('*', 'text')[0]?.textContent;
          const src = point.getElementsByTagNameNS('*', 'content')[0]?.getAttribute('src') ?? null;
          add(dirOf(ncxPath), src, label);
        }
      } catch {
        /* no TOC titles */
      }
    }
  }
  return titles;
}
