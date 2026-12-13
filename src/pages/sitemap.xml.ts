import type { APIRoute } from 'astro';
import { SITE_URL } from '../config/site.ts';

/** Indexable pages only (settings and 404 are noindex). */
export const PAGES = ['/', '/read-aloud/', '/transcribe/', '/summarise/', '/privacy/', '/credits/'];

export const GET: APIRoute = () => {
  const urls = PAGES.map((p) => `  <url><loc>${SITE_URL}${p}</loc></url>`).join('\n');
  const body = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
  return new Response(body, { headers: { 'Content-Type': 'application/xml; charset=utf-8' } });
};
