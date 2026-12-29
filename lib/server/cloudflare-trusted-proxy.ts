import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const TIMESTAMP_HEADER = "x-mindmap-proxy-timestamp";
const SIGNATURE_HEADER = "x-mindmap-proxy-signature";
const CLIENT_IP_HEADER = "x-mindmap-client-ip";
const MAX_CLOCK_SKEW_SECONDS = 60;

function readProxySecret(): string {
  const secret = process.env.CLOUDFLARE_PROXY_HMAC_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("Cloudflare trusted proxy is not configured.");
  }
  return secret;
}

function canonicalMessage(input: {
  timestamp: string;
  method: string;
  requestTarget: string;
  clientIp: string;
}): string {
  return [
    "mindmap-cloudflare-proxy-v1",
    input.timestamp,
    input.method.toUpperCase(),
    input.requestTarget,
    input.clientIp,
  ].join("\n");
}

/**
 * Verifies a Cloudflare Worker-signed assertion over the application-owned client identity header.
 *
 * The Worker must overwrite all three assertion headers, not forward
 * caller-supplied values. The origin must not be publicly reachable around
 * that Worker; enforce this separately with an origin firewall/Access policy.
 */
export function getCloudflareTrustedClientFingerprint(
  request: Pick<Request, "headers" | "method" | "url">,
): string {
  const secret = readProxySecret();
  const timestamp = request.headers.get(TIMESTAMP_HEADER) ?? "";
  const signature = request.headers.get(SIGNATURE_HEADER) ?? "";
  const clientIp = request.headers.get(CLIENT_IP_HEADER)?.trim() ?? "";

  if (!/^\d{10}$/.test(timestamp) || isIP(clientIp) === 0 || !/^[a-f0-9]{64}$/.test(signature)) {
    throw new Error("Cloudflare proxy identity is invalid.");
  }

  const timestampSeconds = Number(timestamp);
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > MAX_CLOCK_SKEW_SECONDS) {
    throw new Error("Cloudflare proxy assertion has expired.");
  }

  let requestTarget: string;
  try {
    const url = new URL(request.url);
    requestTarget = url.pathname + url.search;
  } catch {
    throw new Error("Cloudflare proxy request URL is invalid.");
  }

  const expected = createHmac("sha256", secret)
    .update(canonicalMessage({
      timestamp,
      method: request.method,
      requestTarget,
      clientIp,
    }))
    .digest();

  const supplied = Buffer.from(signature, "hex");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw new Error("Cloudflare proxy signature is invalid.");
  }

  // This value is immediately HMACed again by the durable rate limiter.
  // The raw IP is never persisted by the signup rate-limit adapter.
  return clientIp;
}
