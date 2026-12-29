/**
 * Cloudflare Worker front door for the MindMap Pro origin.
 *
 * Required Worker secrets/vars:
 * - MINDMAP_ORIGIN: private/restricted origin base URL, e.g. https://origin.example.net
 * - MINDMAP_PUBLIC_HOST: exact public hostname routed to this Worker, e.g. mindmap.example.com
 * - CLOUDFLARE_PROXY_HMAC_SECRET: same random secret as the Next.js origin
 *
 * Bind this Worker to the public application hostname. The origin must reject
 * direct public traffic (firewall/Access allow policy); the signature is an
 * additional application-layer assertion, not a replacement for origin ACLs.
 */
const SIGNUP_PATH = "/api/auth/signup";
const MAX_SIGNUP_BODY_BYTES = 16 * 1024;

async function getSignupBodyDigest(request) {
  const url = new URL(request.url);
  if (request.method.toUpperCase() !== "POST" || url.pathname !== SIGNUP_PATH) {
    return { digest: "-", tooLarge: false };
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declaredLength) && declaredLength > MAX_SIGNUP_BODY_BYTES) {
    return { digest: null, tooLarge: true };
  }

  const clone = request.clone();
  if (!clone.body) {
    const emptyDigest = new Uint8Array(await crypto.subtle.digest("SHA-256", new Uint8Array()));
    return {
      digest: Array.from(emptyDigest, (byte) => byte.toString(16).padStart(2, "0")).join(""),
      tooLarge: false,
    };
  }

  const reader = clone.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_SIGNUP_BODY_BYTES) {
        await Promise.allSettled([
          reader.cancel(),
          request.body?.cancel() ?? Promise.resolve(),
        ]);
        return { digest: null, tooLarge: true };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const digestBytes = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
  return {
    digest: Array.from(digestBytes, (byte) => byte.toString(16).padStart(2, "0")).join(""),
    tooLarge: false,
  };
}

export default {
  async fetch(request, env) {
    if (!env.MINDMAP_ORIGIN || !env.MINDMAP_PUBLIC_HOST || !env.CLOUDFLARE_PROXY_HMAC_SECRET) {
      return new Response("Proxy is not configured", { status: 503 });
    }
    if (new TextEncoder().encode(env.CLOUDFLARE_PROXY_HMAC_SECRET).byteLength < 32) {
      return new Response("Proxy secret is too weak", { status: 503 });
    }

    const clientIp = request.headers.get("CF-Connecting-IP")?.trim();
    if (!clientIp) return new Response("Proxy identity unavailable", { status: 403 });

    const incoming = new URL(request.url);
    const publicHost = String(env.MINDMAP_PUBLIC_HOST).trim().toLowerCase();
    if (!publicHost || incoming.hostname.toLowerCase() !== publicHost) {
      return new Response("Unknown public host", { status: 421 });
    }
    let origin;
    try {
      origin = new URL(env.MINDMAP_ORIGIN);
    } catch {
      return new Response("Proxy origin is invalid", { status: 503 });
    }

    // The Worker must forward to a distinct HTTPS origin, never loop back to
    // its public hostname or downgrade the signed assertion in transit.
    if (
      origin.protocol !== "https:" ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.pathname !== "/" ||
      origin.hostname.toLowerCase().replace(/\.$/, "") === incoming.hostname.toLowerCase().replace(/\.$/, "")
    ) {
      return new Response("Proxy origin is not an allowed HTTPS origin", { status: 503 });
    }

    const target = new URL(incoming.pathname + incoming.search, origin);

    const bodyResult = await getSignupBodyDigest(request);
    if (bodyResult.tooLarge) return new Response("Request body too large", { status: 413 });

    const timestamp = String(Math.floor(Date.now() / 1000));
    const canonical = [
      "mindmap-cloudflare-proxy-v1",
      timestamp,
      request.method.toUpperCase(),
      incoming.pathname + incoming.search,
      clientIp,
      bodyResult.digest,
    ].join("\n");

    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(env.CLOUDFLARE_PROXY_HMAC_SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signatureBytes = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(canonical)),
    );
    const signature = Array.from(signatureBytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

    const headers = new Headers(request.headers);
    // Never trust or forward a caller-provided assertion.
    headers.delete("x-mindmap-proxy-timestamp");
    headers.delete("x-mindmap-proxy-signature");
    headers.delete("x-mindmap-body-sha256");
    // Do not propagate visitor-controlled forwarding headers to the origin.
    // The signed application-owned client identity header is the sole network identity
    // consumed by the signup route.
    headers.delete("cf-connecting-ip");
    headers.delete("x-forwarded-for");
    headers.delete("x-real-ip");
    headers.delete("true-client-ip");
    headers.set("x-mindmap-client-ip", clientIp);
    headers.set("x-mindmap-proxy-timestamp", timestamp);
    headers.set("x-mindmap-proxy-signature", signature);
    headers.set("x-mindmap-body-sha256", bodyResult.digest);
    headers.set("x-forwarded-host", incoming.host);
    headers.set("x-forwarded-proto", "https");

    const upstream = new Request(target, request);
    const signedRequest = new Request(upstream, { headers, redirect: "manual" });
    return fetch(signedRequest);
  },
};
