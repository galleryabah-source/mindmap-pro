# MindMap Pro signup and email delivery contract

## Status

Implementation groundwork only. The strict input parser, server-only Supabase Admin client, HMAC-keyed signup rate limiter, pure signup state machine, request-side signup orchestration contract, durable signup intent ledger, and atomic Auth intent binding are implemented. CI run #1239 passed the isolated Supabase migration and pgTAP suite (13 files, 223 tests), trusted Admin lifecycle, authenticated API/tenant isolation, and graph concurrency checks. The signup HTTP endpoint is not enabled. A private transactional confirmation outbox schema and service-role RPC lifecycle have now been added on this branch; their new pgTAP coverage is awaiting CI. No mail provider is configured, no hosted Supabase settings have changed, and the browser-side signup control is now disabled on this branch.

Production signup must remain disabled until concrete server adapters, server signup route, worker runtime, trusted proxy source, provider policy, and end-to-end signup delivery tests are implemented and verified.

## Trust boundary

1. The browser submits only email and password. The confirmation redirect is selected by server configuration; the browser cannot choose application context, role, tenant, workspace, or redirect destination.
2. A server route validates and normalizes input, applies abuse controls, and uses the server-only Supabase Admin client.
3. The server assigns `app_metadata.app_context = "mindmap-pro"` during user creation. Client-writable `user_metadata` is never trusted for provisioning or authorization.
4. Email confirmation remains required. Do not auto-confirm users.
5. The request handler does not generate confirmation links or send email. It claims a durable signup intent, ensures/reconciles the Auth identity, then invokes one atomic adapter operation to persist the identity association and enqueue delivery.
6. A separate worker claims outbox rows under a bounded lease, generates a confirmation link just before delivery, and sends through an approved server-side provider adapter.
7. The callback verifies a fixed email confirmation token type, establishes the cookie-aware session, and redirects only to an allow-listed same-origin destination.

## Provider-neutral delivery adapter

The worker should depend on a narrow provider interface, not a specific email vendor:

- Input: recipient email, transient confirmation URL, locale, stable outbox idempotency key, and correlation ID.
- Output: definitive accepted/rejected result, provider message ID where available, and a classified outcome.
- Errors: classified as transient, permanent, configuration failure, or ambiguous. Ambiguous results must not trigger an automatic resend unless provider reconciliation proves retry is safe.
- Timeout: bounded; no unbounded request waiting.
- Retries: bounded with backoff and jitter. Reuse the same provider idempotency key where supported.
- Observability: record outcome, latency, provider identifier, and correlation ID; never record credentials, confirmation URLs, token hashes, or message bodies.

The provider adapter must be configured on the server. A missing or invalid configuration fails closed. Provider choice and credentials are intentionally unspecified.

## Signup lifecycle

1. Enforce a small JSON body limit, validate email/password syntax, enforce the UI's minimum password length, and validate same-origin mutation requests. Do not accept application context, role, workspace, tenant, or redirect fields from the browser. The pure input contract is implemented in `lib/server/signup-input.ts` and covered by `tests/signup-input.test.ts`; it accepts only `email` and `password`, trims email whitespace without mutating passwords, and returns one generic validation code.
2. Apply per-network and per-email throttling, plus a global abuse budget. Do not trust arbitrary `x-forwarded-for` values; only use client identity supplied by a configured trusted proxy.
3. Claim a durable signup intent using a keyed digest of the normalized email and an idempotency/request key. A duplicate active intent returns the same generic public result and must not create another identity.
4. Ensure the unconfirmed Auth identity with server-assigned trusted app metadata. The adapter must reconcile a previously created identity after crashes before attempting creation; it must never blindly create a second Auth user.
5. Atomically persist the Auth user ID, advance the signup intent, and insert one delivery outbox record. The request path must not send email.
6. A separate worker claims the outbox record, generates a confirmation link for the existing identity, and sends through the configured provider.
7. If the provider result is ambiguous or the worker lease expires, reconcile provider outcome before any resend. Do not infer that a message was not sent merely because the database acknowledgement failed.
8. Confirmation callback verifies the token hash with the fixed email token type, establishes the cookie-aware session, and removes token material from the final URL.
9. Resend is a separate, throttled delivery intent linked to the existing Auth user. It must not create a new identity.

