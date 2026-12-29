# Authentication and First Workspace Onboarding

## User journey

1. Open `/register` and create an account with email and a password of at least 8 characters.
2. If Supabase email confirmation is enabled, open the confirmation email. The redirect target is `/auth/callback`.
3. The callback exchanges the one-time PKCE code for a server-managed session cookie and redirects to `/dashboard`.
4. Sign in at `/login` if confirmation did not create a session.
5. Create the first workspace from the dashboard. The authenticated `create_workspace` RPC creates the workspace, owner membership and audit record atomically.
6. Open a workspace in the editor. Cloud reads and mutations remain scoped by the authenticated user's workspace membership and RLS.
7. Sign out using the account menu. Local browser drafts remain local and are not deleted by sign-out.

## Required Vercel environment

The current Vercel project must have these two public configuration values in Preview and Production environments:

- `NEXT_PUBLIC_SUPABASE_URL`: the URL of the existing Gallery Abah Supabase project.
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`: that same project's publishable key (or legacy anon key only where the project still uses it).

Never add a service-role key, database password, or secret key to a `NEXT_PUBLIC_*` variable. The application does not require a service-role key in the browser.

The current Vercel project was checked on 2026-12-29 and returned an empty environment-variable list. Until the two variables are configured, `/login` and `/register` must explicitly show that cloud authentication is unavailable and disable submission. Local editor functionality remains independent.

## Supabase Auth URL configuration

In the shared Gallery Abah project Auth URL Configuration, set the Site URL to the production application origin. Add only the actual origins used by the team to the redirect allowlist, including:

- the production application origin plus `/auth/callback`
- the exact Preview origin(s) that need to support sign-up confirmation, plus `/auth/callback`
- `http://localhost:3000/auth/callback` for local development

Do not use a broad wildcard for arbitrary Vercel preview domains in production. Add specific preview URLs or use a controlled preview-domain pattern after reviewing Supabase's redirect security guidance.

## Shared Auth registration boundary

MindMap Pro and Gallery Abah reuse the same Supabase Auth user directory. MindMap Pro registration sends the non-authoritative signup context `app_context: "mindmap-pro"`. The shared `public.handle_new_user()` trigger uses this marker only to avoid creating an unrelated Gallery Abah POS `public.user_profiles` row for MindMap Pro registrations. Only the exact `mindmap-pro` marker suppresses POS profile creation; missing or unknown context values retain the legacy Gallery Abah profile-creation behavior. This is a deliberate, narrowly scoped change to a shared `public` trigger function and must be reviewed against the live definition before migration approval.

This signup context is not an authorization claim and must never be used to grant workspace roles, app permissions, or data access. MindMap Pro authorization is enforced exclusively by the `mindmap.workspace_members` membership rows, authenticated RPCs, and RLS. The trigger function's direct EXECUTE privilege is revoked from browser roles. Existing Gallery Abah profiles and Auth users are not rewritten.

## Database and Auth prerequisites

- Reuse the existing Gallery Abah Supabase project, while keeping all MindMap Pro data in the isolated `mindmap` schema and private helpers in `mindmap_private`.
- Apply the versioned MindMap Pro migrations only after verifying the project reference and region.
- Confirm Data API exposure for the required schema, grants, and RLS policies separately.
- Keep email confirmation enabled unless a deliberate security decision changes it.
- Verify that a MindMap Pro signup does not create a Gallery Abah POS profile, while legacy Gallery Abah signups without an app marker retain their current profile behavior.
- Test sign-up, duplicate registration, invalid credentials, unconfirmed email, callback failure, session refresh, logout, and session expiry.
- Verify first workspace creation, owner membership, RLS isolation and cloud map save/reload with two separate test users.
- Do not use demo credentials or fake cloud records.

## Current release status

The app already contains the Supabase SSR browser/server clients, session-refresh proxy, sign-up/sign-in form, PKCE callback, authenticated workspace API, first-workspace creation UI and sign-out menu. This is an implementation foundation, not proof that the hosted Auth service is configured.

The Vercel project has no Supabase environment variables at the time of the latest check. The existing Gallery Abah Supabase project is the intended Auth provider. Real registration and login in the hosted app still require Vercel environment configuration and an approved, tested schema deployment.

## Acceptance checklist

- [ ] Supabase project ref and organization verified.
- [ ] Vercel Preview and Production environment variables set to the same intended project.
- [ ] Site URL and exact callback redirect allowlist configured.
- [ ] Registration confirmation email received and callback succeeds.
- [ ] Login creates a persistent SSR session.
- [ ] First workspace is created and appears after reload.
- [ ] Cloud map save and reload work after logout/login.
- [ ] User B cannot read or mutate User A's workspace.
- [ ] Sign-out clears cloud session but preserves local draft.
- [ ] Browser UAT passes on desktop and mobile.
