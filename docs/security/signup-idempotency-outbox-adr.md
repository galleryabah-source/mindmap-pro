# ADR: Idempotent Signup and Durable Confirmation Delivery

- Status: Intent ledger, Auth binding, outbox, and RPC groundwork implemented on the isolated branch. CI run #1317 passed test file 013 but the database job failed in tests 014/015; those test defects have been corrected and exact-head CI is rerunning. The trusted Admin lifecycle test now runs after migrations and claims an intent before Auth creation. Worker runtime, trusted proxy adapter, signup route, and provider implementation remain pending.
- Scope: MindMap Pro signup orchestration on the isolated security branch
- Related: `signup-email-delivery-contract.md`, trusted Supabase Admin lifecycle

## Context

The verified Supabase Auth Admin lifecycle can create an unconfirmed user, generate a magic link for that existing identity, and verify the resulting token. Throttling is not idempotency, and sending email before recording its outcome leaves an ambiguous failure window if a provider accepts a message but the database acknowledgement fails.

The request-side service now claims a signup intent, ensures/reconciles a trusted Auth identity, and invokes an atomic adapter contract to persist the identity association and enqueue delivery. It no longer generates confirmation links or sends email. Concrete durable adapters and a separate worker remain outstanding.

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

Store:
- opaque request/intent ID;
- HMAC digest of normalized email (never plaintext email in the idempotency index);
- optional Auth user ID once identity creation succeeds;
- state, attempt count, lease owner/token, lease expiry, retry-after timestamp;
- created/updated timestamps and bounded expiry;
- non-sensitive failure category and correlation ID.

Enforce uniqueness for the active idempotency window with a database constraint/claim function. The precise retention and uniqueness mechanism must be proven under concurrent requests before production.

### Delivery outbox

Store:
- opaque outbox ID and signup-intent ID;
- Auth user ID;
- provider name and stable provider idempotency key;
- delivery state, attempt count, next-attempt time, lease fields;
- provider message ID and sanitized outcome metadata when available;
- timestamps and bounded retention.

Do not store rendered confirmation URLs, token hashes, passwords, or provider secrets. Generate the confirmation link immediately before delivery from the Auth Admin API and keep it transient in worker memory only.

## State machine

```text
reserved
  -> identity_created
  -> delivery_pending
  -> sending (leased)
  -> sent
  -> confirmed

sending
  -> delivery_pending   (definitive retryable rejection)
  -> failed_permanent   (definitive permanent rejection)
  -> delivery_unknown   (ambiguous provider outcome)

delivery_unknown
  -> sent                (provider reconciliation confirms acceptance)
  -> delivery_pending    (safe retry established)
  -> manual_review       (cannot safely determine outcome)

Any non-terminal state
  -> manual_review       (ownership or recovery cannot be proven)
```

A resend is a new, explicitly rate-limited delivery intent linked to the same Auth user, not a new identity creation. The pure transition contract in `lib/server/signup-state-machine.ts` and its unit tests define allowed state transitions; they do not implement persistence or locking.

## Transaction and worker boundaries

1. Normalize and validate input without trusting client-supplied authorization metadata.
2. Reserve rate-limit buckets and claim/create the signup intent. The concrete adapter must make the intent claim atomic.
3. If the same active intent exists, return the same generic accepted response; do not create another Auth identity.
4. Ensure the unconfirmed Auth identity with trusted server-side app metadata. On retry, reconcile an existing identity before attempting creation.
5. Persist the Auth user ID, advance the intent, and insert one delivery outbox row in a single database transaction, validating the intent lease token.
6. A worker claims an outbox row using a bounded lease and increments attempt count atomically.
7. The worker generates a fresh confirmation link for the existing Auth identity and sends it using the provider idempotency key.
8. Persist provider outcome and transition to `sent` only after definitive provider acceptance.
9. Retry definitive retryable failures with bounded exponential backoff and jitter. Stop at a configured maximum and move to manual review or a terminal failure state.
10. Reconcile expired leases and ambiguous provider outcomes before any resend that could duplicate mail.

The Auth Admin API and database do not share an application-level distributed transaction. Identity creation must therefore be recoverable: never blindly create another user. The current branch implements a MindMap-only Auth trigger that binds an opaque signup intent UUID and matching server-generated email HMAC digest to the Auth user inside the same PostgreSQL transaction as the Auth insert. See `signup-auth-intent-atomic-binding.md` and migration `20261229090012_mindmap_signup_intent_binding.sql`. Test file 013 passed in CI run #1317, but that run's full database job failed later in outbox/recovery tests; therefore the overall migration suite is not yet green. The trusted Admin lifecycle test was previously executed before migrations and did not exercise this trigger; CI has been reordered so the test claims an intent and runs after migrations. Production adoption still requires the server signup route and durable outbox/delivery implementation. If ownership cannot be proven by a durable binding, stop for manual review rather than guessing.

