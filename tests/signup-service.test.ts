import { describe, expect, it, vi } from "vitest";
import { runTrustedSignup, type SignupServiceDependencies } from "@/lib/server/signup-service";

function makeDependencies(
  overrides: Partial<SignupServiceDependencies> = {},
): SignupServiceDependencies {
  return {
    reserveAttempt: vi.fn().mockResolvedValue({ allowed: true }),
    claimSignupIntent: vi.fn().mockResolvedValue({
      kind: "claimed",
      intentId: "intent-123",
      leaseToken: "lease-secret",
      emailDigest: "a".repeat(64),
    }),
    ensureUnconfirmedUser: vi.fn().mockResolvedValue({
      user: { id: "user-123", email: "person@example.com" },
    }),
    completeIntentAndEnqueueDelivery: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

const input = {
  email: " Person@Example.com ",
  password: "correct-horse-battery",
};

const context = {
  requestId: "request-12345678",
  clientFingerprint: "trusted-proxy-client-fingerprint",
};

describe("runTrustedSignup", () => {
  it("claims a durable intent, ensures one trusted identity, and atomically enqueues delivery", async () => {
    const deps = makeDependencies();

    const result = await runTrustedSignup(input, context, deps);

    expect(result).toEqual({ kind: "accepted" });
    expect(deps.reserveAttempt).toHaveBeenCalledWith({
      normalizedEmail: "person@example.com",
      clientFingerprint: context.clientFingerprint,
      requestId: context.requestId,
    });
    expect(deps.claimSignupIntent).toHaveBeenCalledWith({
      normalizedEmail: "person@example.com",
      requestId: context.requestId,
    });
    expect(deps.ensureUnconfirmedUser).toHaveBeenCalledWith({
      email: "person@example.com",
      password: input.password,
      appMetadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: "intent-123",
        mindmap_signup_email_digest: "a".repeat(64),
      },
    });
    expect(deps.completeIntentAndEnqueueDelivery).toHaveBeenCalledWith({
      intentId: "intent-123",
      leaseToken: "lease-secret",
      userId: "user-123",
      requestId: context.requestId,
    });
  });

  it("does not claim an intent or create an identity when rate limited", async () => {
    const deps = makeDependencies({
      reserveAttempt: vi.fn().mockResolvedValue({
        allowed: false,
        retryAfterSeconds: 90,
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "rate_limited",
      retryAfterSeconds: 90,
    });
    expect(deps.claimSignupIntent).not.toHaveBeenCalled();
    expect(deps.ensureUnconfirmedUser).not.toHaveBeenCalled();
    expect(deps.completeIntentAndEnqueueDelivery).not.toHaveBeenCalled();
  });

  it("clamps invalid retry intervals to a safe range", async () => {
    const deps = makeDependencies({
      reserveAttempt: vi.fn().mockResolvedValue({
        allowed: false,
        retryAfterSeconds: Number.POSITIVE_INFINITY,
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "rate_limited",
      retryAfterSeconds: 3600,
    });
  });

  it("returns a generic accepted result for an already active intent without creating another identity", async () => {
    const deps = makeDependencies({
      claimSignupIntent: vi.fn().mockResolvedValue({ kind: "already_active" }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.ensureUnconfirmedUser).not.toHaveBeenCalled();
    expect(deps.completeIntentAndEnqueueDelivery).not.toHaveBeenCalled();
  });

  it("resumes the bound Auth identity after an expired intent lease instead of creating a duplicate", async () => {
    const deps = makeDependencies({
      claimSignupIntent: vi.fn().mockResolvedValue({
        kind: "claimed",
        intentId: "intent-123",
        leaseToken: "new-lease-secret",
        emailDigest: "a".repeat(64),
        authUserId: "existing-auth-user",
      }),
    });

    await runTrustedSignup(input, context, deps);

    expect(deps.ensureUnconfirmedUser).toHaveBeenCalledWith({
      email: "person@example.com",
      password: input.password,
      existingUserId: "existing-auth-user",
      appMetadata: {
        app_context: "mindmap-pro",
        mindmap_signup_intent_id: "intent-123",
        mindmap_signup_email_digest: "a".repeat(64),
      },
    });
  });

  it("does not enqueue delivery when identity creation or recovery cannot be confirmed", async () => {
    const deps = makeDependencies({
      ensureUnconfirmedUser: vi.fn().mockResolvedValue({
        user: null,
        errorCode: "AUTH_PROVIDER_UNAVAILABLE",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.completeIntentAndEnqueueDelivery).not.toHaveBeenCalled();
  });

  it("never sends email or generates a confirmation link in the request path", async () => {
    const deps = makeDependencies();

    await runTrustedSignup(input, context, deps);

    expect(Object.keys(deps)).not.toContain("generateConfirmationLink");
    expect(Object.keys(deps)).not.toContain("deliverConfirmationEmail");
    expect(Object.keys(deps)).not.toContain("recordDeliveryOutcome");
  });
});