## Durable signup rate limiting

The database migration `20261229090010_mindmap_signup_rate_limit.sql` adds a shared hourly bucket ledger and a `service_role`-only reservation RPC. It enforces the current conservative defaults: 5 attempts per HMACed email key/hour, 20 per HMACed trusted network key/hour, and 1,000 globally/hour. The transaction takes advisory locks in deterministic key order, increments all three buckets atomically, and returns the retry interval. These are fixed hourly windows, not a sliding-window guarantee.

The server adapter in `lib/server/signup-rate-limiter.ts` HMACs identifiers with the independent `SIGNUP_RATE_LIMIT_HMAC_SECRET` before calling the RPC. The database stores only 64-character digests; it never receives raw email addresses or network identifiers. The secret must contain at least 32 bytes and is server-only. Missing configuration, malformed RPC output, or database errors fail closed. The network fingerprint must come from a deployment-configured trusted proxy adapter; do not derive it from an arbitrary client-supplied header.

Regression coverage is in `supabase/tests/012_signup_rate_limit.test.sql` and `tests/signup-rate-limiter.test.ts`. The HTTP route exists on the isolated branch but remains disabled by default until trusted proxy identity and all other production adapters are wired and end-to-end tested. The login UI now disables browser signup and displays a maintenance/security notice.

## Request-side signup orchestration

`lib/server/signup-service.ts` is deliberately limited to the request-side boundary. Its dependencies are:

- `reserveAttempt`: durable abuse-control reservation;
- `claimSignupIntent`: atomic idempotency/intent claim, returning either a lease or an already-active result;
- `ensureUnconfirmedUser`: crash-recoverable trusted Auth identity creation/reconciliation;
- `completeIntentAndEnqueueDelivery`: one database transaction that persists the Auth user association and creates one outbox item while validating the lease.

The request service does not generate confirmation links, send email, or record provider delivery outcomes. Those responsibilities belong to a separate outbox worker. The current dependency contract has no concrete database adapter; its atomicity and crash-recovery guarantees are obligations of the future adapter, not behavior proven by the pure service tests.

The signup HTTP endpoint is present but disabled by default. No in-memory limiter, fake production transport, or implicit provider default is supplied. The browser signup control is disabled on this branch until all adapters and the HTTP route are wired and end-to-end verified.

## Verified Supabase Auth Admin lifecycle

The isolated CI proof against the pinned local Supabase Auth stack establishes this candidate server-side lifecycle:

1. Call `auth.admin.createUser({ email, password, email_confirm: false, app_metadata: { app_context: "mindmap-pro" } })`. This creates one unconfirmed Auth identity and sets the trusted application context through the Admin API.
2. For that same existing user, call `auth.admin.generateLink({ type: "magiclink", email })`. Do not call `generateLink({ type: "signup" })` after `createUser`: signup link generation is itself a user-creation flow.
3. Deliver the returned one-time token/action link using the approved worker-side email adapter.
4. The callback verifies the token hash with the fixed `type: "email"` and cookie-aware server client. The integration proof confirms that this marks the same account's email as verified and preserves `app_metadata.app_context`.
5. The user can then authenticate using the original password.

The proof checks identity equality, pending confirmation before verification, confirmed state after verification, trusted metadata before and after confirmation, and password sign-in. It uses only the isolated local Supabase stack and cleans up its test identity. It does not configure or send a real email, enable an HTTP route, or change the hosted project.

This validates the Admin Auth create/confirm mechanism only; it does not remove the signup-intent trigger. The current branch migration requires the server to claim an intent first and pass its UUID plus matching email digest in trusted `app_metadata`. The CI lifecycle test must run after migrations and exercise that binding. Do not use `generateLink({ type: "signup" })` as a second step after Admin `createUser`; do not use `options.data` / `user_metadata` as an authorization or provisioning source. Keep server-side `app_metadata` assignment as the sole trusted application-context signal.

