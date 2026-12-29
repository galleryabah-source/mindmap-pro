# Shared Supabase Auth Provisioning — Trust-Boundary Design

Status: investigation / design only  
Base commit: `8f341c4341d2fa3347bfbfeb5fce95449a355473`  
Production impact: none. No shared-project migration, Auth setting, or Vercel environment change is authorized by this document.

## Finding

The current shared-project trigger routes account provisioning using:

```sql
new.raw_user_meta_data ->> 'app_context'
```

The MindMap Pro browser signup supplies that value through `supabase.auth.signUp({ options: { data } })`. Supabase documents user metadata as user-editable. Therefore, it is not an authoritative application-routing signal. A client can influence whether the existing Gallery Abah POS profile trigger runs.

This is currently classified as a cross-application onboarding / data-integrity defect. It is not evidence that MindMap tenant RLS can be bypassed.

## Verified Supabase API facts

1. `auth.admin.createUser()` is server-only and supports `app_metadata`, which maps to `auth.users.app_metadata`. The Auth JS type documents that only a service-role client can modify it.
2. `createUser()` does not send a confirmation email. By default, email remains unconfirmed unless `email_confirm: true` is supplied.
3. `auth.admin.generateLink()` can generate signup, invite, magic-link, and recovery links for a custom email provider. Its documented `data` parameter maps to user metadata; the docs do not establish that it can attach trusted `app_metadata`.
4. `inviteUserByEmail()` is an admin invite flow, but the documented metadata option is user metadata. It must not be assumed to solve the trusted app-metadata requirement.
5. PKCE email signup is supported by the normal client `signUp()` flow; the documentation notes PKCE cannot be used when autoconfirm is enabled.

## Design constraints

- Never place the Supabase secret/service-role key in browser code, public environment variables, or client bundles.
- Do not trust `raw_user_meta_data`, request headers, query parameters, or browser-supplied app identifiers for cross-application provisioning.
- Do not auto-confirm email merely to simplify onboarding.
- Preserve Gallery Abah's existing POS provisioning semantics for legacy signups.
- Preserve shared Supabase Auth identity and MindMap's isolated `mindmap` schema.
- Do not expose `mindmap_private` through the Data API.
- Keep the existing PKCE/email-confirmation behavior unless an alternative is proven equivalent in disposable local Supabase tests.
- No production migrations or shared-project setting changes during this investigation.

## Candidate design — not yet approved for implementation

A trusted server-side signup/provisioning endpoint is the likely boundary, with a server-only Supabase Admin client and a server-controlled application identity. However, a naive sequence of Admin `createUser(app_metadata)` followed by `generateLink(signup)` is not accepted: the documented APIs do not yet prove that this sequence preserves an unconfirmed email signup and its PKCE/callback semantics for an already-created user.

Before implementation, run a disposable local Supabase experiment against the exact pinned SDK version (`@supabase/supabase-js 2.57.4`) and Auth version used by the CI stack. Verify:
- Whether Admin `createUser()` inserts `app_metadata` before the database trigger fires.
- Whether an unconfirmed user created this way can receive a supported confirmation link without creating a duplicate user or auto-confirming the email.
- Whether the resulting callback can establish a browser session securely, and whether PKCE is preserved or intentionally replaced with a documented token-hash verification flow.
- Whether resend confirmation, duplicate email, rate limiting, expired links, and interrupted signup recover safely.
- Whether user-controlled metadata cannot suppress or alter Gallery Abah POS provisioning.
- Whether existing Gallery Abah signups continue to create the expected POS profile.

Alternative designs must be evaluated against the same constraints. Do not switch the trigger to `app_metadata` alone until the registration flow is proven end-to-end.

## Required regression matrix

| Scenario | Expected result |
|---|---|
| MindMap signup through trusted flow | MindMap identity provisioned; no unintended POS profile |
| Direct client signup with `app_context=mindmap-pro` in user metadata | Cannot suppress legacy POS profile provisioning |
| Direct client signup with forged app marker variants | Cannot influence trusted routing |
| Legacy Gallery Abah signup without marker | Existing POS profile behavior preserved |
| User changes user metadata after signup | No change to trusted application routing |
| Unconfirmed email | Cannot sign in before confirmation when confirmations are enabled |
| Valid confirmation link | Correct callback/session behavior; no open redirect |
| Expired/reused confirmation link | Safe failure and recoverable resend path |
| Duplicate email / concurrent signup | No duplicate profiles or cross-app side effects |
| Two MindMap tenants | Existing RLS isolation tests remain green |

