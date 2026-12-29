# ADR: Idempotent Signup and Durable Confirmation Delivery

- Status: Proposed — implementation blocked on provider and trusted-proxy decisions
- Scope: MindMap Pro signup orchestration on the isolated security branch
- Related: `signup-email-delivery-contract.md`, trusted Supabase Admin lifecycle

## Context

The verified Supabase Auth Admin lifecycle can create an unconfirmed user, generate a magic link for that existing identity, and verify the resulting token. The current orchestration still has a reliability gap: throttling is not idempotency, and recording delivery only after sending leaves an ambiguous failure window if the provider accepts a message but the database write fails.

The signup endpoint must not be enabled until the request ledger, durable delivery outbox, provider contract, and trusted network identity source are implemented and tested.

## Invariants

1. A normalized email may have at most one active signup intent within the configured idempotency window.
2. Client input never selects `app_context`, role, tenant, workspace, or redirect destination.
3. Trusted `app_metadata.app_context = mindmap-pro` is assigned only by the server Admin client.
4. Passwords, access tokens, refresh tokens, magic links, and token hashes are never persisted in the ledger or outbox.
5. Raw network identifiers are not persisted. Rate-limit and abuse-control keys use keyed HMAC digests.
6. A provider retry must reuse a stable provider idempotency key where the provider supports it.
7. A delivery result is not marked sent merely because a send request was attempted.
8. Public signup responses remain generic and do not disclose whether an email already has an account.
9. All transitions are tenant-independent Auth control-plane operations; user-owned graph data remains protected by existing RLS.
10. No production migration, route activation, provider credential, or deployment is authorized by this ADR.

## Proposed records

### Signup intent

Store a durable request record with:
- opaque request ID;
- HMAC digest of the normalized email (never plaintext email in the idempotency index);
- optional Auth user ID once identity creation succeeds;
- state, attempt count, lease owner/token, lease expiry, retry-after timestamp;
- created/updated timestamps and a bounded expiry;
- non-sensitive failure category and correlation ID.

Uniqueness should be enforced on the email digest for the active idempotency window. The exact retention and uniqueness mechanism must be validated against concurrent requests before migration design is finalized.

### Delivery outbox

Store:
- opaque outbox ID and signup-intent ID;
- Auth user ID;
- provider name and stable provider idempotency key;
- delivery state, attempt count, next-attempt time, lease fields;
- provider message ID and sanitized outcome metadata when available;
- timestamps and bounded retention.

Do not store rendered confirmation URLs, token hashes, passwords, or provider secrets. Generate the confirmation link immediately before delivery from the Auth Admin API and keep it transient in process memory only.

## State machine

```text
reserved
  -> identity_created
  -> delivery_pending
  -> sending (leased)
  -> sent
  -> confirmed

reserved / identity_created / delivery_pending
  -> failed_permanent

sending
  -> delivery_pending   (retryable failure or expired lease)
  -> sent                (provider confirms acceptance)
  -> delivery_unknown    (provider outcome ambiguous and no idempotency guarantee)

delivery_unknown
  -> sent                (provider reconciliation confirms acceptance)
  -> delivery_pending    (safe retry established)
  -> manual_review       (cannot safely determine outcome)
```

A resend is a new, explicitly rate-limited delivery intent linked to the same Auth user, not a new identity creation.

## Executable transition contract (pure code only)\n\n`lib/server/signup-state-machine.ts` now encodes the allowed lifecycle transitions as a pure function, with unit coverage in `tests/signup-state-machine.test.ts`. The tests explicitly prevent automatic resend after a lease timeout, require reconciliation of ambiguous provider outcomes, reject invalid transitions, and route exhausted retries or inconclusive reconciliation to manual review. This is a deterministic domain contract only: it performs no persistence, locking, worker scheduling, provider calls, or atomic compare-and-set. Production use still requires database-backed transactional enforcement and integration tests.\n\n## Transaction and worker boundaries

