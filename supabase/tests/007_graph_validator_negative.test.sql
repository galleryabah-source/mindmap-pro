begin;
create extension if not exists pgtap with schema extensions;
select plan(11);

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values ('dddddddd-0000-4000-8000-000000000004','authenticated','authenticated',
        'graph-validator@example.test','',now(),now());

set local role authenticated;
select set_config('request.jwt.claim.sub','dddddddd-0000-4000-8000-000000000004',true);
select set_config('test.validator_workspace',
  mindmap.create_workspace('Graph Validator Tests','graph-validator-tests')::text,true);

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Bad version',
    '{"version":2,"title":"Bad version","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}}],"edges":[]}'::jsonb,
    'invalid-version')$$,
  '22023', null, 'rejects unsupported graph schema version');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Missing root',
    '{"version":1,"title":"Missing root","nodes":[{"id":"child","parentId":"root","position":{"x":0,"y":0},"data":{"label":"Child"}}],"edges":[]}'::jsonb,
    'missing-root')$$,
  '22023', null, 'rejects graph without canonical root');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Duplicate IDs',
    '{"version":1,"title":"Duplicate IDs","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"root","parentId":null,"position":{"x":1,"y":1},"data":{"label":"Duplicate"}}],"edges":[]}'::jsonb,
    'duplicate-ids')$$,
  '22023', null, 'rejects duplicate topic identifiers');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Orphan',
    '{"version":1,"title":"Orphan","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"child","parentId":"missing","position":{"x":1,"y":1},"data":{"label":"Child"}}],"edges":[]}'::jsonb,
    'orphan-parent')$$,
  '22023', null, 'rejects references to missing parents');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Cycle',
    '{"version":1,"title":"Cycle","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"a","parentId":"b","position":{"x":1,"y":1},"data":{"label":"A"}},{"id":"b","parentId":"a","position":{"x":2,"y":2},"data":{"label":"B"}}],"edges":[]}'::jsonb,
    'hierarchy-cycle')$$,
  '22023', null, 'rejects disconnected cyclic hierarchy');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Bad position',
    '{"version":1,"title":"Bad position","nodes":[{"id":"root","parentId":null,"position":{"x":0},"data":{"label":"Root"}}],"edges":[]}'::jsonb,
    'bad-position')$$,
  '22023', null, 'rejects malformed topic coordinates');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Dangling edge',
    '{"version":1,"title":"Dangling edge","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"child","parentId":"root","position":{"x":1,"y":1},"data":{"label":"Child"}}],"edges":[{"id":"dangling","source":"root","target":"missing","type":"cross_link"}]}'::jsonb,
    'dangling-edge')$$,
  '22023', null, 'rejects cross-links with missing endpoints');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Duplicate links',
    '{"version":1,"title":"Duplicate links","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"a","parentId":"root","position":{"x":1,"y":1},"data":{"label":"A"}},{"id":"b","parentId":"root","position":{"x":2,"y":2},"data":{"label":"B"}}],"edges":[{"id":"link-one","source":"a","target":"b","type":"cross_link"},{"id":"link-two","source":"b","target":"a","type":"cross_link"}]}'::jsonb,
    'duplicate-links')$$,
  '22023', null, 'rejects duplicate undirected cross-links');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Edge ID collision',
    '{"version":1,"title":"Edge ID collision","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}},{"id":"child","parentId":"root","position":{"x":1,"y":1},"data":{"label":"Child"}}],"edges":[{"id":"hierarchy:root:child","source":"root","target":"child","type":"cross_link"}]}'::jsonb,
    'hierarchy-edge-collision')$$,
  '22023', null, 'rejects cross-link IDs colliding with generated hierarchy edges');

select throws_ok(
  $$select mindmap.create_map(current_setting('test.validator_workspace')::uuid,'Unsafe style',
    '{"version":1,"title":"Unsafe style","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"},"style":[] }],"edges":[]}'::jsonb,
    'unsafe-style')$$,
  '22023', null, 'rejects non-object node style payload');

select is((select count(*)::integer from mindmap.maps),0,
  'invalid graph requests do not leave partially created maps');

select * from finish();
rollback;
