#!/usr/bin/env node
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { networkInterfaces } from 'node:os';
import { extname, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = resolve(__dirname, '..');
const publicDir = resolve(root, 'public');
const port = Number(process.env.PORT || 4173);
const lanRequested = process.argv.includes('--lan') || process.env.HOST === '0.0.0.0';
const bindHost = lanRequested ? '0.0.0.0' : (process.env.HOST || '127.0.0.1');

const DEFAULT_UA = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Mobile Safari/537.36';
const MAX_IMG_BYTES = 12 * 1024 * 1024;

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
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.woff2': 'font/woff2',
  '.md': 'text/plain; charset=utf-8'
};

function buildImageProxyHeaders(targetUrl, explicitReferer = '') {
  const headers = {
    'User-Agent': DEFAULT_UA,
    Accept: 'image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8'
  };
  let host = '';
  try {
    host = new URL(targetUrl).hostname.toLowerCase();
  } catch {}
  if (host.includes('ggpht.com') || host.includes('googleusercontent.com') || host.includes('ytimg.com')) {
    return headers;
  }
  if (host.includes('pximg.net')) {
    headers.Referer = 'https://www.pixiv.net/';
    headers.Origin = 'https://www.pixiv.net';
    return headers;
  }
  if (explicitReferer && /^https?:\/\//i.test(explicitReferer)) {
    headers.Referer = explicitReferer;
  }
  return headers;
}

async function handleImageProxy(reqUrl, res) {
  const target = reqUrl.searchParams.get('u') || '';
  const referer = reqUrl.searchParams.get('r') || '';
  if (!/^https?:\/\//i.test(target)) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Valid http(s) u parameter required' }));
    return;
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 15000);
  try {
    const upstream = await fetch(target, {
      headers: buildImageProxyHeaders(target, referer),
      redirect: 'follow',
      signal: ctrl.signal
    });
    const ct = (upstream.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (!upstream.ok || !ct.startsWith('image/')) {
      res.writeHead(upstream.status === 403 ? 403 : 502, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, status: upstream.status, contentType: ct, error: 'Non-image or blocked upstream response' }));
      return;
    }
    const len = Number(upstream.headers.get('content-length') || 0);
    if (len > MAX_IMG_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Image exceeds 12 MB proxy limit' }));
      return;
    }
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (buf.length > MAX_IMG_BYTES) {
      res.writeHead(413, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Image exceeds 12 MB proxy limit' }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': ct,
      'Cache-Control': 'public, max-age=3600',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(buf);
  } catch (err) {
    res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: err?.message || 'Image proxy failed' }));
  } finally {
    clearTimeout(timer);
  }
}

async function readRequestBody(req) {
  const chunks = [];
  let total = 0;
  for await (const ch of req) {
    total += ch.length;
    if (total > 2 * 1024 * 1024) throw new Error('Body too large');
    chunks.push(ch);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function handleApiFetchProxy(req, reqUrl, res) {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  let payload = {};
  if (req.method === 'POST') {
    try {
      const raw = await readRequestBody(req);
      payload = raw ? JSON.parse(raw) : {};
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid JSON body' }));
      return;
    }
  } else {
    payload = { url: reqUrl.searchParams.get('u') || '', method: 'GET' };
  }

  const target = String(payload.url || '').trim();
  if (!/^https?:\/\//i.test(target)) {
    res.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: false, error: 'Valid http(s) url required' }));
    return;
  }

  const method = String(payload.method || 'GET').toUpperCase();
  const headers = { 'User-Agent': DEFAULT_UA, ...(payload.headers || {}) };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.min(30000, Number(payload.timeoutMs) || 15000));
  try {
    const resp = await fetch(target, {
      method,
      headers,
      body: (method === 'POST' || method === 'PUT' || method === 'PATCH') ? (payload.body ?? '') : undefined,
      redirect: payload.redirect === 'manual' ? 'manual' : 'follow',
      signal: ctrl.signal
    });
    const outHeaders = {};
    resp.headers.forEach((v, k) => { outHeaders[k.toLowerCase()] = v; });
    const body = await resp.text();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({
      ok: resp.ok,
      status: resp.status,
      finalUrl: resp.url || target,
      headers: outHeaders,
      body
    }));
  } catch (err) {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(JSON.stringify({
      ok: false,
      status: 0,
      finalUrl: target,
      headers: {},
      body: '',
      error: err?.message || 'Proxy fetch failed'
    }));
  } finally {
    clearTimeout(timer);
  }
}

const server = createServer(async (req, res) => {
  const reqUrl = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
  const rawPath = reqUrl.pathname;

  if (rawPath === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ ok: true, service: 'vexzha-preview' }));
    return;
  }
  if (rawPath === '/_vximg') {
    await handleImageProxy(reqUrl, res);
    return;
  }
  if (rawPath === '/_vxapi/fetch') {
    await handleApiFetchProxy(req, reqUrl, res);
    return;
  }

  let rel = decodeURIComponent(rawPath).replace(/^\/+/, '');
  if (!rel) rel = 'index.html';
  if (rel === 'favicon.ico') rel = 'favicon.svg';

  let target = resolve(publicDir, rel);
  if (!target.startsWith(publicDir) || !existsSync(target) || statSync(target).isDirectory()) {
    const rootTarget = resolve(root, rel);
    if (rootTarget.startsWith(root) && existsSync(rootTarget) && !statSync(rootTarget).isDirectory()) {
      target = rootTarget;
    } else {
      res.writeHead(404);
      res.end('Not Found');
      return;
    }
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
      console.log(`  LAN (${nic.name}): http://${nic.address}:${port}/`);
    }
  }
});
