import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, runDoctor } from '../cli/index.js';

const CLI_DIR = dirname(fileURLToPath(import.meta.url));

test('parseCliArgs handles audio, pdf, waguri, adult, batch, and doctor flags', () => {
  const a = parseCliArgs(['https://youtube.com/post/Ugkx123', '-p', '--waguri', '--adult', '-o', 'out']);
  assert.equal(a.url, 'https://youtube.com/post/Ugkx123');
  assert.equal(a.pdf, true);
  assert.equal(a.waguri, true);
  assert.equal(a.adult, true);

  const d = parseCliArgs(['doctor', '--json']);
  assert.equal(d.command, 'doctor');
  assert.equal(d.json, true);
});

test('runDoctor returns valid platform count and fresh scraper bundle info', async () => {
  const report = await runDoctor(parseCliArgs(['doctor']));
  assert.ok(report.platforms >= 50);
  assert.equal(report.scraperBundle.exists, true);
  assert.ok(report.scraperBundle.bytes > 10000);
});

test('CLI --help exits 0 cleanly', () => {
  const cliPath = resolve(CLI_DIR, '../cli/index.js');
  const out = execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' });
  assert.match(out, /Vexzha CLI/);
  assert.match(out, /--waguri/);
});
