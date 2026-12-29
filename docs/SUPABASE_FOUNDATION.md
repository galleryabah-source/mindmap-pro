# Supabase Foundation — MindMap Pro

## Scope
This milestone defines the canonical relational schema, Supabase SSR browser/server clients, session refresh proxy, sign-up/sign-in and PKCE callback, authenticated workspace API, and first-workspace creation flow. The deployment reuses the existing `galleryabah` Supabase project, but all MindMap Pro application tables, RPCs, and helper functions are isolated in the dedicated `mindmap` and `mindmap_private` PostgreSQL schemas. Existing `public` objects are not renamed, altered, or reused.

## Schema
Migration `supabase/migrations/20261229090000_mindmap_schema_foundation.sql` creates the `mindmap` and `mindmap_private` namespaces and defines all MindMap Pro objects inside them:
- `workspaces` and `workspace_members`
- `maps`, `topics` (canonical hierarchy via `parent_id`), and `map_edges` (cross-links only)
- Topic and cross-link IDs are text identifiers scoped by `map_id`, matching the canonical graph contract (`root`, `topic-...`, `link-...`); composite keys prevent collisions between maps
- A partial unique index prevents more than one root topic per map; an undirected unique index rejects reversed duplicate cross-links
- Immutable-identity triggers prevent changing map IDs/workspace ownership, topic IDs/map scope, and cross-link IDs/map scope through ordinary UPDATE statements; explicit audited transfer workflows are required for any future ownership transfer.
- immutable-by-policy `map_revisions`
- additive migration `20261229090001_mindmap_workspace_identity_guard.sql` prevents updates to workspace `id`, `created_by`, and `created_at` while leaving workspace name/slug and lifecycle fields available to authorized owners/admins
- restricted-read `audit_events`
- workspace membership/role helpers and authenticated `create_workspace` RPC
- RLS policies, query indexes and a cycle-prevention trigger that serializes parent changes per map

## Local configuration
Copy `.env.example` to `.env.local`, then fill in only the URL and publishable key from the existing Gallery Abah Supabase project:
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`

The browser and server Supabase clients set `db.schema = "mindmap"` for all application table and RPC requests. Auth methods continue using the same Supabase Auth service and cookie session. The Next.js 16 `proxy.ts` session-refresh hook remains unchanged. If credentials are absent, the proxy leaves the current local editor usable and the login/register pages explicitly disable cloud authentication. Cloud features must not be enabled until the project has been verified and the migration tested.

## Data API exposure prerequisite

Before using the `supabase-js` `.from()` and `.rpc()` calls, add `mindmap` to the existing Gallery Abah project's **Data API → Exposed schemas** setting. Preserve `public` and every existing exposed schema; do not replace the list with only `mindmap`. Keep `mindmap_private` unexposed. The migrations grant `USAGE` on `mindmap` and the required table/function privileges to `authenticated`; RLS remains enabled for all tenant-owned tables. Schema exposure, SQL privileges, and RLS are separate controls; all three must be correct.

## Security assumptions and limits
- All seven data tables enable Row Level Security.
- Workspace membership is checked in RLS, not only in the UI.
- `owner`, `admin`, `editor`, and `viewer` are distinct roles. Viewer mutations are not permitted by the RLS policies.
- The `create_workspace` RPC creates the workspace, owner membership and audit record in one transaction.
- Direct client INSERT/UPDATE/DELETE on maps, topics and map_edges are revoked until atomic, revision-checked graph RPCs are implemented. Reads remain RLS-scoped.
- Membership changes and revision writes are intentionally denied to direct client requests until audited server-side RPCs are implemented.
- Audit events have no direct client write policy. Audited write RPCs/triggers are still required for map/topic/edge mutations before production.
- The topic parent foreign key prevents cross-map parenting, and a per-map lock plus recursive trigger rejects parent cycles. This requires concurrent database tests before production.
- RLS policies and SECURITY DEFINER functions require validation against a dedicated project with authenticated test users before production use.
- Workspace identity fields (`id`, `created_by`, `created_at`) are immutable at the database layer; mutable workspace metadata remains subject to owner/admin RLS authorization.
- Every `SECURITY DEFINER` RPC/helper pins `search_path` to empty and restricts execution grants; `create_workspace` verifies `auth.uid()` before any write.
- Never put service-role keys or database credentials in `NEXT_PUBLIC_*` variables.
- Do not create, rename, drop, or modify existing `public` tables or functions belonging to Gallery Abah or any other application.
- The shared Auth service means account identities are common across apps; this does not grant access to another app's tables. Each app must keep its own authorization boundary.
- Keep `mindmap_private` outside the Data API exposed-schema list.

## Validation
A pgTAP starter suite lives at `supabase/tests/001_schema_security.test.sql`. It checks required tables, RLS enablement, security helpers, and direct-write restrictions for audit/revision tables. The suite and migration have not yet been run against a dedicated database.

## Apply checklist
1. Confirm a recent backup/PITR recovery point for the Gallery Abah project and verify project ref `dwgmvwgzyzlvflrubiax`.
2. Add `mindmap` to Data API exposed schemas without removing `public` or any existing entries; keep `mindmap_private` unexposed.
3. Run all MindMap Pro migrations and pgTAP tests against an isolated local Supabase stack first.
4. Review the complete migration diff and confirm it only creates/changes objects under `mindmap` and `mindmap_private` plus required grants.
5. Apply migrations to the shared project only after backup, migration review, and explicit maintenance approval.
6. Test anonymous denial, workspace isolation, owner/admin/editor/viewer permissions, invalid cross-map foreign keys, revision immutability, cycle prevention under concurrent updates, and workspace creation rollback.
7. Generate TypeScript database types and commit them only after schema validation.
8. Run Supabase security/performance advisors and verify Gallery Abah's existing app tables and Auth flows remain unaffected.

## Current hosted readiness
The application contains Supabase Auth UI and server-side session handling, authenticated workspace creation, and graph persistence APIs. The existing Gallery Abah Supabase project has been verified as active and its existing public tables remain separate. Hosted registration/login and cloud persistence still require Vercel environment configuration, adding `mindmap` to Data API exposed schemas, applying the reviewed migrations after backup, and browser UAT. Drafts remain local and device-specific until a user explicitly saves a map to a verified cloud workspace. Collaborative sync is not implemented.
