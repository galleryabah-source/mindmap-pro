import { describe, expect, it } from "vitest";
import {
  transitionSignupLifecycle,
  type SignupLifecycleEvent,
  type SignupLifecycleState,
} from "@/lib/server/signup-state-machine";

function move(state: SignupLifecycleState, event: SignupLifecycleEvent) {
  const result = transitionSignupLifecycle(state, event);
  expect(result.ok).toBe(true);
  if (!result.ok) {
    throw new Error(`Unexpected transition failure: ${state} + ${event}`);
  }
  return result.state;
}

describe("signup lifecycle state machine", () => {
  it("supports the successful identity, delivery, and confirmation path", () => {
    let state: SignupLifecycleState = "reserved";
    state = move(state, "identity_created");
    state = move(state, "delivery_enqueued");
    state = move(state, "worker_claimed");
    state = move(state, "provider_accepted");
    state = move(state, "user_confirmed");

    expect(state).toBe("confirmed");
  });

  it("does not treat a worker lease timeout as proof that delivery failed", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "lease_expired");

    expect(state).toBe("delivery_unknown");
    expect(transitionSignupLifecycle(state, "worker_claimed")).toEqual({
      ok: false,
      state: "delivery_unknown",
      event: "worker_claimed",
      reason: "invalid_transition",
    });
  });

  it("reconciles an ambiguous provider outcome before allowing a retry", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "provider_outcome_ambiguous");

    expect(state).toBe("delivery_unknown");
    state = move(state, "provider_reconciled_not_accepted");
    expect(state).toBe("delivery_pending");
    state = move(state, "worker_claimed");
    state = move(state, "provider_accepted");

    expect(state).toBe("sent");
  });

  it("marks a reconciled provider acceptance as sent without resending", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "provider_outcome_ambiguous");
    state = move(state, "provider_reconciled_accepted");

    expect(state).toBe("sent");
    expect(transitionSignupLifecycle(state, "worker_claimed")).toEqual({
      ok: false,
      state: "sent",
      event: "worker_claimed",
      reason: "invalid_transition",
    });
  });

  it("routes inconclusive provider reconciliation to manual review", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "provider_outcome_ambiguous");
    state = move(state, "provider_reconciliation_inconclusive");

    expect(state).toBe("manual_review");
  });

  it("returns retryable definitive provider rejection to the pending queue", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "provider_retryable_rejection");

    expect(state).toBe("delivery_pending");
  });

  it("makes permanent provider rejection terminal", () => {
    let state: SignupLifecycleState = "delivery_pending";
    state = move(state, "worker_claimed");
    state = move(state, "provider_permanent_rejection");

    expect(state).toBe("failed_permanent");
    expect(transitionSignupLifecycle(state, "worker_claimed").ok).toBe(false);
  });

  it("does not allow confirmation before a provider acceptance", () => {
    expect(transitionSignupLifecycle("delivery_pending", "user_confirmed")).toEqual({
      ok: false,
      state: "delivery_pending",
      event: "user_confirmed",
      reason: "invalid_transition",
    });
  });

  it("does not allow duplicate identity creation from an existing intent", () => {
    expect(transitionSignupLifecycle("identity_created", "identity_created")).toEqual({
      ok: false,
      state: "identity_created",
      event: "identity_created",
      reason: "invalid_transition",
    });
  });

  it("moves exhausted delivery retries to manual review, not an infinite retry loop", () => {
    expect(move("delivery_pending", "delivery_retries_exhausted")).toBe("manual_review");
  });
});