## Release gates

1. Disposable local Auth experiment passes with the pinned SDK.
2. Migration design reviewed for trigger behavior and idempotency.
3. pgTAP proves user-writable metadata cannot suppress legacy POS provisioning.
4. End-to-end email confirmation and callback tests pass.
5. Exact-head CI passes.
6. Shared-project backup/PITR, Data API schema exposure, and redirect URL checks verified.
7. Explicit approval before any shared Supabase migration or production setting change.

## References

- Supabase Admin createUser: https://supabase.com/docs/reference/javascript/auth-admin-createuser
- Supabase Admin generateLink: https://supabase.com/docs/reference/javascript/auth-admin-generatelink
- Supabase signUp / PKCE: https://supabase.com/docs/reference/javascript/auth-signup
- Supabase user metadata guidance: https://supabase.com/docs/guides/auth/managing-user-data
- Supabase email templates and token-hash verification: https://supabase.com/docs/guides/auth/auth-email-templates


## CI evidence review — coverage gap

The current CI run is green, but its Auth coverage must not be interpreted as proof of the provisioning trust boundary:

- `scripts/test-authenticated-graph-api.mjs` creates users with the local Admin API and `email_confirm: true`. It tests authenticated graph API behavior, not public email signup or confirmation-link delivery.
- `supabase/tests/011_shared_auth_app_context.test.sql` inserts rows directly into `auth.users` inside a pgTAP transaction. It proves the trigger's current branch behavior for a supplied metadata value, but it does not prove that the value is trustworthy or that the public signup flow is safe.
- The test's expected result for a user row carrying `raw_user_meta_data.app_context = 'mindmap-pro'` is zero POS profiles. Since that same field is supplied by the browser signup, the test currently locks in the routing behavior without testing who controls the routing input.
- Neither test exercises unconfirmed Admin-created users, local email delivery, confirmation-link consumption, PKCE exchange, resend, expiration, or duplicate/concurrent signup.

Therefore the green CI result establishes schema, RLS, graph API, concurrency, and dependency checks; it does not close the shared Auth provisioning finding. A dedicated local Auth lifecycle experiment is still a mandatory release gate. Do not mark this issue fixed based on the existing CI jobs.

## Next experiment execution protocol

Run only against the ephemeral Supabase stack started by CI or a disposable local stack. Do not link the CLI to the hosted Gallery Abah project.

1. Record the local Auth version, Supabase CLI version, and installed `@supabase/supabase-js` version from the test environment.
2. Create one user through public `signUp()` with the MindMap marker and one without it, using email confirmations enabled. Record whether either receives a session before confirmation and inspect the trigger side effects in a disposable `public.user_profiles` fixture.
3. Create a separate unconfirmed user through Admin `createUser()` with trusted `app_metadata`; verify the metadata is present at the first database-trigger observation, and confirm whether any supported email delivery/link flow can complete without duplicate creation or forced confirmation.
4. Attempt the documented `generateLink({ type: 'signup', ... })` path for the already-created identity. Record the exact result and whether a usable confirmation link is delivered. Do not assume success from API acceptance alone.
5. Complete the delivered link using the supported callback flow. Verify the resulting session, token handling, redirect allowlist, and replay/expiry behavior.
6. Repeat with forged user metadata and confirm that it cannot change trusted routing. Verify legacy Gallery Abah signup behavior remains unchanged.
7. Capture sanitized assertions and logs only; never persist access tokens, refresh tokens, service-role keys, or email confirmation tokens in CI artifacts.

If the Admin-created-user flow cannot preserve a supported email-confirmation lifecycle, evaluate an alternative server-mediated design rather than auto-confirming accounts or weakening the existing confirmation policy.


## Disposable Auth experiment added to CI