## Failure matrix

| Failure point | Durable state | Recovery |
|---|---|---|
| Before intent reservation | No intent | Client may retry; rate limiter still applies |
| After reservation, before Auth create | `reserved` | Lease expiry permits controlled continuation |
| Auth create succeeds, DB update fails | `identity_created` if the trigger binding committed; otherwise Auth insert and binding must both have rolled back | Recover from the durable intent-to-user binding; if binding is absent, stop for manual review rather than searching by email or creating another identity |
| Outbox insert fails | `identity_created` | Retry enqueue idempotently; do not recreate identity |
| Link generation fails | `delivery_pending` | Retry link generation within cap |
| Provider definitively rejects | `delivery_pending` or terminal failure | Retry only if classified retryable |
| Provider accepts, DB acknowledgement fails | `sending` / `delivery_unknown` | Reconcile by provider idempotency key/message ID before retry |
| Worker dies while leased | `sending` | Lease expiry and reconciliation |
| Confirmation succeeds | `confirmed` | Mark intent confirmed; no further confirmation delivery |

## Security and operational controls

- Only server-side service role can execute claim/transition functions; browser roles receive no direct access to ledger or outbox.
- RLS enabled and direct table privileges revoked from anon/authenticated.
- SECURITY DEFINER functions require fixed empty search_path, explicit schema qualification, narrow grants, and pgTAP coverage.
- HMAC secret remains server-only, at least 32 bytes, with documented rotation and key-version support before production.
- Derive network identity only from a deployment-configured trusted proxy adapter. Never trust arbitrary `x-forwarded-for` or other browser-controlled headers.
- Log correlation IDs and state transitions, not email addresses, credentials, confirmation URLs, or tokens.
- Add metrics for queue age, retry count, ambiguous outcomes, provider acceptance, confirmation conversion, and dead-letter/manual-review volume.
- Apply retention and deletion rules to both intent and outbox records.

## Decisions required before implementation

1. Select and approve the email provider and confirm its idempotency/reconciliation capabilities.
2. Define the trusted reverse-proxy adapter and deployment topology for client network identity.
3. Approve retention, idempotency window, maximum attempts, backoff schedule, and manual-review handling.
4. Prove the Auth-trigger intent-binding recovery design in isolated local Supabase; define a safe manual-review path for pre-existing identities that have no durable intent binding.
5. Generate the migration skeleton with Supabase CLI, then implement and test only in isolated local/CI Supabase first.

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

This ADR records the design contract and isolated-branch implementation checkpoints. Signup-intent/outbox migrations and service-role RPCs exist on the security branch only; they have not been applied to hosted Supabase. No signup route is activated, no email provider is configured, and no production change is authorized. PR #81 remains Draft/HOLD until the complete exact-head CI and remaining acceptance gates pass.


## Outbox implementation checkpoint

Migration `20261229090013_mindmap_signup_delivery_outbox.sql` implements the private confirmation outbox and service-role RPCs for atomic enqueue, leased worker claim, outcome recording, and explicit reconciliation of ambiguous outcomes. A unique constraint enforces one confirmation-purpose row per signup intent. Worker lease expiry moves the row to `delivery_unknown`, not back to `pending`. This avoids duplicate email delivery after an ambiguous worker crash. The new migration and regression test remain branch-only until CI validates them; concrete worker/provider adapters and the public signup route are still not implemented.


## Short-lease crash recovery checkpoint

Migration `20261229090014_mindmap_signup_intent_lease_recovery.sql` separates the short claim lease from the longer intent retention expiry. An expired `reserved` or `identity_created` intent can be reclaimed atomically under the email advisory lock with a rotated lease-token digest. When the identity binding already committed, the claim response returns the existing Auth user ID so request orchestration can resume that identity rather than create a duplicate. The new pgTAP regression is `supabase/tests/015_signup_intent_lease_recovery.test.sql`. This remains isolated-branch work pending CI validation.


## Concrete server adapter checkpoint

The branch now includes `lib/server/signup-adapters.ts`, a server-only adapter for durable intent claim, trusted Auth identity creation/recovery, and atomic confirmation-outbox enqueue. It uses separate HMAC digests for intent email and request idempotency keys, stores only a SHA-256 digest of the lease token, validates trusted app metadata before resuming an existing Auth identity, and fails closed when identity ownership cannot be proven. The adapter deliberately accepts a client fingerprint only as an injected value; it does not parse browser-supplied forwarding headers. The signup HTTP route remains absent and no email is sent from this request-side adapter. Adapter tests are in `tests/signup-adapters.test.ts`; CI is pending.
