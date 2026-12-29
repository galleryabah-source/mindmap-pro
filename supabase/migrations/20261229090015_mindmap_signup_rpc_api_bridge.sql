-- PostgREST-facing service-role RPC bridge.
-- The private schema stays out of exposed API schemas; only narrow wrappers live in mindmap.
begin;

create or replace function mindmap.claim_signup_intent(
  p_intent_id uuid,
  p_email_digest text,
  p_request_key_digest text,
  p_lease_token_hash text,
  p_ttl_seconds integer default 1800
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select mindmap_private.claim_signup_intent(
    p_intent_id,p_email_digest,p_request_key_digest,p_lease_token_hash,p_ttl_seconds
  );
$function$;

create or replace function mindmap.enqueue_signup_confirmation(
  p_intent_id uuid,
  p_lease_token_hash text,
  p_outbox_id uuid
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select mindmap_private.enqueue_signup_confirmation(p_intent_id,p_lease_token_hash,p_outbox_id);
$function$;

create or replace function mindmap.claim_signup_confirmation(
  p_lease_token_hash text,
  p_lease_seconds integer default 120
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select mindmap_private.claim_signup_confirmation(p_lease_token_hash,p_lease_seconds);
$function$;

create or replace function mindmap.finish_signup_confirmation(
  p_outbox_id uuid,
  p_lease_token_hash text,
  p_outcome text,
  p_provider_message_id text default null,
  p_failure_code text default null,
  p_retry_after_seconds integer default 60
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select mindmap_private.finish_signup_confirmation(
    p_outbox_id,p_lease_token_hash,p_outcome,p_provider_message_id,p_failure_code,p_retry_after_seconds
  );
$function$;

create or replace function mindmap.resolve_unknown_signup_confirmation(
  p_outbox_id uuid,
  p_resolution text,
  p_evidence_code text
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select mindmap_private.resolve_unknown_signup_confirmation(p_outbox_id,p_resolution,p_evidence_code);
$function$;

revoke all on function mindmap.claim_signup_intent(uuid,text,text,text,integer) from public,anon,authenticated;
revoke all on function mindmap.enqueue_signup_confirmation(uuid,text,uuid) from public,anon,authenticated;
revoke all on function mindmap.claim_signup_confirmation(text,integer) from public,anon,authenticated;
revoke all on function mindmap.finish_signup_confirmation(uuid,text,text,text,text,integer) from public,anon,authenticated;
revoke all on function mindmap.resolve_unknown_signup_confirmation(uuid,text,text) from public,anon,authenticated;

grant execute on function mindmap.claim_signup_intent(uuid,text,text,text,integer) to service_role;
grant execute on function mindmap.enqueue_signup_confirmation(uuid,text,uuid) to service_role;
grant execute on function mindmap.claim_signup_confirmation(text,integer) to service_role;
grant execute on function mindmap.finish_signup_confirmation(uuid,text,text,text,text,integer) to service_role;
grant execute on function mindmap.resolve_unknown_signup_confirmation(uuid,text,text) to service_role;

comment on function mindmap.claim_signup_intent(uuid,text,text,text,integer) is
  'Narrow PostgREST service-role bridge to the private signup intent claim routine.';
comment on function mindmap.claim_signup_confirmation(text,integer) is
  'Narrow PostgREST service-role bridge to the private confirmation worker claim routine.';
commit;
