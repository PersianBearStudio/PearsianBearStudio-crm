/**
 * Zero-inline-script / CSP scan (INTEGRATION_ARCHITECTURE.md §9.1).
 *
 * The app ships a strict CSP (`script-src 'self'`), which only works if no
 * page ever emits an inline script or an inline event handler. Astro will
 * happily inline a small `<script>` when it can, so this scan is the gate:
 *
 *   1. no `<script>` without a `src=` attribute in any built HTML file;
 *   2. no inline event handlers (`onclick=`, `onload=`, ...) and no
 *      `javascript:` URIs;
 *   3. every script `src` is same-origin (starts with `/`);
 *   4. `public/_headers` still carries `script-src 'self'` with no
 *      `unsafe-inline` in the script source list.
 *
 * Run: node scripts/check-inline-scripts.mjs   (or npm run check:csp)
 * Exit: 0 = pass, 1 = violations found.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const distDir = join(root, 'dist');
const headersFile = join(root, 'public', '_headers');

/** Inline handlers Astro/authoring must never emit (CSP breaks them anyway). */
const INLINE_HANDLER = /\son[a-z]+\s*=\s*["'][^"']*["']/i;
const JAVASCRIPT_URI = /href\s*=\s*["']\s*javascript:/i;
const SCRIPT_TAG = /<script\b[^>]*>/gi;
const SCRIPT_SRC = /\bsrc\s*=\s*["']([^"']*)["']/i;

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith('.html')) out.push(full);
  }
  return out;
}

const problems = [];
let htmlFiles = 0;
let scriptTags = 0;

for (const file of walk(distDir)) {
  htmlFiles += 1;
  const rel = relative(root, file).replace(/\\/g, '/');
  const html = readFileSync(file, 'utf8');

  for (const match of html.matchAll(SCRIPT_TAG)) {
    scriptTags += 1;
    const tag = match[0];
    const src = tag.match(SCRIPT_SRC);
    if (!src) {
      problems.push(`${rel}: inline <script> without src= -> ${tag.slice(0, 120)}`);
      continue;
    }
    if (!src[1].startsWith('/')) {
      problems.push(`${rel}: off-origin script src "${src[1]}"`);
    }
  }

  if (INLINE_HANDLER.test(html)) {
    problems.push(`${rel}: inline event handler attribute`);
  }
  if (JAVASCRIPT_URI.test(html)) {
    problems.push(`${rel}: javascript: URI`);
  }
}

const headers = readFileSync(headersFile, 'utf8');
const cspLine = headers.split(/\r?\n/).find((line) => line.includes('Content-Security-Policy:')) ?? '';
const scriptSrcList = (cspLine.match(/script-src\s+([^;]+)/i)?.[1] ?? '').trim();
if (scriptSrcList !== "'self'") {
  problems.push(`public/_headers: script-src is "${scriptSrcList}", expected exactly 'self'`);
}

if (problems.length > 0) {
  console.error(`CSP scan FAILED (${problems.length} problem(s)):`);
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}

console.log(
  `CSP scan passed: ${htmlFiles} HTML file(s), ${scriptTags} script tag(s), ` +
    `0 inline scripts, 0 inline handlers, script-src 'self'.`,
);
