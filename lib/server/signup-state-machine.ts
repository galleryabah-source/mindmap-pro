/**
 * Pure signup/delivery lifecycle transition contract.
 *
 * This module performs no I/O and is not a substitute for atomic database
 * compare-and-set transitions. Persistence adapters must enforce the same
 * transitions transactionally before this state machine is used in production.
 */

export type SignupLifecycleState =
  | "reserved"
  | "identity_created"
  | "delivery_pending"
  | "sending"
  | "sent"
  | "delivery_unknown"
  | "manual_review"
  | "failed_permanent"
  | "confirmed";

export type SignupLifecycleEvent =
  | "identity_created"
  | "delivery_enqueued"
  | "worker_claimed"
  | "provider_accepted"
  | "provider_retryable_rejection"
  | "provider_permanent_rejection"
  | "provider_outcome_ambiguous"
  | "lease_expired"
  | "provider_reconciled_accepted"
  | "provider_reconciled_not_accepted"
  | "provider_reconciliation_inconclusive"
  | "auth_creation_permanent_failure"
  | "delivery_retries_exhausted"
  | "user_confirmed";

export type SignupTransitionResult =
  | { ok: true; state: SignupLifecycleState }
  | {
      ok: false;
      state: SignupLifecycleState;
      event: SignupLifecycleEvent;
      reason: "invalid_transition";
    };

const TRANSITIONS: Readonly<
  Partial<Record<SignupLifecycleState, Partial<Record<SignupLifecycleEvent, SignupLifecycleState>>>>
> = {
  reserved: {
    identity_created: "identity_created",
    auth_creation_permanent_failure: "failed_permanent",
  },
  identity_created: {
    delivery_enqueued: "delivery_pending",
    delivery_retries_exhausted: "manual_review",
  },
  delivery_pending: {
    worker_claimed: "sending",
    delivery_retries_exhausted: "manual_review",
  },
  sending: {
    provider_accepted: "sent",
    provider_retryable_rejection: "delivery_pending",
    provider_permanent_rejection: "failed_permanent",
    provider_outcome_ambiguous: "delivery_unknown",
    lease_expired: "delivery_unknown",
  },
  delivery_unknown: {
    provider_reconciled_accepted: "sent",
    provider_reconciled_not_accepted: "delivery_pending",
    provider_reconciliation_inconclusive: "manual_review",
  },
  sent: {
    user_confirmed: "confirmed",
  },
};

/**
 * Return the next state for a valid event, otherwise preserve the current
 * state and return an explicit invalid-transition result.
 *
 * A lease timeout is deliberately ambiguous: it must not automatically
 * enqueue another send because the provider may already have accepted it.
 */
export function transitionSignupLifecycle(
  state: SignupLifecycleState,
  event: SignupLifecycleEvent,
): SignupTransitionResult {
  const nextState = TRANSITIONS[state]?.[event];

  if (!nextState) {
    return {
      ok: false,
      state,
      event,
      reason: "invalid_transition",
    };
  }

  return { ok: true, state: nextState };
}
