-- MindMap Pro: initial canonical workspace/map schema.
-- Apply to the verified Gallery Abah Supabase project only after backup and review.
-- All application objects are isolated in mindmap/mindmap_private; existing public objects are untouched.

begin;

create schema if not exists mindmap;
create schema if not exists mindmap_private;
revoke all on schema mindmap from public, anon;
grant usage on schema mindmap to authenticated;
revoke all on schema mindmap_private from public, anon, authenticated;

create extension if not exists pgcrypto with schema extensions;

create table if not exists mindmap.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 120),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  archived_at timestamptz
);

create table if not exists mindmap.workspace_members (
  workspace_id uuid not null references mindmap.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'editor' check (role in ('owner', 'admin', 'editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create index if not exists workspace_members_user_workspace_idx
  on mindmap.workspace_members (user_id, workspace_id);

create table if not exists mindmap.maps (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references mindmap.workspaces(id) on delete cascade,
  title text not null default 'Untitled mind map' check (length(trim(title)) between 1 and 240),
  description text not null default '' check (length(description) <= 10000),
  schema_version integer not null default 1 check (schema_version > 0),
  revision integer not null default 0 check (revision >= 0),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

create index if not exists maps_workspace_updated_idx
  on mindmap.maps (workspace_id, updated_at desc)
  where deleted_at is null;

create table if not exists mindmap.topics (
  id text not null check (length(id) between 1 and 128),
  map_id uuid not null references mindmap.maps(id) on delete cascade,
  parent_id text,
  title text not null default '' check (length(title) <= 2000),
  notes text not null default '' check (length(notes) <= 50000),
  position_x double precision not null default 0 check (position_x between -10000000 and 10000000),
  position_y double precision not null default 0 check (position_y between -10000000 and 10000000),
  sort_key numeric not null default 0,
  style jsonb not null default '{}'::jsonb check (jsonb_typeof(style) = 'object'),
  metadata jsonb not null default '{}'::jsonb check (jsonb_typeof(metadata) = 'object'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (map_id, id),
  constraint topics_no_self_parent check (parent_id is null or parent_id <> id),
  constraint topics_root_identity check ((parent_id is null) = (id = 'root')),
  constraint topics_parent_same_map_fk
    foreign key (map_id, parent_id)
    references mindmap.topics (map_id, id)
    on delete cascade
    deferrable initially deferred
);

create index if not exists topics_map_parent_order_idx
  on mindmap.topics (map_id, parent_id, sort_key, id);

-- A map has at most one root topic; canonical root identity is the map-scoped text ID 'root'.
create unique index if not exists topics_one_root_per_map_idx
  on mindmap.topics (map_id)
  where parent_id is null;

-- Serialize parent changes per map and reject cycles in the canonical parent_id tree.
create or replace function mindmap.prevent_topic_parent_cycle()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_cycle_found boolean;
begin
  if new.parent_id is null then
    return new;
  end if;

  -- Lock the owning map so concurrent reparent operations in one map are serialized.
  perform 1
  from mindmap.maps m
  where m.id = new.map_id
  for update;

  if not found then
    raise exception 'Map does not exist or is not accessible' using errcode = '23503';
  end if;

  with recursive ancestors(id, parent_id) as (
    select t.id, t.parent_id
    from mindmap.topics t
    where t.id = new.parent_id
      and t.map_id = new.map_id
    union all
    select parent.id, parent.parent_id
    from mindmap.topics parent
    join ancestors a on parent.id = a.parent_id
    where parent.map_id = new.map_id
  )
  select exists (select 1 from ancestors where id = new.id)
  into v_cycle_found;

  if v_cycle_found then
    raise exception 'Topic parent cycle is not allowed' using errcode = '23514';
  end if;

  return new;
end;
$$;

drop trigger if exists topics_prevent_parent_cycle on mindmap.topics;
create trigger topics_prevent_parent_cycle
before insert or update of parent_id, map_id on mindmap.topics
for each row execute function mindmap.prevent_topic_parent_cycle();

create table if not exists mindmap.map_edges (
  id text not null check (length(id) between 1 and 128),
  map_id uuid not null references mindmap.maps(id) on delete cascade,
  source_topic_id text not null,
  target_topic_id text not null,
  edge_type text not null default 'cross_link' check (edge_type = 'cross_link'),
  label text not null default '' check (length(label) <= 500),
  style jsonb not null default '{}'::jsonb check (jsonb_typeof(style) = 'object'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  constraint map_edges_no_self_link check (source_topic_id <> target_topic_id),
  primary key (map_id, id),
  constraint map_edges_source_same_map_fk
    foreign key (map_id, source_topic_id)
    references mindmap.topics (map_id, id)
    on delete cascade
    deferrable initially deferred,
  constraint map_edges_target_same_map_fk
    foreign key (map_id, target_topic_id)
    references mindmap.topics (map_id, id)
    on delete cascade
    deferrable initially deferred
);

-- Cross-links are undirected in the canonical graph contract; reject reversed duplicates too.
create unique index if not exists map_edges_unique_undirected_idx
  on mindmap.map_edges (map_id, least(source_topic_id, target_topic_id), greatest(source_topic_id, target_topic_id), edge_type);

create index if not exists map_edges_map_source_idx on mindmap.map_edges (map_id, source_topic_id);
create index if not exists map_edges_map_target_idx on mindmap.map_edges (map_id, target_topic_id);

create table if not exists mindmap.map_revisions (
  id uuid primary key default gen_random_uuid(),
  map_id uuid not null references mindmap.maps(id) on delete cascade,
  revision integer not null check (revision > 0),
  schema_version integer not null default 1 check (schema_version > 0),
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  note text not null default '' check (length(note) <= 1000),
  unique (map_id, revision)
);

create index if not exists map_revisions_map_created_idx
  on mindmap.map_revisions (map_id, created_at desc);

create table if not exists mindmap.audit_events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references mindmap.workspaces(id) on delete cascade,
  actor_user_id uuid references auth.users(id) on delete set null,
  action text not null check (length(action) between 1 and 120),
  resource_type text not null check (length(resource_type) between 1 and 80),
  resource_id uuid,
  request_id text,
  details jsonb not null default '{}'::jsonb check (jsonb_typeof(details) = 'object'),
  created_at timestamptz not null default now()
);

create index if not exists audit_events_workspace_created_idx
  on mindmap.audit_events (workspace_id, created_at desc);

create or replace function mindmap.set_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.now();
  return new;
end;
$$;

drop trigger if exists workspaces_set_updated_at on mindmap.workspaces;
create trigger workspaces_set_updated_at before update on mindmap.workspaces
for each row execute function mindmap.set_updated_at();

drop trigger if exists maps_set_updated_at on mindmap.maps;
create trigger maps_set_updated_at before update on mindmap.maps
for each row execute function mindmap.set_updated_at();

drop trigger if exists topics_set_updated_at on mindmap.topics;
create trigger topics_set_updated_at before update on mindmap.topics
for each row execute function mindmap.set_updated_at();

-- Keep canonical identity and tenant ownership stable after record creation.
-- Mutable content is updated through domain commands; moving records between maps
-- or workspaces must use an explicit, audited transfer workflow (not direct UPDATE).
create or replace function mindmap.guard_immutable_identity()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  v_column text;
begin
  foreach v_column in array tg_argv loop
    if (to_jsonb(new) -> v_column) is distinct from (to_jsonb(old) -> v_column) then
      raise exception 'Column % is immutable for this resource', v_column
        using errcode = '23514';
    end if;
  end loop;
  return new;
end;
$$;

drop trigger if exists maps_guard_identity on mindmap.maps;
create trigger maps_guard_identity
before update on mindmap.maps
for each row execute function mindmap.guard_immutable_identity('id', 'workspace_id', 'created_by');

drop trigger if exists topics_guard_identity on mindmap.topics;
create trigger topics_guard_identity
before update on mindmap.topics
for each row execute function mindmap.guard_immutable_identity('id', 'map_id', 'created_by');

drop trigger if exists map_edges_guard_identity on mindmap.map_edges;
create trigger map_edges_guard_identity
before update on mindmap.map_edges
for each row execute function mindmap.guard_immutable_identity('id', 'map_id', 'created_by');

create or replace function mindmap.is_workspace_member(p_workspace_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from mindmap.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = (select auth.uid())
  );
$$;

create or replace function mindmap.has_workspace_role(p_workspace_id uuid, p_roles text[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from mindmap.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = (select auth.uid())
      and wm.role = any (p_roles)
  );
$$;

revoke all on function mindmap.is_workspace_member(uuid) from public, anon;
revoke all on function mindmap.has_workspace_role(uuid, text[]) from public, anon;
grant execute on function mindmap.is_workspace_member(uuid) to authenticated;
grant execute on function mindmap.has_workspace_role(uuid, text[]) to authenticated;

create or replace function mindmap.create_workspace(p_name text, p_slug text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_workspace_id uuid;
  v_name text := pg_catalog.btrim(coalesce(p_name, ''));
  v_slug text := pg_catalog.lower(pg_catalog.btrim(coalesce(p_slug, '')));
begin
  if v_user_id is null then
    raise exception 'Authentication required' using errcode = '42501';
  end if;
  if pg_catalog.length(v_name) not between 1 and 120 then
    raise exception 'Workspace name must contain 1 to 120 characters' using errcode = '22023';
  end if;
  if pg_catalog.length(v_slug) not between 1 and 80 or v_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then
    raise exception 'Workspace slug is invalid' using errcode = '22023';
  end if;

  insert into mindmap.workspaces (name, slug, created_by)
  values (v_name, v_slug, v_user_id)
  returning id into v_workspace_id;

  insert into mindmap.workspace_members (workspace_id, user_id, role)
  values (v_workspace_id, v_user_id, 'owner');

  insert into mindmap.audit_events (workspace_id, actor_user_id, action, resource_type, resource_id)
  values (v_workspace_id, v_user_id, 'workspace.created', 'workspace', v_workspace_id);

  return v_workspace_id;
end;
$$;

revoke all on function mindmap.create_workspace(text, text) from public, anon;
grant execute on function mindmap.create_workspace(text, text) to authenticated;

alter table mindmap.workspaces enable row level security;
alter table mindmap.workspace_members enable row level security;
alter table mindmap.maps enable row level security;
alter table mindmap.topics enable row level security;
alter table mindmap.map_edges enable row level security;
alter table mindmap.map_revisions enable row level security;
alter table mindmap.audit_events enable row level security;

drop policy if exists workspaces_select_member on mindmap.workspaces;
create policy workspaces_select_member on mindmap.workspaces
for select to authenticated
using (mindmap.is_workspace_member(id));

drop policy if exists workspaces_update_admin on mindmap.workspaces;
create policy workspaces_update_admin on mindmap.workspaces
for update to authenticated
using (mindmap.has_workspace_role(id, array['owner', 'admin']))
with check (mindmap.has_workspace_role(id, array['owner', 'admin']));

drop policy if exists workspace_members_select_same_workspace on mindmap.workspace_members;
create policy workspace_members_select_same_workspace on mindmap.workspace_members
for select to authenticated
using (mindmap.is_workspace_member(workspace_id));

drop policy if exists maps_select_member on mindmap.maps;
create policy maps_select_member on mindmap.maps
for select to authenticated
using (mindmap.is_workspace_member(workspace_id));

drop policy if exists maps_insert_editor on mindmap.maps;
create policy maps_insert_editor on mindmap.maps
for insert to authenticated
with check (mindmap.has_workspace_role(workspace_id, array['owner', 'admin', 'editor']) and created_by = (select auth.uid()));

drop policy if exists maps_update_editor on mindmap.maps;
create policy maps_update_editor on mindmap.maps
for update to authenticated
using (mindmap.has_workspace_role(workspace_id, array['owner', 'admin', 'editor']))
with check (mindmap.has_workspace_role(workspace_id, array['owner', 'admin', 'editor']));

drop policy if exists maps_delete_admin on mindmap.maps;
create policy maps_delete_admin on mindmap.maps
for delete to authenticated
using (mindmap.has_workspace_role(workspace_id, array['owner', 'admin']));

drop policy if exists topics_select_member on mindmap.topics;
create policy topics_select_member on mindmap.topics
for select to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.is_workspace_member(m.workspace_id)));

drop policy if exists topics_insert_editor on mindmap.topics;
create policy topics_insert_editor on mindmap.topics
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor']))
);

drop policy if exists topics_update_editor on mindmap.topics;
create policy topics_update_editor on mindmap.topics
for update to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])))
with check (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])));

