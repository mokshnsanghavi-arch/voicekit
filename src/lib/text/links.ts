/**
 * Web links inside pasted text. Text copied from Google, ChatGPT or a web page
 * often carries links like "Kudle Beach (https://www.google.com/search?q=…&kgmid=…)"
 * or "[Kudle Beach](https://…)" and citation marks like "[3]". Those are not words
 * and must not become key terms, sentence breaks or summary text.
 */

/** A web address, with or without https://. Stops at whitespace, quotes and closing brackets. */
export const URL_RE = /\b(?:https?:\/\/|www\.)[^\s<>"'”’)\]]+/gi;

/** Remove links but keep the words around them. */
export function stripLinks(text: string): string {
  return (
    text
      // [label](url) → label
      .replace(/\[([^\]\n]{1,200})\]\(\s*(?:https?:\/\/|www\.)[^)\s]*\s*\)/gi, '$1')
      // <https://…> autolinks
      .replace(/<\s*(?:https?:\/\/|www\.)[^>\s]*\s*>/gi, '')
      // " (https://…)" after a name: drop it with its brackets
      .replace(/\s*\(\s*(?:https?:\/\/|www\.)[^)\s]*\s*\)/gi, '')
      // any other bare link
      .replace(URL_RE, '')
      // citation marks: [1], [12], [1, 2], [3–5]
      .replace(/\s*\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]/g, '')
      // tidy what removals left behind
      .replace(/\(\s*\)/g, '')
      .replace(/[ \t]+([,.;:!?])/g, '$1')
      .replace(/[ \t]{2,}/g, ' ')
  );
}

/**
 * Hide links from a sentence splitter: "?" and "." inside an address are not
 * sentence ends. Returns the protected text and a function that puts them back.
 */
export function protectLinks(text: string): { text: string; restore: (s: string) => string } {
  const found: string[] = [];
  const masked = text.replace(URL_RE, (m) => {
    found.push(m);
    return `\uE000${found.length - 1}\uE001`;
  });
  if (found.length === 0) return { text, restore: (s) => s };
  return { text: masked, restore: (s) => s.replace(/\uE000(\d+)\uE001/g, (_, i: string) => found[Number(i)] ?? '') };
}
