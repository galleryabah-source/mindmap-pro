import "server-only";

import { createHash, randomBytes } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import type {
  ProviderDeliveryOutcome,
  SignupDeliveryWorkerDependencies,
} from "./signup-delivery-worker";

function hashLeaseToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Signup delivery ${label} response is invalid.`);
  }
  return value;
}

function getConfirmationRedirectUrl(): string {
  const raw = process.env.MINDMAP_AUTH_CONFIRMATION_REDIRECT_URL?.trim();
  if (!raw) throw new Error("Signup confirmation redirect is not configured.");

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Signup confirmation redirect is invalid.");
  }

  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("Signup confirmation redirect must use HTTPS.");
  }
  if (url.pathname !== "/auth/callback" || url.username || url.password || url.hash) {
    throw new Error("Signup confirmation redirect must target the fixed auth callback.");
  }
  return url.toString();
}

export type SignupConfirmationProvider = Pick<
  SignupDeliveryWorkerDependencies,
  "deliver"
>["deliver"];

/**
 * Concrete Supabase/Auth and outbox adapters. The provider is injected because
 * no email vendor or credentials have been approved/configured for this project.
 */
export function createSupabaseSignupDeliveryDependencies(
  deliver: SignupConfirmationProvider,
): SignupDeliveryWorkerDependencies {
  const admin = createAdminClient();

  return {
    async claimDelivery() {
      const leaseToken = randomBytes(32).toString("hex");
      const { data, error } = await admin.rpc("claim_signup_confirmation", {
        p_lease_token_hash: hashLeaseToken(leaseToken),
        p_lease_seconds: 120,
      });
      if (error) throw new Error("Signup delivery queue is temporarily unavailable.");
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw new Error("Signup delivery claim response is invalid.");
      }

      const result = data as Record<string, unknown>;
      if (result.kind === "empty") return { kind: "empty" as const };
      if (result.kind !== "claimed") {
        throw new Error("Signup delivery claim was rejected.");
      }

      const attempt = Number(result.attempt);
      if (!Number.isInteger(attempt) || attempt < 1 || attempt > 12) {
        throw new Error("Signup delivery attempt response is invalid.");
      }

      return {
        kind: "claimed" as const,
        outboxId: requiredString(result.outbox_id, "outbox"),
        intentId: requiredString(result.intent_id, "intent"),
        authUserId: requiredString(result.auth_user_id, "identity"),
        leaseToken,
        attempt,
      };
    },

    async getUnconfirmedRecipient(authUserId) {
      const { data, error } = await admin.auth.admin.getUserById(authUserId);
      if (error || !data.user || !data.user.email) {
        return { kind: "permanent" as const, failureCode: "AUTH_RECIPIENT_NOT_FOUND" };
      }
      if (data.user.email_confirmed_at) {
        return { kind: "permanent" as const, failureCode: "AUTH_RECIPIENT_ALREADY_CONFIRMED" };
      }
      return { kind: "ready" as const, email: data.user.email };
    },

    async generateConfirmationUrl({ email, redirectTo }) {
      const configuredRedirect = getConfirmationRedirectUrl();
      const requested = new URL(redirectTo);
      const configured = new URL(configuredRedirect);
      if (
        requested.origin !== configured.origin ||
        requested.pathname !== configured.pathname ||
        requested.search !== "" ||
        requested.hash !== ""
      ) {
        return { kind: "permanent" as const, failureCode: "CONFIRMATION_REDIRECT_NOT_ALLOWED" };
      }

      const { data, error } = await admin.auth.admin.generateLink({
        type: "magiclink",
        email,
        options: { redirectTo: configuredRedirect },
      });
      const tokenHash = data?.properties?.hashed_token;
      if (error || !tokenHash) {
        return { kind: "retryable" as const, failureCode: "AUTH_LINK_GENERATION_FAILED", retryAfterSeconds: 60 };
      }

      const callback = new URL(configuredRedirect);
      callback.searchParams.set("token_hash", tokenHash);
      callback.searchParams.set("type", "email");
      return { kind: "ready" as const, url: callback.toString() };
    },

    deliver,

    async recordOutcome({ outboxId, leaseToken, outcome }) {
      const mapped: {
        p_outcome: string;
        p_provider_message_id: string | null;
        p_failure_code: string | null;
        p_retry_after_seconds: number;
      } = {
        p_outcome: outcome.kind,
        p_provider_message_id: outcome.kind === "accepted" ? outcome.providerMessageId ?? null : null,
        p_failure_code: outcome.kind === "accepted" ? null : outcome.failureCode,
        p_retry_after_seconds: outcome.kind === "retryable"
          ? Math.max(1, Math.min(86400, Math.floor(outcome.retryAfterSeconds)))
          : 60,
      };

      const { error } = await admin.rpc("finish_signup_confirmation", {
        p_outbox_id: outboxId,
        p_lease_token_hash: hashLeaseToken(leaseToken),
        ...mapped,
      });
      if (error) throw new Error("Signup delivery outcome could not be persisted.");
    },
  };
}


export type SignupDeliveryReconciliation = "accepted" | "not_accepted" | "manual_review";

/**
 * Explicit reconciliation only. This function never sends mail; it records
 * an operator/provider-evidence decision for a delivery_unknown outbox item.
 */
export async function resolveUnknownSignupConfirmation(input: {
  outboxId: string;
  resolution: SignupDeliveryReconciliation;
  evidenceCode: string;
}): Promise<void> {
  if (!/^[A-Z0-9_]{3,80}$/.test(input.evidenceCode)) {
    throw new Error("Signup delivery reconciliation evidence code is invalid.");
  }

  const admin = createAdminClient();
  const { error } = await admin.rpc("resolve_unknown_signup_confirmation", {
    p_outbox_id: input.outboxId,
    p_resolution: input.resolution,
    p_evidence_code: input.evidenceCode,
  });

  if (error) {
    throw new Error("Signup delivery reconciliation could not be persisted.");
  }
}
