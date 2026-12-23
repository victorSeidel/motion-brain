import { describe, it, expect } from "vitest";
import { loadConfig } from "../src/config/index.js";
import { passwordHash } from "../src/security/index.js";

const production = {
  NODE_ENV: "production",
  PUBLIC_BASE_URL: "https://motion.example.com",
  TOKEN_SECRET: "test-only-stable-secret-with-at-least-32-chars",
  ADMIN_PASSWORD_HASH: passwordHash("test-only-admin-password"),
};

describe("Docker environment and production startup", () => {
  it("accepts the local setup environment with existing credentials", () => {
    const c = loadConfig({
      ...production,
      NODE_ENV: "development",
      PUBLIC_BASE_URL: "http://localhost:3000",
    });
    expect(c.NODE_ENV).toBe("development");
    expect(c.PUBLIC_BASE_URL).toBe("http://localhost:3000");
    expect(c.TOKEN_SECRET).toBe(production.TOKEN_SECRET);
  });
  it("accepts properly configured HTTPS production behind a proxy", () => {
    expect(loadConfig({ ...production, TRUST_PROXY: "true" }).TRUST_PROXY).toBe(
      true,
    );
  });
  it("identifies an HTTP-only production URL without claiming credentials are invalid", () => {
    let message = "";
    try {
      loadConfig({ ...production, PUBLIC_BASE_URL: "http://localhost:3000" });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("PUBLIC_BASE_URL must use");
    expect(message).not.toContain("TOKEN_SECRET must contain");
    expect(message).not.toContain("ADMIN_PASSWORD_HASH must be");
  });
  it.each([
    {
      field: "TOKEN_SECRET",
      value: "short",
      diagnostic: "TOKEN_SECRET must contain",
    },
    {
      field: "ADMIN_PASSWORD_HASH",
      value: "plaintext-password",
      diagnostic: "ADMIN_PASSWORD_HASH must be",
    },
  ])(
    "still refuses invalid production $field without leaking secrets",
    ({ field, value, diagnostic }) => {
      let message = "";
      try {
        loadConfig({ ...production, [field]: value });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message).toContain(diagnostic);
      expect(message).not.toContain(production.TOKEN_SECRET);
      expect(message).not.toContain(production.ADMIN_PASSWORD_HASH);
      expect(message).not.toContain(value);
    },
  );
});
