# Motion Brain 1.0

Self-hosted, native WebSocket infrastructure connecting physical smartphone sensors to browser games. One Fastify server serves a mobile controller, host test bench, protected admin console, REST API, Swagger UI and static SDK. SQLite persists sessions and credentials; bounded memory carries motion. No game physics, account provider, Socket.IO or Playground SDK is required.

**Verification status:** strict typecheck, ESLint, production build and all 112 Vitest tests passed, including Google Playground origin/CORS compatibility over HTTP, SSE and real WebSocket handshakes. Actual REST/WebSocket integration and a local synthetic load test passed. The complete npm lockfile is included. No physical-device, published Google Playground or public deployment acceptance is claimed. See the [verification record](docs/VERIFICATION.md).

## Run

```sh
npm ci
npm run setup
npm run build
npm start
```

Windows PowerShell: use `npm.cmd`. Setup creates an ignored .env with a random administrator password and stable token secret; save the password securely. Open http://localhost:3000. For a phone, deploy HTTPS and set PUBLIC_BASE_URL to that reachable address. Production requires explicit HTTPS URL, TOKEN_SECRET and scrypt ADMIN_PASSWORD_HASH. Do not use localhost in the phone QR URL.

| Route                          | Purpose                                                       |
| ------------------------------ | ------------------------------------------------------------- |
| /                              | Public landing and service status                             |
| /controller, /controller/:code | Mobile physical sensor controller                             |
| /testbench                     | Real standalone host, QR, paddle, charts, feedback and report |
| /admin                         | Password-protected operational data/actions                   |
| /developer                     | Native integration example and SDK download                   |
| /docs, /openapi.json           | Interactive and machine-readable OpenAPI 3.1                  |
| /health, /ready                | Liveness and SQLite readiness                                 |
| /api/v1                        | Versioned REST endpoints                                      |
| /ws                            | Initial-message authenticated native WebSocket                |
| /ws/diagnostics                | Optional bounded standalone JSON echo                         |
| /metrics                       | Administrator-protected Prometheus counters                   |

The first phone flow: create session in testbench → scan real QR → Connect → Enable sensors → confirm actual event counts → Calibrate → rotate/swing → inspect packets/paddle → send feedback. No fake sensor data is produced. The explicitly enabled manual touchscreen mode is marked `source:"manual"`.

## Commands

```sh
npm run dev          # API watch mode
npm run typecheck    # strict TypeScript, all source/scripts/tests
npm run lint
npm test             # Vitest + two independent real WS clients
npm run build        # server, browser SDK with declarations, Vite UI
npm start            # single public server, loads .env
npm run db:migrate
npm run db:check
npm run db:backup -- ./data/backups/manual.sqlite
npm run load         # isolated, prominently labeled synthetic load
npm run docs:export  # regenerate docs/openapi.json from registered routes
docker compose up --build -d
```

## Integrate

```js
import { MotionBrainClient } from "https://YOUR_HOST/sdk/MotionBrainClient.js";
const brain = new MotionBrainClient("https://YOUR_HOST");
brain.onMotion((packet) => {
  if (packet.orientation) updateGamePaddle(packet.orientation);
});
brain.onError((error) => console.error(error.message));
const session = await brain.createSession({
  gameId: "motion-pong",
  gameName: "Motion Pong 3D",
  maxControllers: 1,
});
// Display session.controllerUrl as a QR code. Keep hostToken private.
brain.connect();
// On deliberate game end: await brain.closeSession();
```

If script imports are restricted, [examples/playground-native.js](examples/playground-native.js) is a copy-paste native fetch/WebSocket host with reconnection and cleanup. It loads no external code. The [exact protocol](docs/PROTOCOL.md) defines authentication, role permissions, data units, orientation conventions, errors and timing limits. Dynamic Google Playground HTTPS origins use `CORS_ALLOWED_DOMAIN_SUFFIXES=scf.usercontent.goog`; only genuinely opaque `Origin: null` requests need `ALLOW_NULL_ORIGIN=true`. CORS is not authentication. See the [Render origin configuration and diagnosis](docs/PLAYGROUND-ORIGINS.md).

## Layout

`src/server` boots Fastify; `src/config` validates environment; `src/routes` exposes APIs; `src/websocket` handles authenticated routing; `src/sessions` owns persisted session rules; `src/controllers` provides profiles; `src/motion` contains quaternion adapters; `src/database/migrations` contains SQLite schema; `src/cache` supplies memory and optional Redis building blocks; `src/security`, `src/middleware`, `src/validation`, `src/metrics`, `src/logging`, `src/services`, `src/types`, `src/utils` separate cross-cutting concerns. `src/client` is a lightweight TypeScript/Vite frontend with controller/dashboard/testbench/admin modules. Public compiled SDK, tests, scripts, docs, deployment config and persistent data directory are included.

## Operational boundaries

Default deployment is **one instance**. The Redis adapter exposes async cache and pub/sub plus periodic status snapshots; it does not distribute SQLite session authority or WS routes. Raw motion samples are not written to SQLite. Per-session persisted metrics contain connection snapshots and received/forwarded/dropped counters; processing/RTT statistics are bounded process-wide measurements. Dashboard logs are sanitized audit/connection events; raw Pino logs stay in your private process log sink. Admin settings are operator preferences, not live security-policy edits. SDK clock-offset estimation is optional via `enableClockEstimation()` and `getClockEstimate()` after at least three ping exchanges; its symmetry assumption and uncertainty do not establish measured one-way latency. No motion recording is implemented.

Docker and CI use `npm ci` with the included lockfile. Local load validation used five sessions, one controller each, a 30Hz target and ten seconds of streaming: 1,267 packets sent/received, 100% delivery, 1.01ms p50 / 2.04ms p95 local controller-to-host transport duration. This is a synthetic loopback measurement, not smartphone or internet latency. Browser/device behavior, public HTTPS deployment, Docker execution and Google Playground acceptance still require validation in the intended environment.

Read [deployment and storage](docs/DEPLOYMENT.md), [security/privacy](docs/SECURITY.md), [troubleshooting and physical acceptance](docs/TROUBLESHOOTING.md). Free hosting persistence, uptime and uninterrupted WebSockets are not guaranteed. STORAGE_PERSISTENT is an operator declaration; unconfirmed storage produces a dashboard warning.
