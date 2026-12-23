// Optional real-Chromium UI smoke test. Injected orientation events are test data,
// never physical-device validation. Run npm run build first.
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const WebSocket = require("ws");
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function run() {
  const dir = path.resolve(".verification/controller-browser-" + Date.now());
  fs.mkdirSync(dir, { recursive: true });
  const chrome =
    process.env.CHROME_PATH ||
    "C:/Program Files/Google/Chrome/Application/chrome.exe";
  const server = spawn(process.execPath, ["dist/server/index.js"], {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      NODE_ENV: "test",
      HOST: "127.0.0.1",
      PORT: "3137",
      PUBLIC_BASE_URL: "http://127.0.0.1:3137",
      DATABASE_PATH: ":memory:",
      LOG_LEVEL: "silent",
    },
  });
  let browser, cdp, host;
  const base = "http://127.0.0.1:3137";
  try {
    for (let i = 0; i < 60; i++) {
      try {
        if (
          (await fetch(base + "/health", { signal: AbortSignal.timeout(1000) }))
            .ok
        )
          break;
      } catch {
        /* Server is starting. */
      }
      await wait(200);
    }
    const session = (
      await (
        await fetch(base + "/api/v1/sessions", {
          method: "POST",
          signal: AbortSignal.timeout(5000),
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            gameId: "ui-smoke",
            gameName: "UI smoke test",
          }),
        })
      ).json()
    ).data;
    host = new WebSocket(session.websocketUrl, { handshakeTimeout: 3000 });
    await new Promise((resolve, reject) => {
      host.once("open", resolve);
      host.once("error", reject);
    });
    host.send(
      JSON.stringify({
        type: "auth",
        protocolVersion: "1.0",
        role: "host",
        sessionId: session.sessionId,
        token: session.hostToken,
      }),
    );
    browser = spawn(
      chrome,
      [
        "--headless=new",
        "--no-first-run",
        "--no-default-browser-check",
        "--remote-debugging-port=3139",
        "--user-data-dir=" + dir,
        "--use-angle=swiftshader",
        "about:blank",
      ],
      { windowsHide: true, stdio: "ignore" },
    );
    let targets;
    for (let i = 0; i < 60; i++) {
      try {
        targets = await (
          await fetch("http://127.0.0.1:3139/json/list", {
            signal: AbortSignal.timeout(1000),
          })
        ).json();
        if (targets.length) break;
      } catch {
        /* Chromium is starting. */
      }
      await wait(200);
    }
    assert.ok(targets?.length, "Chromium debugging endpoint unavailable");
    cdp = new WebSocket(
      targets.find((t) => t.type === "page").webSocketDebuggerUrl,
      { handshakeTimeout: 3000 },
    );
    await new Promise((resolve, reject) => {
      cdp.once("open", resolve);
      cdp.once("error", reject);
    });
    let id = 0;
    const pending = new Map();
    cdp.on("message", (raw) => {
      const result = JSON.parse(raw.toString());
      if (result.id && pending.has(result.id)) {
        const p = pending.get(result.id);
        pending.delete(result.id);
        clearTimeout(p.timer);
        if (result.error) p.reject(Error(result.error.message));
        else p.resolve(result.result);
      }
    });
    const call = (method, params = {}) =>
      new Promise((resolve, reject) => {
        const key = ++id;
        const timer = setTimeout(() => {
          pending.delete(key);
          reject(Error("Chromium command timed out: " + method));
        }, 5000);
        pending.set(key, { resolve, reject, timer });
        cdp.send(JSON.stringify({ id: key, method, params }));
      });
    const evaluate = async (expression) => {
      const result = await call("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
        userGesture: true,
      });
      if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
      return result.result.value;
    };
    const until = async (expression) => {
      for (let i = 0; i < 80; i++) {
        if (await evaluate(expression)) return;
        await wait(100);
      }
      throw Error("UI condition timed out: " + expression);
    };
    await call("Page.enable");
    await call("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 1,
      mobile: true,
    });
    await call("Page.addScriptToEvaluateOnNewDocument", {
      source: `for (const type of ['DeviceMotionEvent','DeviceOrientationEvent']) if(window[type]) Object.defineProperty(window[type],'requestPermission',{value:()=>Promise.resolve('granted'),configurable:true});`,
    });
    await call("Page.navigate", {
      url: base + "/controller/" + session.pairingCode,
    });
    await until(`!!document.getElementById('connection-form')`);
    assert.equal(
      await evaluate(`document.getElementById('sensor-step').hidden`),
      true,
    );
    assert.equal(
      await evaluate(`document.getElementById('pairCode').value`),
      session.pairingCode,
    );
    await evaluate(`document.getElementById('pair').click()`);
    await until(`!document.getElementById('sensor-step').hidden`);
    assert.equal(
      await evaluate(`document.getElementById('connection-card').hidden`),
      true,
    );
    await evaluate(`document.getElementById('permission').click()`);
    await wait(400);
    assert.equal(
      await evaluate(`document.getElementById('play-card').hidden`),
      true,
    );
    await evaluate(
      `window.__uiTestSensor=setInterval(()=>dispatchEvent(new DeviceOrientationEvent('deviceorientation',{alpha:15,beta:25,gamma:8,absolute:false})),100)`,
    );
    await until(`!document.getElementById('calibration-step').hidden`);
    const screenshot = await call("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: false,
    });
    fs.writeFileSync(
      path.join(dir, "calibration.png"),
      Buffer.from(screenshot.data, "base64"),
    );
    await evaluate(`document.getElementById('calibrate').click()`);
    await until(`document.getElementById('state').textContent==='Ready'`);
    assert.equal(
      await evaluate(`document.getElementById('settings-panel').hidden`),
      true,
    );
    await evaluate(`document.getElementById('open-settings').click()`);
    assert.equal(
      await evaluate(`document.getElementById('advanced').open`),
      false,
    );
    await evaluate(`document.getElementById('hand-left').click()`);
    assert.equal(
      await evaluate(
        `document.getElementById('hand-left').getAttribute('aria-pressed')`,
      ),
      "true",
    );
    assert.equal(
      await evaluate(
        `document.getElementById('hand-right').getAttribute('aria-pressed')`,
      ),
      "false",
    );
    await evaluate(
      `document.getElementById('close-settings').click();document.getElementById('recalibrate').click()`,
    );
    await until(`!document.getElementById('calibration-step').hidden`);
    console.log(
      "PASS real Chromium: QR prefill, clean initial screen, real session pairing, permission without premature readiness, injected-event calibration, ready state, collapsed settings, handedness and recalibration.",
    );
    console.log("Calibration screenshot: " + path.join(dir, "calibration.png"));
    await call("Browser.close").catch(() => {});
  } finally {
    host?.terminate();
    cdp?.terminate();
    browser?.kill();
    server.kill();
  }
}
run().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
