# MindMap Pro signup and email delivery contract

## Status

Implementation groundwork only. The strict input parser, signup orchestration, HMAC rate-limit adapter, and local database throttle migration are implemented, but no signup HTTP endpoint is enabled. No mail provider is configured, no Auth users are created by this code, and no hosted Supabase settings have changed. The production signup route must remain disabled until the remaining release gates below are implemented and verified.

## Trust boundary

1. The browser submits only email and password. The confirmation redirect is selected by server configuration; the browser cannot choose an application context, role, tenant, workspace, or redirect destination.
2. A server route validates and normalizes input, applies abuse controls, and uses the server-only Supabase Admin client.
3. The server assigns `app_metadata.app_context = "mindmap-pro"` during user creation. Client-writable `user_metadata` is never trusted for provisioning or authorization.
4. Email confirmation remains required. Do not auto-confirm users.
5. The server sends the confirmation link through a server-side delivery adapter. The service-role key and email-provider credentials never reach the browser.
6. The callback verifies a fixed email confirmation token type, establishes the cookie-aware session, and redirects only to an allow-listed same-origin destination.

## Provider-neutral delivery adapter

The application layer should depend on a narrow interface, not a specific email vendor:

- Input: recipient email, confirmation URL, locale, and a correlation ID.
- Output: accepted/rejected result and provider message ID when available.
- Errors: classified as transient, permanent, or configuration failure; never include credentials, confirmation URLs, tokens, or message bodies in logs.
- Timeout: bounded; no unbounded request waiting.
- Retries: only transient failures, with bounded attempts and idempotency/correlation key where supported.
- Observability: record outcome, latency, provider identifier, and correlation ID; never record secrets or token-bearing URLs.

The provider adapter must be configured on the server. A missing or invalid configuration fails closed and must not report that an email was sent. Provider choice and credentials are intentionally unspecified.

## Signup lifecycle

1. Enforce a small JSON body limit, validate email/password syntax, enforce the current UI's minimum password length, and validate same-origin mutation requests. Do not accept application context, role, workspace, tenant, or redirect fields from the browser. The pure input contract is implemented in `lib/server/signup-input.ts` and covered by `tests/signup-input.test.ts`; it accepts only `email` and `password`, trims email whitespace without mutating passwords, and returns one generic validation code.
2. Apply per-IP and per-email throttling, plus a global abuse budget. Do not trust arbitrary `x-forwarded-for` values; only use client IP metadata supplied by a configured trusted proxy.
3. Create the Auth user with email confirmation pending and trusted app metadata set server-side.
4. Generate the confirmation link using the supported Supabase Admin API.
5. Deliver the link through the adapter.
6. If delivery fails after user creation, return a generic response and record a recoverable pending-delivery state. Do not create a second user on retry. Provide a separately throttled resend operation.
7. Confirmation callback verifies the token hash with the fixed email token type and creates the cookie-aware session.
8. Redirect only to a safe same-origin route. Remove token material from the final URL.


## Durable signup rate limiting

The database migration `20261229090010_mindmap_signup_rate_limit.sql` adds a shared hourly bucket ledger and a `service_role`-only reservation RPC. It enforces the current conservative defaults: 5 attempts per HMACed email key/hour, 20 per HMACed trusted network key/hour, and 1,000 globally/hour. The transaction takes advisory locks in deterministic key order, increments all three buckets atomically, and returns the retry interval. These are fixed hourly windows, not a sliding-window guarantee.

The server adapter in `lib/server/signup-rate-limiter.ts` HMACs identifiers with the independent `SIGNUP_RATE_LIMIT_HMAC_SECRET` before calling the RPC. The database stores only 64-character digests; it never receives raw email addresses or network identifiers. The secret must contain at least 32 bytes and is server-only. Missing configuration, malformed RPC output, or database errors fail closed. The network fingerprint must come from a deployment-configured trusted proxy adapter; do not derive it from an arbitrary client-supplied `x-forwarded-for` header.

Regression coverage is in `supabase/tests/012_signup_rate_limit.test.sql` and `tests/signup-rate-limiter.test.ts`. The HTTP route remains disabled until the trusted proxy identity source and all other production adapters are wired and end-to-end tested.

## Signup orchestration groundwork

The dependency-injected orchestration is implemented in `lib/server/signup-service.ts` with regression tests in `tests/signup-service.test.ts`. It enforces the sequence: durable attempt reservation, server-assigned trusted app metadata, confirmation-link generation, email delivery, and durable delivery-outcome recording. It returns a generic accepted result for account-creation and delivery failures to avoid disclosing account existence or provider details.

