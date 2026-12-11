import { cleanPdfPages, type PdfLine, type PdfPage } from '../text/pdf-clean.ts';

/**
 * Extract text from a PDF with pdf.js, grouped into lines with positions so
 * the cleaner can spot headers, footers and paragraph breaks.
 * pdf.js and its worker are loaded only when a PDF is opened, from this site.
 */
export async function readPdf(data: ArrayBuffer, onProgress?: (page: number, pages: number) => void): Promise<{ text: string; removedLines: number; pages: number }> {
  const pdfjs = await import('pdfjs-dist');
  const workerUrl = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default;
  pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;

  const task = pdfjs.getDocument({
    data: new Uint8Array(data),
    // Character maps and standard fonts are copied to /pdfjs/ by scripts/copy-vendor.mjs.
    cMapUrl: '/pdfjs/cmaps/',
    cMapPacked: true,
    standardFontDataUrl: '/pdfjs/standard_fonts/',
    // We only read text: no image decoding, no rendering.
    useWasm: false,
    isOffscreenCanvasSupported: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;

  try {
    const pages: PdfPage[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      pages.push({ lines: groupLines(content.items as PdfTextItem[], viewport.height), height: viewport.height });
      page.cleanup();
      onProgress?.(n, doc.numPages);
    }
    const { text, removedLines } = cleanPdfPages(pages);
    return { text, removedLines, pages: doc.numPages };
  } finally {
    // Destroying the loading task also shuts down the pdf.js worker.
    await task.destroy();
  }
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

/** Group pdf.js text items into lines, keeping the order the PDF draws them. */
export function groupLines(items: PdfTextItem[], pageHeight: number): PdfLine[] {
  const lines: PdfLine[] = [];
  let cur: PdfLine | null = null;
  let lastEnd = 0;
  let breakNext = false;

  for (const it of items) {
    if (typeof it.str !== 'string' || !it.transform) continue;
    const [a = 0, b = 0, , , e = 0, f = 0] = it.transform;
    const size = it.height || Math.hypot(a, b) || 10;
    const x = e;
    const y = pageHeight - f;
    const width = it.width ?? 0;

    const sameLine = cur && !breakNext && Math.abs(y - cur.y) < size * 0.5 && x >= lastEnd - size;
    if (!sameLine) {
      if (cur && cur.text.trim()) lines.push(cur);
      cur = { text: it.str, x, y, width, height: size };
    } else if (cur) {
      const gap = x - lastEnd;
      const needsSpace = gap > size * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(it.str);
      cur.text += (needsSpace ? ' ' : '') + it.str;
      cur.width = x + width - cur.x;
      cur.height = Math.max(cur.height, size);
    }
    lastEnd = x + width;
    breakNext = !!it.hasEOL;
  }
  if (cur && cur.text.trim()) lines.push(cur);
  return lines;
}
