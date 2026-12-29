begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

select has_table('mindmap_private', 'signup_intents',
  'private durable signup intent ledger exists');
select has_function('mindmap_private', 'claim_signup_intent',
  array['uuid','text','text','text','integer'], 'service-side intent claim function exists');
select has_trigger('auth', 'users', 'mindmap_bind_signup_intent',
  'MindMap-only Auth intent binding trigger exists');
select ok(pg_catalog.has_schema_privilege('service_role', 'mindmap_private', 'USAGE'),
  'service_role has schema usage only to invoke the controlled RPC');
select ok(pg_catalog.has_function_privilege(
  'service_role',
  'mindmap_private.claim_signup_intent(uuid,text,text,text,integer)',
  'EXECUTE'
), 'service_role can claim signup intents');
select ok(not pg_catalog.has_function_privilege(
  'authenticated',
  'mindmap_private.claim_signup_intent(uuid,text,text,text,integer)',
  'EXECUTE'
), 'authenticated cannot claim signup intents');
select ok(not pg_catalog.has_table_privilege(
  'service_role', 'mindmap_private.signup_intents', 'SELECT'
), 'service_role has no direct ledger table read access');

set local role service_role;

select is(
  mindmap_private.claim_signup_intent(
    '10000000-0000-4000-8000-000000000001',
    repeat('a',64), repeat('b',64), repeat('c',64), 1800
  )->>'kind',
  'claimed',
  'first request atomically claims an intent'
);

select is(
  mindmap_private.claim_signup_intent(
    '10000000-0000-4000-8000-000000000002',
    repeat('a',64), repeat('d',64), repeat('e',64), 1800
  )->>'kind',
  'already_active',
  'second request for same email cannot claim a second active intent'
);

reset role;

insert into auth.users (
  id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data,
  created_at, updated_at
) values (
  '20000000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'intent-bound@example.test', '',
  '{}'::jsonb,
  jsonb_build_object(
    'app_context','mindmap-pro',
    'mindmap_signup_intent_id','10000000-0000-4000-8000-000000000001',
    'mindmap_signup_email_digest',repeat('a',64)
  ),
  now(), now()
);

select is(
  (select auth_user_id from mindmap_private.signup_intents
   where id = '10000000-0000-4000-8000-000000000001'),
  '20000000-0000-4000-8000-000000000001'::uuid,
  'trusted Auth insert binds the exact user ID to the intent'
);
select is(
  (select state from mindmap_private.signup_intents
   where id = '10000000-0000-4000-8000-000000000001'),
  'identity_created',
  'successful binding advances the intent state'
);

select throws_ok($$
  insert into auth.users (
    id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data,
    created_at, updated_at
  ) values (
    '20000000-0000-4000-8000-000000000002',
    'authenticated', 'authenticated', 'mismatch@example.test', '',
    '{}'::jsonb,
    jsonb_build_object(
      'app_context','mindmap-pro',
      'mindmap_signup_intent_id','10000000-0000-4000-8000-000000000001',
      'mindmap_signup_email_digest',repeat('f',64)
    ),
    now(), now()
  )
$$, '23514', 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED',
  'mismatched digest is rejected');

select is(
  (select count(*)::integer from auth.users
   where id = '20000000-0000-4000-8000-000000000002'),
  0,
  'rejected Auth insert is rolled back with no orphan identity'
);

select throws_ok($$
  insert into auth.users (
    id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data,
    created_at, updated_at
  ) values (
    '20000000-0000-4000-8000-000000000003',
    'authenticated', 'authenticated', 'duplicate-bind@example.test', '',
    '{}'::jsonb,
    jsonb_build_object(
      'app_context','mindmap-pro',
      'mindmap_signup_intent_id','10000000-0000-4000-8000-000000000001',
      'mindmap_signup_email_digest',repeat('a',64)
    ),
    now(), now()
  )
$$, '23514', 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED',
  'already-bound intent cannot be attached to a second Auth identity');

select is(
  (select count(*)::integer from auth.users
   where id = '20000000-0000-4000-8000-000000000003'),
  0,
  'duplicate binding rejection rolls back second Auth identity'
);

select * from finish();
rollback;
