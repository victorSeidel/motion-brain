# Troubleshooting and acceptance

| Symptom                           | Check                                                                                                                                                                                                |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sensor permission denied          | Reopen directly in mobile Safari/Chrome over HTTPS, tap Enable sensors, check browser settings. Do not request through the game's iframe.                                                            |
| Granted but zero events           | UI deliberately waits for actual events. Check device hardware/support, OS permission, foreground tab and Permissions Policy. API presence does not prove readings.                                  |
| Phone cannot reach QR URL         | PUBLIC_BASE_URL must be reachable from the phone. localhost refers to the phone itself. Check certificate and DNS.                                                                                   |
| CORS rejection in Playground      | Inspect actual origin through diagnostics/cors. Explicitly enable ALLOW_NULL_ORIGIN for `Origin: null`; use exact origin otherwise. Restart after changing environment.                              |
| WS closes immediately             | Check HTTPS→WSS URL, proxy upgrade handling, allowed origin, initial auth timeout, correct role token, protocolVersion 1.0. Do not put credentials in URL.                                           |
| Controller slot full              | A disconnected controller reserves its slot during grace. Reconnect with its tab credential, explicitly Disconnect/revoke, or wait for grace. Refreshing without tab storage may require re-pairing. |
| No motion in host                 | Wait for auth_ok and controller_connected. Enable sensors; check actual event counts, paused state, manual mode, background page and server rate limits.                                             |
| Paired but no host                | Host must establish /ws and authenticate independently; REST creation alone is not a socket connection.                                                                                              |
| Jumps after screen rotation       | Recalibrate in the new screen orientation. Check game axis mapping against PROTOCOL.md.                                                                                                              |
| Vibration does nothing            | Feature may be unsupported or require prior user activation; check haptics checkbox. Intensity cannot be guaranteed by browsers.                                                                     |
| Reconnect fails after restart     | Keep TOKEN_SECRET and SQLite volume. All old socket statuses reset. An offline controller outside grace must pair again.                                                                             |
| Dashboard login fails             | Use generated password, not its stored hash. Production requires correctly formatted scrypt hash. Run setup only when no .env exists.                                                                |
| npm fails with EACCES to registry | This may be execution environment network policy. Use an environment allowed to access the npm registry; do not interpret this as a passing build.                                                   |
| Database unavailable              | Ensure directory is writable by the non-root container user; check full disk, mounted volume and /ready.                                                                                             |

## Physical acceptance (not performed in this workspace)

1. Build/deploy to a public HTTPS URL; confirm /ready.
2. Desktop /testbench → Create session. Confirm real code and QR.
3. Scan with a physical phone, open directly, Connect, Enable sensors using the button.
4. Confirm actual event counts rise and unavailable channels remain null.
5. Hold neutral, Calibrate; rotate/swing gently; verify desktop packets and paddle reflect the phone. Verify calibrated/raw readings differ after neutral capture.
6. Record actual host reception rate, host RTT and arrival jitter. Do not label timestamp difference as measured one-way network latency.
7. Send game feedback and 40ms vibration if supported; request/reset calibration.
8. Toggle Wi-Fi/background briefly; return within grace and verify reconnection plus continued sequence numbers. Try a different host/session and verify isolation.
9. Disconnect the phone, re-pair, close the host session, verify both sockets end and slots release.
10. Test iOS Safari and Android Chrome, portrait/landscape, denial/no-event scenarios, unsupported wake lock/fullscreen/vibration.

## Google Playground Signal Bench (not performed)

Enable diagnostic endpoints and the observed origin policy. In the published Signal Bench, call HTTPS diagnostic ping, echo, cors and optional stream. Connect WSS /ws/diagnostics and send `{"pitch":18,"yaw":-32,"roll":8}`; verify exact external echo. Next create a session with native fetch, authenticate the game's /ws host socket, scan controllerUrl on a physical phone and forward received `orientation` to the game's paddle. Test its actual iframe's network behavior. A successful local echo is not a claim of Google Playground acceptance.

## Automated checks

Vitest has unit/API tests and real network tests using two independent ws clients plus native REST fetch. `npm run load` runs explicitly labeled synthetic sessions; configure LOAD_BASE_URL, LOAD_SESSIONS, LOAD_CONTROLLERS, LOAD_HZ and LOAD_SECONDS. It reports measured sent/received counts and shared-process controller-to-host transport percentiles, not smartphone benchmarks. Run against an isolated instance; public creation/pairing quotas deliberately constrain large runs. No benchmark results are invented when the script has not run.
