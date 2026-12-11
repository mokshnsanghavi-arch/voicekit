import { cleanPlainText } from './normalize.ts';

/**
 * Turn Markdown into text that reads well aloud. Level-1 headings are kept as
 * "# Title" lines, which the document builder treats as chapter starts. Other
 * headings become their own paragraph. Code blocks are dropped.
 */
export function markdownToText(md: string): string {
  let s = md.replace(/\r\n?/g, '\n');
  // Front matter
  s = s.replace(/^---\n[\s\S]*?\n---\n/, '');
  // Fenced and indented code blocks
  s = s.replace(/^(```|~~~)[^\n]*\n[\s\S]*?^\1[^\n]*$/gm, '');
  // HTML comments and tags
  s = s.replace(/<!--[\s\S]*?-->/g, '').replace(/<\/?[a-zA-Z][^>]*>/g, '');
  // Setext headings
  s = s.replace(/^(.+)\n=+\s*$/gm, '# $1').replace(/^(.+)\n-{2,}\s*$/gm, '## $1');

  const out: string[] = [];
  for (const raw of s.split('\n')) {
    let line = raw;
    // Reference definitions and horizontal rules
    if (/^\s{0,3}\[[^\]]+\]:\s*\S+/.test(line)) continue;
    if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line)) {
      out.push('');
      continue;
    }
    // Table separator rows
    if (/^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(line)) continue;
    // Headings
    const h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (h) {
      const title = inline(h[2] ?? '');
      out.push('', h[1] === '#' ? `# ${title}` : title, '');
      continue;
    }
    // Blockquotes and list markers ("+" isn't a bullet in plain text, so convert it)
    line = line.replace(/^\s*(>\s?)+/, '').replace(/^(\s*)\+\s+/, '$1- ');
    // Table rows: "| a | b |" → "a, b."
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const cells = line.split('|').map((c) => inline(c).trim()).filter(Boolean);
      line = cells.length ? `${cells.join(', ')}.` : '';
    }
    out.push(inline(line));
  }
  return cleanPlainText(out.join('\n'));
}

function inline(s: string): string {
  return s
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images → alt text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // links → text
    .replace(/\[([^\]]+)\]\[[^\]]*\]/g, '$1') // reference links
    .replace(/<(https?:\/\/[^>]+)>/g, '') // autolinks
    .replace(/`([^`]+)`/g, '$1') // inline code
    .replace(/(\*\*|__)(.+?)\1/g, '$2') // bold
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2') // italic
    .replace(/~~(.+?)~~/g, '$1');
}
