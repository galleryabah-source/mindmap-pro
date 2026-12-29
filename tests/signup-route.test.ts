import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const mocks = vi.hoisted(() => ({
  fingerprint: vi.fn(),
  createDependencies: vi.fn(),
  runSignup: vi.fn(),
}));

vi.mock("@/lib/server/cloudflare-trusted-proxy", () => ({
  getCloudflareTrustedClientFingerprint: mocks.fingerprint,
}));
vi.mock("@/lib/server/signup-adapters", () => ({
  createTrustedSignupDependencies: mocks.createDependencies,
}));
vi.mock("@/lib/server/signup-service", () => ({
  runTrustedSignup: mocks.runSignup,
}));

import { POST } from "@/app/api/auth/signup/route";

function request(input: {
  body?: string;
  origin?: string;
  contentType?: string;
  ip?: string;
} = {}) {
  return new Request("https://mindmap.example.test/api/auth/signup", {
    method: "POST",
    headers: {
      ...(input.origin === undefined ? { origin: "https://mindmap.example.test" } : { origin: input.origin }),
      "content-type": input.contentType ?? "application/json",
      ...(input.ip ? { "cf-connecting-ip": input.ip } : {}),
    },
    body: input.body ?? JSON.stringify({ email: "person@example.test", password: "correct-horse-42" }),
  });
}

describe("POST /api/auth/signup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.MINDMAP_SIGNUP_ENABLED = "true";
    process.env.MINDMAP_PUBLIC_APP_ORIGIN = "https://mindmap.example.test";
    mocks.fingerprint.mockReturnValue("203.0.113.42");
    mocks.createDependencies.mockReturnValue({ dependency: "test" });
    mocks.runSignup.mockResolvedValue({ kind: "accepted" });
  });

  afterEach(() => {
    delete process.env.MINDMAP_SIGNUP_ENABLED;
    delete process.env.MINDMAP_PUBLIC_APP_ORIGIN;
  });

  it("is disabled by default and does not call trusted adapters", async () => {
    delete process.env.MINDMAP_SIGNUP_ENABLED;
    const response = await POST(request() as never);
    expect(response.status).toBe(404);
    expect(mocks.fingerprint).not.toHaveBeenCalled();
    expect(mocks.runSignup).not.toHaveBeenCalled();
  });

  it("rejects an absent or mismatched browser Origin", async () => {
    const response = await POST(request({ origin: "https://attacker.example" }) as never);
    expect(response.status).toBe(403);
    expect(mocks.fingerprint).not.toHaveBeenCalled();
  });

  it("rejects oversized streamed bodies before buffering the complete payload", async () => {
    const oversized = new Request("https://mindmap.example.test/api/auth/signup", {
      method: "POST",
      headers: {
        origin: "https://mindmap.example.test",
        "content-type": "application/json",
      },
      body: " ".repeat(16 * 1024 + 1),
    });
    const response = await POST(oversized as never);
    expect(response.status).toBe(413);
    expect(mocks.fingerprint).toHaveBeenCalledOnce();
    expect(mocks.runSignup).not.toHaveBeenCalled();
  });

  it("rejects unsupported content types and invalid payload fields", async () => {
    const unsupported = await POST(request({ contentType: "text/plain" }) as never);
    expect(unsupported.status).toBe(415);
    const extra = await POST(request({
      body: JSON.stringify({ email: "person@example.test", password: "correct-horse-42", role: "admin" }),
    }) as never);
    expect(extra.status).toBe(400);
    // Proxy assertion is checked before the body is consumed; invalid payload
    // must still be rejected before any signup orchestration is invoked.
    expect(mocks.fingerprint).toHaveBeenCalledOnce();
    expect(mocks.runSignup).not.toHaveBeenCalled();
  });

  it("rejects requests without a valid Cloudflare assertion", async () => {
    mocks.fingerprint.mockImplementation(() => { throw new Error("invalid assertion"); });
    const response = await POST(request() as never);
    expect(response.status).toBe(403);
    expect(mocks.runSignup).not.toHaveBeenCalled();
  });

  it("accepts valid signup requests without disclosing account state", async () => {
    const response = await POST(request() as never);
    expect(response.status).toBe(202);
    await expect(response.json()).resolves.toEqual({ status: "accepted" });
    expect(mocks.runSignup).toHaveBeenCalledWith(
      { email: "person@example.test", password: "correct-horse-42" },
      expect.objectContaining({
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        clientFingerprint: "203.0.113.42",
      }),
      { dependency: "test" },
    );
  });

  it("returns a bounded rate-limit response", async () => {
    mocks.runSignup.mockResolvedValue({ kind: "rate_limited", retryAfterSeconds: 45 });
    const response = await POST(request() as never);
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("45");
    await expect(response.json()).resolves.toEqual({ error: "TRY_AGAIN_LATER" });
  });

  it("returns a generic failure without leaking internal errors", async () => {
    mocks.runSignup.mockRejectedValue(new Error("private database detail"));
    const response = await POST(request() as never);
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      error: "SIGNUP_TEMPORARILY_UNAVAILABLE",
    });
  });
});
