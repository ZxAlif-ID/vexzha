#!/usr/bin/env node
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const entry = resolve(root, 'src-scrapers/index.js');
const outFile = resolve(root, 'public/js/scrapers/bundle.js');
const versionFile = resolve(root, 'public/scrapers-version.json');
const MAX_BUNDLE_BYTES = 350 * 1024;

const checkOnly = process.argv.includes('--check');

mkdirSync(dirname(outFile), { recursive: true });

const res = await build({
  entryPoints: [entry],
  bundle: true,
  minify: true,
  format: 'iife',
  globalName: 'VexzhaScrapers',
  platform: 'browser',
  target: ['es2022'],
  write: false
});

const code = res.outputFiles[0].text;
const buf = Buffer.from(code, 'utf8');
const sha256 = createHash('sha256').update(buf).digest('hex');

if (buf.length > MAX_BUNDLE_BYTES) {
  console.error(`FAIL: Scraper bundle (${buf.length} B) exceeds 350 KB budget (${MAX_BUNDLE_BYTES} B).`);
  process.exit(1);
}

if (checkOnly) {
  const existing = readFileSync(outFile, 'utf8');
  const existingHash = createHash('sha256').update(existing, 'utf8').digest('hex');
  const manifest = JSON.parse(readFileSync(versionFile, 'utf8'));
  if (existingHash !== sha256 || manifest.sha256 !== sha256) {
    console.error('FAIL: public/js/scrapers/bundle.js is out of sync with src-scrapers/. Run npm run compile:scrapers.');
    process.exit(1);
  }
  console.log(`PASS: Scraper bundle fresh (${buf.length} bytes, sha256=${sha256.slice(0, 12)})`);
  process.exit(0);
}

writeFileSync(outFile, buf);
const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
writeFileSync(
  versionFile,
  JSON.stringify(
    {
      version: pkg.version,
      bytes: buf.length,
      sha256,
      bundlePath: 'public/js/scrapers/bundle.js'
    },
    null,
    2
  ) + '\n',
  'utf8'
);

console.log(`Built ${outFile} (${(buf.length / 1024).toFixed(2)} KB, sha256=${sha256.slice(0, 12)})`);
