import type { Config } from "../config/index.js";
import { isIP } from "node:net";
import type { FastifyBaseLogger } from "fastify";

declare module "fastify" {
  interface FastifyRequest {
    motionStart: number;
    originDecision: OriginDecision | null;
  }
}

export interface OriginDecision {
  allowed: boolean;
  receivedOrigin: string | null;
  hostname: string | null;
  matchedRule: string | null;
  rejectionReason: string | null;
}

function dnsHostname(value: string) {
  return (
    value.length <= 253 &&
    value
      .split(".")
      .every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  );
}

/** Configuration contains bare DNS suffixes, never URLs or regular expressions. */
export function parseDomainSuffix(value: string): string | null {
  if (
    !value ||
    value !== value.trim() ||
    !value.includes(".") ||
    !dnsHostname(value) ||
    isIP(value)
  )
    return null;

  try {
    const url = new URL(`https://${value}`);
    return url.hostname === value.toLowerCase() ? url.hostname : null;
  } catch {
    return null;
  }
}

function parseOrigin(value: string): URL | null {
  if (value.length > 2048 || /[^\x21-\x7e]/.test(value)) return null;

  try {
    const url = new URL(value);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.origin !== value ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return null;

    const host = url.hostname;
    return dnsHostname(host) || isIP(host.replace(/^\[|\]$/g, "")) ? url : null;
  } catch {
    return null;
  }
}

const policies = new WeakMap<Config, ReturnType<typeof createOriginPolicy>>();

/** Compile once per immutable startup configuration; never used as authentication. */
export function createOriginPolicy(c: Config) {
  const exact = new Set<string>([new URL(c.PUBLIC_BASE_URL).origin]);
  const wildcardHosts: { hostname: string; rule: string }[] = [];
  let wildcard = false;
  for (const rule of c.CORS_ALLOWED_ORIGINS.split(",")
    .map((v) => v.trim())
    .filter(Boolean)) {
    if (rule === "*") {
      wildcard = true;
      continue;
    }
    if (rule.startsWith("https://*.")) {
      const hostname = parseDomainSuffix(rule.slice("https://*.".length));
      if (!hostname)
        throw new Error(
          "CORS_ALLOWED_ORIGINS contains an invalid HTTPS hostname wildcard.",
        );
      wildcardHosts.push({ hostname, rule });
      continue;
    }
    const parsed = parseOrigin(rule);
    if (!parsed)
      throw new Error(
        "CORS_ALLOWED_ORIGINS must contain serialized HTTP(S) origins, *, or HTTPS hostname wildcards.",
      );
    exact.add(parsed.origin);
  }
  const suffixes = c.CORS_ALLOWED_DOMAIN_SUFFIXES.split(",")
    .map((v) => v.trim())
    .filter(Boolean)
    .map((value) => {
      const suffix = parseDomainSuffix(value);
      if (!suffix)
        throw new Error(
          "CORS_ALLOWED_DOMAIN_SUFFIXES must contain comma-separated bare DNS hostnames.",
        );
      return suffix;
    });
  return (origin: string | undefined): OriginDecision => {
    const decision: OriginDecision = {
      allowed: false,
      receivedOrigin: null,
      hostname: null,
      matchedRule: null,
      rejectionReason: null,
    };
    const allow = (rule: string) => ({
      ...decision,
      allowed: true,
      matchedRule: rule,
    });
    const deny = (reason: string) => ({ ...decision, rejectionReason: reason });
    if (origin === undefined) return allow("origin-absent");
    if (origin === "null") {
      decision.receivedOrigin = "null";
      return c.ALLOW_NULL_ORIGIN
        ? allow("ALLOW_NULL_ORIGIN")
        : deny("null_origin_disabled");
    }
    const parsed = parseOrigin(origin);
    if (!parsed) {
      // Malformed "origins" can contain passwords, tokens or control characters.
      decision.receivedOrigin = "[invalid origin redacted]";
      return deny("invalid_http_origin");
    }
    decision.receivedOrigin = origin;
    decision.hostname = parsed.hostname;
    if (exact.has(parsed.origin))
      return allow(
        parsed.origin === new URL(c.PUBLIC_BASE_URL).origin
          ? "PUBLIC_BASE_URL"
          : `exact:${parsed.origin}`,
      );
    if (wildcard) return allow("wildcard:*");
    if (parsed.protocol === "https:" && parsed.port === "") {
      for (const entry of wildcardHosts)
        if (parsed.hostname.endsWith("." + entry.hostname))
          return allow(`hostname-wildcard:${entry.rule}`);
      for (const suffix of suffixes)
        if (
          parsed.hostname === suffix ||
          parsed.hostname.endsWith("." + suffix)
        )
          return allow(`domain-suffix:${suffix}`);
    }
    return deny(
      parsed.protocol !== "https:"
        ? "https_required_or_explicit_origin_not_allowed"
        : parsed.port !== ""
          ? "port_requires_explicit_origin"
          : "origin_not_allowlisted",
    );
  };
}

export function evaluateOrigin(
  origin: string | undefined,
  c: Config,
): OriginDecision {
  let policy = policies.get(c);
  if (!policy) {
    policy = createOriginPolicy(c);
    policies.set(c, policy);
  }

  return policy(origin);
}

export function originAllowed(origin: string | undefined, c: Config) {
  return evaluateOrigin(origin, c).allowed;
}

export function publicIntegrationPath(path: string) {
  return (
    (path.startsWith("/api/v1/") &&
      path !== "/api/v1/admin" &&
      !path.startsWith("/api/v1/admin/")) ||
    path === "/ws" ||
    path === "/ws/diagnostics"
  );
}

export function logOriginDecision(
  logger: Pick<FastifyBaseLogger, "debug">,
  decision: OriginDecision,
  details: {
    transport: "http" | "sse" | "websocket";
    httpStatus: number | null;
    websocketUpgradeResult?: "accepted" | "rejected" | "pending" | "failed";
  },
) {
  logger.debug(
    {
      event: "origin_policy",
      receivedOrigin: decision.receivedOrigin,
      parsedHostname: decision.hostname,
      originPolicyDecision: decision.allowed ? "allow" : "deny",
      matchedAllowlistRule: decision.matchedRule,
      rejectionReason: decision.rejectionReason,
      ...details,
    },
    "Origin policy decision",
  );
}
