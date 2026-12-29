import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";

const TIMESTAMP_HEADER = "x-mindmap-proxy-timestamp";
const SIGNATURE_HEADER = "x-mindmap-proxy-signature";
const CLIENT_IP_HEADER = "x-mindmap-client-ip";
const BODY_DIGEST_HEADER = "x-mindmap-body-sha256";
const MAX_SIGNED_BODY_BYTES = 16 * 1024;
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
  bodyDigest: string;
}): string {
  return [
    "mindmap-cloudflare-proxy-v1",
    input.timestamp,
    input.method.toUpperCase(),
    input.requestTarget,
    input.clientIp,
    input.bodyDigest,
  ].join("\n");
}


async function digestBoundedRequestBody(request: Pick<Request, "clone" | "body">): Promise<string> {
  const clone = request.clone();
  const hash = createHash("sha256");
  if (!clone.body) return hash.digest("hex");

  const reader = clone.body.getReader();
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_SIGNED_BODY_BYTES) {
        await Promise.allSettled([
          reader.cancel(),
          request.body?.cancel() ?? Promise.resolve(),
        ]);
        throw new Error("Cloudflare proxy body exceeds the signed size limit.");
      }
      hash.update(value);
    }
  } finally {
    reader.releaseLock();
  }
  return hash.digest("hex");
}

/**
 * Verifies a Cloudflare Worker-signed assertion over the application-owned client identity header.
 *
 * The Worker must overwrite all signed assertion headers, not forward
 * caller-supplied values. The origin must not be publicly reachable around
 * that Worker; enforce this separately with an origin firewall/Access policy.
 */
export async function getCloudflareTrustedClientFingerprint(
  request: Pick<Request, "headers" | "method" | "url" | "clone" | "body">,
): Promise<string> {
  const secret = readProxySecret();
  const timestamp = request.headers.get(TIMESTAMP_HEADER) ?? "";
  const signature = request.headers.get(SIGNATURE_HEADER) ?? "";
  const clientIp = request.headers.get(CLIENT_IP_HEADER)?.trim() ?? "";
  const suppliedBodyDigest = request.headers.get(BODY_DIGEST_HEADER) ?? "";

  if (!/^\d{10}$/.test(timestamp) || isIP(clientIp) === 0 ||
      !/^[a-f0-9]{64}$/.test(signature) || !/^[a-f0-9]{64}$/.test(suppliedBodyDigest)) {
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

  const actualBodyDigest = await digestBoundedRequestBody(request);
  if (actualBodyDigest !== suppliedBodyDigest) {
    throw new Error("Cloudflare proxy body digest is invalid.");
  }

  const expected = createHmac("sha256", secret)
    .update(canonicalMessage({
      timestamp,
      method: request.method,
      requestTarget,
      clientIp,
      bodyDigest: actualBodyDigest,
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