This is not an enabled HTTP endpoint. The dependency contract deliberately requires:
- a durable, atomic rate limiter shared across all app instances;
- a Supabase Admin adapter that creates users with email unconfirmed and server-assigned `app_metadata`;
- a confirmation-link adapter with a fixed same-origin callback;
- a real email transport chosen and configured by an authorized operator;
- a durable delivery-outcome store that supports recovery and resend without creating a duplicate Auth identity.

No in-memory limiter, fake production transport, or implicit provider default is supplied. The public browser signup remains unchanged until all adapters and the HTTP route are wired and end-to-end verified.

## Verified Supabase Auth Admin lifecycle

The isolated CI proof in `scripts/test-trusted-signup-admin-lifecycle.mjs` passed against the pinned local Supabase Auth stack on commit `81db977bc2224274a2a0d3eb2db83183f0928392`. It establishes this candidate server-side lifecycle:

1. Call `auth.admin.createUser({ email, password, email_confirm: false, app_metadata: { app_context: "mindmap-pro" } })`. This creates one unconfirmed Auth identity and sets the trusted application context through the Admin API.
2. For that same existing user, call `auth.admin.generateLink({ type: "magiclink", email })`. Do not call `generateLink({ type: "signup" })` after `createUser`: signup link generation is itself a user-creation flow.
3. Deliver the returned one-time hashed token/action link using the approved server-side email adapter.
4. The callback verifies the token hash with the fixed `type: "email"` and cookie-aware server client. The integration proof confirms that this marks the same account's email as verified and preserves `app_metadata.app_context`.
5. The user can then authenticate using the original password.

The proof checks identity equality, pending confirmation before verification, confirmed state after verification, trusted metadata before and after confirmation, and password sign-in. It uses only the isolated local Supabase stack and cleans up its test identity. It does not configure or send a real email, enable an HTTP route, or change the hosted project.

This removes the need for the previously proposed signup-intent trigger bridge for this flow. Do not use `generateLink({ type: "signup" })` as a second step after Admin `createUser`; do not use `options.data` / `user_metadata` as an authorization or provisioning source. Keep the server-side `app_metadata` assignment as the sole trusted application-context signal.

The exact-head CI run also passed the migration/pgTAP suite, real authenticated API/tenant-isolation integration, two-session graph concurrency, web lint/typecheck/unit tests/production build, and dependency audit. See [CI run 52496776057](https://github.com/galleryabah-source/mindmap-pro/actions/runs/52496776057).

Remaining work is not the Auth API sequence; it is durable request/idempotency and delivery recovery, resend/cooldown, trusted proxy fingerprint wiring, an approved email provider, and end-to-end route tests. Keep the HTTP signup endpoint disabled until those pieces are implemented and verified.
## Duplicate, resend, and recovery behavior

- Duplicate signup attempts must not disclose account existence.
- Resend must use an existing pending user, enforce cooldown and rate limits, and avoid creating a duplicate Auth user.
- Expired or replayed confirmation links must fail safely and offer a throttled resend path.
- Concurrent signup attempts for the same normalized email must resolve deterministically; rely on Auth uniqueness and handle conflict responses without leaking account state.
- A delivery failure must not be interpreted as successful confirmation.
- A confirmed account must not be downgraded or have its app metadata overwritten by a resend.

## Required automated tests

- Missing delivery configuration fails closed.
- Successful server-side creation sets trusted app metadata and does not auto-confirm.
- Browser-supplied app context, role, tenant, or redirect cannot override server policy.
- Delivery success and all classified failure modes.
- No duplicate user on retry or resend.
- Rate limits and generic duplicate responses.
- Concurrent signup requests.
- Valid, expired, malformed, and replayed confirmation tokens.
- Safe same-origin redirect and token removal.
- No secret, token, confirmation URL, or password appears in logs or API responses.
- End-to-end test uses a deterministic fake delivery adapter and a real isolated Supabase Auth stack.

## Release gates

- Provider adapter implemented and provider selected/configured by an authorized operator.
- Server signup and resend routes implemented with abuse controls.
- End-to-end lifecycle tests pass against isolated Supabase.
- Security review confirms service-role key is server-only and app metadata is assigned only server-side.
- The existing browser signup is removed or safely migrated before the trusted-metadata trigger migration is applied.
- Cloudflare build/deployment failure is understood and resolved independently.
- Production migration, environment changes, and deployment require explicit approval.

## Current boundary

The existing browser signup is still active. The Admin client factory is groundwork only. Do not merge or apply the trigger migration to the shared production Supabase project based on this design document.
