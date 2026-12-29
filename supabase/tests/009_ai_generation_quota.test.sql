begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
 ('aaaaaaaa-1111-4111-8111-111111111111','authenticated','authenticated','ai-editor@example.test','',now(),now()),
 ('bbbbbbbb-2222-4222-8222-222222222222','authenticated','authenticated','ai-viewer@example.test','',now(),now());

insert into public.workspaces (id,name,slug,created_by)
values ('cccccccc-3333-4333-8333-333333333333','AI Quota Workspace','ai-quota-workspace',
        'aaaaaaaa-1111-4111-8111-111111111111');
insert into public.workspace_members (workspace_id,user_id,role)
values
 ('cccccccc-3333-4333-8333-333333333333','aaaaaaaa-1111-4111-8111-111111111111','editor'),
 ('cccccccc-3333-4333-8333-333333333333','bbbbbbbb-2222-4222-8222-222222222222','viewer');

set local role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-1111-4111-8111-111111111111',true);

select lives_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-quota-request-0001', 100000
  );
$$,'authorized editor reserves an AI generation request');

select throws_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-quota-request-0001', 1000
  );
$$,'23505','AI_REQUEST_DUPLICATE','idempotency key cannot be reused');

select lives_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-quota-request-0002', 100000
  );
$$,'second daily request is allowed');

select lives_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-quota-request-0003', 100000
  );
$$,'third daily request is allowed at the character ceiling');

select throws_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-quota-request-0004', 1
  );
$$,'P0001','AI_QUOTA_EXCEEDED','fourth daily request is blocked atomically');

select lives_ok($$
  select public.complete_ai_generation_request(
    'ai-quota-request-0001','succeeded','vercel-ai-gateway','provider/model',1200,900,null
  );
$$,'request completion records provider metadata and token usage');

select throws_ok($$
  select public.complete_ai_generation_request(
    'ai-quota-request-0001','succeeded','vercel-ai-gateway','provider/model',1200,900,null
  );
$$,'P0002','AI_REQUEST_NOT_PENDING','completed request cannot be finalized twice');

select set_config('request.jwt.claim.sub','bbbbbbbb-2222-4222-8222-222222222222',true);
select throws_ok($$
  select public.reserve_ai_generation_request(
    'cccccccc-3333-4333-8333-333333333333',
    'ai-viewer-request-0001', 100
  );
$$,'42501','FORBIDDEN','viewer cannot reserve AI generation');

select ok(not pg_catalog.has_table_privilege('authenticated','public.ai_generation_requests','SELECT'),
         'authenticated clients cannot read the AI usage ledger directly');

select * from finish();
rollback;
