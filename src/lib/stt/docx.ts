import JSZip from 'jszip';
import type { Segment } from './spec.ts';
import { clock } from './format.ts';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function para(text: string, opts: { bold?: boolean; size?: number; grey?: boolean } = {}): string {
  const rpr = [opts.bold ? '<w:b/>' : '', opts.grey ? '<w:color w:val="666666"/>' : '', opts.size ? `<w:sz w:val="${opts.size}"/>` : ''].join('');
  return `<w:p><w:r>${rpr ? `<w:rPr>${rpr}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(text)}</w:t></w:r></w:p>`;
}

function timedPara(s: Segment): string {
  return (
    '<w:p>' +
    `<w:r><w:rPr><w:color w:val="666666"/></w:rPr><w:t xml:space="preserve">[${esc(clock(s.start))}] </w:t></w:r>` +
    `<w:r><w:t xml:space="preserve">${esc(s.text.trim())}</w:t></w:r>` +
    '</w:p>'
  );
}

/**
 * A minimal Word (.docx) file of the transcript: a title, then one paragraph
 * per segment, with or without its start time. Built in the browser with JSZip.
 */
export async function toDocx(segments: readonly Segment[], title: string, withTimestamps: boolean): Promise<Blob> {
  const body = withTimestamps
    ? segments.map(timedPara).join('')
    : para(
        segments
          .map((s) => s.text.trim())
          .filter(Boolean)
          .join(' '),
      );
  const document =
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    para(title, { bold: true, size: 32 }) +
    body +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>' +
    '</w:body></w:document>';

  const zip = new JSZip();
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
  );
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '</Relationships>',
  );
  zip.file('word/document.xml', document);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
}
