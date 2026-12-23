import { describe, it, expect, vi } from "vitest";
import { loadConfig } from "../src/config/index.js";
import {
  evaluateOrigin,
  originAllowed,
  logOriginDecision,
} from "../src/middleware/origin.js";

import { playgroundOrigin, originCases } from "./helpers/origins.js";
const settings = {
  NODE_ENV: "test",
  PUBLIC_BASE_URL: "https://motion-brain.onrender.com",
  CORS_ALLOWED_ORIGINS: "http://localhost:3000",
  CORS_ALLOWED_DOMAIN_SUFFIXES: "scf.usercontent.goog",
};

describe("shared origin policy", () => {
  it.each(originCases)("validates $origin", ({ origin, allowed }) => {
    expect(originAllowed(origin, loadConfig(settings))).toBe(allowed);
  });
  it("identifies the old exact-match rejection and the new suffix rule", () => {
    expect(
      evaluateOrigin(
        playgroundOrigin,
        loadConfig({ ...settings, CORS_ALLOWED_DOMAIN_SUFFIXES: "" }),
      ).allowed,
    ).toBe(false);
    expect(
      evaluateOrigin(playgroundOrigin, loadConfig(settings)),
    ).toMatchObject({
      allowed: true,
      hostname: new URL(playgroundOrigin).hostname,
      matchedRule: "domain-suffix:scf.usercontent.goog",
    });
  });
  it.each([
    "https://notscf.usercontent.goog",
    "https://scf.usercontent.goog.attacker.com",
    "https://game.scf.usercontent.goog.attacker.com",
    "http://game.scf.usercontent.goog",
    "https://game.scf.usercontent.goog:8443",
    "https://game.scf.usercontent.goog.",
    "https://game..scf.usercontent.goog",
    "https://scf.usercontent.goog@attacker.com",
    "https://attacker.com/scf.usercontent.goog",
    "https://game.scf.usercontent.goog/?token=private-value",
    "https://game.scf.usercontent.goog#secret",
    "https://game.scf.usercontent.goog https://attacker.com",
    "file:///tmp/game",
    "wss://game.scf.usercontent.goog",
  ])("rejects unsafe or non-allowlisted origin %s", (origin) => {
    expect(originAllowed(origin, loadConfig(settings))).toBe(false);
  });
  it("supports a bare suffix itself and any valid nested subdomain", () => {
    const c = loadConfig(settings);
    expect(originAllowed("https://scf.usercontent.goog", c)).toBe(true);
    expect(originAllowed("https://a.b.scf.usercontent.goog", c)).toBe(true);
  });
  it("implements global wildcard without implicitly enabling null origin", () => {
    const c = loadConfig({ ...settings, CORS_ALLOWED_ORIGINS: "*" });
    expect(originAllowed("https://external.example", c)).toBe(true);
    expect(originAllowed("http://localhost:3000", c)).toBe(true);
    expect(originAllowed("null", c)).toBe(false);
    expect(
      originAllowed(
        "null",
        loadConfig({
          ...settings,
          CORS_ALLOWED_ORIGINS: "*",
          ALLOW_NULL_ORIGIN: true,
        }),
      ),
    ).toBe(true);
    expect(originAllowed("https://user:password@external.example", c)).toBe(
      false,
    );
  });
  it("supports HTTPS hostname wildcards without accepting suffix lookalikes", () => {
    const c = loadConfig({
      ...settings,
      CORS_ALLOWED_DOMAIN_SUFFIXES: "",
      CORS_ALLOWED_ORIGINS: "https://*.scf.usercontent.goog",
    });
    expect(originAllowed(playgroundOrigin, c)).toBe(true);
    expect(originAllowed("https://scf.usercontent.goog", c)).toBe(false);
    expect(originAllowed("https://scf.usercontent.goog.attacker.com", c)).toBe(
      false,
    );
  });
  it.each([
    "https://scf.usercontent.goog",
    "*.scf.usercontent.goog",
    "scf.usercontent.goog/",
    "goog..com",
    "scf.usercontent.goog:443",
    "127.0.0.1",
  ])("fails startup for malformed suffix %s", (suffix) => {
    expect(() =>
      loadConfig({ ...settings, CORS_ALLOWED_DOMAIN_SUFFIXES: suffix }),
    ).toThrow("CORS_ALLOWED_DOMAIN_SUFFIXES");
  });
  it("preserves non-browser clients without treating origin absence as authentication", () => {
    expect(originAllowed(undefined, loadConfig(settings))).toBe(true);
  });
  it("logs structured policy decisions without URL-embedded secrets or headers", () => {
    const debug = vi.fn(),
      c = loadConfig(settings);
    logOriginDecision(
      { debug },
      evaluateOrigin(
        "https://user:private-password@game.scf.usercontent.goog/?token=private-token",
        c,
      ),
      {
        transport: "websocket",
        httpStatus: 403,
        websocketUpgradeResult: "rejected",
      },
    );
    const entry = debug.mock.calls[0][0];
    expect(entry).toMatchObject({
      event: "origin_policy",
      receivedOrigin: "[invalid origin redacted]",
      parsedHostname: null,
      originPolicyDecision: "deny",
      matchedAllowlistRule: null,
      rejectionReason: "invalid_http_origin",
      httpStatus: 403,
      websocketUpgradeResult: "rejected",
    });
    expect(JSON.stringify(entry)).not.toMatch(
      /private-password|private-token|authorization/i,
    );
    logOriginDecision({ debug }, evaluateOrigin(playgroundOrigin, c), {
      transport: "http",
      httpStatus: 200,
    });
    expect(debug.mock.calls[1][0]).toMatchObject({
      receivedOrigin: playgroundOrigin,
      parsedHostname: new URL(playgroundOrigin).hostname,
      matchedAllowlistRule: "domain-suffix:scf.usercontent.goog",
      httpStatus: 200,
    });
  });
});