drop policy if exists topics_delete_editor on mindmap.topics;
create policy topics_delete_editor on mindmap.topics
for delete to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])));

drop policy if exists map_edges_select_member on mindmap.map_edges;
create policy map_edges_select_member on mindmap.map_edges
for select to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.is_workspace_member(m.workspace_id)));

drop policy if exists map_edges_insert_editor on mindmap.map_edges;
create policy map_edges_insert_editor on mindmap.map_edges
for insert to authenticated
with check (
  created_by = (select auth.uid())
  and exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor']))
);

drop policy if exists map_edges_update_editor on mindmap.map_edges;
create policy map_edges_update_editor on mindmap.map_edges
for update to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])))
with check (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])));

drop policy if exists map_edges_delete_editor on mindmap.map_edges;
create policy map_edges_delete_editor on mindmap.map_edges
for delete to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.has_workspace_role(m.workspace_id, array['owner', 'admin', 'editor'])));

drop policy if exists map_revisions_select_member on mindmap.map_revisions;
create policy map_revisions_select_member on mindmap.map_revisions
for select to authenticated
using (exists (select 1 from mindmap.maps m where m.id = map_id and mindmap.is_workspace_member(m.workspace_id)));

-- Immutable revisions: no direct UPDATE or DELETE policy is intentionally granted.
drop policy if exists audit_events_select_admin on mindmap.audit_events;
create policy audit_events_select_admin on mindmap.audit_events
for select to authenticated
using (mindmap.has_workspace_role(workspace_id, array['owner', 'admin']));

-- No client INSERT/UPDATE/DELETE policies for audit_events.
-- The create_workspace RPC is security-definer and writes its own audit record.

revoke all on mindmap.workspaces, mindmap.workspace_members, mindmap.maps, mindmap.topics,
  mindmap.map_edges, mindmap.map_revisions, mindmap.audit_events from anon, authenticated;

grant select, update on mindmap.workspaces to authenticated;
grant select on mindmap.workspace_members to authenticated;
grant select, insert, update, delete on mindmap.maps to authenticated;
grant select, insert, update, delete on mindmap.topics to authenticated;
grant select, insert, update, delete on mindmap.map_edges to authenticated;
grant select on mindmap.map_revisions to authenticated;
grant select on mindmap.audit_events to authenticated;

commit;
