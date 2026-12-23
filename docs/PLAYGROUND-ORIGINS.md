# Google Playground origin compatibility

## Confirmed application root cause

The old `originAllowed()` compared the received Origin only with PUBLIC_BASE_URL's origin and literal comma-separated CORS_ALLOWED_ORIGINS entries. It did not interpret `*`. Therefore the observed origin below matched neither the Motion Brain host nor the literal string `*`. The global request hook returned `403 ORIGIN_DENIED`; the CORS callback made the same false decision and omitted Access-Control-Allow-Origin. Helmet's same-origin CORP/COOP headers were defaults on that rejection, not authentication or evidence of an upstream Render firewall.

```text
https://30e6yazdmtksx8qfobcq13ngbpiarkcphxv7taylc17vrdi16j-h1039199418.scf.usercontent.goog
```

The shared URL-based origin policy now handles explicit origins, a global wildcard, HTTPS hostname wildcards and a separate DNS suffix allowlist. It is applied before OPTIONS short-circuiting and before either native WebSocket handshake. SSE preserves the same CORS and Helmet headers despite using a hijacked response.

## Exact Render environment

For `motion-brain.onrender.com`, configure these values in Render's Environment page and deploy the updated application:

```dotenv
NODE_ENV=production
PUBLIC_BASE_URL=https://motion-brain.onrender.com
CORS_ALLOWED_ORIGINS=https://motion-brain.onrender.com,http://localhost:3000
CORS_ALLOWED_DOMAIN_SUFFIXES=scf.usercontent.goog
ALLOW_NULL_ORIGIN=false
ALLOW_DIAGNOSTIC_ENDPOINTS=true
TRUST_PROXY=true
LOG_LEVEL=debug
```

Keep your existing TOKEN_SECRET, ADMIN_PASSWORD_HASH, DATABASE_PATH and storage settings unchanged. No secret should be pasted into a public issue, example, diagnostic report or browser URL. PORT remains managed by Render. Debug logging is useful while verifying the fix; switch LOG_LEVEL back to info afterward.

The observed HTTPS origin is covered by the suffix rule without ALLOW_NULL_ORIGIN. If an additional integration actually sends `Origin: null`, explicitly set ALLOW_NULL_ORIGIN=true; `*` never implicitly enables opaque origins. Do not leave CORS_ALLOWED_ORIGINS=* for the suffix-restricted configuration above: that wildcard intentionally permits all valid HTTP(S) origins, including unrelated sites.

## Matching contract

| Setting                                                        | Behavior                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------- |
| CORS_ALLOWED_ORIGINS=https://example.com,http://localhost:3000 | Exact serialized origins, including protocol and port                       |
| CORS_ALLOWED_ORIGINS=*                                         | All valid HTTP(S) origins; actual Origin reflected, no credentialed cookies |
| CORS_ALLOWED_ORIGINS=https://*.scf.usercontent.goog            | HTTPS subdomains only, default port                                         |
| CORS_ALLOWED_DOMAIN_SUFFIXES=scf.usercontent.goog              | HTTPS root domain and dot-delimited subdomains, default port                |
| ALLOW_NULL_ORIGIN=true                                         | Explicit opt-in for the opaque `null` Origin                                |
| No Origin header                                               | Native/CLI clients allowed; normal authentication still mandatory           |

The URL parser validates protocol, hostname and serialized origin form. Suffix matching is `hostname === suffix` or `hostname.endsWith('.' + suffix)`. It is never substring matching. URLs with user information, paths, query strings, fragments, invalid labels or non-HTTP(S) schemes are rejected even under the global wildcard. Nondefault ports require an exact origin rule or the intentionally broad global wildcard; suffix and hostname-wildcard rules require HTTPS on the default port. Browser-generated Origins use canonical serialized form, without a trailing slash.

With the exact Render settings above:

| Origin                                              | REST / SSE | OPTIONS | /ws and /ws/diagnostics handshake |
| --------------------------------------------------- | ---------- | ------- | --------------------------------- |
| Observed generated Playground HTTPS origin          | 200        | 204     | 101                               |
| https://another-generated-game.scf.usercontent.goog | 200        | 204     | 101                               |
| null                                                | 403        | 403     | 403                               |
| https://motion-brain.onrender.com                   | 200        | 204     | 101                               |
| http://localhost:3000                               | 200        | 204     | 101                               |
| https://scf.usercontent.goog.attacker.com           | 403        | 403     | 403                               |

These statuses describe valid public diagnostic requests in automated tests. HTTP authentication, body validation, rate limits and WebSocket authentication can still reject requests after Origin is permitted. A 101 handshake on /ws is not a session login: auth is required within the existing timeout. Diagnostic WebSockets remain an isolated, bounded echo service.

## Response headers and error visibility

Permitted REST/preflight/SSE responses include Access-Control-Allow-Origin with the actual Origin and Vary: Origin. Errors from protected or invalid requests retain these headers, so a game can read a genuine 401/400/404/429/500 instead of an opaque CORS failure. Access-Control-Allow-Credentials is absent. Public API/diagnostic responses use Cross-Origin-Resource-Policy: cross-origin, while administrative resources and protected metrics retain restrictive same-origin CORP and COOP. WebSockets use Origin admission before upgrading; browser WebSocket clients do not use CORS preflights.

## Debugging and verification

At LOG_LEVEL=debug, structured `origin_policy` events include receivedOrigin, parsedHostname, originPolicyDecision, matchedAllowlistRule, rejectionReason, httpStatus, transport and websocketUpgradeResult where applicable. A pre-upgrade decision has a pending result; a successful real handshake logs accepted with HTTP 101, and rejected upgrades log their HTTP status. Malformed origins are redacted, not echoed verbatim. No auth messages, bearer credentials or token values are added to these logs.

```sh
curl -i https://motion-brain.onrender.com/api/v1/diagnostics/ping \
  -H 'Origin: https://another-generated-game.scf.usercontent.goog'

curl -i -X OPTIONS https://motion-brain.onrender.com/api/v1/sessions \
  -H 'Origin: https://another-generated-game.scf.usercontent.goog' \
  -H 'Access-Control-Request-Method: POST' \
  -H 'Access-Control-Request-Headers: Content-Type,Authorization,X-Request-ID,X-Signal-Bench'
```

Automated tests cover the six requested Origins, null opt-in/opt-out, global and hostname wildcards, hostname-boundary attacks, real REST requests, real native WebSocket handshakes on both routes, SSE, preflights without authentication, error CORS, unauthorized credentials, auth timeout, host/controller routing, feedback and administrative header preservation. They send explicit test Origins from local clients; they do not claim that a browser running the published Playground app or the Render deployment has been exercised.
