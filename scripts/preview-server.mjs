#!/usr/bin/env node
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const port = Number(process.env.PORT || 4173);
const lanRequested = process.argv.includes('--lan') || process.env.HOST === '0.0.0.0';
const bindHost = lanRequested ? '0.0.0.0' : (process.env.HOST || '127.0.0.1');

const VIRTUAL_KEYWORDS = [
  'wsl', 'hyper-v', 'vethernet', 'wireguard', 'tailscale', 'zerotier',
  'clash', 'sing-box', 'mihomo', 'outline', 'tun', 'tap', 'virtualbox',
  'vmware', 'docker', 'loopback', 'npcap', 'hamachi'
];

function getLanAddresses() {
  const ifaces = networkInterfaces();
  const out = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    const low = name.toLowerCase();
    if (VIRTUAL_KEYWORDS.some((k) => low.includes(k))) continue;
    for (const addr of addrs || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        out.push({ name, address: addr.address });
      }
    }
  }
  return out;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.md': 'text/plain; charset=utf-8'
};

const server = createServer((req, res) => {
  const rawPath = (req.url || '/').split('?')[0];
  if (rawPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, service: 'vexzha-preview' }));
    return;
  }
  let rel = decodeURIComponent(rawPath).replace(/^\/+/, '');
  if (!rel) rel = 'landing/index.html';
  if (rel === 'favicon.ico') rel = 'public/favicon.svg';
  const target = resolve(root, rel);
  if (!target.startsWith(root) || !existsSync(target) || statSync(target).isDirectory()) {
    res.writeHead(404);
    res.end('Not Found');
    return;
  }
  const ext = extname(target).toLowerCase();
  res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
  res.end(readFileSync(target));
});

server.listen(port, bindHost, () => {
  console.log(`Vexzha preview server listening on http://${bindHost === '0.0.0.0' ? '127.0.0.1' : bindHost}:${port}`);
  if (bindHost === '0.0.0.0') {
    const lans = getLanAddresses();
    for (const nic of lans) {
      console.log(`  LAN (${nic.name}): http://${nic.address}:${port}/public/index.html`);
    }
  }
});
