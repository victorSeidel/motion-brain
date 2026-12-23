# Verification record

## Google Playground origin compatibility regression

The updated source passed `npm run typecheck`, `npm run lint`, `npm run build`, and all 112 Vitest tests in seven files (13.39 seconds). New coverage includes the exact observed Google Playground origin, another generated origin, null opt-in/opt-out, the Render service origin, localhost and the malicious suffix lookalike. Actual HTTP requests, OPTIONS without credentials, SSE and native WebSocket handshakes on both /ws and /ws/diagnostics passed. A Playground-origin host and same-origin controller authenticated separately, forwarded an explicitly marked manual protocol sample and exchanged feedback. Unauthorized and unauthenticated clients remained denied; public error CORS and restrictive admin/metrics headers passed. Malformed-origin debug logging was checked for secret redaction. Rejected upgrade sockets are closed correctly and server shutdown completes. The earlier full-stack/load record below remains historical; no new public Render deployment or published Playground/browser/device test was performed.

Environment: Windows PowerShell, Node v22.16.0, npm 11.21.3. Commands run from the project root.

| Check                                 | Actual result                                                                                                                                                 |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Dependency tree                       | `npm ls --depth=0` passed; complete package-lock.json included                                                                                                |
| Strict TypeScript                     | `npm run typecheck` passed                                                                                                                                    |
| ESLint                                | `npm run lint` passed                                                                                                                                         |
| Vitest                                | `npm test`: 4 files, 39 tests passed, 5.71 seconds                                                                                                            |
| Production build                      | `npm run build` passed: compiled server, browser SDK/declarations, Vite assets                                                                                |
| Actual WebSocket integration          | Passed in Vitest: REST creation, independent host/controller sockets, motion forwarding, feedback and close/cleanup                                           |
| Sensor logic                          | Tests passed for synchronous iOS permission calls, no packets before events, null unavailable channels, raw/filtered rates, calibration and foreground gating |
| Built server HTTP smoke               | 200 for /, /controller/ABC234, /testbench, /admin login shell, /docs, /openapi.json, /sdk/MotionBrainClient.js, /health and /ready                            |
| OpenAPI artifact                      | `npm run docs:export` generated docs/openapi.json from the real registered routes                                                                             |
| Supplementary core checks             | 12 passed: quaternion math, LRU/TTL, credentials, comparison, scrypt and clock estimate                                                                       |
| Supplementary real Node SQLite checks | Migration idempotence, 42 prepared queries/binding arities, session lifecycle/auth/isolation/capacity/expiry and integrity passed                             |

The 39 Vitest tests also exercise better-sqlite3 directly; the supplementary native SQLite checks were a fallback during initial dependency restrictions, not a replacement for the final integration suite. Compiled operator commands for migration, integrity checking and consistent online backup also completed successfully against a real better-sqlite3 database. Sensor unit tests inject browser event objects; they are not physical-device tests.

## Local synthetic load

The compiled server ran on 127.0.0.1:3100, one process, in-memory SQLite for isolation. The load generator used five independent sessions with one controller each, a 30Hz target and ten seconds of streaming. Actual elapsed time includes connection setup and final drain. No real phone samples were generated or implied.

```json
{
  "sessions": 5,
  "controllersPerSession": 1,
  "targetHz": 30,
  "elapsedSeconds": 10.4211165,
  "sent": 1267,
  "received": 1267,
  "feedbackReceived": 85,
  "deliveryRatio": 1,
  "loopbackClientToClientMs": {
    "p50": 1.006199999999808,
    "p95": 2.03650000000016,
    "p99": 2.7041999999999007
  }
}
```

These are observed shared-process monotonic-clock controller-to-host transport durations on loopback, not measured internet one-way latency or smartphone performance. The target frequency is not a claim that Windows timers sustained exactly 30Hz. Results depend on CPU scheduling and concurrent machine activity. The load script's output is the source of these numbers.

## Environment issues resolved during validation

Initial npm registry requests failed with EACCES and offline installation lacked cached dependencies. Dependencies and a complete lockfile subsequently became available in the shared workspace, and the actual checks above were run. The Vite/Vitest default config bundler could not enumerate parent directories under the Windows sandbox; using `--configLoader runner` worked. tsx could not query the restricted OS account API (`uv_os_get_passwd`), so operator commands now execute compiled scripts without that dependency.

## Still external

Public HTTPS/reverse-proxy deployment, Docker image execution, iOS Safari/Android hardware behavior, physical sensor fidelity, screen rotation on real devices, vibration/wake lock/fullscreen, mobile Wi-Fi handover, and the published Google Playground Signal Bench acceptance sequence were not performed. Docker CLI was present but its engine pipe was unavailable, so container execution could not be tested. Run the physical procedure in TROUBLESHOOTING.md before relying on deployment acceptance. No independent security audit or hosting guarantees are claimed.