## Duplicate, resend, and recovery behavior

- Duplicate signup attempts must not disclose account existence.
- An active duplicate intent must not create another Auth user or delivery row.
- Resend must use an existing pending user, enforce cooldown and rate limits, and avoid creating a duplicate Auth user.
- Expired or replayed confirmation links must fail safely and offer a throttled resend path.
- Concurrent signup requests for the same normalized email must resolve deterministically using database uniqueness and atomic claim operations.
- If Auth identity creation succeeds but the request process stops before recording the returned ID, the preferred recovery candidate is a MindMap-only Auth trigger that binds a server-provided intent UUID and matching HMAC digest inside the Auth insert transaction. The first implementation is in `20261229090012_mindmap_signup_intent_binding.sql` and is covered by `013_signup_intent_binding.test.sql`; validation is pending. Do not treat it as proven until isolated local Supabase tests pass. Do not rely on an unverified Admin email-search strategy. If no durable binding proves ownership, stop for manual review.
- Provider acceptance followed by database acknowledgement failure must not trigger an unsafe duplicate send.
- A confirmed account must not be downgraded or have its app metadata overwritten by a resend.

## Required automated tests

- Missing delivery configuration fails closed.
- Successful server-side creation sets trusted app metadata and does not auto-confirm.
- Browser-supplied app context, role, tenant, or redirect cannot override server policy.
- Concurrent duplicate requests create one active intent and at most one Auth identity.
- Crash injection at Auth-create/intent-persist/outbox-enqueue boundaries recovers without duplicate identities.
- Worker lease acquisition, expiry, and concurrent claims are atomic.
- Provider success, transient failure, permanent failure, timeout, and ambiguous outcome.
- Provider acceptance followed by database acknowledgement failure is reconciled before retry.
- Retry caps, backoff, generic public responses, and rate limits.
- Valid, expired, malformed, and replayed confirmation tokens.
- Safe same-origin redirect and token removal.
- No secret, token, confirmation URL, or password appears in logs or API responses.
- End-to-end tests use a deterministic fake delivery adapter and a real isolated Supabase Auth stack.

## Release gates

- Durable intent ledger and delivery outbox schema/functions implemented and tested locally.
- Provider adapter implemented and provider selected/configured by an authorized operator.
- Trusted reverse-proxy identity adapter implemented and verified for the deployment topology.
- Worker scheduling, leases, retries, reconciliation, and manual-review handling implemented.
- Server signup and resend routes implemented with abuse controls.
- End-to-end lifecycle tests pass against isolated Supabase.
- Security review confirms service-role key is server-only and app metadata is assigned only server-side.
- The existing browser signup is removed or safely migrated before the trusted-metadata trigger migration is applied.
- Cloudflare/Vercel build/deployment failure is understood and resolved independently.
- Production migration, environment changes, and deployment require explicit approval.

## Current boundary

The existing browser signup is still active. The Admin client factory and signup orchestration contract are groundwork only. Do not merge or apply the trigger migration to the shared production Supabase project based on this design document.


## Transactional confirmation outbox groundwork

Migration `20261229090013_mindmap_signup_delivery_outbox.sql` adds a private, service-role-only outbox with one confirmation row per signup intent. Enqueue validates the durable intent lease and bound Auth user, then advances the intent and inserts the outbox row in one transaction. Worker claim uses a bounded lease and `FOR UPDATE SKIP LOCKED`. Definitive acceptance, retryable rejection, permanent rejection, and ambiguous provider outcomes have separate transitions. An expired sending lease becomes `delivery_unknown`; it is never automatically requeued. Explicit reconciliation is required before a safe retry. The worker claim response includes the bound Auth user ID so the worker can retrieve the existing Auth identity and generate a confirmation link immediately before delivery.

The database lifecycle is groundwork only. No provider adapter, worker process, trusted proxy adapter, HTTP signup route, or production configuration has been activated. Test coverage is in `supabase/tests/014_signup_delivery_outbox.test.sql` and remains subject to CI validation.


