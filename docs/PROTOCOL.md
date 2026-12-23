# Motion Brain protocol 1.0

HTTP and native WebSockets share one port. Production uses HTTPS/WSS. Session creation returns the host token exactly once. Controller URLs contain a six-character pairing code only. Pairing exchanges that code for a separate controller token. Keep both tokens private; never put them in query strings. REST errors have `success:false,error:{code,message,requestId}`. Protected REST endpoints use `Authorization: Bearer <role token>`. The administrator bearer value is the setup-generated password, verified against its scrypt hash; it is never a host token.

## Connection contract

1. `POST /api/v1/sessions` with `gameId`, `gameName`, optional `protocolVersion:"1.0"`, `maxControllers:1..4`, `controllerType`, `metadata`.
2. Display the returned pairing code and encode `controllerUrl` as a QR code. Do not encode the entire creation response.
3. Connect a native WebSocket to `websocketUrl` (`/ws`). Within `WS_AUTH_TIMEOUT_MS`, send:

```json
{
  "type": "auth",
  "protocolVersion": "1.0",
  "role": "host",
  "sessionId": "SESSION",
  "token": "HOST_TOKEN"
}
```

4. The phone sends `POST /api/v1/controllers/pair` with `pairingCode`, `deviceName`, optional `controllerType` and `protocolVersion`. It authenticates its WebSocket with:

```json
{
  "type": "auth",
  "protocolVersion": "1.0",
  "role": "controller",
  "sessionId": "SESSION",
  "controllerId": "CONTROLLER",
  "token": "CONTROLLER_TOKEN"
}
```

5. Wait for `auth_ok` before treating the socket as authenticated. `auth_ok` includes `protocolVersion`, `clientId`, `sessionId`, `role`, `serverTime`. `session_state` follows. `auth_error` ends the connection.
6. Observer sockets use `role:"observer"` and a host token supplied by the trusted host operator. They are read-only and limited to four per session. Sharing the host token gives host authority; observers are not a separate least-privilege capability in v1. Do not give untrusted viewers a host token.
7. Host token authenticates session status/close/refresh/regenerate-code. Controller token authenticates only its own controller status/disconnect. Closing a session revokes controller credentials and makes its host credential unusable. `disconnect` revokes a controller slot; simply closing the socket permits temporary reconnection.

## Message permissions

All messages are JSON objects with a string `type`. Client routing fields are rejected. Server envelopes attach trusted `sessionId`, `controllerId` where appropriate, and server timestamps. Unknown types and unexpected fields are rejected. There are no wildcard room broadcasts across sessions.

| Type                                                                  | Sender                         | Receiver / behavior                                                                                                                                |
| --------------------------------------------------------------------- | ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| auth                                                                  | unauthenticated client         | server; one initial authentication                                                                                                                 |
| auth_ok, auth_error                                                   | server                         | authenticating socket                                                                                                                              |
| session_state                                                         | server                         | authorized session sockets                                                                                                                         |
| controller_connected, controller_disconnected, controller_reconnected | server                         | other sockets in same session                                                                                                                      |
| motion                                                                | controller                     | host and authorized observers                                                                                                                      |
| button                                                                | controller                     | host, observers                                                                                                                                    |
| gesture                                                               | controller                     | host, observers                                                                                                                                    |
| calibration                                                           | controller or host             | controller reports neutral quaternion; host sends `requested:true`                                                                                 |
| calibration_reset                                                     | controller or host             | opposite role; reset local neutral state                                                                                                           |
| controller_status                                                     | controller                     | host, observers; bounded status and event counts                                                                                                   |
| haptic                                                                | host                           | session controllers; max 200ms duration, optional at most 5 pattern elements of 0..100ms with total at most 200ms, at least 500ms between commands |
| game_feedback                                                         | host                           | controllers; `event` max 80 chars, optional `message` max 200 chars, optional intensity 0..1                                                       |
| pause, resume                                                         | host or controller             | opposite role, updates shared session state                                                                                                        |
| ping                                                                  | authenticated socket           | server replies with same timestamp and optional nonce                                                                                              |
| pong                                                                  | server or authenticated socket | timestamp correlation, no routing                                                                                                                  |
| error                                                                 | server                         | offending socket                                                                                                                                   |
| session_closed                                                        | server                         | affected sockets before close                                                                                                                      |

```json
{ "type": "button", "button": "primary", "pressed": true }
```

```json
{ "type": "gesture", "gesture": "forehand", "intensity": 0.7 }
```

```json
{ "type": "haptic", "duration": 40, "intensity": 0.6 }
```

The browser vibration API cannot express intensity; intensity remains game metadata. Unsupported vibration is ignored. The mobile UI sends swing estimates inside motion packets; the explicit `gesture` message is available for game-specific classifiers. Haptics are opt-out at the controller. A host cannot target arbitrary controller IDs in v1; feedback goes to all controllers in its session.

## Motion packet

Required: `type:"motion"`, `version:1`, monotonically increasing integer `seq`, finite millisecond `timestamp`, `orientation` (quaternion or null), `calibrated` boolean. Optional: `rawOrientation`, `euler`, `acceleration`, `accelerationIncludingGravity`, `rotationRate`, `rawRotationRate`, `swing`, `buttons`, `screenAngle`, `sensorCounts`, `source` (`sensor` default or `manual`). All nonfinite values are rejected. Full schema: `src/validation/index.ts`. Unknown fields, including client-supplied routing metadata, are rejected. Raw rotation rate is preserved before the controller's noise dead zone; swing estimates are omitted when linear acceleration is unavailable.

