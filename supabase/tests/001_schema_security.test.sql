begin;

create extension if not exists pgtap with schema extensions;
select plan(60);

select ok(to_regnamespace('mindmap') is not null, 'MindMap Pro schema exists');
select ok(to_regnamespace('mindmap_private') is not null, 'private helper schema exists');
select ok(to_regclass('public.workspaces') is null, 'MindMap Pro does not create objects in the shared public schema');
select ok(has_schema_privilege('authenticated', 'mindmap', 'USAGE'), 'authenticated role can access the exposed MindMap schema');
select ok(not has_schema_privilege('anon', 'mindmap', 'USAGE'), 'anonymous role cannot access the MindMap schema');
select ok(not has_schema_privilege('authenticated', 'mindmap_private', 'USAGE'), 'private helper schema is not exposed to authenticated clients');
select ok(has_schema_privilege('service_role', 'mindmap', 'USAGE'), 'trusted service role can access the isolated MindMap schema');

select has_table('mindmap', 'workspaces', 'workspaces table exists');
select has_table('mindmap', 'workspace_members', 'workspace_members table exists');
select has_table('mindmap', 'maps', 'maps table exists');
select has_table('mindmap', 'topics', 'topics table exists');
select has_table('mindmap', 'map_edges', 'map_edges table exists');
select has_table('mindmap', 'map_revisions', 'map_revisions table exists');
select has_table('mindmap', 'audit_events', 'audit_events table exists');

select ok((select pg_catalog.format_type(a.atttypid, a.atttypmod) = 'text' from pg_catalog.pg_attribute a where a.attrelid = 'mindmap.topics'::regclass and a.attname = 'id' and not a.attisdropped), 'topic IDs preserve canonical string identifiers');
select ok((select pg_catalog.format_type(a.atttypid, a.atttypmod) = 'text' from pg_catalog.pg_attribute a where a.attrelid = 'mindmap.map_edges'::regclass and a.attname = 'id' and not a.attisdropped), 'cross-link IDs preserve canonical string identifiers');
select has_index('mindmap', 'topics', 'topics_one_root_per_map_idx', 'each map is limited to one root topic');
select ok((select exists (select 1 from pg_catalog.pg_constraint c where c.conrelid = 'mindmap.topics'::regclass and c.conname = 'topics_root_identity' and c.contype = 'c' and c.convalidated)), 'root topic identity check constraint is present and validated');
select has_index('mindmap', 'map_edges', 'map_edges_unique_undirected_idx', 'reversed duplicate cross-links are rejected');

select ok((select relrowsecurity from pg_class where oid = 'mindmap.workspaces'::regclass), 'RLS enabled on workspaces');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.workspace_members'::regclass), 'RLS enabled on workspace_members');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.maps'::regclass), 'RLS enabled on maps');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.topics'::regclass), 'RLS enabled on topics');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.map_edges'::regclass), 'RLS enabled on map_edges');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.map_revisions'::regclass), 'RLS enabled on map_revisions');
select ok((select relrowsecurity from pg_class where oid = 'mindmap.audit_events'::regclass), 'RLS enabled on audit_events');

