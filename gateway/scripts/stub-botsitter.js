'use strict';

// Test-only stand-in upstream for the gateway harness. It describes no
// BotSitter operation: it echoes what the gateway sent it (path, checked
// login, whether a key header was present) and serves one short event stream.
// Never used against a real BotSitter instance.

const http = require('node:http');

function json(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  });
  res.end(body);
}

function createStubBotsitter() {
  const requests = [];

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://stub.invalid');

    if (url.pathname === '/__stats') {
      json(res, 200, { count: requests.length, requests });
      return;
    }

    const record = {
      method: req.method,
      path: url.pathname,
      login: req.headers['tailscale-user-login'] ?? null,
      keyPresent: Boolean(req.headers.authorization),
      headers: req.headers,
      body: '',
    };
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      record.body = Buffer.concat(chunks).toString('utf8');
      requests.push(record);

      if (url.pathname === '/events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          'x-accel-buffering': 'no',
        });
        let tick = 0;
        const timer = setInterval(() => {
          tick += 1;
          res.write(`event: tick\ndata: ${JSON.stringify({ tick })}\n\n`);
          if (tick >= 3) {
            clearInterval(timer);
            res.end();
          }
        }, 60);
        res.on('close', () => clearInterval(timer));
        return;
      }

      json(res, 200, {
        ok: true,
        method: req.method,
        path: url.pathname,
        login: record.login,
        keyPresent: record.keyPresent,
      });
    });
  });

  return { server, requests };
}

module.exports = { createStubBotsitter };

if (require.main === module) {
  const port = Number(process.env.PORT || 9100);
  const { server } = createStubBotsitter();
  server.listen(port, '0.0.0.0', () => {
    console.log(`stub botsitter listening on ${port}`);
  });
}