```json
{
  "type": "motion",
  "version": 1,
  "seq": 42,
  "timestamp": 1798761600000,
  "orientation": { "x": 0, "y": 0, "z": 0, "w": 1 },
  "rawOrientation": { "x": 0, "y": 0, "z": 0, "w": 1 },
  "euler": { "alpha": 0, "beta": 0, "gamma": 0 },
  "acceleration": null,
  "accelerationIncludingGravity": null,
  "rotationRate": null,
  "calibrated": true,
  "source": "sensor"
}
```

The example demonstrates format only. It is not a measurement. Null means unavailable. The controller omits stale sensor channels by sending null. Partial browser acceleration vectors become null if an axis is unavailable; partial Euler/rotation fields can contain null. The controller sends no sensor packets before actual events, after readings go stale, while backgrounded, or after permission denial without readings. An orientation-only device may stream orientation while acceleration stays null.

Quaternions use Hamilton multiplication, scalar last `(x,y,z,w)`, right-handed axes, normalized on the server. Inputs with norm <= .01 or >= 3, or individual components outside [-2,2], are invalid. Phone axes follow the browser device coordinate frame: X right across the screen, Y toward its top, Z outward. Browser Euler angles use degrees and intrinsic Z-X'-Y'' (`alpha`, `beta`, `gamma`). `rawOrientation` is a screen-corrected, uncalibrated quaternion; original device Euler values are preserved independently. Screen correction post-multiplies by a Z rotation of `-screen.orientation.angle`. `orientation` is inverse(neutral) × current, then handedness, sensitivity, dead zone and quaternion smoothing. Left-handed mode mirrors Y and Z components. Sensitivity scales rotation from identity by spherical interpolation. Preview smoothing is display-only in addition to configurable processing smoothing.

Adapters in `src/motion/math.ts`: `euler(alpha,beta,gamma)`, `pitchYawRoll(pitch,yaw,roll)` (degrees; intrinsic Y-X-Z, yaw about Y, pitch about X, roll about Z), `normalize(q)`, `multiply(a,b)`. Calibrate after screen rotation to establish a new comfortable neutral frame. Real browser coordinate behavior still needs physical device validation; games must map this documented frame to their own world axes.

Acceleration is m/s²; rotation rate is browser alpha/beta/gamma degrees/s. Linear acceleration and gravity-inclusive acceleration are separate. Physical absolute position is unknown. Swing intensity and forehand/backhand are heuristic estimates based on linear acceleration magnitude/direction, not guaranteed measurements. No accelerometer integration claims absolute 3D tracking.

## Timing, ordering and pressure

Server adds `serverReceiveTimestamp` and `serverForwardTimestamp` (wall clock ms) to motion. Processing durations and WS RTT use server monotonic time. Seq duplicates and regressing seq/timestamps are dropped. Sequence gaps are counted, not proof of network packet loss; browsers may intentionally skip motion samples. Controller clock timestamp is not trusted for one-way latency. Clock steps can make a controller's packet timestamps regress; the built-in controller enforces increasing values.

Normal forwarding is immediate without batching or per-sample SQLite writes. Latest motion replaces earlier cached motion. If a host's buffered bytes exceed 32KiB, only its most recent pending motion survives. Important event messages are sent individually. Above 128KiB, a slow consumer is disconnected rather than growing an unbounded event queue. No delivery acknowledgement or exactly-once semantics exist for buttons/gestures; applications should reconcile held button state from subsequent motion packets after reconnect.

Reconnect within the configured grace period with the original token. Continue sequence numbers; browser refresh uses tab session storage. Hosts and controllers use exponential backoff with jitter and ten consecutive retries maximum. Close 4001=session ended/revoked, 4003=authentication rejected/timeout, 1008=policy/rate violation, 1013=overload. Stop on authentication/session errors. On restart, persistent session/controller credentials survive only if TOKEN_SECRET and database survive. All socket statuses reset to disconnected; sockets must authenticate again. Server latest motion and sequence caches do not survive restart.

Default streaming 30Hz; UI supports 15/25/30/45/60Hz. The maximum server quota remains authoritative. JSON text only; compression disabled. App ping example: `{"type":"ping","timestamp":123.4,"nonce":"sample-1"}`. Pong echoes timestamp and adds `serverTime`. Host RTT is measured from the original monotonic timestamp, not from server wall time.

The host SDK can opt into repeated wall-clock offset estimation with `enableClockEstimation()`. `getClockEstimate()` returns null until three exchanges, then reports the lowest-RTT estimate from at most 16 samples plus estimated uncertainty (RTT/2 + 1ms). Local wall-clock jumps discard a sample. This assumes approximate path symmetry; it is not a guaranteed uncertainty bound and must not be used to present one-way latency as a measured fact. `src/services/clock.ts` exposes the same estimator separately for custom integrations.

## Diagnostic compatibility

Enable `ALLOW_DIAGNOSTIC_ENDPOINTS=true`. HTTPS ping/echo/cors/SSE use the public `/api/v1/diagnostics/*` paths. `/ws/diagnostics` does not require session auth and echoes valid JSON objects exactly. A `ping` object returns `pong`. Send `{"pitch":18,"yaw":-32,"roll":8}` to drive Signal Bench's diagnostic paddle if it supports that input. Limits: 4KiB diagnostic payload, ten messages/second, one-minute connection duration, IP connection quota. It cannot relay to any other connection.

Signal Bench must use `/ws` plus actual host authentication to receive physical controller motion; the diagnostic echo socket is separate. No Playground SDK, account, third-party cookies, parent-window access or cross-frame storage is involved.
