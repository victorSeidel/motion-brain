import "./style.css";
import { $ } from "./dashboard/ui.js";
const path = location.pathname;
document.querySelector("#app")!.innerHTML =
  `<header><a class="brand" href="/"><span class="mark">M<span>↗</span></span> MOTION <b>BRAIN</b><small>v1.0</small></a><nav><a href="/testbench">Test bench</a><a href="/docs">API docs ↗</a><span class="live" id="service">Checking service</span></nav></header><main id="content"></main><footer><span>INDEPENDENT MOTION INFRASTRUCTURE</span><span>Native WebSocket · No accounts · Self hosted</span><a href="/developer">Integration guide ↗</a></footer>`;
async function boot() {
  if (path.startsWith("/controller")) {
    const { controller } = await import("./controller/index.js");
    controller();
  } else if (path === "/testbench") {
    const { testbench } = await import("./testbench/index.js");
    testbench();
  } else if (path === "/admin") {
    const { admin } = await import("./admin/index.js");
    admin();
  } else if (path === "/developer") {
    $("content").innerHTML =
      `<div class="eyebrow">DEVELOPER INTEGRATION</div><h1>Your game.<br><em>Real motion.</em></h1><p>Use native fetch to create a session, keep the host token private, then authenticate a native WebSocket. Phones use a separate credential from the public pairing link.</p><div class="panel"><h2>Start with the documented contract</h2><a class="button" href="/docs">Interactive API</a> <a class="button secondary" href="/openapi.json">OpenAPI 3.1</a> <a class="button secondary" href="/sdk/MotionBrainClient.js" download>Download host SDK</a><p>Protocol 1.0 · JSON · quaternion x,y,z,w · native WSS</p><pre id="example"></pre></div><p>Allow your game's origin explicitly. For opaque sandboxed iframe origins, enable ALLOW_NULL_ORIGIN on the server. CORS does not replace authentication. No cookies or cross-frame storage are used.</p>`;
    $("example").textContent =
      `const res = await fetch(BASE_URL + '/api/v1/sessions', {\n  method: 'POST', headers: {'Content-Type': 'application/json'},\n  body: JSON.stringify({gameId: 'motion-pong', gameName: 'Motion Pong 3D'})\n});\nif (!res.ok) throw new Error('Session creation failed');\nconst {data: session} = await res.json();\nconst ws = new WebSocket(session.websocketUrl);\nws.onopen = () => ws.send(JSON.stringify({\n  type: 'auth', protocolVersion: '1.0', role: 'host',\n  sessionId: session.sessionId, token: session.hostToken\n}));\nws.onmessage = ({data}) => {\n  const packet = JSON.parse(data);\n  if (packet.type === 'motion' && packet.orientation) {\n    updateGamePaddle(packet.orientation);\n  }\n};\n// Full reconnection and cleanup: /sdk/MotionBrainClient.js\n// Never put session.hostToken in a URL or a diagnostic export.`;
  } else {
    home();
  }
}
void boot().catch((error) => {
  $("content").textContent =
    "Unable to open this page. Reload and check the service. " +
    (error instanceof Error ? error.message : "");
});
fetch("/api/v1/info")
  .then((r) => r.json())
  .then((r) => {
    $("service").textContent = r.success
      ? "Systems operational"
      : "Service unavailable";
  })
  .catch(() => {
    $("service").textContent = "Service unavailable";
  });
function home() {
  $("content").innerHTML =
    `<section class="hero"><div><div class="eyebrow"><span class="dot"></span> UNIVERSAL REAL-TIME CONTROL</div><h1>Move your phone.<br><em>Move your world.</em></h1><p class="lead">The independent connection between physical motion and digital experiences. Turn any smartphone into a real-time controller for your game.</p><div class="actions"><a class="button" href="/controller">Connect controller <span>↗</span></a><a class="button secondary" href="/testbench">Open host test bench →</a></div><div class="hero-meta"><span>01 / PAIR</span><span>02 / CALIBRATE</span><span>03 / PLAY</span></div></div><div class="orbital"><div class="orbit one"></div><div class="orbit two"></div><div class="phone"><div class="phone-speaker"></div><span class="mini-label">MOTION BRAIN</span><div class="motion-icon">↗</div><div class="phone-line"></div><span class="mini-label">YOUR MOTION. CONNECTED.</span></div><div class="orbit-tag top">QUATERNION / XYZW</div><div class="orbit-tag bottom"><span class="dot"></span> NATIVE WEBSOCKET</div></div></section><section class="feature-grid"><article class="panel"><span class="number">01</span><h2>Real sensors. Real control.</h2><p>Orientation, acceleration and rotation straight from your phone. Explicit permission. No fabricated readings.</p></article><article class="panel"><span class="number">02</span><h2>Built for the fast path.</h2><p>Direct WebSocket delivery, isolated sessions and bounded memory. Stream at 15 to 60 Hz.</p></article><article class="panel"><span class="number">03</span><h2>Your infrastructure.</h2><p>One server. SQLite persistence. An open protocol that works with any browser game.</p></article></section><section class="bottom-band"><div><div class="eyebrow">FROM PADDLES TO POSSIBILITIES</div><h2>One connection. Any experience.</h2><p>Table tennis · Racing · Golf · Boxing · Interactive simulations</p></div><a href="/developer">Build with Motion Brain ↗</a></section><p class="privacy">Privacy: motion data is forwarded to your paired game. Raw sensor samples are not stored. No camera, microphone, location, contacts, or account required. <a href="/admin">Administrative login</a></p>`;
}
