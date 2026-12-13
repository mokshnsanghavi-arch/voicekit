/**
 * Single source of truth for the site's name and address.
 * The brief used {{SITE_NAME}} / {{DOMAIN}} placeholders; change these two
 * values (and `site` in astro.config.ts) once the real name is chosen.
 */
export const SITE_NAME = 'VoiceKit';
export const DOMAIN = 'voicekit.example';
export const SITE_URL = `https://${DOMAIN}`;

export const TAGLINE = 'Free, private voice tools that run entirely in your browser.';

export interface NavItem {
  href: string;
  label: string;
}

export const NAV: NavItem[] = [
  { href: '/read-aloud/', label: 'Read Aloud' },
  { href: '/transcribe/', label: 'Transcribe' },
  { href: '/summarise/', label: 'Summarise' },
  { href: '/settings/', label: 'Settings' },
  { href: '/privacy/', label: 'Privacy' },
];
