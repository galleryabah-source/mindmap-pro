import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createHmac } from "node:crypto";
import { getCloudflareTrustedClientFingerprint } from "@/lib/server/cloudflare-trusted-proxy";

const SECRET = "test-cloudflare-proxy-secret-at-least-32-bytes";
const IP = "203.0.113.42";
const TIMESTAMP = "1798542000";

function signedRequest(overrides: {
  method?: string;
  pathname?: string;
  query?: string;
  ip?: string;
  timestamp?: string;
  secret?: string;
} = {}): Request {
  const method = overrides.method ?? "POST";
  const pathname = overrides.pathname ?? "/api/auth/signup";
  const ip = overrides.ip ?? IP;
  const timestamp = overrides.timestamp ?? TIMESTAMP;
  const canonical = [
    "mindmap-cloudflare-proxy-v1",
    timestamp,
    method.toUpperCase(),
    pathname + (overrides.query ?? ""),
    ip,
  ].join("\n");
  const signature = createHmac("sha256", overrides.secret ?? SECRET)
    .update(canonical)
    .digest("hex");
  const headers = new Headers({
    "x-mindmap-client-ip": ip,
    "x-mindmap-proxy-timestamp": timestamp,
    "x-mindmap-proxy-signature": signature,
  });
  return new Request(`https://mindmap.example.test${pathname}${overrides.query ?? ""}`, { method, headers });
}

describe("Cloudflare trusted proxy adapter", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(Number(TIMESTAMP) * 1000));
    process.env.CLOUDFLARE_PROXY_HMAC_SECRET = SECRET;
  });

  afterEach(() => {
    vi.useRealTimers();
    delete process.env.CLOUDFLARE_PROXY_HMAC_SECRET;
  });

  it("accepts a fresh Worker assertion and returns the verified client IP", () => {
    expect(getCloudflareTrustedClientFingerprint(signedRequest())).toBe(IP);
  });

  it("rejects a missing or weak server secret", () => {
    delete process.env.CLOUDFLARE_PROXY_HMAC_SECRET;
    expect(() => getCloudflareTrustedClientFingerprint(signedRequest()))
      .toThrow("Cloudflare trusted proxy is not configured.");
    process.env.CLOUDFLARE_PROXY_HMAC_SECRET = "short";
    expect(() => getCloudflareTrustedClientFingerprint(signedRequest()))
      .toThrow("Cloudflare trusted proxy is not configured.");
  });

  it("rejects missing, malformed, and non-IP client identities", () => {
    const request = signedRequest();
    const missing = new Request(request, { headers: new Headers() });
    expect(() => getCloudflareTrustedClientFingerprint(missing))
      .toThrow("Cloudflare proxy identity is invalid.");

    const invalidIp = signedRequest({ ip: "not-an-ip" });
    expect(() => getCloudflareTrustedClientFingerprint(invalidIp))
      .toThrow("Cloudflare proxy identity is invalid.");
  });

  it("rejects stale assertions", () => {
    const stale = signedRequest({ timestamp: String(Number(TIMESTAMP) - 61) });
    expect(() => getCloudflareTrustedClientFingerprint(stale))
      .toThrow("Cloudflare proxy assertion has expired.");
  });

  it("rejects a signature bound to another route or method", () => {
    const original = signedRequest();
    const changedPath = new Request("https://mindmap.example.test/api/auth/resend", original);
    expect(() => getCloudflareTrustedClientFingerprint(changedPath))
      .toThrow("Cloudflare proxy signature is invalid.");

    const changedMethod = new Request(original, { method: "PUT" });
    expect(() => getCloudflareTrustedClientFingerprint(changedMethod))
      .toThrow("Cloudflare proxy signature is invalid.");
  });

  it("rejects query-string tampering", () => {
    const signed = signedRequest({ query: "?next=%2Fworkspace" });
    expect(getCloudflareTrustedClientFingerprint(signed)).toBe(IP);
    const changed = new Request(
      "https://mindmap.example.test/api/auth/signup?next=%2Fadmin",
      signed,
    );
    expect(() => getCloudflareTrustedClientFingerprint(changed))
      .toThrow("Cloudflare proxy signature is invalid.");
  });

  it("rejects signatures made with a different secret", () => {
    expect(() => getCloudflareTrustedClientFingerprint(
      signedRequest({ secret: "attacker-controlled-secret-at-least-32-bytes" }),
    )).toThrow("Cloudflare proxy signature is invalid.");
  });
});
