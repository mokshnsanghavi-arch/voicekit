import { markdownToText } from '../text/markdown.ts';
import { cleanPlainText, normalizeChars, tidyWhitespace } from '../text/normalize.ts';
import { blocksToText, htmlToBlocks } from './html-text.ts';

export type SourceKind = 'paste' | 'txt' | 'md' | 'pdf' | 'epub' | 'docx';

export interface LoadedDocument {
  title: string;
  /** Cleaned text: paragraphs separated by blank lines, "# " lines start chapters. */
  text: string;
  kind: SourceKind;
  /** Identifies the source so a listening position can be found again. */
  sourceKey: string;
  /** A short note about the clean-up, shown to the user. */
  note?: string;
}

export const ACCEPTED_FILES = '.pdf,.epub,.docx,.txt,.md,.markdown,text/plain,text/markdown,application/pdf,application/epub+zip,application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** Files larger than this are refused up front, so a phone doesn't run out of memory. */
export const MAX_FILE_BYTES = 200 * 1024 * 1024;

export class UnsupportedFileError extends Error {}

export function fileKind(file: File): SourceKind | null {
  const name = file.name.toLowerCase();
  if (name.endsWith('.pdf') || file.type === 'application/pdf') return 'pdf';
  if (name.endsWith('.epub') || file.type === 'application/epub+zip') return 'epub';
  if (name.endsWith('.docx')) return 'docx';
  if (/\.(md|markdown)$/.test(name) || file.type === 'text/markdown') return 'md';
  if (name.endsWith('.txt') || file.type.startsWith('text/')) return 'txt';
  return null;
}

const titleFromName = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim() || 'Untitled';

export async function readFile(file: File, onProgress?: (message: string) => void): Promise<LoadedDocument> {
  const kind = fileKind(file);
  if (!kind) throw new UnsupportedFileError(`${file.name} isn't a file type Read Aloud can open. Try a PDF, EPUB, Word (.docx), text or Markdown file.`);
  if (file.size > MAX_FILE_BYTES) throw new UnsupportedFileError(`${file.name} is larger than 200 MB, which is too big to open safely in a browser tab.`);
  const sourceKey = `file:${file.name}:${file.size}:${file.lastModified}`;
  const title = titleFromName(file.name);

  switch (kind) {
    case 'txt':
      return { title, kind, sourceKey, text: cleanPlainText(await file.text()) };
    case 'md':
      return { title, kind, sourceKey, text: markdownToText(await file.text()) };
    case 'pdf': {
      const { readPdf } = await import('./pdf.ts');
      onProgress?.('Reading the PDF…');
      const r = await readPdf(await file.arrayBuffer(), (n, total) => onProgress?.(`Reading page ${n} of ${total}…`));
      if (!r.text.trim()) {
        throw new UnsupportedFileError('This PDF has no text layer. It may be a scanned image; Read Aloud can only read PDFs that contain text.');
      }
      const note = r.removedLines > 0 ? `Removed ${r.removedLines} page numbers and repeated header or footer lines.` : undefined;
      return { title, kind, sourceKey, text: r.text, ...(note && { note }) };
    }
    case 'epub': {
      const { readEpub } = await import('./epub.ts');
      onProgress?.('Reading the book…');
      const r = await readEpub(await file.arrayBuffer());
      const text = tidyWhitespace(normalizeChars(r.text));
      return { title: r.title || title, kind, sourceKey, text: cleanChapters(text), note: `${r.chapters.length} chapters.` };
    }
    case 'docx': {
      const mammoth = (await import('mammoth')).default;
      onProgress?.('Reading the document…');
      const { value: html } = await mammoth.convertToHtml(
        { arrayBuffer: await file.arrayBuffer() },
        // Skip images: we only need the words.
        { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
      );
      const doc = new DOMParser().parseFromString(html, 'text/html');
      const text = blocksToText(htmlToBlocks(doc.body), { chapters: true });
      return { title, kind, sourceKey, text: cleanChapters(text) };
    }
    default:
      throw new UnsupportedFileError(`Unsupported file type: ${kind}`);
  }
}

/** Plain-text clean-up that keeps "# " chapter lines intact. */
function cleanChapters(text: string): string {
  return cleanPlainText(text);
}

export async function pastedSource(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return `paste:${Array.from(new Uint8Array(hash).slice(0, 12), (b) => b.toString(16).padStart(2, '0')).join('')}`;
}
