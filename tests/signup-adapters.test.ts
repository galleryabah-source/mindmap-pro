import { beforeEach, describe, expect, it, vi } from "vitest";

const { rpc, createUser, getUserById, reserveSignupAttempt } = vi.hoisted(() => ({
  rpc: vi.fn(),
  createUser: vi.fn(),
  getUserById: vi.fn(),
  reserveSignupAttempt: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => ({
    rpc,
    auth: { admin: { createUser, getUserById } },
  }),
}));
vi.mock("@/lib/server/signup-rate-limiter", () => ({
  reserveSignupAttempt,
}));

import { createTrustedSignupDependencies } from "@/lib/server/signup-adapters";

describe("trusted signup adapters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SIGNUP_INTENT_HMAC_SECRET =
      "intent-hmac-secret-0123456789abcdef0123456789";
    reserveSignupAttempt.mockResolvedValue({ allowed: true });
  });

  it("claims an intent using digests and creates a trusted unconfirmed Auth identity", async () => {
    rpc
      .mockResolvedValueOnce({
        data: {
          kind: "claimed",
          intent_id: "intent-123",
          auth_user_id: null,
          state: "reserved",
        },
        error: null,
      })
      .mockResolvedValueOnce({
        data: { kind: "enqueued", outbox_id: "outbox-123" },
        error: null,
      });
    createUser.mockResolvedValue({
      data: { user: { id: "auth-user-123", email: "person@example.com" } },
      error: null,
    });

    const deps = createTrustedSignupDependencies("trusted-proxy-fingerprint");
    const claim = await deps.claimSignupIntent({
      normalizedEmail: "person@example.com",
      requestId: "request-12345678",
    });

    expect(claim.kind).toBe("claimed");
    if (claim.kind !== "claimed") throw new Error("expected claimed intent");

    expect(rpc).toHaveBeenCalledWith("claim_signup_intent", {
      p_intent_id: expect.any(String),
      p_email_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_request_key_digest: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_lease_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_ttl_seconds: 1800,
    });

    const identity = await deps.ensureUnconfirmedUser({
      email: "person@example.com",
      password: "correct-horse-battery",
      appMetadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: claim.intentId,
        mindmap_signup_email_digest: claim.emailDigest,
      },
    });

    expect(identity.user?.id).toBe("auth-user-123");
    expect(createUser).toHaveBeenCalledWith({
      email: "person@example.com",
      password: "correct-horse-battery",
      email_confirm: false,
      app_metadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: "intent-123",
        mindmap_signup_email_digest: claim.emailDigest,
      },
    });

    await deps.completeIntentAndEnqueueDelivery({
      intentId: claim.intentId,
      leaseToken: claim.leaseToken,
      userId: "auth-user-123",
      requestId: "request-12345678",
    });

    expect(rpc).toHaveBeenLastCalledWith("enqueue_signup_confirmation", {
      p_intent_id: "intent-123",
      p_lease_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_outbox_id: expect.any(String),
    });
  });

  it("recovers only the exact Auth identity already bound to the trusted intent", async () => {
    rpc.mockResolvedValue({
      data: {
        kind: "claimed",
        intent_id: "intent-recovered",
        auth_user_id: "existing-user",
        state: "identity_created",
      },
      error: null,
    });
    getUserById.mockResolvedValue({
      data: {
        user: {
          id: "existing-user",
          email: "person@example.com",
          app_metadata: {
            app_context: "mindmap-pro",
            mindmap_signup_intent_id: "intent-recovered",
            mindmap_signup_email_digest: "a".repeat(64),
          },
        },
      },
      error: null,
    });

    const deps = createTrustedSignupDependencies("trusted-proxy-fingerprint");
    const claim = await deps.claimSignupIntent({
      normalizedEmail: "person@example.com",
      requestId: "request-recovery-123",
    });
    if (claim.kind !== "claimed") throw new Error("expected claimed intent");

    // Use the digest returned by the claim so the trusted metadata comparison
    // is tied to the same HMAC secret and normalized email.
    getUserById.mockResolvedValueOnce({
      data: {
        user: {
          id: "existing-user",
          email: "person@example.com",
          app_metadata: {
            app_context: "mindmap-pro",
            mindmap_signup_intent_id: claim.intentId,
            mindmap_signup_email_digest: claim.emailDigest,
          },
        },
      },
      error: null,
    });

    const identity = await deps.ensureUnconfirmedUser({
      email: "person@example.com",
      password: "correct-horse-battery",
      existingUserId: "existing-user",
      appMetadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: claim.intentId,
        mindmap_signup_email_digest: claim.emailDigest,
      },
    });

    expect(identity.user?.id).toBe("existing-user");
    expect(getUserById).toHaveBeenCalledWith("existing-user");
    expect(createUser).not.toHaveBeenCalled();
  });

  it("fails closed on an existing Auth identity metadata mismatch", async () => {
    getUserById.mockResolvedValue({
      data: {
        user: {
          id: "existing-user",
          email: "person@example.com",
          app_metadata: { app_context: "gallery-abah" },
        },
      },
      error: null,
    });

    const deps = createTrustedSignupDependencies("trusted-proxy-fingerprint");
    const result = await deps.ensureUnconfirmedUser({
      email: "person@example.com",
      password: "correct-horse-battery",
      existingUserId: "existing-user",
      appMetadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: "intent-123",
        mindmap_signup_email_digest: "a".repeat(64),
      },
    });

    expect(result).toEqual({
      user: null,
      errorCode: "EXISTING_AUTH_IDENTITY_MISMATCH",
    });
    expect(createUser).not.toHaveBeenCalled();
  });

  it("rejects missing trusted proxy identity and missing intent HMAC configuration", async () => {
    expect(() => createTrustedSignupDependencies(" ")).toThrow(
      "Trusted signup client identity is unavailable.",
    );
    delete process.env.SIGNUP_INTENT_HMAC_SECRET;
    expect(() => createTrustedSignupDependencies("trusted-proxy-fingerprint")).not.toThrow();
    await expect(
      createTrustedSignupDependencies("trusted-proxy-fingerprint").claimSignupIntent({
        normalizedEmail: "person@example.com",
        requestId: "request-12345678",
      }),
    ).rejects.toThrow("Signup intent security is not configured.");
  });
});
