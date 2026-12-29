# MindMap Pro — Visual Knowledge Studio

MindMap Pro is a web-first visual knowledge workspace designed to grow into Android and Windows desktop applications while sharing a canonical domain model and backend.

## Current implementation milestone

The current web foundation includes the responsive mind-map editor, canonical graph commands, undo/redo, local draft recovery, Supabase SSR Auth and session-refresh integration, sign-up/sign-in routes, authenticated workspace creation, graph persistence RPC/API contracts, AI Knowledge Studio and document ingestion. Hosted authentication and cloud persistence still require a dedicated MindMap Pro Supabase project, verified environment configuration and browser UAT.

## Technology

- Next.js App Router, React and TypeScript
- `@xyflow/react` for interactive graph rendering
- Node.js 22 in CI
- Supabase PostgreSQL schema, SSR Auth clients, session proxy, authenticated workspace API and graph persistence contracts; hosted Supabase project configuration remains a release prerequisite
- Capacitor Android and Tauri Windows packaging planned after shared API/domain contracts stabilize

## Requirements

- Node.js 22 (or a compatible supported Node.js LTS)
- npm

## Local development

```bash
npm install
npm run dev
```

Open http://localhost:3000.

## Quality checks

```bash
npm run lint
npm run typecheck
npm test
npm run build
```

## Security and data notes

- Editor draft persistence is browser-local and device-specific. It is not cloud sync or a backup. Sign-in enables authenticated workspace features only after the dedicated Supabase project is configured.
- Do not place Supabase service-role keys, database URLs or other privileged secrets in client code.
- The initial schema migration is in `supabase/migrations/`; apply it only to a dedicated MindMap Pro project after verifying its project ref.
- Server persistence must use authenticated, server-enforced workspace authorization and versioned migrations.
- Do not treat the app as production-ready until CI, authorization, persistence/recovery, accessibility, security and backup/restore gates pass.

## Product documentation

- [Brainstorm backlog](docs/BRAINSTORM_BACKLOG.md)
- [Premium UX and template system](docs/PRODUCT_STRATEGY_AND_DESIGN_SYSTEM.md)
- [Multi-platform delivery strategy](docs/MULTI_PLATFORM_DELIVERY.md)
- [Roadmap](docs/ROADMAP.md)
- [Supabase foundation](docs/SUPABASE_FOUNDATION.md)
- [Authentication and first workspace onboarding](docs/AUTHENTICATION_FIRST_WORKSPACE.md)
- [Database migration](supabase/migrations/202610260001_initial_workspace_map_schema.sql)
- [Map document validator](lib/domain/map-document.ts)
- [Architecture](docs/ARCHITECTURE.md)
- [Canonical engine contract](docs/CANONICAL_ENGINE_CONTRACT.md)
- [UI/UX and Front-End Architecture — Lightweight Premium Workspace](docs/UI_UX_FRONTEND_ARCHITECTURE.md)
