begin;
create extension if not exists pgtap with schema extensions;
select plan(31);

select has_table('mindmap_private','signup_delivery_outbox','private confirmation outbox exists');
select has_function('mindmap_private','enqueue_signup_confirmation',array['uuid','text','uuid'],'atomic enqueue RPC exists');
select has_function('mindmap_private','claim_signup_confirmation',array['text','integer'],'leased worker claim RPC exists');
select has_function('mindmap_private','finish_signup_confirmation',array['uuid','text','text','text','text','integer'],'worker outcome RPC exists');
select has_function('mindmap_private','resolve_unknown_signup_confirmation',array['uuid','text','text'],'ambiguous delivery reconciliation RPC exists');
select ok(pg_catalog.has_function_privilege('service_role','mindmap_private.enqueue_signup_confirmation(uuid,text,uuid)','EXECUTE'),'service_role can enqueue delivery');
select ok(pg_catalog.has_function_privilege('service_role','mindmap_private.claim_signup_confirmation(text,integer)','EXECUTE'),'service_role can claim delivery');
select ok(not pg_catalog.has_function_privilege('authenticated','mindmap_private.claim_signup_confirmation(text,integer)','EXECUTE'),'authenticated cannot claim delivery');
select ok(not pg_catalog.has_table_privilege('service_role','mindmap_private.signup_delivery_outbox','SELECT'),'service_role has no direct outbox table read access');

insert into mindmap_private.signup_intents
  (id,email_digest,request_key_digest,lease_token_hash,state,expires_at)
values
  ('30000000-0000-4000-8000-000000000001',repeat('1',64),repeat('2',64),repeat('3',64),'reserved',now()+interval '30 minutes'),
  ('30000000-0000-4000-8000-000000000002',repeat('4',64),repeat('5',64),repeat('6',64),'reserved',now()+interval '30 minutes');

insert into auth.users (id,aud,role,email,encrypted_password,raw_user_meta_data,raw_app_meta_data,created_at,updated_at)
values
  ('40000000-0000-4000-8000-000000000001','authenticated','authenticated','outbox-one@example.test','','{}'::jsonb,'{}'::jsonb,now(),now()),
  ('40000000-0000-4000-8000-000000000002','authenticated','authenticated','outbox-two@example.test','','{}'::jsonb,'{}'::jsonb,now(),now());

update mindmap_private.signup_intents set auth_user_id='40000000-0000-4000-8000-000000000001',state='identity_created',lease_expires_at=now()+interval '5 minutes'
where id='30000000-0000-4000-8000-000000000001';
update mindmap_private.signup_intents set auth_user_id='40000000-0000-4000-8000-000000000002',state='identity_created',lease_expires_at=now()+interval '5 minutes'
where id='30000000-0000-4000-8000-000000000002';

set local role service_role;
select is(
  mindmap_private.enqueue_signup_confirmation('30000000-0000-4000-8000-000000000001',repeat('3',64),'50000000-0000-4000-8000-000000000001')->>'kind',
  'enqueued','identity binding and lease permit atomic outbox enqueue'
);
select is(
  mindmap_private.enqueue_signup_confirmation('30000000-0000-4000-8000-000000000001',repeat('3',64),'50000000-0000-4000-8000-000000000002')->>'kind',
  'enqueued','duplicate enqueue returns the existing outbox item'
);
select is(
  mindmap_private.claim_signup_confirmation(repeat('a',64),120)->>'auth_user_id',
  '40000000-0000-4000-8000-000000000001','worker claim returns the exact bound Auth identity'
);
reset role;
select is(
  (select auth_user_id::text from mindmap_private.signup_intents
   where id='30000000-0000-4000-8000-000000000001'),
  '40000000-0000-4000-8000-000000000001',
  'claimed outbox is linked to the expected Auth identity'
);
set local role service_role;
select throws_ok($$
  select mindmap_private.finish_signup_confirmation(
    '50000000-0000-4000-8000-000000000001',repeat('b',64),'accepted',null,null,60
  )
$$,'23514','SIGNUP_DELIVERY_LEASE_REJECTED','stale or incorrect worker lease cannot finish delivery');
select is(
  mindmap_private.finish_signup_confirmation(
    '50000000-0000-4000-8000-000000000001',repeat('a',64),'accepted','provider-msg-1',null,60
  )->>'kind',
  'sent','definitive provider acceptance marks delivery sent'
);
reset role;