The branch now contains `scripts/test-auth-provisioning-experiment.mjs`, executed immediately after the isolated local Supabase stack starts and its disposable credentials are exported. It performs and reports:

- Public `signUp()` with browser-controlled `user_metadata.app_context`, including whether a session is issued before email confirmation.
- Admin `createUser()` with server-supplied `app_metadata.app_context`, with email confirmation deliberately disabled, followed by an Admin read-back assertion.
- An observational `generateLink({ type: 'signup' })` attempt for that already-created unconfirmed identity. The script reports success, presence of an action link / hashed token, or a sanitized API error; it does not claim the flow is supported merely because a link is generated.
- Cleanup of every created test identity in the disposable local Auth instance.

This experiment is intentionally non-production and does not send real email. It establishes API behavior and metadata persistence, not end-to-end mailbox delivery, browser callback correctness, or the trigger's production provisioning semantics. Those remain separate release gates. Results must be reviewed from the exact-head CI run before drawing a design conclusion.


## Exact-head CI experiment results — 2026-12-29

Workflow run: https://github.com/galleryabah-source/mindmap-pro/actions/runs/52485328503  
Commit: `fd038e5191d5487fdb1cf3f6ebd8a1cd55c127a5`

Observed local Auth experiment output (sanitized):

```text
PUBLIC_SIGNUP: {
  "userCreated": true,
  "sessionIssuedBeforeConfirmation": false,
  "emailConfirmed": false,
  "userMetadataContainsAppContext": true
}
ADMIN_CREATE_USER: {
  "userCreated": true,
  "emailConfirmed": false,
  "trustedAppMetadataPersisted": true
}
GENERATE_LINK_FOR_ADMIN_CREATED_USER: {
  "succeeded": true,
  "hasActionLink": true,
  "hasHashedToken": true
}
```

Interpretation:

- Public signup accepts the browser-supplied `user_metadata.app_context` while email confirmation is still required. This confirms the marker is client-controlled; confirmation gating does not make it trustworthy.
- Admin `createUser()` persists server-supplied `app_metadata` while leaving the email unconfirmed.
- The local Auth instance returns an action link and hashed token for `generateLink({ type: 'signup' })` on the Admin-created identity. This is useful evidence for a candidate flow, but is not proof of actual email delivery, browser callback correctness, PKCE equivalence, replay handling, or production-provider behavior.

The current migration's trigger branches on the same client-writable `raw_user_meta_data.app_context` field. Consequently, a public client can currently select the branch that suppresses Gallery Abah POS profile creation. This is a confirmed cross-application provisioning/data-integrity defect and remains OPEN.

The workflow completed successfully:
- Web lint, typecheck, unit tests, and production build: PASS.
- Dependency security audit: PASS.
- Disposable Auth provisioning experiment: PASS (observational only).
- pgTAP: 11 files, 197 tests, PASS.
- Authenticated graph API / tenant isolation integration: PASS.
- Independent two-session graph-save concurrency: PASS.

A green workflow means the current behavior matches the current tests; it does not mean the Auth routing design is secure. In particular, pgTAP test 011 currently asserts that the user metadata marker suppresses POS profile creation. That expectation must be replaced in the remediation branch with a regression proving client-writable metadata cannot suppress legacy provisioning.

## Remediation decision

Do not merge the current trigger behavior as an accepted security boundary. Keep PR #80 in draft and keep release HOLD.

Next implementation should be isolated on a new feature branch after this design review:
1. Establish a trusted app identity before the Auth user insert, preferably through a server-only provisioning flow using `app_metadata` or another server-controlled database-side signal.
2. Verify whether the observed Admin-create + generateLink behavior can be safely completed through the supported token-hash callback flow with confirmations enabled. Do not claim PKCE preservation unless a real browser callback test proves it.
3. Change the shared Auth trigger so `raw_user_meta_data` cannot suppress Gallery Abah POS profile creation.
4. Add regression tests for forged app markers, normal Gallery Abah signup, MindMap trusted provisioning, resend/expiry/replay, and duplicate signup.
5. Re-run exact-head CI and review the full Auth lifecycle before requesting approval for any hosted migration.

No production project or hosted Auth configuration was changed by this experiment.
