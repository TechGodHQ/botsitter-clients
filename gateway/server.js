'use strict';

// Small tailnet gateway for the exported BotSitter web client.
//
// It serves the static Expo export at / and proxies /api/<service>/* to the
// configured upstream for that service with the service key added server-side.
// It is meant to run behind `tailscale serve`, which injects the
// Tailscale-User-Login header; a request without that header, or with a login
// outside GATEWAY_ALLOWED_LOGINS, is rejected with 403 before any upstream
// connection is opened.
//
// The checked login is forwarded upstream in Tailscale-User-Login and any
// client-supplied Authorization header is discarded: the service key replaces
// it. The key is read from the environment at startup and never written to
// responses, logs, or the static bundle.
//
// The route table is data: a second service is one row (name, prefix, base URL
// env and key env) in SERVICE_ROUTES. Only /api/botsitter is configured here.

const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const SERVICE_ROUTES = [
  {
    name: 'botsitter',
    prefix: '/api/botsitter',
    baseUrlEnv: 'BOTSITTER_BASE_URL',
    tokenEnv: 'BOTSITTER_API_TOKEN',
  },
  // A later service adds one row here; the request path below does not change.
];

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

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

function configError(message) {
  const error = new Error(message);
  error.code = 'GATEWAY_CONFIG';
  return error;
}

function parseBaseUrl(route, raw) {
  let baseUrl;
  try {
    baseUrl = new URL(raw);
  } catch {
    throw configError(`${route.baseUrlEnv} must be an absolute http(s) URL`);
  }
  if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
    throw configError(`${route.baseUrlEnv} must use http or https`);
  }
  return baseUrl;
}

function parseService(route, env) {
  const rawBaseUrl = env[route.baseUrlEnv];
  const token = env[route.tokenEnv];
  if (!rawBaseUrl && !token) return null;
  if (!rawBaseUrl) {
    throw configError(`${route.baseUrlEnv} is required when ${route.tokenEnv} is set`);
  }
  if (!token) {
    throw configError(`${route.tokenEnv} is required when ${route.baseUrlEnv} is set`);
  }
  if (/[\r\n]/.test(token)) {
    throw configError(`${route.tokenEnv} must not contain line breaks`);
  }
  return {
    name: route.name,
    prefix: route.prefix,
    baseUrl: parseBaseUrl(route, rawBaseUrl),
    token,
  };
}

function loadConfig(env = process.env) {
  const allowedLogins = (env.GATEWAY_ALLOWED_LOGINS || '')
    .split(',')
    .map((login) => login.trim())
    .filter(Boolean);
  if (allowedLogins.length === 0) {
    throw configError('GATEWAY_ALLOWED_LOGINS must name at least one login');
  }

  const services = SERVICE_ROUTES.map((route) => parseService(route, env)).filter(Boolean);
  if (services.length === 0) {
    throw configError('at least one service route must be configured (BOTSITTER_BASE_URL, BOTSITTER_API_TOKEN)');
  }

  const port = env.PORT === undefined || env.PORT === '' ? 8080 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw configError('PORT must be an integer between 1 and 65535');
  }

  return {
    services,
    allowedLogins: new Set(allowedLogins),
    port,
    staticDir: path.resolve(env.STATIC_DIR || path.join(__dirname, '..', 'dist')),
    logger: (line) => console.log(line),
  };
}

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function parseRequestUrl(req) {
  try {
    return new URL(req.url, 'http://gateway.invalid');
  } catch {
    return null;
  }
}

function checkedLogin(req, config) {
  const login = req.headers['tailscale-user-login'];
  if (typeof login !== 'string') return null;
  const cleaned = login.trim();
  return config.allowedLogins.has(cleaned) ? cleaned : null;
}

function matchService(config, pathname) {
  for (const service of config.services) {
    if (pathname === service.prefix || pathname.startsWith(`${service.prefix}/`)) {
      return service;
    }
  }
  return null;
}

function upstreamPath(service, url) {
  const basePath = service.baseUrl.pathname.replace(/\/+$/, '');
  const suffix = url.pathname.slice(service.prefix.length);
  const joined = `${basePath}${suffix}`;
  return `${joined || '/'}${url.search}`;
}