select has_function('mindmap', 'is_workspace_member', array['uuid'], 'workspace membership helper exists');
select has_function('mindmap', 'has_workspace_role', array['uuid', 'text[]'], 'workspace role helper exists');
select has_function('mindmap', 'create_workspace', array['text', 'text'], 'atomic workspace creation RPC exists');
select ok(coalesce((select array_to_string(p.proconfig, ',') like '%search_path=""%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'mindmap' and p.proname = 'create_workspace' and pg_get_function_identity_arguments(p.oid) = 'p_name text, p_slug text'), false), 'create_workspace SECURITY DEFINER pins an empty search_path');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid = 'mindmap.is_workspace_member(uuid)'::regprocedure), 'is_workspace_member pins an empty search_path');
select ok((select proconfig @> array['search_path=""'] from pg_proc where oid = 'mindmap.has_workspace_role(uuid,text[])'::regprocedure), 'has_workspace_role pins an empty search_path');
select ok(not has_function_privilege('anon', 'mindmap.is_workspace_member(uuid)', 'EXECUTE'), 'anon cannot execute is_workspace_member');
select ok(not has_function_privilege('anon', 'mindmap.has_workspace_role(uuid,text[])', 'EXECUTE'), 'anon cannot execute has_workspace_role');
select ok(not has_function_privilege('anon', 'mindmap.create_workspace(text,text)', 'EXECUTE'), 'anon cannot execute create_workspace');
select ok(has_function_privilege('authenticated', 'mindmap.is_workspace_member(uuid)', 'EXECUTE'), 'authenticated can evaluate workspace membership policy');
select ok(has_function_privilege('authenticated', 'mindmap.has_workspace_role(uuid,text[])', 'EXECUTE'), 'authenticated can evaluate workspace role policy');
select ok(has_function_privilege('authenticated', 'mindmap.create_workspace(text,text)', 'EXECUTE'), 'authenticated can create a workspace through the RPC');
select has_trigger('mindmap', 'topics', 'topics_prevent_parent_cycle', 'topic hierarchy cycle guard exists');
select has_trigger('mindmap', 'workspaces', 'workspaces_guard_identity', 'workspace ID, creator and creation timestamp are immutable');
select has_function('mindmap', 'guard_immutable_identity', array[]::text[], 'immutable identity guard exists');
select has_trigger('mindmap', 'maps', 'maps_guard_identity', 'map workspace ownership cannot be reassigned');
select has_trigger('mindmap', 'topics', 'topics_guard_identity', 'topic identity and map scope cannot be reassigned');
select has_trigger('mindmap', 'map_edges', 'map_edges_guard_identity', 'cross-link identity and map scope cannot be reassigned');

select ok(not has_table_privilege('authenticated', 'mindmap.maps', 'INSERT'), 'authenticated role cannot directly insert maps');
select ok(not has_table_privilege('authenticated', 'mindmap.maps', 'UPDATE'), 'authenticated role cannot directly update maps');
select ok(not has_table_privilege('authenticated', 'mindmap.maps', 'DELETE'), 'authenticated role cannot directly delete maps');
select ok(not has_table_privilege('authenticated', 'mindmap.topics', 'INSERT'), 'authenticated role cannot directly insert topics');
select ok(not has_table_privilege('authenticated', 'mindmap.topics', 'UPDATE'), 'authenticated role cannot directly update topics');
select ok(not has_table_privilege('authenticated', 'mindmap.topics', 'DELETE'), 'authenticated role cannot directly delete topics');
select ok(not has_table_privilege('authenticated', 'mindmap.map_edges', 'INSERT'), 'authenticated role cannot directly insert cross-links');
select ok(not has_table_privilege('authenticated', 'mindmap.map_edges', 'UPDATE'), 'authenticated role cannot directly update cross-links');
select ok(not has_table_privilege('authenticated', 'mindmap.map_edges', 'DELETE'), 'authenticated role cannot directly delete cross-links');
select ok(has_table_privilege('authenticated', 'mindmap.maps', 'SELECT'), 'authenticated role retains RLS-scoped map reads');
select ok(has_table_privilege('authenticated', 'mindmap.topics', 'SELECT'), 'authenticated role retains RLS-scoped topic reads');
select ok(has_table_privilege('authenticated', 'mindmap.map_edges', 'SELECT'), 'authenticated role retains RLS-scoped cross-link reads');
select ok(not has_table_privilege('authenticated', 'mindmap.workspace_members', 'INSERT'), 'authenticated role cannot directly change membership');
select ok(not has_table_privilege('authenticated', 'mindmap.audit_events', 'INSERT'), 'authenticated role cannot directly insert audit events');
select ok(not has_table_privilege('authenticated', 'mindmap.map_revisions', 'UPDATE'), 'authenticated role cannot update revisions');
select ok(not has_table_privilege('authenticated', 'mindmap.map_revisions', 'DELETE'), 'authenticated role cannot delete revisions');

select * from finish();
rollback;
