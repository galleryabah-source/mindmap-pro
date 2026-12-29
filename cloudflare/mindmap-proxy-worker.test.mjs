import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import worker from "./mindmap-proxy-worker.mjs";

const SECRET = "worker-test-secret-with-at-least-32-bytes";
const BODY = JSON.stringify({ email: "person@example.test", password: "correct-horse-42" });
const ENV = {
  MINDMAP_ORIGIN: "https://origin.internal.example.net",
  MINDMAP_PUBLIC_HOST: "mindmap.example.com",
  CLOUDFLARE_PROXY_HMAC_SECRET: SECRET,
};

function incomingRequest(overrides = {}) {
  const body = overrides.body ?? BODY;
  return new Request(
    overrides.url ?? "https://mindmap.example.com/api/auth/signup?next=%2Fworkspace",
    {
      method: overrides.method ?? "POST",
      headers: {
        "cf-connecting-ip": overrides.ip ?? "203.0.113.42",
        "x-mindmap-client-ip": "198.51.100.88",
        "x-mindmap-body-sha256": "attacker-body-digest",
        "x-real-ip": "198.51.100.99",
        "x-forwarded-for": "198.51.100.99, 192.0.2.55",
        "true-client-ip": "198.51.100.99",
        "x-mindmap-proxy-timestamp": "attacker-timestamp",
        "x-mindmap-proxy-signature": "attacker-signature",
        "x-forwarded-host": "attacker.example",
        "x-forwarded-proto": "http",
      },
      body: overrides.method === "GET" ? undefined : body,
    },
  );
}

describe("Cloudflare proxy Worker", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response("origin-ok", { status: 200 })));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("signs the exact target and bounded body, replacing untrusted headers", async () => {
    const response = await worker.fetch(incomingRequest(), ENV);
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();

    const forwarded = fetch.mock.calls[0][0];
    expect(forwarded.url).toBe(
      "https://origin.internal.example.net/api/auth/signup?next=%2Fworkspace",
    );
    expect(forwarded.headers.get("cf-connecting-ip")).toBeNull();
    expect(forwarded.headers.get("x-mindmap-client-ip")).toBe("203.0.113.42");
    expect(forwarded.headers.get("x-forwarded-for")).toBeNull();
    expect(forwarded.headers.get("x-real-ip")).toBeNull();
    expect(forwarded.headers.get("true-client-ip")).toBeNull();
    expect(forwarded.headers.get("x-forwarded-host")).toBe("mindmap.example.com");
    expect(forwarded.headers.get("x-forwarded-proto")).toBe("https");
    expect(await forwarded.clone().text()).toBe(BODY);

    const timestamp = forwarded.headers.get("x-mindmap-proxy-timestamp");
    const signature = forwarded.headers.get("x-mindmap-proxy-signature");
    const bodyDigest = forwarded.headers.get("x-mindmap-body-sha256");
    expect(timestamp).toMatch(/^\d{10}$/);
    expect(bodyDigest).toBe(createHash("sha256").update(BODY).digest("hex"));
    const canonical = [
      "mindmap-cloudflare-proxy-v1",
      timestamp,
      "POST",
      "/api/auth/signup?next=%2Fworkspace",
      "203.0.113.42",
      bodyDigest,
    ].join("\n");
    expect(signature).toBe(createHmac("sha256", SECRET).update(canonical).digest("hex"));
    expect(signature).not.toBe("attacker-signature");
  });

  it("rejects a hostname not explicitly bound to this Worker", async () => {
    const response = await worker.fetch(
      incomingRequest({ url: "https://attacker.example/api/auth/signup" }),
      ENV,
    );
    expect(response.status).toBe(421);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("fails closed for a missing or weak HMAC secret", async () => {
    const missing = await worker.fetch(incomingRequest(), {
      ...ENV,
      CLOUDFLARE_PROXY_HMAC_SECRET: "",
    });
    expect(missing.status).toBe(503);

    const weak = await worker.fetch(incomingRequest(), {
      ...ENV,
      CLOUDFLARE_PROXY_HMAC_SECRET: "too-short",
    });
    expect(weak.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects an insecure or looping origin, including a different port on the public hostname", async () => {
    const insecure = await worker.fetch(incomingRequest(), {
      ...ENV,
      MINDMAP_ORIGIN: "http://origin.internal.example.net",
    });
    expect(insecure.status).toBe(503);

    const loop = await worker.fetch(incomingRequest(), {
      ...ENV,
      MINDMAP_ORIGIN: "https://mindmap.example.com:8443",
    });
    expect(loop.status).toBe(503);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects requests without a Cloudflare client address", async () => {
    const request = new Request("https://mindmap.example.com/api/auth/signup", {
      method: "POST",
      body: BODY,
    });
    const response = await worker.fetch(request, ENV);
    expect(response.status).toBe(403);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("rejects oversized signup bodies at the edge before forwarding", async () => {
    const response = await worker.fetch(
      incomingRequest({ body: "x".repeat(16 * 1024 + 1) }),
      ENV,
    );
    expect(response.status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();
  });
});
