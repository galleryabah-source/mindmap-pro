import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({ rpc }),
}));

import {
  hashSignupRateLimitKey,
  reserveSignupAttempt,
} from "@/lib/server/signup-rate-limiter";

describe("signup rate limiter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SIGNUP_RATE_LIMIT_HMAC_SECRET =
      "0123456789abcdef0123456789abcdef";
  });

  it("HMACs email and network keys without returning raw identifiers", () => {
    const secret = "0123456789abcdef0123456789abcdef";
    const emailHash = hashSignupRateLimitKey(
      secret,
      "email",
      "Person@Example.com",
    );
    const normalizedHash = hashSignupRateLimitKey(
      secret,
      "email",
      "person@example.com",
    );
    const networkHash = hashSignupRateLimitKey(
      secret,
      "network",
      "203.0.113.10",
    );

    expect(emailHash).toMatch(/^[0-9a-f]{64}$/);
    expect(emailHash).toBe(normalizedHash);
    expect(networkHash).not.toBe(emailHash);
    expect(emailHash).not.toContain("person@example.com");
    expect(networkHash).not.toContain("203.0.113.10");
  });

  it("fails closed when the HMAC secret is missing or too short", async () => {
    delete process.env.SIGNUP_RATE_LIMIT_HMAC_SECRET;
    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).rejects.toThrow("Signup rate limiting is not configured.");

    process.env.SIGNUP_RATE_LIMIT_HMAC_SECRET = "short";
    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).rejects.toThrow("Signup rate limiting is not configured.");

    expect(rpc).not.toHaveBeenCalled();
  });

  it("calls the privileged atomic RPC with only HMAC digests", async () => {
    rpc.mockResolvedValue({
      data: { allowed: true, retry_after_seconds: 0 },
      error: null,
    });

    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).resolves.toEqual({ allowed: true });

    expect(rpc).toHaveBeenCalledWith("reserve_signup_rate_limit", {
      p_email_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_network_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_global_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    const serialized = JSON.stringify(rpc.mock.calls[0]);
    expect(serialized).not.toContain("person@example.com");
    expect(serialized).not.toContain("trusted-proxy-fingerprint");
  });

  it("returns the server-calculated retry interval when denied", async () => {
    rpc.mockResolvedValue({
      data: { allowed: false, retry_after_seconds: 137 },
      error: null,
    });

    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).resolves.toEqual({
      allowed: false,
      retryAfterSeconds: 137,
    });
  });

  it("fails closed when the database RPC errors or returns malformed data", async () => {
    rpc.mockResolvedValueOnce({
      data: null,
      error: { message: "database unavailable" },
    });
    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).rejects.toThrow("Signup rate limiting is temporarily unavailable.");

    rpc.mockResolvedValueOnce({
      data: { allowed: "yes", retry_after_seconds: 0 },
      error: null,
    });
    await expect(reserveSignupAttempt({
      normalizedEmail: "person@example.com",
      clientFingerprint: "trusted-proxy-fingerprint",
    })).rejects.toThrow("Signup rate limiting returned an invalid response.");
  });
});
