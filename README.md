# botsitter-clients

Web and Android app skeleton for [BotSitter](https://github.com/TechGodHQ/botsitter): one Expo / expo-router code base plus a small tailnet gateway that holds the service key.

The client owns nothing. It shows what the services hold, reads links live and never keeps a second description of the API — see [.creed/config/project.md](.creed/config/project.md).

## What this is

This repository is the BotSitter client surface as it exists today:

- Expo 58 / expo-router 58 / react-native-web static export
- A sidebar screen with Everything, folders with their topics, unfiled topics and the archive; create, rename, move, archive and restore topics; create, rename, reorder and delete folders
- Wide screens keep the sidebar beside the selected topic; at phone width the sidebar is the first screen and Back returns to it; the selected topic survives a reload on web through the URL
- A gateway that serves the export and proxies `/api/botsitter/*` with the key held server-side
- The native gateway-address screen
- A synthetic loopback contract fixture for topics, folders, tasks, messages and questions, built from [botsitter/docs/contract.md](https://github.com/TechGodHQ/botsitter/blob/main/docs/contract.md)
- jest and Playwright harnesses against loopback fixtures
- GitHub Actions CI, Creed context and the MIT license

Tasks, messages and questions arrive in the client with later BotSitter slices (BOTSITTERC-3 onwards); this slice builds their server-side fixture and seeds it for those tests.

## Backend contract and the temporary adapter

The backend at `botsitter@9ab7c538` fixes the topic, folder, task, message and question shapes in `docs/contract.md`, but its generated TypeScript client (`generated/ts-client/index.ts`) currently exposes only `botsitter_info` because `api/operations.yaml` declares only that operation. There is no generated topic client to import yet.

`src/lib/botsitter-contract.ts` is therefore a temporary adapter: it mirrors only the folder and topic operations in contract §3.1 and §3.2, invents no operation, and never carries a service key (it calls the gateway). Replace it with the generated client when the backend adds those operations (BOTSITTER-3). The fixture data follows the contract, stays synthetic, and lives in test-only code.

## Prerequisites

- Node 24+ (hosted verification uses Node 26)
- npm 11+
- Docker (only for the gateway container test)

## Setup

```sh
npm ci
npx expo install --check   # must show "Dependencies are up to date"
```

## Development

```sh
npm run web               # Expo dev server (Metro)
```

## Tests and CI checks

```sh
npm run lint
npm run typecheck         # tsc --noEmit, zero errors required
npm test -- --ci --runInBand
npm run test:gateway      # node --test against the gateway and stand-in upstream
npm run build:web         # static export -> dist/
npx playwright install chromium
npm run test:browser      # exported bundle behind the loopback gateway fixture
docker compose -f gateway/docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from test
```

The image build runs `gateway/scripts/scan-bundle.js` over `dist`; a bundle that references `BOTSITTER_API_TOKEN` or any value passed in `SCAN_TOKENS` fails the build.

## Tailnet gateway

`gateway/` serves the static export and proxies `/api/<service>/*` to the configured upstream. It is meant to run behind `tailscale serve`, which injects `Tailscale-User-Login`: requests without that header, or with a login outside the allowlist, receive 403 before anything reaches the service. `/health` stays open for checks.

The route table is data (`SERVICE_ROUTES` in `gateway/server.js`). The only row today is:

- `/api/botsitter` -> `BOTSITTER_BASE_URL` with `BOTSITTER_API_TOKEN`

A second service adds one row (name, prefix, base URL env, key env); the proxy path does not change. The checked login is forwarded upstream in `Tailscale-User-Login`; any client `Authorization` header is discarded and replaced by the configured key.

Environment variables:

- `BOTSITTER_BASE_URL` — BotSitter base URL the gateway forwards to (required).
- `BOTSITTER_API_TOKEN` — BotSitter key, held only in the gateway process (required).
- `GATEWAY_ALLOWED_LOGINS` — comma-separated Tailscale logins allowed through (required).
- `PORT` — listen port, default `8080`.
- `STATIC_DIR` — exported web root, default `dist` (the image sets `/app/dist`).

Build and run the container:

```sh
docker build -f gateway/Dockerfile -t botsitter-clients-gateway .
docker run --rm -p 127.0.0.1:8080:8080 \
  -e BOTSITTER_BASE_URL=https://botsitter.example.ts.net \
  -e BOTSITTER_API_TOKEN=... \
  -e GATEWAY_ALLOWED_LOGINS=you@example.com \
  botsitter-clients-gateway
```

Then expose it only through `tailscale serve` (do not publish a public port). Deployment on the tailnet is a separate operator decision; this repository does not provision the key, deploy or publish anything.

## Gateway URL configuration

- **Web:** no configuration. The bundle is served by the gateway, so the client always calls `location.origin + "/api"`.
- **Native:** the gateway base URL comes from build-time config — `EXPO_PUBLIC_GATEWAY_URL` or `expo.extra.gatewayUrl` in `app.json` — and can be changed from the in-app settings screen. The chosen URL is validated and stored on the device. No key is entered, stored or sent.

## Endpoint URL policy

| Scheme | Host | Allowed? |
|--------|------|----------|
| https:// | any | Yes |
| http:// | localhost, 127.0.0.1, ::1 | Yes (loopback) |
| http:// | 100.64.0.0–100.127.255.255 | Yes (Tailscale CGNAT) |
| http:// | *.ts.net | Yes (Tailscale MagicDNS) |
| http:// | *.local, *.internal, other | **Rejected** |
| ftp://, ws://, etc. | any | **Rejected** |

Rationale: `.local` and `.internal` are not proof of a real tailnet. Only actual Tailscale 100.64/10 IPs and `*.ts.net` MagicDNS names are trusted for unencrypted HTTP. All other non-loopback hosts require HTTPS.

## No client-held key

- The browser and native app never receive, store or send a service key.
- The app calls only the gateway: same origin on web, the configured gateway URL on native.
- The gateway holds `BOTSITTER_API_TOKEN` server-side and strips any client `Authorization` header before proxying.
- Browser and gateway tests assert that requests carry no `Authorization` header and that no key value appears in the bundle, responses or logs.

## Fixture boundary

`fixtures/botsitter-fixture.js` is a loopback, in-memory BotSitter contract fixture: folder, topic, task, message and question operations from `botsitter/docs/contract.md`, with synthetic seed data, idempotency keys and the contract's error shapes. `tests/browser/gateway-fixture.js` puts the gateway's checked-login shape in front of it for Playwright. `gateway/scripts/stub-botsitter.js` remains the minimal echo upstream used only by the gateway proxy tests. No production endpoint, inbox, message, credential or personal data is touched.

## Audit blockers and acceptance boundary

`npm audit --omit=dev` is an unresolved release/deployment gate, not a security clearance. At this commit it reports 2 moderate, 0 high and 0 critical findings in production dependencies (literal `npm audit --omit=dev --json` output). CI fails only on critical vulnerabilities and records the counts; do not force-downgrade to manufacture green.

## Credits

The structure is copied from [TechGodHQ/iris-clients](https://github.com/TechGodHQ/iris-clients) at `a28e803`; the Iris-specific client, SDK and fixtures were removed.

## License

[MIT](LICENSE)
