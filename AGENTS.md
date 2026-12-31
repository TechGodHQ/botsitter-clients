# BotSitter Clients

The web and Android apps for [BotSitter](https://github.com/TechGodHQ/botsitter). Web and mobile come first; a desktop app follows. The structure is copied from [iris-clients](https://github.com/TechGodHQ/iris-clients): one Expo and expo-router code base for web and Android, and a small gateway that holds the service's key.

## Clients own nothing
Clients show what the services hold. A client may keep an unsent draft and its gateway address, and nothing another device would miss. No client-only rule decides what a task needs.

## Links are read live
A Docket ruling or an Iris thread shown in a task is read from the service that owns it. The client stores no copy.

## The API comes from the backend
Use the TypeScript client generated from BotSitter's contract. Never write or generate a second description of the API here. If an operation is missing, it is added in the backend first.

## Keys stay in the gateway
The browser bundle, the app, responses, logs and URLs never hold a service key. Clients talk only to the gateway: same origin on web, the gateway address on Android.

## Test data is made up
Tests and screenshots use synthetic fixtures. Never commit real conversations, names, addresses or hostnames.

---

# Development

Use Node 24 or newer supported Node LTS with npm. Install the lockfile with `npm ci`; no local-file dependency substitutions.

Run `npx expo install --check`, `npm run typecheck`, `npm test -- --ci --runInBand`, `npm run build:web`, then `npm run test:browser`. The gateway integration tests run with `npm run test:gateway`; the container path is `docker compose -f gateway/docker-compose.test.yml up --build --abort-on-container-exit --exit-code-from test`. Browser and gateway tests exercise the exported static UI and loopback fixtures; they are not live production auth/CORS acceptance.

Agent context source is .creed/config/. Never hand-edit AGENTS.md. Install `github.com/techgodhq/creed@v0.4.1`, then run `creed validate`, `creed sync`, and `creed diff`. Only agents target is enabled.

Stage source paths explicitly; never add node_modules, dist, .expo, .creed/.outputs, test-results or playwright-report. Keep generated build outputs ignored. Validate the final committed tree and exact remote PR SHA.

The upstream dependency audit is an unresolved release/deployment blocker, not a claim of clean security. Do not use blind force downgrades to manufacture green audit results.
