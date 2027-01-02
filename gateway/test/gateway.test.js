'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createGateway, loadConfig } = require('../server.js');
const { createStubBotsitter } = require('../scripts/stub-botsitter.js');

const TOKEN = 'test-only-service-key-9a3c1f27';
const ALLOWED = 'shiv@example.com,ops@example.com';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address().port));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  });
}

function httpRequest(port, requestPath, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port, path: requestPath, method, headers, agent: false },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          }),
        );
      },
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function readEventStream(port, requestPath, headers) {
  return new Promise((resolve, reject) => {
    const req = http.get({ hostname: '127.0.0.1', port, path: requestPath, headers, agent: false }, (res) => {
      const chunks = [];
      const times = [];
      res.on('data', (chunk) => {
        chunks.push(chunk.toString('utf8'));
        times.push(Date.now());
      });
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: chunks.join(''), times }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

function makeStaticDir() {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'botsitter-gateway-static-'));
  fs.writeFileSync(
    path.join(staticDir, 'index.html'),
    '<!doctype html><html><body><script src="/assets/app.js"></script>index</body></html>',
  );
  fs.mkdirSync(path.join(staticDir, 'assets'));
  fs.writeFileSync(path.join(staticDir, 'assets', 'app.js'), 'console.log("app");');
  return staticDir;
}

function baseEnv(stubPort, staticDir) {
  return {
    BOTSITTER_BASE_URL: `http://127.0.0.1:${stubPort}`,
    BOTSITTER_API_TOKEN: TOKEN,
    GATEWAY_ALLOWED_LOGINS: ALLOWED,
    STATIC_DIR: staticDir,
  };
}

async function startGateway(env) {
  const logs = [];
  const config = loadConfig(env);
  config.logger = (line) => logs.push(line);
  const server = createGateway(config);
  const port = await listen(server);
  return { server, port, logs };
}

test('botsitter tailnet gateway integration', async (t) => {
  const stub = createStubBotsitter();
  const stubPort = await listen(stub.server);
  const staticDir = makeStaticDir();
  const gateway = await startGateway(baseEnv(stubPort, staticDir));

  t.after(async () => {
    await closeServer(gateway.server);
    await closeServer(stub.server);
    fs.rmSync(staticDir, { recursive: true, force: true });
  });

  await t.test('health is open without a tailscale identity', async () => {
    const response = await httpRequest(gateway.port, '/health');
    assert.equal(response.status, 200);
    assert.match(response.body, /"status":"ok"/);
    assert.equal(stub.requests.length, 0);
  });

  await t.test('missing or non-allowlisted login is rejected before the service', async () => {
    const noHeader = await httpRequest(gateway.port, '/api/botsitter/hello');
    assert.equal(noHeader.status, 403);
    const wrongLogin = await httpRequest(gateway.port, '/api/botsitter/hello', {
      headers: { 'tailscale-user-login': 'eve@example.com' },
    });
    assert.equal(wrongLogin.status, 403);
    const staticNoHeader = await httpRequest(gateway.port, '/');
    assert.equal(staticNoHeader.status, 403);
    assert.ok(!noHeader.body.includes(TOKEN));
    assert.equal(stub.requests.length, 0, 'denied requests must never reach the service');
  });

  await t.test('serves the static export to an allowed login', async () => {
    const response = await httpRequest(gateway.port, '/', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /text\/html/);
    assert.ok(!response.body.includes(TOKEN));
  });

  await t.test('proxies /api/botsitter and forwards the checked login', async () => {
    const response = await httpRequest(gateway.port, '/api/botsitter/hello?x=1', {
      headers: {
        'tailscale-user-login': 'shiv@example.com',
        authorization: 'Bearer client-supplied-token',
      },
    });
    assert.equal(response.status, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.path, '/hello');
    assert.equal(payload.login, 'shiv@example.com');
    assert.equal(payload.keyPresent, true);
    assert.ok(!response.body.includes(TOKEN), 'the gateway must not reflect the service key');

    const last = stub.requests[stub.requests.length - 1];
    assert.equal(last.method, 'GET');
    assert.equal(last.path, '/hello');
    assert.equal(last.login, 'shiv@example.com');
    assert.equal(last.keyPresent, true);
    assert.equal(last.headers.authorization, `Bearer ${TOKEN}`);
  });

  await t.test('the exact service prefix proxies to /', async () => {
    const response = await httpRequest(gateway.port, '/api/botsitter', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.equal(response.status, 200);
    const payload = JSON.parse(response.body);
    assert.equal(payload.path, '/');
  });

  await t.test('an unconfigured /api route is a local 404', async () => {
    const before = stub.requests.length;
    const response = await httpRequest(gateway.port, '/api/docket/anything', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.equal(response.status, 404);
    assert.equal(stub.requests.length, before);
  });

  await t.test('streams SSE through the gateway without buffering', async () => {
    const response = await readEventStream(gateway.port, '/api/botsitter/events', {
      'tailscale-user-login': 'shiv@example.com',
    });
    assert.equal(response.status, 200);
    assert.match(response.headers['content-type'], /text\/event-stream/);

    const events = response.body.match(/data: /g) || [];
    assert.ok(events.length >= 3, `expected at least 3 streamed events, got ${events.length}`);
    assert.ok(
      response.times[response.times.length - 1] - response.times[0] >= 100,
      'events must arrive over time, not in one buffered chunk',
    );
    assert.ok(!response.body.includes(TOKEN));
    assert.ok(stub.requests.some((request) => request.path === '/events'));
  });

  await t.test('upstream failures are generic and never leak the key', async () => {
    const closed = http.createServer();
    const closedPort = await listen(closed);
    await closeServer(closed);

    const failing = await startGateway({
      BOTSITTER_BASE_URL: `http://127.0.0.1:${closedPort}`,
      BOTSITTER_API_TOKEN: TOKEN,
      GATEWAY_ALLOWED_LOGINS: ALLOWED,
      STATIC_DIR: staticDir,
    });

    try {
      const response = await httpRequest(failing.port, '/api/botsitter/hello', {
        headers: { 'tailscale-user-login': 'shiv@example.com' },
      });
      assert.equal(response.status, 502);
      assert.ok(!response.body.includes(TOKEN));
      for (const line of failing.logs) assert.ok(!line.includes(TOKEN));
    } finally {
      await closeServer(failing.server);
    }
  });

  await t.test('static path traversal is refused', async () => {
    const encoded = await httpRequest(gateway.port, '/%2e%2e/%2e%2e/package.json', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.ok([403, 404].includes(encoded.status), `unexpected status ${encoded.status}`);
    assert.ok(!encoded.body.includes('"name": "botsitter-clients"'));

    const encodedSlash = await httpRequest(gateway.port, '/..%2f..%2fpackage.json', {
      headers: { 'tailscale-user-login': 'shiv@example.com' },
    });
    assert.ok([403, 404].includes(encodedSlash.status));
  });

  await t.test('logs never contain the service key', async () => {
    assert.ok(gateway.logs.length > 0);
    for (const line of gateway.logs) assert.ok(!line.includes(TOKEN), `log leaked key: ${line}`);
  });
});

test('gateway config requires at least one configured service', () => {
  assert.throws(
    () => loadConfig({ GATEWAY_ALLOWED_LOGINS: ALLOWED }),
    /at least one service route must be configured/,
  );
  assert.throws(
    () => loadConfig({ GATEWAY_ALLOWED_LOGINS: ALLOWED, BOTSITTER_BASE_URL: 'http://127.0.0.1:9' }),
    /BOTSITTER_API_TOKEN is required/,
  );
  assert.throws(
    () => loadConfig({ GATEWAY_ALLOWED_LOGINS: '' }),
    /GATEWAY_ALLOWED_LOGINS/,
  );
});