## Short-lease crash recovery checkpoint

Migration `20261229090014_mindmap_signup_intent_lease_recovery.sql` separates the short claim lease from the longer intent retention expiry. An expired `reserved` or `identity_created` intent can be reclaimed atomically under the email advisory lock with a rotated lease-token digest. When the identity binding already committed, the claim response returns the existing Auth user ID so request orchestration can resume that identity rather than create a duplicate. The new pgTAP regression is `supabase/tests/015_signup_intent_lease_recovery.test.sql`. This remains isolated-branch work pending CI validation.


## PostgREST access boundary

The private routines in `mindmap_private` are not part of the exposed Supabase API schema. Migration `20261229090015_mindmap_signup_rpc_api_bridge.sql` adds narrow `mindmap`-schema SECURITY DEFINER wrappers for the signup intent and outbox lifecycle, with EXECUTE granted only to `service_role`. The private schema remains unexposed. Regression coverage is in `supabase/tests/016_signup_rpc_api_bridge.test.sql` and awaits CI.


## Concrete server adapter checkpoint

The branch now includes `lib/server/signup-adapters.ts`, a server-only adapter for durable intent claim, trusted Auth identity creation/recovery, and atomic confirmation-outbox enqueue. It uses separate HMAC digests for intent email and request idempotency keys, stores only a SHA-256 digest of the lease token, validates trusted app metadata before resuming an existing Auth identity, and fails closed when identity ownership cannot be proven. The adapter deliberately accepts a client fingerprint only as an injected value; it does not parse browser-supplied forwarding headers. The signup HTTP route remains absent and no email is sent from this request-side adapter. Adapter tests are in `tests/signup-adapters.test.ts`; CI is pending.


## Provider-neutral worker orchestration checkpoint

The branch now includes `lib/server/signup-delivery-worker.ts`, a one-item worker orchestration boundary with injected Auth/link/provider/database dependencies. It retrieves the already-bound Auth identity, obtains a transient confirmation URL, and sends using the stable outbox ID as the provider idempotency key and the intent ID as correlation ID. Provider acceptance, definitive retryable rejection, permanent rejection, and ambiguous exceptions are classified separately. An unexpected provider exception is treated as ambiguous; a failure to persist the provider outcome returns without an in-process resend so the database lease-expiry path can move the item to `delivery_unknown`. Preparation failures are retryable because they occur before provider invocation. Regression tests are in `tests/signup-delivery-worker.test.ts`.

This is orchestration only: no provider SDK, provider credentials, scheduled worker runtime, or real email delivery has been configured. Provider selection and deployment remain operator-controlled. CI validation is pending.


## Concrete Supabase worker adapter checkpoint

The branch now includes `lib/server/signup-delivery-adapters.ts`. It uses the server-only Admin client to claim one outbox item through the narrow `mindmap.claim_signup_confirmation` RPC, retrieves the bound Auth identity by ID, refuses to generate a link for an already-confirmed identity, creates a one-time Auth link, and records the classified outcome through `mindmap.finish_signup_confirmation`. Lease tokens are generated per claim and only their SHA-256 digest is sent to the database. Confirmation redirects must match the server-configured fixed `/auth/callback` URL and use HTTPS except for localhost development.

The adapter accepts a provider delivery function as a dependency; no provider is selected, installed, or configured. `resolveUnknownSignupConfirmation` exposes only explicit evidence-coded reconciliation and never sends email. These adapters are not connected to a scheduled worker runtime or HTTP signup route. CI validation remains required.


## Bounded worker invocation

The worker module also exposes `processSignupConfirmationBatch` for a scheduler or container invocation. It requires an integer batch limit from 1 through 50, stops when the queue is empty, and stops immediately if an outcome cannot be persisted. It does not schedule itself, create an HTTP endpoint, or select a provider. The fixed callback URL is configured through the server-only `MINDMAP_AUTH_CONFIRMATION_REDIRECT_URL` environment variable and is restricted to `/auth/callback`.


### Retry-exhaustion reconciliation guard