1. Normalize and validate input without trusting client-supplied authorization metadata.
2. Reserve rate-limit buckets and claim/create the signup intent atomically.
3. If the same active intent exists, return the same generic accepted response; do not create another Auth identity.
4. Create the unconfirmed Auth identity with trusted server-side app metadata. Persist the returned Auth user ID and transition the intent.
5. Enqueue a delivery outbox row transactionally with the transition to `delivery_pending`.
6. A worker claims an outbox row using a bounded lease and increments the attempt count atomically.
7. The worker generates a fresh confirmation link for the existing Auth identity and sends it using the provider idempotency key.
8. Persist the provider outcome and transition to `sent` only after a definitive provider acceptance response.
9. Retry retryable failures with bounded exponential backoff and jitter. Stop at a configured maximum and move to `manual_review` or a terminal failure state.
10. Reconcile expired leases and ambiguous provider outcomes before any resend that could duplicate mail.

The Auth Admin API and the database cannot participate in one distributed transaction. Therefore identity creation must be recoverable: on retry, first reconcile the existing signup intent and Auth user ID; never blindly create another user. If the Auth call succeeded but the process died before saving the ID, use a safe Admin lookup by normalized email and verify the trusted app metadata before adopting the identity. If that reconciliation cannot prove ownership, stop for manual review rather than guessing.

## Failure matrix

| Failure point | Durable state | Recovery |
|---|---|---|
| Before intent reservation | No intent | Client may retry; rate limiter still applies |
| After reservation, before Auth create | `reserved` | Lease expiry permits controlled continuation |
| Auth create succeeds, DB update fails | `reserved` or stale lease | Reconcile by normalized email; adopt only verified MindMap identity |
| Outbox insert fails | `identity_created` | Retry enqueue idempotently; do not recreate identity |
| Link generation fails | `delivery_pending` | Retry link generation within cap |
| Provider definitively rejects | `delivery_pending` or terminal failure | Retry only if classified retryable |
| Provider accepts, DB acknowledgement fails | `sending` / `delivery_unknown` | Reconcile by provider idempotency key/message ID before retry |
| Worker dies while leased | `sending` | Lease expiry and reconciliation |
| Confirmation succeeds | `confirmed` | Mark intent confirmed; no further confirmation delivery |

## Security and operational controls

- Use separate database roles: only server-side service role can execute claim/transition functions; browser roles receive no direct access to ledger or outbox.
- RLS enabled and direct table privileges revoked from anon/authenticated.
- Use SECURITY DEFINER functions only with fixed empty search_path, explicit schema qualification, narrow grants, and pgTAP coverage.
- Keep HMAC secret server-only, at least 32 bytes, with documented rotation strategy and key-version support before production.
- Derive network identity only from a deployment-configured trusted proxy adapter. Never trust arbitrary `x-forwarded-for` or other browser-controlled headers.
- Log correlation IDs and state transitions, not email addresses, credentials, confirmation URLs, or tokens.
- Add metrics for queue age, retry count, ambiguous outcomes, provider acceptance, confirmation conversion, and dead-letter/manual-review volume.
- Apply retention and deletion rules to both intent and outbox records.

## Decisions required before implementation

1. Select and approve the email provider and confirm its idempotency/reconciliation capabilities.
2. Define the trusted reverse-proxy adapter and deployment topology for client network identity.
3. Approve retention, idempotency window, maximum attempts, backoff schedule, and manual-review handling.
4. Confirm whether an existing Auth identity with trusted MindMap metadata may be adopted during crash recovery.
5. Generate the migration skeleton with the Supabase CLI, then implement and test only in isolated local/CI Supabase first.

## Acceptance gates

- Concurrent duplicate requests create one signup intent and at most one Auth identity.
- Crash injection at every boundary in the failure matrix recovers without creating duplicate identities.
- Provider acceptance followed by DB acknowledgement failure does not trigger an unsafe duplicate send.
- Expired worker leases are safely reclaimed.
- Retry caps, backoff, generic public responses, and rate limits are tested.
- pgTAP proves table isolation, function grants, state-transition constraints, and service-role-only access.
- End-to-end tests use two independent sessions/workers.
- Provider and trusted-proxy configuration are explicit and validated before route activation.

## Current disposition

This ADR records a design contract only. It does not add migrations, activate signup routes, configure an email provider, or authorize production changes. PR #81 remains Draft/HOLD until the remaining decisions and acceptance gates are completed.
