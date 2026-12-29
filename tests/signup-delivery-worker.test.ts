import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import {
  processNextSignupConfirmation,
  processSignupConfirmationBatch,
  type SignupDeliveryWorkerDependencies,
} from "@/lib/server/signup-delivery-worker";

function makeDependencies(overrides: Partial<SignupDeliveryWorkerDependencies> = {}) {
  return {
    claimDelivery: vi.fn().mockResolvedValue({
      kind: "claimed",
      outboxId: "outbox-1",
      intentId: "intent-1",
      authUserId: "auth-user-1",
      leaseToken: "lease-secret",
      attempt: 1,
    }),
    getUnconfirmedRecipient: vi.fn().mockResolvedValue({
      kind: "ready",
      email: "person@example.com",
    }),
    generateConfirmationUrl: vi.fn().mockResolvedValue({
      kind: "ready",
      url: "https://app.example.test/auth/callback?token_hash=one-time",
    }),
    deliver: vi.fn().mockResolvedValue({
      kind: "accepted",
      providerMessageId: "provider-123",
    }),
    recordOutcome: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } satisfies SignupDeliveryWorkerDependencies;
}

describe("signup confirmation delivery worker", () => {
  it("returns empty without calling delivery when no outbox item is available", async () => {
    const deps = makeDependencies({
      claimDelivery: vi.fn().mockResolvedValue({ kind: "empty" }),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/dashboard"))
      .resolves.toEqual({ kind: "empty" });
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(deps.recordOutcome).not.toHaveBeenCalled();
  });

  it("generates a link for the existing identity and sends with a stable outbox idempotency key", async () => {
    const deps = makeDependencies();

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "sent", outboxId: "outbox-1" });

    expect(deps.getUnconfirmedRecipient).toHaveBeenCalledWith("auth-user-1");
    expect(deps.generateConfirmationUrl).toHaveBeenCalledWith({
      email: "person@example.com",
      redirectTo: "https://app.example.test/auth/callback",
    });
    expect(deps.deliver).toHaveBeenCalledWith({
      to: "person@example.com",
      confirmationUrl: "https://app.example.test/auth/callback?token_hash=one-time",
      idempotencyKey: "outbox-1",
      correlationId: "intent-1",
    });
    expect(deps.recordOutcome).toHaveBeenCalledWith({
      outboxId: "outbox-1",
      leaseToken: "lease-secret",
      outcome: { kind: "accepted", providerMessageId: "provider-123" },
    });
  });

  it("records a definitive retryable provider rejection", async () => {
    const deps = makeDependencies({
      deliver: vi.fn().mockResolvedValue({
        kind: "retryable",
        failureCode: "PROVIDER_RATE_LIMIT",
        retryAfterSeconds: 120,
      }),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "retry_scheduled", outboxId: "outbox-1" });
    expect(deps.recordOutcome).toHaveBeenCalledWith(expect.objectContaining({
      outcome: { kind: "retryable", failureCode: "PROVIDER_RATE_LIMIT", retryAfterSeconds: 120 },
    }));
  });

  it("records a permanent failure without retrying", async () => {
    const deps = makeDependencies({
      deliver: vi.fn().mockResolvedValue({
        kind: "permanent",
        failureCode: "RECIPIENT_REJECTED",
      }),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "failed_permanent", outboxId: "outbox-1" });
  });

  it("treats an unclassified provider exception as ambiguous", async () => {
    const deps = makeDependencies({
      deliver: vi.fn().mockRejectedValue(new Error("connection reset")),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "delivery_unknown", outboxId: "outbox-1" });
    expect(deps.recordOutcome).toHaveBeenCalledWith(expect.objectContaining({
      outcome: { kind: "ambiguous", failureCode: "PROVIDER_RESULT_UNCONFIRMED" },
    }));
  });

  it("does not resend when recording provider acceptance fails", async () => {
    const deps = makeDependencies({
      recordOutcome: vi.fn().mockRejectedValue(new Error("database unavailable")),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "outcome_recording_failed", outboxId: "outbox-1" });
    expect(deps.deliver).toHaveBeenCalledTimes(1);
    expect(deps.recordOutcome).toHaveBeenCalledTimes(1);
  });

  it("records safe preparation failures as retryable before provider invocation", async () => {
    const deps = makeDependencies({
      generateConfirmationUrl: vi.fn().mockRejectedValue(new Error("Auth temporarily unavailable")),
    });

    await expect(processNextSignupConfirmation(deps, "https://app.example.test/auth/callback"))
      .resolves.toEqual({ kind: "retry_scheduled", outboxId: "outbox-1" });
    expect(deps.deliver).not.toHaveBeenCalled();
    expect(deps.recordOutcome).toHaveBeenCalledWith(expect.objectContaining({
      outcome: { kind: "retryable", failureCode: "CONFIRMATION_PREPARATION_FAILED", retryAfterSeconds: 60 },
    }));
  });
});


describe("signup confirmation bounded batch runner", () => {
  it("rejects unsafe batch limits", async () => {
    const deps = makeDependencies();
    await expect(processSignupConfirmationBatch(deps, "https://app.example.test/auth/callback", 0))
      .rejects.toThrow("Signup delivery batch size must be an integer between 1 and 50.");
    await expect(processSignupConfirmationBatch(deps, "https://app.example.test/auth/callback", 51))
      .rejects.toThrow("Signup delivery batch size must be an integer between 1 and 50.");
    expect(deps.claimDelivery).not.toHaveBeenCalled();
  });

  it("stops at an empty queue and reports bounded outcomes", async () => {
    const claimDelivery = vi.fn()
      .mockResolvedValueOnce({
        kind: "claimed",
        outboxId: "outbox-1",
        intentId: "intent-1",
        authUserId: "auth-user-1",
        leaseToken: "lease-secret",
        attempt: 1,
      })
      .mockResolvedValueOnce({ kind: "empty" });
    const deps = makeDependencies({ claimDelivery });

    await expect(processSignupConfirmationBatch(deps, "https://app.example.test/auth/callback", 5))
      .resolves.toEqual({
        processed: 1,
        sent: 1,
        retryScheduled: 0,
        failedPermanent: 0,
        deliveryUnknown: 0,
        outcomeRecordingFailed: 0,
        stoppedBecause: "empty",
      });
    expect(claimDelivery).toHaveBeenCalledTimes(2);
  });

  it("stops immediately when recording an outcome fails", async () => {
    const claimDelivery = vi.fn().mockResolvedValue({
      kind: "claimed",
      outboxId: "outbox-1",
      intentId: "intent-1",
      authUserId: "auth-user-1",
      leaseToken: "lease-secret",
      attempt: 1,
    });
    const deps = makeDependencies({
      claimDelivery,
      recordOutcome: vi.fn().mockRejectedValue(new Error("database unavailable")),
    });

    await expect(processSignupConfirmationBatch(deps, "https://app.example.test/auth/callback", 5))
      .resolves.toMatchObject({
        processed: 1,
        outcomeRecordingFailed: 1,
        stoppedBecause: "outcome_recording_failed",
      });
    expect(claimDelivery).toHaveBeenCalledTimes(1);
  });
});
