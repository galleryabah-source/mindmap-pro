import type { SignupInput } from "./signup-input";

export type SignupDeliveryResult =
  | { accepted: true; providerMessageId?: string }
  | { accepted: false; retryable: boolean; errorCode: string };

export type SignupUser = {
  id: string;
  email: string;
};

export type SignupServiceDependencies = {
  /**
   * Must be backed by a durable, atomic store shared by all app instances.
   * A process-local Map is explicitly not an acceptable implementation.
   */
  reserveAttempt(input: {
    normalizedEmail: string;
    clientFingerprint: string;
    requestId: string;
  }): Promise<{ allowed: true } | { allowed: false; retryAfterSeconds: number }>;
  createUnconfirmedUser(input: {
    email: string;
    password: string;
    appMetadata: { app_context: "mindmap-pro" };
  }): Promise<{ user: SignupUser | null; errorCode?: string }>;
  generateConfirmationLink(input: {
    userId: string;
    email: string;
    redirectTo: string;
  }): Promise<{ actionLink: string | null; errorCode?: string }>;
  deliverConfirmationEmail(input: {
    recipient: string;
    confirmationUrl: string;
    correlationId: string;
  }): Promise<SignupDeliveryResult>;
  recordDeliveryOutcome(input: {
    userId: string;
    correlationId: string;
    status: "sent" | "pending" | "failed";
    providerMessageId?: string;
    errorCode?: string;
  }): Promise<void>;
};

export type SignupServiceResult =
  | { kind: "accepted" }
  | { kind: "rate_limited"; retryAfterSeconds: number };

/**
 * Orchestrates the trusted signup lifecycle.
 *
 * This service deliberately has no default adapters. Production wiring must
 * provide a durable limiter, Supabase Admin operations, durable delivery
 * state, and an approved email transport. Public responses never disclose
 * whether an email already exists or expose provider/Auth errors.
 */
export async function runTrustedSignup(
  input: SignupInput,
  context: {
    requestId: string;
    clientFingerprint: string;
    confirmationRedirect: string;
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
    return {
      kind: "rate_limited",
      retryAfterSeconds: Math.max(1, Math.min(3600, Math.floor(reservation.retryAfterSeconds))),
    };
  }

  const created = await dependencies.createUnconfirmedUser({
    email: normalizedEmail,
    password: input.password,
    appMetadata: { app_context: "mindmap-pro" },
  });

  // Do not expose account existence or internal Auth errors.
  if (!created.user) {
    return { kind: "accepted" };
  }

  const link = await dependencies.generateConfirmationLink({
    userId: created.user.id,
    email: created.user.email,
    redirectTo: context.confirmationRedirect,
  });

  if (!link.actionLink) {
    await dependencies.recordDeliveryOutcome({
      userId: created.user.id,
      correlationId: context.requestId,
      status: "pending",
      errorCode: link.errorCode ?? "CONFIRMATION_LINK_UNAVAILABLE",
    });
    return { kind: "accepted" };
  }

  const delivery = await dependencies.deliverConfirmationEmail({
    recipient: created.user.email,
    confirmationUrl: link.actionLink,
    correlationId: context.requestId,
  });

  await dependencies.recordDeliveryOutcome({
    userId: created.user.id,
    correlationId: context.requestId,
    status: delivery.accepted ? "sent" : delivery.retryable ? "pending" : "failed",
    ...(delivery.accepted && delivery.providerMessageId
      ? { providerMessageId: delivery.providerMessageId }
      : {}),
    ...(!delivery.accepted ? { errorCode: delivery.errorCode } : {}),
  });

  return { kind: "accepted" };
}
