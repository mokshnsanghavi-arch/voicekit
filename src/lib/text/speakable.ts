/**
 * What the voice model actually receives. The text on screen stays as written;
 * this only tidies what is sent to the speech engine. Résumés and web pages are
 * full of things a phonemizer handles badly or slowly: addresses, long URLs,
 * "|" separators, "&", "C++", "50%". Each one becomes something that can be spoken.
 */

const EMAIL = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const URL_OR_HOST = /\b(?:https?:\/\/|www\.)[^\s,;)]+|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|in|co|dev|app|edu|gov|ai|me)(?:\/[^\s,;)]*)?/gi;

const spokenDots = (s: string) => s.replace(/\./g, ' dot ').replace(/\s+/g, ' ').trim();

export function toSpeakable(text: string): string {
  const out = text
    // A link in brackets after a name ("Om Beach (https://…)") or a Markdown link: say only the name.
    .replace(/\[([^\]\n]{1,200})\]\(\s*(?:https?:\/\/|www\.)[^)\s]*\s*\)/gi, '$1')
    .replace(/\s*\(\s*(?:https?:\/\/|www\.)[^)\s]*\s*\)/gi, '')
    // Citation marks like [1] or [2, 3].
    .replace(/\s*\[\d{1,3}(?:\s*[,–-]\s*\d{1,3})*\]/g, '')
    .replace(EMAIL, (m) => spokenDots(m.replace('@', ' at ')))
    .replace(URL_OR_HOST, (m) => {
      // Say the site, not the whole path or query string.
      const host = m.replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0] ?? m;
      return spokenDots(host);
    })
    .replace(/&/g, ' and ')
    .replace(/(\d)\s*%/g, '$1 percent')
    .replace(/\+\+/g, ' plus plus')
    .replace(/[|•·▪►▸◦●■□]/g, ', ')
    .replace(/(?<=\p{L})\s*[/\\]\s*(?=\p{L})/gu, ' ')
    .replace(/[~*_#=<>{}[\]^`]/g, ' ')
    .replace(/\s*,(?:\s*,)+/g, ',')
    .replace(/\s+,/g, ',')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : text;
}

/** Last resort for a segment the voice model rejected: letters, digits and basic punctuation only. */
export function plainest(text: string): string {
  const out = text
    .replace(/[^\p{L}\p{N}\s.,;:!?'"-]/gu, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(out) ? out : '';
}
