import type { AstroIntegration } from 'astro';
import { createHash } from 'node:crypto';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * After the build, find every inline <script> and <style> in the generated
 * HTML, hash it, and add the hashes to the CSP in dist/_headers.
 *
 * Why: Astro emits a small inline script that defines <astro-island> for
 * hydration. `script-src 'self'` alone would block it and no island would load.
 * Hashes allow exactly those bytes and nothing else, so the policy stays
 * equivalent to the one in the brief. The build fails if a page contains
 * an inline event handler or style attribute, which hashes can't cover.
 */
export function cspHeaders(): AstroIntegration {
  return {
    name: 'csp-headers',
    hooks: {
      'astro:build:done': async ({ dir, logger }) => {
        const outDir = fileURLToPath(dir);
        const htmlFiles = await listHtml(outDir);
        const scriptHashes = new Set<string>();
        const styleHashes = new Set<string>();
        const problems: string[] = [];

        for (const file of htmlFiles) {
          const html = await readFile(file, 'utf8');
          for (const m of html.matchAll(/<script(?![^>]*\bsrc=)([^>]*)>([\s\S]*?)<\/script>/gi)) {
            const attrs = m[1] ?? '';
            const body = m[2] ?? '';
            // JSON-LD is data, not script; browsers don't execute it.
            if (/type=["']?application\/ld\+json/i.test(attrs)) continue;
            if (body.trim() === '') continue;
            scriptHashes.add(sha256(body));
          }
          for (const m of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)) {
            const body = m[1] ?? '';
            if (body.trim() !== '') styleHashes.add(sha256(body));
          }
          if (/\son[a-z]+=["']/i.test(stripScripts(html))) problems.push(`${file}: inline event handler`);
          if (/\sstyle=["']/i.test(stripScripts(html))) problems.push(`${file}: inline style attribute`);
        }

        if (problems.length) {
          throw new Error(`CSP would block these:\n${problems.join('\n')}`);
        }

        const headersPath = join(outDir, '_headers');
        let headers = await readFile(headersPath, 'utf8');
        const scriptExtra = [...scriptHashes].map((h) => `'sha256-${h}'`).join(' ');
        const styleExtra = [...styleHashes].map((h) => `'sha256-${h}'`).join(' ');
        headers = headers.replace(/^(\s*Content-Security-Policy:.*)$/m, (line) => {
          let out = line;
          if (scriptExtra) out = out.replace("script-src 'self' 'wasm-unsafe-eval'", `script-src 'self' 'wasm-unsafe-eval' ${scriptExtra}`);
          if (styleExtra) out = out.replace("default-src 'self';", `default-src 'self'; style-src 'self' ${styleExtra};`);
          return out;
        });
        await writeFile(headersPath, headers);
        logger.info(`added ${scriptHashes.size} script hash(es) and ${styleHashes.size} style hash(es) to dist/_headers`);
      },
    },
  };
}

function sha256(s: string): string {
  return createHash('sha256').update(s, 'utf8').digest('base64');
}

function stripScripts(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '');
}

async function listHtml(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listHtml(p)));
    else if (entry.name.endsWith('.html')) out.push(p);
  }
  return out;
}
