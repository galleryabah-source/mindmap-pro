import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { createHash, createHmac } from "node:crypto";
import { getCloudflareTrustedClientFingerprint } from "@/lib/server/cloudflare-trusted-proxy";

const SECRET = "test-cloudflare-proxy-secret-at-least-32-bytes";
const IP = "203.0.113.42";
const TIMESTAMP = "1798542000";
const BODY = JSON.stringify({ email: "person@example.test", password: "correct-horse-42" });

function signedRequest(overrides: {
  method?: string;
  pathname?: string;
  query?: string;
  ip?: string;
  timestamp?: string;
  secret?: string;
  body?: string;
} = {}): Request {
  const method = overrides.method ?? "POST";
  const pathname = overrides.pathname ?? "/api/auth/signup";
  const ip = overrides.ip ?? IP;
  const timestamp = overrides.timestamp ?? TIMESTAMP;
  const body = overrides.body ?? BODY;
  const bodyDigest = createHash("sha256").update(body).digest("hex");
  const requestTarget = pathname + (overrides.query ?? "");
  const canonical = [
    "mindmap-cloudflare-proxy-v1",
    timestamp,
    method.toUpperCase(),
    requestTarget,
    ip,
    bodyDigest,
  ].join("\n");
  const signature = createHmac("sha256", overrides.secret ?? SECRET)
    .update(canonical)
    .digest("hex");
  const headers = new Headers({
    "x-mindmap-client-ip": ip,
    "x-mindmap-proxy-timestamp": timestamp,
    "x-mindmap-proxy-signature": signature,
    "x-mindmap-body-sha256": bodyDigest,
  });
  return new Request("https://mindmap.example.test" + requestTarget, {
    method,
    headers,
    body,
  });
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

  it("accepts a fresh Worker assertion with a valid body digest", async () => {
    await expect(getCloudflareTrustedClientFingerprint(signedRequest())).resolves.toBe(IP);
  });

  it("rejects a missing or weak server secret", async () => {
    delete process.env.CLOUDFLARE_PROXY_HMAC_SECRET;
    await expect(getCloudflareTrustedClientFingerprint(signedRequest()))
      .rejects.toThrow("Cloudflare trusted proxy is not configured.");
    process.env.CLOUDFLARE_PROXY_HMAC_SECRET = "short";
    await expect(getCloudflareTrustedClientFingerprint(signedRequest()))
      .rejects.toThrow("Cloudflare trusted proxy is not configured.");
  });

  it("rejects missing, malformed, and non-IP client identities", async () => {
    const request = signedRequest();
    const missing = new Request(request, { headers: new Headers() });
    await expect(getCloudflareTrustedClientFingerprint(missing))
      .rejects.toThrow("Cloudflare proxy identity is invalid.");

    const invalidIp = signedRequest({ ip: "not-an-ip" });
    await expect(getCloudflareTrustedClientFingerprint(invalidIp))
      .rejects.toThrow("Cloudflare proxy identity is invalid.");
  });

  it("rejects stale assertions", async () => {
    const stale = signedRequest({ timestamp: String(Number(TIMESTAMP) - 61) });
    await expect(getCloudflareTrustedClientFingerprint(stale))
      .rejects.toThrow("Cloudflare proxy assertion has expired.");
  });

  it("rejects a signature bound to another route or method", async () => {
    const original = signedRequest();
    const changedPath = new Request("https://mindmap.example.test/api/auth/resend", original.clone());
    await expect(getCloudflareTrustedClientFingerprint(changedPath))
      .rejects.toThrow("Cloudflare proxy signature is invalid.");

    const changedMethod = new Request(original.clone(), { method: "PUT" });
    await expect(getCloudflareTrustedClientFingerprint(changedMethod))
      .rejects.toThrow("Cloudflare proxy signature is invalid.");
  });

  it("rejects query-string tampering", async () => {
    const signed = signedRequest({ query: "?next=%2Fworkspace" });
    await expect(getCloudflareTrustedClientFingerprint(signed)).resolves.toBe(IP);
    const changed = new Request(
      "https://mindmap.example.test/api/auth/signup?next=%2Fadmin",
      signed,
    );
    await expect(getCloudflareTrustedClientFingerprint(changed))
      .rejects.toThrow("Cloudflare proxy signature is invalid.");
  });

  it("rejects body tampering even when the path and signed headers are unchanged", async () => {
    const signed = signedRequest();
    const changedBody = new Request(signed, {
      body: JSON.stringify({ email: "attacker@example.test", password: "different-password" }),
    });
    await expect(getCloudflareTrustedClientFingerprint(changedBody))
      .rejects.toThrow("Cloudflare proxy body digest is invalid.");
  });

  it("rejects signatures made with a different secret", async () => {
    await expect(getCloudflareTrustedClientFingerprint(
      signedRequest({ secret: "attacker-controlled-secret-at-least-32-bytes" }),
    )).rejects.toThrow("Cloudflare proxy signature is invalid.");
  });

  it("rejects bodies larger than the signed body limit", async () => {
    const oversized = signedRequest({ body: "x".repeat(16 * 1024 + 1) });
    await expect(getCloudflareTrustedClientFingerprint(oversized))
      .rejects.toThrow("Cloudflare proxy body exceeds the signed size limit.");
  });
});
