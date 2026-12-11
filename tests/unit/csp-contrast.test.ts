import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCsp, isAllowedHost, MODEL_HOSTS } from '../../src/config/csp.ts';

describe('Content-Security-Policy', () => {
  const headers = readFileSync('public/_headers', 'utf8');

  it('public/_headers contains exactly the policy from src/config/csp.ts', () => {
    const line = headers.split('\n').find((l) => l.trim().startsWith('Content-Security-Policy:'));
    expect(line?.split('Content-Security-Policy:')[1]?.trim()).toBe(buildCsp());
  });

  it('has the directives the brief requires', () => {
    const csp = buildCsp();
    for (const d of [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self' blob:",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'",
    ]) {
      expect(csp).toContain(d);
    }
    expect(csp).not.toMatch(/'unsafe-inline'|'unsafe-eval'|\*/);
  });

  it('turns on cross-origin isolation for multi-threaded WASM', () => {
    expect(headers).toMatch(/Cross-Origin-Opener-Policy: same-origin/);
    expect(headers).toMatch(/Cross-Origin-Embedder-Policy: require-corp/);
  });

  it('allows only this site and the model hosts', () => {
    const site = 'https://voicekit.example';
    expect(isAllowedHost(`${site}/ort/x.wasm`, site)).toBe(true);
    expect(isAllowedHost('https://huggingface.co/x', site)).toBe(true);
    expect(isAllowedHost('https://cdn.jsdelivr.net/npm/x', site)).toBe(false);
    expect(isAllowedHost('http://huggingface.co/x', site)).toBe(false);
    expect(isAllowedHost('https://evil.huggingface.co.attacker.com/', site)).toBe(false);
    expect(MODEL_HOSTS).toContain('cas-bridge.xethub.hf.co');
  });
});

// ---------------------------------------------------------------- contrast

function parseTokens(css: string, block: 'light' | 'dark'): Record<string, string> {
  const section =
    block === 'light'
      ? css.slice(css.indexOf(':root {'), css.indexOf('@media (prefers-color-scheme: dark)'))
      : css.slice(css.indexOf('@media (prefers-color-scheme: dark)'), css.indexOf('@media (prefers-reduced-motion'));
  const out: Record<string, string> = {};
  for (const m of section.matchAll(/--(c-[\w-]+):\s*(#[0-9a-f]{6})/gi)) out[m[1] as string] = m[2] as string;
  return out;
}

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}

describe('colour contrast (WCAG AA)', () => {
  const css = readFileSync('src/styles/tokens.css', 'utf8');
  const pairs: [fg: string, bg: string, min: number][] = [
    ['c-text', 'c-bg', 4.5],
    ['c-text', 'c-surface', 4.5],
    ['c-text', 'c-surface-2', 4.5],
    ['c-text-muted', 'c-bg', 4.5],
    ['c-text-muted', 'c-surface', 4.5],
    ['c-text-muted', 'c-surface-2', 4.5],
    ['c-accent', 'c-bg', 4.5],
    ['c-accent', 'c-surface', 4.5],
    ['c-on-accent', 'c-accent', 4.5],
    ['c-on-accent', 'c-accent-hover', 4.5],
    ['c-accent-soft-text', 'c-accent-soft', 4.5],
    ['c-danger', 'c-surface', 4.5],
    ['c-danger', 'c-danger-soft', 4.5],
    ['c-highlight-text', 'c-highlight', 4.5],
    ['c-border-strong', 'c-surface', 3], // non-text: control borders
    ['c-focus', 'c-bg', 3], // non-text: focus ring
  ];
  for (const mode of ['light', 'dark'] as const) {
    const t = parseTokens(css, mode);
    it.each(pairs)(`${mode}: %s on %s`, (fg, bg, min) => {
      expect(t[fg], fg).toBeDefined();
      expect(t[bg], bg).toBeDefined();
      expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(min);
    });
  }
});
