import "server-only";

import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { createAdminClient } from "@/lib/supabase/admin";
import { reserveSignupAttempt } from "./signup-rate-limiter";
import type { SignupServiceDependencies } from "./signup-service";

type RpcObject = Record<string, unknown>;

function readIntentHmacSecret(): string {
  const secret = process.env.SIGNUP_INTENT_HMAC_SECRET?.trim();
  if (!secret || Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("Signup intent security is not configured.");
  }
  return secret;
}

function digestEmail(secret: string, email: string): string {
  return createHmac("sha256", secret)
    .update("mindmap-signup-email\0")
    .update(email.trim().toLowerCase())
    .digest("hex");
}

function digestRequestKey(secret: string, requestId: string): string {
  return createHmac("sha256", secret)
    .update("mindmap-signup-request\0")
    .update(requestId)
    .digest("hex");
}

function digestLeaseToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function isRpcObject(value: unknown): value is RpcObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`Signup ${label} response is invalid.`);
  }
  return value;
}

function parseIntentClaim(data: unknown):
  | { kind: "claimed"; intentId: string; authUserId: string | null }
  | { kind: "already_active" } {
  if (!isRpcObject(data)) throw new Error("Signup intent claim response is invalid.");
  if (data.kind === "already_active") return { kind: "already_active" };
  if (data.kind !== "claimed") throw new Error("Signup intent claim was rejected.");

  const intentId = requiredString(data.intent_id, "intent");
  const authUserId =
    data.auth_user_id === null || data.auth_user_id === undefined
      ? null
      : requiredString(data.auth_user_id, "identity");
  return { kind: "claimed", intentId, authUserId };
}

function trustedMetadataMatches(
  user: { email?: string | undefined; email_confirmed_at?: string | null | undefined; app_metadata?: Record<string, unknown> | undefined },
  input: { email: string; intentId: string; emailDigest: string },
): boolean {
  const metadata = user.app_metadata ?? {};
  return (
    user.email?.trim().toLowerCase() === input.email &&\n    !user.email_confirmed_at &&
    metadata.app_context === "mindmap-pro" &&
    metadata.mindmap_signup_intent_id === input.intentId &&
    metadata.mindmap_signup_email_digest === input.emailDigest
  );
}

/**
 * Concrete server-only adapters for the trusted signup orchestration.
 * This module does not expose an HTTP route or send email. Network identity
 * must be supplied by a separately verified trusted-proxy adapter.
 */
export function createTrustedSignupDependencies(
  clientFingerprint: string,
): SignupServiceDependencies {
  if (!clientFingerprint.trim()) {
    throw new Error("Trusted signup client identity is unavailable.");
  }

  const admin = createAdminClient();

  return {
    async reserveAttempt(input) {
      return reserveSignupAttempt({
        normalizedEmail: input.normalizedEmail,
        clientFingerprint,
      });
    },

    async claimSignupIntent(input) {
      const secret = readIntentHmacSecret();
      const leaseToken = randomBytes(32).toString("hex");
      const emailDigest = digestEmail(secret, input.normalizedEmail);
      const requestKeyDigest = digestRequestKey(secret, input.requestId);

      const { data, error } = await admin.rpc("claim_signup_intent", {
        p_intent_id: randomUUID(),
        p_email_digest: emailDigest,
        p_request_key_digest: requestKeyDigest,
        p_lease_token_hash: digestLeaseToken(leaseToken),
        p_ttl_seconds: 1800,
      });

      if (error) throw new Error("Signup intent service is temporarily unavailable.");
      const claim = parseIntentClaim(data);
      if (claim.kind === "already_active") return claim;

      return {
        kind: "claimed" as const,
        intentId: claim.intentId,
        leaseToken,
        emailDigest,
        authUserId: claim.authUserId,
      };
    },

    async ensureUnconfirmedUser(input) {
      if (input.existingUserId) {
        const { data, error } = await admin.auth.admin.getUserById(input.existingUserId);
        if (error || !data.user || !trustedMetadataMatches(data.user, {
          email: input.email,
          intentId: input.appMetadata.mindmap_signup_intent_id,
          emailDigest: input.appMetadata.mindmap_signup_email_digest,
        })) {
          return { user: null, errorCode: "EXISTING_AUTH_IDENTITY_MISMATCH" };
        }
        return {
          user: { id: data.user.id, email: data.user.email ?? input.email },
        };
      }

      const { data, error } = await admin.auth.admin.createUser({
        email: input.email,
        password: input.password,
        email_confirm: false,
        app_metadata: input.appMetadata,
      });

      if (error || !data.user) {
        return { user: null, errorCode: "AUTH_IDENTITY_CREATION_UNCONFIRMED" };
      }

      return {
        user: { id: data.user.id, email: data.user.email ?? input.email },
      };
    },

    async completeIntentAndEnqueueDelivery(input) {
      const { data, error } = await admin.rpc("enqueue_signup_confirmation", {
        p_intent_id: input.intentId,
        p_lease_token_hash: digestLeaseToken(input.leaseToken),
        p_outbox_id: randomUUID(),
      });

      if (error || !isRpcObject(data) || data.kind !== "enqueued") {
        throw new Error("Signup confirmation could not be durably queued.");
      }
    },
  };
}