An outbox item at the maximum of 12 attempts must not return to `pending`, even when provider evidence says the previous attempt was not accepted. Reconciliation instead moves the item to `manual_review`. This preserves the database invariant that pending work has retry capacity remaining and prevents an operator action from bypassing the retry ceiling.


## Current branch checkpoint (29 Dec 2026)

- Browser-side signup is disabled in `app/login/login-form.tsx`; existing password login remains available.
- Concrete server-only Supabase adapters exist in `lib/server/signup-adapters.ts` and `lib/server/signup-delivery-adapters.ts`.
- The request orchestration, intent ledger, atomic enqueue, worker adapter, and bounded batch runner are implemented on this isolated branch.
- A gated `POST /api/auth/signup` route is present. It obtains the client fingerprint only through `getCloudflareTrustedClientFingerprint`; no raw browser forwarding header is passed to the signup adapter.
- No provider is selected and no real email is sent. No scheduler/worker runtime is deployed.
- CI on commit `33269fe363560bba7518e7dcd1a1bc631f5451df`: both push run #1365 and PR run #1366 completed successfully, including web checks, dependency audit, Supabase migration/pgTAP, trusted Admin lifecycle, authenticated API tenant isolation, and graph concurrency.


## Cloudflare trusted proxy adapter

The isolated branch now contains a Cloudflare Worker front-door example at `cloudflare/mindmap-proxy-worker.mjs` and a server-side verifier at `lib/server/cloudflare-trusted-proxy.ts`.

Trust contract:

1. The Cloudflare Worker reads the edge-provided `CF-Connecting-IP` and overwrites, rather than forwards, `x-mindmap-proxy-timestamp` and `x-mindmap-proxy-signature`.
2. It signs a versioned canonical message containing timestamp, HTTP method, URL pathname, and client IP with HMAC-SHA256.
3. The Next.js origin verifies the HMAC using `CLOUDFLARE_PROXY_HMAC_SECRET`, checks a maximum 60-second clock skew, validates the IP syntax, and compares signatures in constant time.
4. The adapter returns the verified IP only in process memory. The existing durable limiter HMACs it again before persistence.
5. The origin must be restricted so clients cannot bypass the Worker. Configure an origin firewall/Access allow policy or a private origin path; the HMAC assertion is not a substitute for network-level origin restriction.

Configuration:
- Set a fresh random secret of at least 32 bytes as the Cloudflare Worker secret `CLOUDFLARE_PROXY_HMAC_SECRET`.
- Set the identical secret as the server-only origin environment variable of the same name.
- Set `MINDMAP_ORIGIN` in the Worker to the restricted origin base URL.
- Route the public application hostname through the Worker.
- Do not expose the HMAC secret in browser variables, source control, or logs.

The Worker file is a deployment artifact only; it has not been deployed or bound to a production hostname. The verifier is wired into the gated signup route. The Worker now requires an exact `MINDMAP_PUBLIC_HOST`, validates a distinct HTTPS origin, and signs the complete request target (pathname plus query string). Direct-origin bypass protection, actual Cloudflare account configuration, and end-to-end request verification remain release gates. Do not enable signup until those are independently verified.


## Gated Cloudflare-verified signup route

A server-side route now exists at `POST /api/auth/signup`. It is intentionally disabled unless `MINDMAP_SIGNUP_ENABLED=true`; the example environment keeps it set to `false`.

Before the feature flag can be enabled in any environment:
- `MINDMAP_PUBLIC_APP_ORIGIN` must be set to the exact canonical browser origin.
- `CLOUDFLARE_PROXY_HMAC_SECRET` must be a fresh random secret shared only between Worker and origin.
- The public hostname must route through the Worker and direct origin access must be blocked by an independently enforced origin restriction.
- `SIGNUP_RATE_LIMIT_HMAC_SECRET`, `SIGNUP_INTENT_HMAC_SECRET`, Supabase Admin credentials, migrations, and the delivery worker/provider must be configured and validated.
- Staging end-to-end tests must verify valid signed requests, invalid signatures, replay/expiry behavior, direct-origin bypass denial, generic account responses, rate limiting, and outbox delivery.

