import type { SignupInput } from "./signup-input";

export type SignupUser = {
  id: string;
  email: string;
};

export type SignupServiceDependencies = {
  /**
   * Durable abuse-control reservation shared by all application instances.
   * This is deliberately separate from the idempotency ledger below.
   */
  reserveAttempt(input: {
    normalizedEmail: string;
    clientFingerprint: string;
    requestId: string;
  }): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>;

  /**
   * Atomically claims or finds the active signup intent. The adapter must
   * persist only a keyed digest of normalizedEmail, never the raw address.
   * A duplicate active intent must not create another identity or outbox row.
   */
  claimSignupIntent(input: {
    normalizedEmail: string;
    requestId: string;
  }): Promise<
    | { kind: "claimed"; intentId: string; leaseToken: string; emailDigest: string; authUserId?: string | null }
    | { kind: "already_active" }
  >;

  /**
   * Must be crash-recoverable: reconcile an existing MindMap identity before
   * attempting creation, and never blindly create a second Auth user.
   */
  ensureUnconfirmedUser(input: {
    email: string;
    password: string;
    existingUserId?: string;
    appMetadata: {
      app_context: "mindmap-pro";
      mindmap_signup_intent_id: string;
      mindmap_signup_email_digest: string;
    };
  }): Promise<{ user: SignupUser | null; errorCode?: string }>;

  /**
   * One database transaction must persist the Auth user ID, advance the
   * intent, and insert one idempotent delivery outbox row. No email is sent
   * from the request path. The lease token is checked atomically.
   */
  completeIntentAndEnqueueDelivery(input: {
    intentId: string;
    leaseToken: string;
    userId: string;
    requestId: string;
  }): Promise<void>;
};

export type SignupServiceResult =
  | { kind: "accepted" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

/**
 * Request-side signup orchestration only. Email delivery belongs to a
 * separately leased outbox worker, never to this request handler.
 *
 * Public responses do not disclose whether an email already has an account
 * or expose provider/Auth errors. Concrete adapters are intentionally absent
 * until durable database functions, identity recovery, and provider policy
 * are implemented and tested.
 */
export async function runTrustedSignup(
  input: SignupInput,
  context: {
    requestId: string;
    clientFingerprint: string;
  },
  dependencies: SignupServiceDependencies,
): Promise<SignupServiceResult> {
  const normalizedEmail = input.email.trim().toLowerCase();

  const reservation = await dependencies.reserveAttempt({
    normalizedEmail,
    clientFingerprint: context.clientFingerprint,
    requestId: context.requestId,
  });

  if (!reservation.allowed) {
    const retry = Number.isFinite(reservation.retryAfterSeconds)
      ? Math.floor(reservation.retryAfterSeconds)
      : 3600;
    return {
      kind: "rate_limited",
      retryAfterSeconds: Math.max(1, Math.min(3600, retry)),
    };
  }

  const intent = await dependencies.claimSignupIntent({
    normalizedEmail,
    requestId: context.requestId,
  });

  if (intent.kind === "already_active") {
    return { kind: "accepted" };
  }

  const identity = await dependencies.ensureUnconfirmedUser({
    email: normalizedEmail,
    password: input.password,
    ...(intent.authUserId ? { existingUserId: intent.authUserId } : {}),
    appMetadata: {
      app_context: "mindmap-pro",
      mindmap_signup_intent_id: intent.intentId,
      mindmap_signup_email_digest: intent.emailDigest,
    },
  });

  // Keep the public response generic. A durable adapter must leave the intent
  // recoverable so a later request/worker can reconcile this boundary.
  if (!identity.user) {
    return { kind: "accepted" };
  }

  await dependencies.completeIntentAndEnqueueDelivery({
    intentId: intent.intentId,
    leaseToken: intent.leaseToken,
    userId: identity.user.id,
    requestId: context.requestId,
  });

  return { kind: "accepted" };
}
