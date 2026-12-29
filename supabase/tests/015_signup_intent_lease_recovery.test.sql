begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select has_column('mindmap_private','signup_intents','lease_expires_at',
  'signup intent has a separate short claim lease expiry');
select has_function('mindmap_private','claim_signup_intent',
  array['uuid','text','text','text','integer'],'intent claim RPC supports lease recovery');
select ok(pg_catalog.has_function_privilege(
  'service_role','mindmap_private.claim_signup_intent(uuid,text,text,text,integer)','EXECUTE'
),'service_role can reclaim expired intent leases');
select ok(not pg_catalog.has_function_privilege(
  'authenticated','mindmap_private.claim_signup_intent(uuid,text,text,text,integer)','EXECUTE'
),'authenticated cannot reclaim intent leases');

insert into mindmap_private.signup_intents
  (id,email_digest,request_key_digest,lease_token_hash,lease_expires_at,state,expires_at)
values
  ('60000000-0000-4000-8000-000000000001',repeat('1',64),repeat('2',64),repeat('3',64),
   now()-interval '1 minute','reserved',now()+interval '20 minutes'),
  ('60000000-0000-4000-8000-000000000002',repeat('4',64),repeat('5',64),repeat('6',64),
   now()-interval '1 minute','reserved',now()+interval '20 minutes');

insert into auth.users (id,aud,role,email,encrypted_password,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
values ('70000000-0000-4000-8000-000000000002','authenticated','authenticated',
  'recover-bound@example.test','','{}'::jsonb,'{}'::jsonb,now(),now());

update mindmap_private.signup_intents
set auth_user_id='70000000-0000-4000-8000-000000000002',state='identity_created'
where id='60000000-0000-4000-8000-000000000002';

set local role service_role;
select is(
  mindmap_private.claim_signup_intent(
    '60000000-0000-4000-8000-000000000099',repeat('1',64),repeat('2',64),repeat('a',64),1800
  )->>'kind',
  'claimed','expired reserved intent lease can be reclaimed'
);
select is(
  mindmap_private.claim_signup_intent(
    '60000000-0000-4000-8000-000000000098',repeat('1',64),repeat('9',64),repeat('b',64),1800
  )->>'kind',
  'already_active','a live reclaimed lease blocks a competing request'
);
select is(
  mindmap_private.claim_signup_intent(
    '60000000-0000-4000-8000-000000000097',repeat('4',64),repeat('5',64),repeat('c',64),1800
  )->>'auth_user_id',
  '70000000-0000-4000-8000-000000000002','expired identity-created lease resumes the exact bound Auth identity'
);
reset role;

select is((select lease_token_hash from mindmap_private.signup_intents
  where id='60000000-0000-4000-8000-000000000001'),repeat('a',64),
  'reclaim rotates the stored lease token digest');
select ok((select lease_expires_at > now() from mindmap_private.signup_intents
  where id='60000000-0000-4000-8000-000000000002'),
  'identity recovery receives a fresh bounded lease');
select is((select state from mindmap_private.signup_intents
  where id='60000000-0000-4000-8000-000000000002'),'identity_created',
  'identity recovery does not create a second Auth identity');

select * from finish();
rollback;