function proxyRequest(req, res, config, service, login, url) {
  const transport = service.baseUrl.protocol === 'https:' ? https : http;

  const headers = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower)) continue;
    if (lower === 'host' || lower === 'authorization' || lower === 'tailscale-user-login') continue;
    headers[lower] = value;
  }
  headers.authorization = `Bearer ${service.token}`;
  headers['tailscale-user-login'] = login;
  // Keep SSE unencoded and unbuffered end to end.
  headers['accept-encoding'] = 'identity';

  const upstreamReq = transport.request(
    {
      protocol: service.baseUrl.protocol,
      hostname: service.baseUrl.hostname,
      port: service.baseUrl.port || undefined,
      method: req.method,
      path: upstreamPath(service, url),
      headers,
    },
    (upstreamRes) => {
      const responseHeaders = {};
      for (const [name, value] of Object.entries(upstreamRes.headers)) {
        if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) responseHeaders[name] = value;
      }
      if (res.destroyed) {
        upstreamRes.destroy();
        return;
      }
      res.writeHead(upstreamRes.statusCode || 502, responseHeaders);
      // Piping preserves chunk boundaries as they arrive (no response buffering).
      upstreamRes.pipe(res);
      upstreamRes.on('error', () => res.destroy());
    },
  );

  upstreamReq.on('error', () => {
    if (!res.headersSent) {
      sendJson(res, 502, { error: 'upstream unavailable' });
    } else {
      res.destroy();
    }
  });

  req.on('aborted', () => upstreamReq.destroy());
  res.on('close', () => {
    if (!res.writableEnded) upstreamReq.destroy();
  });

  req.pipe(upstreamReq);
}

function statFile(target) {
  try {
    return fs.statSync(target);
  } catch {
    return null;
  }
}

function resolveStaticFile(staticDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return { status: 400 };
  }
  if (decoded.includes('\0')) return { status: 400 };

  const root = path.resolve(staticDir);
  const relative = decoded.replace(/^\/+/, '');
  let candidate = path.resolve(root, relative || '.');
  if (candidate !== root && !candidate.startsWith(root + path.sep)) {
    return { status: 403 };
  }

  let stat = statFile(candidate);
  if (stat && stat.isDirectory()) {
    candidate = path.join(candidate, 'index.html');
    stat = statFile(candidate);
  }
  if (!stat || !stat.isFile()) {
    // Expo's static export writes route files such as login.html.
    const htmlCandidate = `${candidate}.html`;
    const htmlStat = statFile(htmlCandidate);
    if (htmlStat && htmlStat.isFile()) {
      candidate = htmlCandidate;
      stat = htmlStat;
    }
  }
  if (!stat || !stat.isFile()) {
    // Single-page fallback for client-side routes, but never for asset paths.
    if (path.extname(decoded)) return { status: 404 };
    const fallback = path.join(root, 'index.html');
    const fallbackStat = statFile(fallback);
    if (fallbackStat && fallbackStat.isFile()) return withinRoot(root, fallback, fallbackStat);
    return { status: 404 };
  }
  return withinRoot(root, candidate, stat);
}

function withinRoot(root, file, stat) {
  // Reject symlinks that resolve outside the exported bundle.
  let realRoot;
  let realFile;
  try {
    realRoot = fs.realpathSync(root);
    realFile = fs.realpathSync(file);
  } catch {
    return { status: 404 };
  }
  if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
    return { status: 403 };
  }
  return { file: realFile, stat };
}

function serveStatic(req, res, config, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendJson(res, 405, { error: 'method not allowed' });
    return;
  }

  const resolved = resolveStaticFile(config.staticDir, url.pathname);
  if (!resolved.file) {
    sendJson(res, resolved.status, { error: resolved.status === 403 ? 'forbidden' : 'not found' });
    return;
  }

  const extension = path.extname(resolved.file).toLowerCase();
  res.writeHead(200, {
    'content-type': CONTENT_TYPES.get(extension) || 'application/octet-stream',
    'content-length': resolved.stat.size,
    'cache-control': extension === '.html' ? 'no-cache' : 'public, max-age=3600',
  });
  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(resolved.file);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

function createGateway(config) {
  const logger = config.logger || ((line) => console.log(line));

  const server = http.createServer((req, res) => {
    const url = parseRequestUrl(req);
    const pathname = url ? url.pathname : '(unparsable)';
    res.on('finish', () => logger(`${req.method} ${pathname} ${res.statusCode}`));

    try {
      if (!url) {
        sendJson(res, 400, { error: 'bad request' });
        return;
      }
      if (url.pathname === '/health') {
        sendJson(res, 200, { status: 'ok' });
        return;
      }
      const login = checkedLogin(req, config);
      if (!login) {
        sendJson(res, 403, { error: 'forbidden' });
        return;
      }
      if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
        const service = matchService(config, url.pathname);
        if (!service) {
          sendJson(res, 404, { error: 'unknown service' });
          return;
        }
        proxyRequest(req, res, config, service, login, url);
        return;
      }
      serveStatic(req, res, config, url);
    } catch (error) {
      logger(`gateway error: ${error && error.name ? error.name : 'Error'}`);
      if (!res.headersSent) {
        sendJson(res, 500, { error: 'internal error' });
      } else {
        res.destroy();
      }
    }
  });

  // Long-lived SSE responses are expected; do not cap the request lifetime.
  server.requestTimeout = 0;
  return server;
}

function main() {
  const config = loadConfig();
  const server = createGateway(config);
  server.listen(config.port, '0.0.0.0', () => {
    const names = config.services.map((service) => service.name).join(',');
    console.log(`botsitter gateway listening on ${config.port} (services: ${names})`);
  });
  const stop = () => server.close(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (require.main === module) main();

module.exports = { createGateway, loadConfig, SERVICE_ROUTES };
