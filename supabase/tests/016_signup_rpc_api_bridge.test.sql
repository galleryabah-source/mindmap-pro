begin;
create extension if not exists pgtap with schema extensions;
select plan(15);

select has_function('mindmap','claim_signup_intent',array['uuid','text','text','text','integer'],
  'PostgREST claim-intent bridge exists in exposed MindMap schema');
select has_function('mindmap','enqueue_signup_confirmation',array['uuid','text','uuid'],
  'PostgREST outbox enqueue bridge exists');
select has_function('mindmap','claim_signup_confirmation',array['text','integer'],
  'PostgREST worker-claim bridge exists');
select has_function('mindmap','finish_signup_confirmation',array['uuid','text','text','text','text','integer'],
  'PostgREST worker-outcome bridge exists');
select has_function('mindmap','resolve_unknown_signup_confirmation',array['uuid','text','text'],
  'PostgREST ambiguity-resolution bridge exists');

select ok(pg_catalog.has_function_privilege('service_role',
  'mindmap.claim_signup_intent(uuid,text,text,text,integer)','EXECUTE'),'service_role can claim intents through exposed schema');
select ok(pg_catalog.has_function_privilege('service_role',
  'mindmap.enqueue_signup_confirmation(uuid,text,uuid)','EXECUTE'),'service_role can enqueue through exposed schema');
select ok(pg_catalog.has_function_privilege('service_role',
  'mindmap.claim_signup_confirmation(text,integer)','EXECUTE'),'service_role can claim delivery through exposed schema');
select ok(pg_catalog.has_function_privilege('service_role',
  'mindmap.finish_signup_confirmation(uuid,text,text,text,text,integer)','EXECUTE'),'service_role can finish delivery through exposed schema');
select ok(pg_catalog.has_function_privilege('service_role',
  'mindmap.resolve_unknown_signup_confirmation(uuid,text,text)','EXECUTE'),'service_role can reconcile delivery through exposed schema');

select ok(not pg_catalog.has_function_privilege('authenticated',
  'mindmap.claim_signup_intent(uuid,text,text,text,integer)','EXECUTE'),'authenticated cannot claim intents');
select ok(not pg_catalog.has_function_privilege('anon',
  'mindmap.claim_signup_intent(uuid,text,text,text,integer)','EXECUTE'),'anonymous cannot claim intents');
select ok(not pg_catalog.has_function_privilege('authenticated',
  'mindmap.claim_signup_confirmation(text,integer)','EXECUTE'),'authenticated cannot claim worker deliveries');
select ok(not pg_catalog.has_function_privilege('anon',
  'mindmap.finish_signup_confirmation(uuid,text,text,text,text,integer)','EXECUTE'),'anonymous cannot record provider outcomes');
select ok(not pg_catalog.has_function_privilege('authenticated',
  'mindmap.resolve_unknown_signup_confirmation(uuid,text,text)','EXECUTE'),'authenticated cannot resolve ambiguous deliveries');

select * from finish();
rollback;
