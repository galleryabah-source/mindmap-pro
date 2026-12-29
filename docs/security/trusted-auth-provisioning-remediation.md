# Trusted shared Auth provisioning remediation

Status: isolated remediation branch; not approved for merge or production rollout.

## Scope

This branch changes the database provisioning decision from client-writable `auth.users.raw_user_meta_data` to server-controlled `auth.users.raw_app_meta_data`.

- `app_metadata.app_context = mindmap-pro` is the only marker that suppresses Gallery Abah POS profile provisioning.
- Browser-controlled `user_metadata.app_context` is ignored for routing.
- Legacy Gallery Abah signups and unrecognized app markers continue to create the default POS profile.
- The regression test includes an adversarial forged marker to prove the user metadata field cannot suppress POS provisioning.

## Critical rollout dependency

The legacy browser signup used public `supabase.auth.signUp()` and supplied `app_context` in client-writable user metadata. That path has now been disabled in `app/login/login-form.tsx`; existing password login remains available.

After this trigger change, that current browser signup would be treated as a legacy/default signup and would create a POS profile. Therefore **this migration must not be applied to any shared or production Auth database until the MindMap registration flow is replaced by a tested server-controlled provisioning flow**.

The local experiment established that:
- Admin `createUser()` can persist trusted `app_metadata` while leaving email unconfirmed.
- Admin `generateLink({ type: 'signup' })` returned an action link and hashed token for the unconfirmed Admin-created identity in the local CI Auth instance.

It did not establish email delivery, callback completion, token replay/expiry handling, or equivalence to the existing PKCE client signup. No production-safe end-to-end implementation is claimed yet.

## Server-only Admin client groundwork

A server-only Supabase Admin client factory now lives in `lib/supabase/admin.ts`. It:
- imports Next.js `server-only` to prevent accidental Client Component use;
- requires `SUPABASE_SERVICE_ROLE_KEY` without a public environment prefix;
- disables session persistence, automatic token refresh, and URL session detection;
- uses the existing validated shared Supabase URL and the isolated `mindmap` database schema;
- fails closed when the private key is absent.

This is a credential-safe client factory only. It does not create users, generate confirmation links, send email, or change signup behavior. The browser signup flow is disabled until a complete, tested delivery lifecycle and trusted proxy adapter are available.

## Required server flow before release

1. Validate signup input and apply rate limiting / abuse controls.
2. Use a server-only Admin client to create the identity with trusted `app_metadata.app_context = mindmap-pro` and email unconfirmed.
3. Generate a supported confirmation link for the created identity.
4. Deliver the link through an approved transactional email provider without logging tokens or service credentials.
5. Consume the confirmation token through a server callback using Supabase's documented token-hash verification flow; set secure session cookies and enforce a same-origin/allowlisted redirect.
6. Test resend, duplicate email, expired/replayed tokens, interrupted signup, and concurrency.
7. Ensure Admin/service-role credentials are never exposed to the browser or client bundle.

Do not auto-confirm users to bypass email verification. Do not assume that successful `generateLink` API response proves delivery or a complete signup lifecycle.

## Validation gates

- pgTAP proves trusted `app_metadata` routes MindMap identities and forged `user_metadata` cannot suppress POS provisioning.
- Public signup and email confirmation complete end-to-end in disposable local infrastructure.
- Gallery Abah legacy signup behavior remains unchanged.
- Exact-head CI passes, including tenant isolation and independent-session concurrency.
- Shared Supabase backup/PITR and Data API schema exposure are reviewed.
- Explicit approval is obtained before any hosted migration or environment change.

No hosted Supabase project, production database, Auth setting, or Vercel environment was changed by this branch.

## Implementation note

The Auth table column is named `raw_app_meta_data` in `auth.users`. The trigger must read `NEW.raw_app_meta_data`; `NEW.app_metadata` is not a column on the Auth user row. The migration has been corrected accordingly. This is covered by the latest exact-head CI run and must pass before this branch is considered viable.

## Callback groundwork

The existing callback route now accepts Supabase's email token-hash confirmation format in addition to the existing PKCE `code` callback. It verifies the hash through the cookie-aware SSR client, redirects only to a same-origin dashboard/login path, and removes query parameters (including the one-time token) from the redirect URL.

This is callback compatibility groundwork only. It does not provision trusted app metadata, send confirmation email, or prove the complete signup lifecycle. The confirmation email template and delivery configuration still require an approved operational email path and end-to-end testing.

## Supabase contract verification (29 Dec 2026)

The official Supabase Auth documentation confirms the signup confirmation template's token-hash URL uses `type=email`, and the server-side callback calls `verifyOtp({ token_hash, type: 'email' })`. The callback's accepted type is intentionally fixed to `email`; it does not trust an arbitrary caller-supplied OTP type. The official Next.js tutorial confirms this pattern stores the resulting session through the cookie-aware SSR client.

The official Admin API reference describes `generateLink({ type: 'signup' })` as generating a link/OTP for a custom email provider. It does not send the email. Therefore the custom delivery adapter remains a hard release dependency. Sources:
- https://supabase.com/docs/guides/auth/auth-email-templates
- https://supabase.com/docs/guides/getting-started/tutorials/with-nextjs
- https://supabase.com/docs/reference/javascript/auth-admin-generatelink

## Callback regression coverage

Added `tests/auth-callback.test.ts` to cover:
- Successful email token-hash verification and removal of the one-time token from the redirect URL.
- Rejection of unsupported token types without invoking Supabase verification.
- Preservation of the existing PKCE code exchange.
- Failed/expired token handling with a same-origin login redirect.

These tests are part of the repository's existing Vitest glob (`tests/**/*.test.ts`). The commit containing them (`aa85bc1e924f9d3f32c4a850b71c39bcf74f5d31`) passed both push-triggered and pull-request-triggered CI, including lint, typecheck, unit tests, production build, dependency audit, pgTAP, authenticated Graph API tenant-isolation integration, and independent two-session graph-save concurrency. This validates the callback unit coverage and existing integration gates; it does not establish a real email-provider delivery lifecycle.


## Current isolated branch state (29 Dec 2026)

- Browser signup is disabled; password login remains available.
- Concrete server-side intent/Auth adapters and outbox worker adapters are present.
- No signup HTTP route or verified trusted-proxy adapter is present. A raw client-supplied forwarding header is not an acceptable source of network identity.
- No email provider, scheduler, hosted migration, production environment change, or deployment is configured.
- Exact-head CI for commit `33269fe363560bba7518e7dcd1a1bc631f5451df` has passed web checks and dependency audit. The PR workflow's database pgTAP and trusted Admin lifecycle steps passed, while the subsequent production build/integration sequence was still running at last observation. Full workflow completion remains required.
