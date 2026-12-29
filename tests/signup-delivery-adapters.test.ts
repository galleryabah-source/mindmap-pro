import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { adminMock } = vi.hoisted(() => ({
  adminMock: {
    rpc: vi.fn(),
    auth: {
      admin: {
        getUserById: vi.fn(),
        generateLink: vi.fn(),
      },
    },
  },
}));

vi.mock("@/lib/supabase/admin", () => ({
  createAdminClient: () => adminMock,
}));

import {
  createSupabaseSignupDeliveryDependencies,
  resolveUnknownSignupConfirmation,
} from "@/lib/server/signup-delivery-adapters";

describe("Supabase signup delivery adapters", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.MINDMAP_AUTH_CONFIRMATION_REDIRECT_URL =
      "https://mindmap.example.test/auth/callback";
  });

  afterEach(() => {
    delete process.env.MINDMAP_AUTH_CONFIRMATION_REDIRECT_URL;
  });

  it("claims one outbox item and returns only the raw lease token to the worker", async () => {
    adminMock.rpc.mockResolvedValue({
      data: {
        kind: "claimed",
        outbox_id: "outbox-1",
        intent_id: "intent-1",
        auth_user_id: "user-1",
        attempt: 1,
      },
      error: null,
    });

    const dependencies = createSupabaseSignupDeliveryDependencies(vi.fn());
    const claim = await dependencies.claimDelivery();

    expect(claim).toMatchObject({
      kind: "claimed",
      outboxId: "outbox-1",
      intentId: "intent-1",
      authUserId: "user-1",
      attempt: 1,
    });
    expect(claim.kind === "claimed" ? claim.leaseToken : "").toMatch(/^[0-9a-f]{64}$/);
    expect(adminMock.rpc).toHaveBeenCalledWith("claim_signup_confirmation", {
      p_lease_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_lease_seconds: 120,
    });
  });

  it("rejects malformed claim responses", async () => {
    adminMock.rpc.mockResolvedValue({ data: { kind: "claimed", attempt: 99 }, error: null });
    const dependencies = createSupabaseSignupDeliveryDependencies(vi.fn());
    await expect(dependencies.claimDelivery()).rejects.toThrow(
      "Signup delivery attempt response is invalid.",
    );
  });

  it("refuses an already-confirmed Auth identity", async () => {
    adminMock.auth.admin.getUserById.mockResolvedValue({
      data: { user: { id: "user-1", email: "person@example.test", email_confirmed_at: "2026-12-01" } },
      error: null,
    });
    const dependencies = createSupabaseSignupDeliveryDependencies(vi.fn());
    await expect(dependencies.getUnconfirmedRecipient("user-1")).resolves.toEqual({
      kind: "permanent",
      failureCode: "AUTH_RECIPIENT_ALREADY_CONFIRMED",
    });
  });

  it("generates a fixed callback URL and never accepts a caller-selected redirect", async () => {
    adminMock.auth.admin.generateLink.mockResolvedValue({
      data: { properties: { hashed_token: "one-time-token" } },
      error: null,
    });
    const dependencies = createSupabaseSignupDeliveryDependencies(vi.fn());

    await expect(dependencies.generateConfirmationUrl({
      email: "person@example.test",
      redirectTo: "https://mindmap.example.test/auth/callback",
    })).resolves.toEqual({
      kind: "ready",
      url: "https://mindmap.example.test/auth/callback?token_hash=one-time-token&type=email",
    });

    await expect(dependencies.generateConfirmationUrl({
      email: "person@example.test",
      redirectTo: "https://evil.example.test/auth/callback",
    })).resolves.toEqual({
      kind: "permanent",
      failureCode: "CONFIRMATION_REDIRECT_NOT_ALLOWED",
    });
  });

  it("persists only the hashed lease token with a bounded retry delay", async () => {
    adminMock.rpc.mockResolvedValue({ data: { kind: "pending" }, error: null });
    const dependencies = createSupabaseSignupDeliveryDependencies(vi.fn());

    await dependencies.recordOutcome({
      outboxId: "outbox-1",
      leaseToken: "raw-lease-token",
      outcome: {
        kind: "retryable",
        failureCode: "PROVIDER_RATE_LIMIT",
        retryAfterSeconds: 999999,
      },
    });

    expect(adminMock.rpc).toHaveBeenCalledWith("finish_signup_confirmation", {
      p_outbox_id: "outbox-1",
      p_lease_token_hash: expect.stringMatching(/^[0-9a-f]{64}$/),
      p_outcome: "retryable",
      p_provider_message_id: null,
      p_failure_code: "PROVIDER_RATE_LIMIT",
      p_retry_after_seconds: 86400,
    });
    expect(adminMock.rpc.mock.calls[0][1].p_lease_token_hash).not.toBe("raw-lease-token");
  });

  it("allows evidence-coded reconciliation without invoking the provider", async () => {
    adminMock.rpc.mockResolvedValue({ data: { kind: "pending" }, error: null });
    await resolveUnknownSignupConfirmation({
      outboxId: "outbox-1",
      resolution: "not_accepted",
      evidenceCode: "PROVIDER_ABSENCE_CONFIRMED",
    });
    expect(adminMock.rpc).toHaveBeenCalledWith("resolve_unknown_signup_confirmation", {
      p_outbox_id: "outbox-1",
      p_resolution: "not_accepted",
      p_evidence_code: "PROVIDER_ABSENCE_CONFIRMED",
    });
  });

  it("rejects malformed reconciliation evidence codes", async () => {
    await expect(resolveUnknownSignupConfirmation({
      outboxId: "outbox-1",
      resolution: "accepted",
      evidenceCode: "not valid",
    })).rejects.toThrow("Signup delivery reconciliation evidence code is invalid.");
    expect(adminMock.rpc).not.toHaveBeenCalled();
  });
});