select is((select state from mindmap_private.signup_delivery_outbox
  where id='50000000-0000-4000-8000-000000000001'),'sent','accepted delivery is durably sent');
select is((select state from mindmap_private.signup_intents
  where id='30000000-0000-4000-8000-000000000001'),'sent','intent mirrors the terminal delivery state');

set local role service_role;
select is(
  mindmap_private.enqueue_signup_confirmation('30000000-0000-4000-8000-000000000002',repeat('6',64),'50000000-0000-4000-8000-000000000003')->>'kind',
  'enqueued','second identity can enqueue its own confirmation'
);
select is(
  mindmap_private.claim_signup_confirmation(repeat('c',64),30)->>'kind',
  'claimed','worker can claim the second delivery'
);
reset role;

update mindmap_private.signup_delivery_outbox
set lease_expires_at=now()-interval '1 second'
where id='50000000-0000-4000-8000-000000000003';

set local role service_role;
select is(
  mindmap_private.claim_signup_confirmation(repeat('d',64),30)->>'kind',
  'empty','expired sending lease is not automatically retried'
);
select is(
  mindmap_private.resolve_unknown_signup_confirmation('50000000-0000-4000-8000-000000000003','not_accepted','provider_absence_confirmed')->>'kind',
  'pending','only explicit reconciliation can return ambiguous delivery to pending'
);
select is(
  mindmap_private.claim_signup_confirmation(repeat('e',64),30)->>'kind',
  'claimed','reconciled safe retry can be claimed'
);
select is(
  mindmap_private.finish_signup_confirmation(
    '50000000-0000-4000-8000-000000000003',repeat('e',64),'retryable',null,'TEMPORARY_PROVIDER_REJECTION',60
  )->>'kind',
  'pending','definitive retryable rejection schedules a bounded retry'
);
reset role;

select is((select state from mindmap_private.signup_delivery_outbox
  where id='50000000-0000-4000-8000-000000000003'),'pending','retryable outcome returns delivery to pending');
select is((select state from mindmap_private.signup_intents
  where id='30000000-0000-4000-8000-000000000002'),'delivery_pending','intent state follows retryable delivery outcome');
select is((select attempt_count from mindmap_private.signup_delivery_outbox
  where id='50000000-0000-4000-8000-000000000003'),2,'attempt count increments on each worker claim');
select is((select count(*)::integer from mindmap_private.signup_delivery_outbox
  where signup_intent_id='30000000-0000-4000-8000-000000000001'),1,'unique intent-purpose constraint prevents duplicate outbox rows');
select is((select count(*)::integer from mindmap_private.signup_delivery_outbox
  where state='delivery_unknown'),0,'reconciled delivery no longer remains ambiguous');
select ok(not pg_catalog.has_function_privilege('anon','mindmap_private.resolve_unknown_signup_confirmation(uuid,text,text)','EXECUTE'),'anonymous role cannot resolve provider outcomes');

-- Exhausted attempts must not violate the pending-attempt constraint during
-- operator reconciliation. Even confirmed provider absence requires manual review.
update mindmap_private.signup_delivery_outbox
set state='delivery_unknown', attempt_count=12
where id='50000000-0000-4000-8000-000000000003';
update mindmap_private.signup_intents
set state='delivery_unknown'
where id='30000000-0000-4000-8000-000000000002';
set local role service_role;
select is(
  mindmap_private.resolve_unknown_signup_confirmation(
    '50000000-0000-4000-8000-000000000003','not_accepted','provider_absence_confirmed'
  )->>'kind',
  'manual_review','exhausted delivery cannot re-enter pending even after provider absence evidence'
);
reset role;
select is(
  (select state from mindmap_private.signup_delivery_outbox
   where id='50000000-0000-4000-8000-000000000003'),
  'manual_review','exhausted delivery remains in manual review'
);

select * from finish();
rollback;
