begin;
create extension if not exists pgtap with schema extensions;
select plan(26);

-- Two independent tenants plus an authenticated outsider.
insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
 ('aaaaaaaa-0000-4000-8000-000000000001','authenticated','authenticated','tenant-a@example.test','',now(),now()),
 ('bbbbbbbb-0000-4000-8000-000000000002','authenticated','authenticated','tenant-b@example.test','',now(),now()),
 ('cccccccc-0000-4000-8000-000000000003','authenticated','authenticated','tenant-outsider@example.test','',now(),now());

set local role authenticated;

-- Tenant A creates its workspace and canonical graph through the supported RPCs.
select set_config('request.jwt.claim.sub','aaaaaaaa-0000-4000-8000-000000000001',true);
select set_config('test.workspace_a',
  mindmap.create_workspace('Tenant A Workspace','tenant-a-workspace')::text,true);
select set_config('test.map_a',
  (mindmap.create_map(
    current_setting('test.workspace_a')::uuid,
    'Tenant A Map',
    '{"version":1,"title":"Tenant A Map","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root A"}},{"id":"a","parentId":"root","position":{"x":10,"y":10},"data":{"label":"A"}},{"id":"b","parentId":"root","position":{"x":20,"y":20},"data":{"label":"B"}}],"edges":[{"id":"tenant-a-link","source":"a","target":"b","type":"cross_link"}]}'::jsonb,
    'tenant-a-create-map'
  ) ->> 'map_id'),true);

-- Tenant B creates a separate workspace and graph.
select set_config('request.jwt.claim.sub','bbbbbbbb-0000-4000-8000-000000000002',true);
select set_config('test.workspace_b',
  mindmap.create_workspace('Tenant B Workspace','tenant-b-workspace')::text,true);
select set_config('test.map_b',
  (mindmap.create_map(
    current_setting('test.workspace_b')::uuid,
    'Tenant B Map',
    '{"version":1,"title":"Tenant B Map","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root B"}},{"id":"a","parentId":"root","position":{"x":10,"y":10},"data":{"label":"A"}},{"id":"b","parentId":"root","position":{"x":20,"y":20},"data":{"label":"B"}}],"edges":[{"id":"tenant-b-link","source":"a","target":"b","type":"cross_link"}]}'::jsonb,
    'tenant-b-create-map'
  ) ->> 'map_id'),true);

-- Tenant A must see only its own rows across every tenant-owned resource.
select set_config('request.jwt.claim.sub','aaaaaaaa-0000-4000-8000-000000000001',true);
select is((select count(*)::integer from mindmap.workspaces),1,'tenant A sees only its workspace');
select is((select count(*)::integer from mindmap.workspace_members),1,'tenant A sees only its membership');
select is((select count(*)::integer from mindmap.maps),1,'tenant A sees only its map');
select is((select count(*)::integer from mindmap.topics),3,'tenant A sees only its three topics');
select is((select count(*)::integer from mindmap.map_edges),1,'tenant A sees only its cross-link');
select is((select count(*)::integer from mindmap.map_revisions),1,'tenant A sees only its immutable revision');
select is((select count(*)::integer from mindmap.audit_events),2,'tenant A sees only its workspace and map audit events');

-- Tenant B must see only its own rows, not Tenant A's data.
select set_config('request.jwt.claim.sub','bbbbbbbb-0000-4000-8000-000000000002',true);
select is((select count(*)::integer from mindmap.workspaces),1,'tenant B sees only its workspace');
select is((select count(*)::integer from mindmap.workspace_members),1,'tenant B sees only its membership');
select is((select count(*)::integer from mindmap.maps),1,'tenant B sees only its map');
select is((select count(*)::integer from mindmap.topics),3,'tenant B sees only its three topics');
select is((select count(*)::integer from mindmap.map_edges),1,'tenant B sees only its cross-link');
select is((select count(*)::integer from mindmap.map_revisions),1,'tenant B sees only its immutable revision');
select is((select count(*)::integer from mindmap.audit_events),2,'tenant B sees only its workspace and map audit events');

-- An authenticated non-member must not enumerate either tenant.
select set_config('request.jwt.claim.sub','cccccccc-0000-4000-8000-000000000003',true);
select is((select count(*)::integer from mindmap.workspaces),0,'outsider sees no workspaces');
select is((select count(*)::integer from mindmap.workspace_members),0,'outsider sees no memberships');
select is((select count(*)::integer from mindmap.maps),0,'outsider sees no maps');
select is((select count(*)::integer from mindmap.topics),0,'outsider sees no topics');
select is((select count(*)::integer from mindmap.map_edges),0,'outsider sees no cross-links');
select is((select count(*)::integer from mindmap.map_revisions),0,'outsider sees no revisions');
select is((select count(*)::integer from mindmap.audit_events),0,'outsider sees no audit events');

-- Browser clients may read through RLS but cannot bypass the RPC lifecycle with direct writes.
select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.maps','INSERT'),
  'authenticated clients cannot directly insert maps');
select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.topics','INSERT'),
  'authenticated clients cannot directly insert topics');
select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.map_edges','INSERT'),
  'authenticated clients cannot directly insert cross-links');
select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.map_revisions','INSERT'),
  'authenticated clients cannot forge immutable revisions');
select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.audit_events','INSERT'),
  'authenticated clients cannot forge audit events');

select * from finish();
rollback;