The route enforces exact Origin matching, JSON-only input, a 16 KiB streamed body limit (rejecting excess bytes before buffering the full payload), Cloudflare HMAC verification before reading the body, strict email/password-only input, durable rate limiting, and generic public responses. It generates the request ID on the server and never accepts role, tenant, workspace, app context, or redirect from the caller.

The endpoint is code-complete for isolated testing only. It has not been enabled, deployed, or connected to a public hostname. No claim is made that the Cloudflare origin restriction has been configured; that remains an infrastructure gate.


## Signup route hardening checkpoint

The signup route now verifies the signed Cloudflare assertion before consuming the request body. It reads the body as a bounded stream and cancels once the 16 KiB limit is exceeded, preventing an unbounded `request.text()` allocation for oversized bodies. Regression coverage verifies the streamed-size rejection path. The route remains disabled by default.


### Latest Cloudflare ingress hardening

The Worker rejects requests whose hostname does not exactly match `MINDMAP_PUBLIC_HOST`. The signed canonical message includes the complete request target (`pathname + search`), timestamp, method, application-owned client IP header, and signup body SHA-256 digest; the origin independently recomputes the same values. This prevents a signed assertion from being replayed against a modified query string. A regression test covers query tampering.

Required Worker configuration:
- `MINDMAP_PUBLIC_HOST`: exact public hostname routed to the Worker, without scheme or path.
- `MINDMAP_ORIGIN`: distinct HTTPS origin restricted to Cloudflare ingress.
- `CLOUDFLARE_PROXY_HMAC_SECRET`: high-entropy secret shared with the origin verifier.

These are deployment instructions only. No Worker route, secret, DNS, firewall, or origin setting has been changed.


### Cloudflare Worker forwarding trust refinement

The Worker reads the edge-provided `CF-Connecting-IP` on the incoming request, then removes visitor-IP/forwarding headers before creating the origin request. It forwards the selected value in the application-owned `x-mindmap-client-ip` header and signs that value with the request target, method, and timestamp. The origin verifier reads only `x-mindmap-client-ip`; it does not trust `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, or `True-Client-IP` on the origin request.

This avoids depending on Cloudflare's rewriting of `CF-Connecting-IP` for Worker subrequests. Cloudflare documents that same-zone Worker subrequests derive `CF-Connecting-IP` from `x-real-ip`, which a Worker script can alter; visitor IP headers must therefore not be treated as authentication credentials. The signed custom header is still only trustworthy when the origin path is restricted to this Worker and the HMAC secret remains private.

Operational rule: route the public hostname directly through this Worker, and do not place another same-zone Worker in front that mutates `x-real-ip`. Prefer a Cloudflare Tunnel for a private self-hosted origin, with direct public origin access blocked. For a public HTTPS origin, use dedicated per-hostname/zone Authenticated Origin Pulls (mTLS) and still retain the HMAC check. Cloudflare IP allowlisting alone is not proof that traffic came through this specific zone/Worker.

The Worker now also rejects a missing or weak (under 32-byte) HMAC secret and strips incoming `CF-Connecting-IP`, `X-Forwarded-For`, `X-Real-IP`, and `True-Client-IP` before forwarding. Worker runtime tests exercise forged header replacement, exact host binding, HMAC signature construction, weak-secret rejection, and insecure/looping origin rejection.


### Signed signup body integrity

The signed canonical message now includes a SHA-256 digest of the signup request body in addition to timestamp, method, full request target, and verified client IP. The Worker computes this digest from a cloned stream and rejects signup bodies above 16 KiB before forwarding. The origin independently streams and hashes a clone with the same 16 KiB ceiling, compares the digest, and only then validates the HMAC. This prevents a captured/forwarded assertion from being reused with a modified signup payload and keeps body hashing bounded.

The origin loop check compares normalized hostnames, not host-and-port pairs, so changing only the port cannot create a Worker self-loop. Regression tests cover body tampering, oversized payloads, forwarded-header forgery, and same-host/different-port origin loops.
