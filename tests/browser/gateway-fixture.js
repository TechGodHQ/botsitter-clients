'use strict';

// Loopback fixture that mimics the tailnet gateway shape for Playwright: it
// serves the exported static bundle and answers the same-origin /api surface,
// requiring a Tailscale-User-Login header (as `tailscale serve` injects in
// production). It describes no BotSitter operation: /api/botsitter echoes what
// arrived and serves one short event stream.
//
// Static files are served without the login header so the app shell can show
// the gateway's 403 answer; /api requests enforce the allowlist.
//
// Control endpoints (test-only, same origin):
//   POST /__fixture/reset      reset the request log
//   GET  /__fixture/requests   recorded /api requests (no credential values)

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8090);
const DIST_DIR = path.resolve(process.env.DIST_DIR || 'dist');
const ALLOWED_LOGIN = process.env.FIXTURE_ALLOWED_LOGIN || 'shiv@example.invalid';
const PREFIX = '/api/botsitter';

const CONTENT_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.map', 'application/json; charset=utf-8'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.txt', 'text/plain; charset=utf-8'],
  ['.wasm', 'application/wasm'],
]);

let requests = [];

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function loginFor(req) {
  const login = req.headers['tailscale-user-login'];
  return typeof login === 'string' ? login.trim() : '';
}

function serveStatic(res, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  const root = path.resolve(DIST_DIR);
  const relative = decoded.replace(/^\/+/, '') || 'index.html';
  let candidate = path.resolve(root, relative);
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    res.writeHead(403);
    res.end('forbidden');
    return;
  }
  if (fs.existsSync(candidate) && fs.statSync(candidate).isDirectory()) {
    candidate = path.join(candidate, 'index.html');
  }
  if (!fs.existsSync(candidate) && !path.extname(decoded)) {
    candidate = path.join(root, 'index.html');
  }
  if (!fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, {
    'content-type': CONTENT_TYPES.get(path.extname(candidate).toLowerCase()) || 'application/octet-stream',
    'cache-control': 'no-store',
  });
  fs.createReadStream(candidate).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid');

  if (url.pathname === '/health') {
    sendJson(res, 200, { status: 'ok' });
    return;
  }
  if (url.pathname === '/__fixture/reset' && req.method === 'POST') {
    requests = [];
    sendJson(res, 200, { ok: true });
    return;
  }
  if (url.pathname === '/__fixture/requests' && req.method === 'GET') {
    sendJson(res, 200, { requests });
    return;
  }

  if (url.pathname === PREFIX || url.pathname.startsWith(`${PREFIX}/`)) {
    const login = loginFor(req);
    const record = {
      method: req.method,
      path: url.pathname,
      login: login || null,
      hasAuthorization: Boolean(req.headers.authorization),
    };
    requests.push(record);
    await readBody(req);

    if (login !== ALLOWED_LOGIN) {
      sendJson(res, 403, { error: 'forbidden' });
      return;
    }

    const servicePath = url.pathname.slice(PREFIX.length) || '/';
    if (servicePath === '/events') {
      res.writeHead(200, {
        'content-type': 'text/event-stream; charset=utf-8',
        'cache-control': 'no-store',
        connection: 'keep-alive',
        'x-accel-buffering': 'no',
      });
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
      let tick = 0;
      const timer = setInterval(() => {
        tick += 1;
        res.write(`event: tick\ndata: ${JSON.stringify({ tick })}\n\n`);
        if (tick >= 3) {
          clearInterval(timer);
          res.end();
        }
      }, 60);
      req.on('close', () => clearInterval(timer));
      return;
    }

    sendJson(res, 200, {
      ok: true,
      method: req.method,
      path: servicePath,
      login,
      keyPresent: true,
    });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('method not allowed');
    return;
  }
  serveStatic(res, url.pathname);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`gateway fixture listening on http://127.0.0.1:${PORT} (dist: ${DIST_DIR})`);
});
