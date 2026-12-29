begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

-- Exercise the real authenticated database role with distinct JWT subjects.
insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
 ('dddddddd-0000-4000-8000-000000000004','authenticated','authenticated','role-owner@example.test','',now(),now()),
 ('eeeeeeee-0000-4000-8000-000000000005','authenticated','authenticated','role-admin@example.test','',now(),now()),
 ('ffffffff-0000-4000-8000-000000000006','authenticated','authenticated','role-editor@example.test','',now(),now()),
 ('11111111-0000-4000-8000-000000000007','authenticated','authenticated','role-viewer@example.test','',now(),now());

-- Seed membership through the migration test's privileged database connection.
insert into mindmap.workspaces (id,name,slug,created_by)
values ('22222222-0000-4000-8000-000000000008','Role Matrix Workspace','role-matrix-workspace',
        'dddddddd-0000-4000-8000-000000000004');
insert into mindmap.workspace_members (workspace_id,user_id,role)
values
 ('22222222-0000-4000-8000-000000000008','dddddddd-0000-4000-8000-000000000004','owner'),
 ('22222222-0000-4000-8000-000000000008','eeeeeeee-0000-4000-8000-000000000005','admin'),
 ('22222222-0000-4000-8000-000000000008','ffffffff-0000-4000-8000-000000000006','editor'),
 ('22222222-0000-4000-8000-000000000008','11111111-0000-4000-8000-000000000007','viewer');

set local role authenticated;
select set_config('request.jwt.claim.sub','dddddddd-0000-4000-8000-000000000004',true);
select set_config('test.role_map_id', (
  mindmap.create_map(
    '22222222-0000-4000-8000-000000000008',
    'Role Matrix Map',
    '{"version":1,"title":"Role Matrix Map","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}}],"edges":[]}'::jsonb,
    'role-matrix-create-map'
  )->>'map_id'
),true);

-- Owner: read workspace/map and the complete audit trail.
select is((select count(*)::integer from mindmap.workspaces),1,'owner reads workspace');
select is((select count(*)::integer from mindmap.maps),1,'owner reads map');
select is((select count(*)::integer from mindmap.audit_events),1,'owner reads workspace audit trail');

-- Admin: read workspace/map and audit trail; workspace administration is allowed.
select set_config('request.jwt.claim.sub','eeeeeeee-0000-4000-8000-000000000005',true);
select is((select count(*)::integer from mindmap.workspaces),1,'admin reads workspace');
select is((select count(*)::integer from mindmap.maps),1,'admin reads map');
select is((select count(*)::integer from mindmap.audit_events),1,'admin reads audit trail');
update mindmap.workspaces set name='Role Matrix Workspace Admin Updated'
where id='22222222-0000-4000-8000-000000000008';
select is((select name from mindmap.workspaces where id='22222222-0000-4000-8000-000000000008'),
          'Role Matrix Workspace Admin Updated','admin can update workspace metadata');

-- Editor: graph visibility and mutation are allowed; audit and workspace administration are not.
select set_config('request.jwt.claim.sub','ffffffff-0000-4000-8000-000000000006',true);
select is((select count(*)::integer from mindmap.workspaces),1,'editor reads workspace');
select is((select count(*)::integer from mindmap.maps),1,'editor reads map');
select is((select count(*)::integer from mindmap.audit_events),0,'editor cannot read admin audit trail');
select lives_ok($$
  select mindmap.save_map_snapshot(
    current_setting('test.role_map_id')::uuid, 1,
    '{"version":1,"title":"Editor Saved","nodes":[{"id":"root","parentId":null,"position":{"x":1,"y":1},"data":{"label":"Editor Root"}}],"edges":[]}'::jsonb,
    'editor role test','role-matrix-editor-save'
  );
$$,'editor can save canonical graph through RPC');
update mindmap.workspaces set name='Editor Must Not Update'
where id='22222222-0000-4000-8000-000000000008';
select is((select name from mindmap.workspaces where id='22222222-0000-4000-8000-000000000008'),
          'Role Matrix Workspace Admin Updated','editor cannot update workspace metadata');

-- Viewer: read-only access; graph mutations and workspace administration are denied.
select set_config('request.jwt.claim.sub','11111111-0000-4000-8000-000000000007',true);
select is((select count(*)::integer from mindmap.workspaces),1,'viewer reads workspace');
select is((select count(*)::integer from mindmap.maps),1,'viewer reads map');
select is((select count(*)::integer from mindmap.audit_events),0,'viewer cannot read admin audit trail');
select throws_ok($$
  select mindmap.save_map_snapshot(
    current_setting('test.role_map_id')::uuid, 2,
    '{"version":1,"title":"Viewer Must Fail","nodes":[{"id":"root","parentId":null,"position":{"x":2,"y":2},"data":{"label":"Viewer Root"}}],"edges":[]}'::jsonb,
    'viewer role test','role-matrix-viewer-save'
  );
$$,'42501','FORBIDDEN','viewer cannot save canonical graph');
update mindmap.workspaces set name='Viewer Must Not Update'
where id='22222222-0000-4000-8000-000000000008';
select is((select name from mindmap.workspaces where id='22222222-0000-4000-8000-000000000008'),
          'Role Matrix Workspace Admin Updated','viewer cannot update workspace metadata');

-- The anonymous role has neither tenant table access nor privileged mutation execution.
select ok(not pg_catalog.has_table_privilege('anon','mindmap.workspaces','SELECT'),
         'anon cannot read workspaces');
select ok(not pg_catalog.has_function_privilege('anon','mindmap.create_map(uuid,text,jsonb,text)','EXECUTE'),
         'anon cannot execute authenticated create_map RPC');

select * from finish();
rollback;
