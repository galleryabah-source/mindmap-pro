begin;
create extension if not exists pgtap with schema extensions;
select plan(19);

select has_function('mindmap','create_map',array['uuid','text','jsonb','text'],'create_map RPC exists');
select has_function('mindmap','save_map_snapshot',array['uuid','integer','jsonb','text','text'],'save snapshot RPC exists');
select has_function('mindmap','restore_map_revision',array['uuid','integer','integer','text'],'restore revision RPC exists');

select ok(has_function_privilege('authenticated','mindmap.create_map(uuid,text,jsonb,text)','EXECUTE'),
  'authenticated role can invoke create_map');
select ok(not has_function_privilege('anon','mindmap.create_map(uuid,text,jsonb,text)','EXECUTE'),
  'anonymous role cannot invoke create_map');
select ok(has_function_privilege('authenticated','mindmap.save_map_snapshot(uuid,integer,jsonb,text,text)','EXECUTE'),
  'authenticated role can invoke save_map_snapshot');
select ok(not has_function_privilege('anon','mindmap.save_map_snapshot(uuid,integer,jsonb,text,text)','EXECUTE'),
  'anonymous role cannot invoke save_map_snapshot');
select ok(has_function_privilege('authenticated','mindmap.restore_map_revision(uuid,integer,integer,text)','EXECUTE'),
  'authenticated role can invoke restore_map_revision');
select ok(not has_function_privilege('anon','mindmap.restore_map_revision(uuid,integer,integer,text)','EXECUTE'),
  'anonymous role cannot invoke restore_map_revision');

select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_catalog.pg_proc where oid='mindmap.create_map(uuid,text,jsonb,text)'::regprocedure),
  'create_map is SECURITY DEFINER with an empty search_path');
select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_catalog.pg_proc where oid='mindmap.save_map_snapshot(uuid,integer,jsonb,text,text)'::regprocedure),
  'save_map_snapshot is SECURITY DEFINER with an empty search_path');
select ok((select prosecdef and proconfig @> array['search_path=""']
  from pg_catalog.pg_proc where oid='mindmap.restore_map_revision(uuid,integer,integer,text)'::regprocedure),
  'restore_map_revision is SECURITY DEFINER with an empty search_path');

select ok(not has_schema_privilege('authenticated','mindmap_private','USAGE'),
  'authenticated role cannot access private RPC helper schema');
select ok(not has_schema_privilege('anon','mindmap_private','USAGE'),
  'anonymous role cannot access private RPC helper schema');

select ok(mindmap_private.is_safe_graph_json('{"nested":{"value":[1,true,null]}}'::jsonb),
  'bounded JSON metadata is accepted');
select ok(not mindmap_private.is_safe_graph_json((
  with recursive nested(depth, value) as (
    select 0, '{}'::jsonb
    union all
    select depth + 1, pg_catalog.jsonb_build_object('a', value)
    from nested where depth < 13
  )
  select value from nested where depth = 13
)),
  'metadata deeper than the canonical depth limit is rejected');
select ok(not mindmap_private.is_safe_graph_json((select pg_catalog.jsonb_object_agg('key-' || n, n) from pg_catalog.generate_series(1,201) as series(n))),
  'objects exceeding the canonical key limit are rejected');

select is(mindmap_private.uri_component('a b/é'), 'a%20b%2F%C3%A9',
  'URI component encoding matches canonical UTF-8 percent encoding');
select is(mindmap_private.uri_component('A-z_!~*''().'), 'A-z_!~*''().',
  'URI component encoding preserves encodeURIComponent unreserved characters');
select * from finish();
rollback;
