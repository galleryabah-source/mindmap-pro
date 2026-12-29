import "server-only";

export type ConfirmationDeliveryClaim =
  | { kind: "empty" }
  | {
      kind: "claimed";
      outboxId: string;
      intentId: string;
      authUserId: string;
      leaseToken: string;
      attempt: number;
    };

export type ProviderDeliveryOutcome =
  | { kind: "accepted"; providerMessageId?: string }
  | { kind: "retryable"; failureCode: string; retryAfterSeconds: number }
  | { kind: "permanent"; failureCode: string }
  | { kind: "ambiguous"; failureCode: string };

export type SignupDeliveryWorkerDependencies = {
  claimDelivery(): Promise<ConfirmationDeliveryClaim>;
  getUnconfirmedRecipient(authUserId: string): Promise<
    | { kind: "ready"; email: string }
    | { kind: "permanent"; failureCode: string }
  >;
  generateConfirmationUrl(input: {
    email: string;
    redirectTo: string;
  }): Promise<
    | { kind: "ready"; url: string }
    | { kind: "retryable"; failureCode: string; retryAfterSeconds: number }
    | { kind: "permanent"; failureCode: string }
  >;
  deliver(input: {
    to: string;
    confirmationUrl: string;
    idempotencyKey: string;
    correlationId: string;
  }): Promise<ProviderDeliveryOutcome>;
  recordOutcome(input: {
    outboxId: string;
    leaseToken: string;
    outcome: ProviderDeliveryOutcome;
  }): Promise<void>;
};

export type SignupDeliveryWorkerResult =
  | { kind: "empty" }
  | { kind: "sent"; outboxId: string }
  | { kind: "retry_scheduled"; outboxId: string }
  | { kind: "failed_permanent"; outboxId: string }
  | { kind: "delivery_unknown"; outboxId: string }
  | { kind: "outcome_recording_failed"; outboxId: string };

/**
 * Process exactly one leased outbox item. Provider and Supabase adapters are
 * injected so this orchestration can be tested without sending real email.
 * Any unclassified provider exception is ambiguous and must be reconciled.
 */
export async function processNextSignupConfirmation(
  dependencies: SignupDeliveryWorkerDependencies,
  redirectTo: string,
): Promise<SignupDeliveryWorkerResult> {
  const claim = await dependencies.claimDelivery();
  if (claim.kind === "empty") return { kind: "empty" };

  let outcome: ProviderDeliveryOutcome;

  try {
    const recipient = await dependencies.getUnconfirmedRecipient(claim.authUserId);
    if (recipient.kind === "permanent") {
      outcome = recipient;
    } else {
      const link = await dependencies.generateConfirmationUrl({
        email: recipient.email,
        redirectTo,
      });

      if (link.kind !== "ready") {
        outcome = link;
      } else {
        try {
          outcome = await dependencies.deliver({
            to: recipient.email,
            confirmationUrl: link.url,
            idempotencyKey: claim.outboxId,
            correlationId: claim.intentId,
          });
        } catch {
          outcome = { kind: "ambiguous", failureCode: "PROVIDER_RESULT_UNCONFIRMED" };
        }
      }
    }
  } catch {
    // A failed lookup/link operation has not reached the provider. Retry is safe.
    outcome = { kind: "retryable", failureCode: "CONFIRMATION_PREPARATION_FAILED", retryAfterSeconds: 60 };
  }

  try {
    await dependencies.recordOutcome({
      outboxId: claim.outboxId,
      leaseToken: claim.leaseToken,
      outcome,
    });
  } catch {
    // Do not retry delivery in-process: provider may have accepted the message.
    return { kind: "outcome_recording_failed", outboxId: claim.outboxId };
  }

  switch (outcome.kind) {
    case "accepted":
      return { kind: "sent", outboxId: claim.outboxId };
    case "retryable":
      return { kind: "retry_scheduled", outboxId: claim.outboxId };
    case "permanent":
      return { kind: "failed_permanent", outboxId: claim.outboxId };
    case "ambiguous":
      return { kind: "delivery_unknown", outboxId: claim.outboxId };
  }
}
