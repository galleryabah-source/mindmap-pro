import { describe, expect, it, vi } from "vitest";
import { runTrustedSignup, type SignupServiceDependencies } from "@/lib/server/signup-service";

function makeDependencies(
  overrides: Partial<SignupServiceDependencies> = {},
): SignupServiceDependencies {
  return {
    reserveAttempt: vi.fn().mockResolvedValue({ allowed: true }),
    createUnconfirmedUser: vi.fn().mockResolvedValue({
      user: { id: "user-123", email: "person@example.com" },
    }),
    generateConfirmationLink: vi.fn().mockResolvedValue({
      actionLink: "https://auth.example.test/confirm?token_hash=one-time-secret&type=email",
    }),
    deliverConfirmationEmail: vi.fn().mockResolvedValue({
      accepted: true,
      providerMessageId: "provider-message-123",
    }),
    recordDeliveryOutcome: vi.fn().mockResolvedValue(undefined),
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
  confirmationRedirect: "https://mindmap.example.test/auth/callback",
};

describe("runTrustedSignup", () => {
  it("reserves a durable attempt before creating an unconfirmed MindMap identity", async () => {
    const deps = makeDependencies();

    const result = await runTrustedSignup(input, context, deps);

    expect(result).toEqual({ kind: "accepted" });
    expect(deps.reserveAttempt).toHaveBeenCalledWith({
      normalizedEmail: "person@example.com",
      clientFingerprint: context.clientFingerprint,
      requestId: context.requestId,
    });
    expect(deps.createUnconfirmedUser).toHaveBeenCalledWith({
      email: "person@example.com",
      password: input.password,
      appMetadata: { app_context: "mindmap-pro" },
    });
    expect(deps.generateConfirmationLink).toHaveBeenCalledWith({
      userId: "user-123",
      email: "person@example.com",
      redirectTo: context.confirmationRedirect,
    });
    expect(deps.deliverConfirmationEmail).toHaveBeenCalledWith({
      recipient: "person@example.com",
      confirmationUrl: "https://auth.example.test/confirm?token_hash=one-time-secret&type=email",
      correlationId: context.requestId,
    });
    expect(deps.recordDeliveryOutcome).toHaveBeenCalledWith({
      userId: "user-123",
      correlationId: context.requestId,
      status: "sent",
      providerMessageId: "provider-message-123",
    });
  });

  it("does not create an Auth user when the shared limiter denies the attempt", async () => {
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
    expect(deps.createUnconfirmedUser).not.toHaveBeenCalled();
    expect(deps.generateConfirmationLink).not.toHaveBeenCalled();
    expect(deps.deliverConfirmationEmail).not.toHaveBeenCalled();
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

  it("returns the same public result when Auth does not create a user", async () => {
    const deps = makeDependencies({
      createUnconfirmedUser: vi.fn().mockResolvedValue({
        user: null,
        errorCode: "USER_ALREADY_EXISTS",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.generateConfirmationLink).not.toHaveBeenCalled();
    expect(deps.deliverConfirmationEmail).not.toHaveBeenCalled();
  });

  it("records pending delivery when confirmation link generation fails", async () => {
    const deps = makeDependencies({
      generateConfirmationLink: vi.fn().mockResolvedValue({
        actionLink: null,
        errorCode: "LINK_GENERATION_FAILED",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.deliverConfirmationEmail).not.toHaveBeenCalled();
    expect(deps.recordDeliveryOutcome).toHaveBeenCalledWith({
      userId: "user-123",
      correlationId: context.requestId,
      status: "pending",
      errorCode: "LINK_GENERATION_FAILED",
    });
  });

  it("records pending delivery on provider failure without exposing provider details", async () => {
    const deps = makeDependencies({
      deliverConfirmationEmail: vi.fn().mockResolvedValue({
        accepted: false,
        retryable: true,
        errorCode: "PROVIDER_TIMEOUT",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.recordDeliveryOutcome).toHaveBeenCalledWith({
      userId: "user-123",
      correlationId: context.requestId,
      status: "pending",
      errorCode: "PROVIDER_TIMEOUT",
    });
  });

  it("records permanent email delivery errors as failed", async () => {
    const deps = makeDependencies({
      deliverConfirmationEmail: vi.fn().mockResolvedValue({
        accepted: false,
        retryable: false,
        errorCode: "INVALID_RECIPIENT",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.recordDeliveryOutcome).toHaveBeenCalledWith({
      userId: "user-123",
      correlationId: context.requestId,
      status: "failed",
      errorCode: "INVALID_RECIPIENT",
    });
  });

  it("does not record or send a confirmation link when user creation fails", async () => {
    const deps = makeDependencies({
      createUnconfirmedUser: vi.fn().mockResolvedValue({
        user: null,
        errorCode: "AUTH_PROVIDER_UNAVAILABLE",
      }),
    });

    await expect(runTrustedSignup(input, context, deps)).resolves.toEqual({
      kind: "accepted",
    });
    expect(deps.generateConfirmationLink).not.toHaveBeenCalled();
    expect(deps.deliverConfirmationEmail).not.toHaveBeenCalled();
    expect(deps.recordDeliveryOutcome).not.toHaveBeenCalled();
  });
});
