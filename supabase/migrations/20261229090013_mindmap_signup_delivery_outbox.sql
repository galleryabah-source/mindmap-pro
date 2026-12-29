-- Durable confirmation-delivery outbox for trusted MindMap signup.
-- Isolated branch/CI only. Do not apply to hosted Supabase.
begin;

create table if not exists mindmap_private.signup_delivery_outbox (
  id uuid primary key,
  signup_intent_id uuid not null references mindmap_private.signup_intents(id) on delete cascade,
  purpose text not null default 'email_confirmation' check (purpose = 'email_confirmation'),
  state text not null default 'pending'
    check (state in ('pending','sending','sent','delivery_unknown','failed_permanent','manual_review')),
  attempt_count integer not null default 0 check (attempt_count between 0 and 12),
  next_attempt_at timestamptz not null default pg_catalog.now(),
  lease_token_hash text check (lease_token_hash is null or lease_token_hash ~ '^[0-9a-f]{64}$'),
  lease_expires_at timestamptz,
  provider_message_id text,
  failure_code text check (failure_code is null or length(failure_code) <= 80),
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  sent_at timestamptz,
  constraint signup_delivery_outbox_lease_state_check check (
    (state = 'sending' and lease_token_hash is not null and lease_expires_at is not null)
    or (state <> 'sending' and lease_token_hash is null and lease_expires_at is null)
  ),
  constraint signup_delivery_outbox_sent_check check (
    (state = 'sent' and sent_at is not null)
    or (state <> 'sent' and sent_at is null)
  ),
  constraint signup_delivery_outbox_attempt_limit check (
    state <> 'pending' or attempt_count < 12
  ),
  unique (signup_intent_id, purpose)
);

create index if not exists signup_delivery_outbox_due_idx
  on mindmap_private.signup_delivery_outbox (next_attempt_at, created_at)
  where state = 'pending';

alter table mindmap_private.signup_delivery_outbox enable row level security;
revoke all on mindmap_private.signup_delivery_outbox from public, anon, authenticated, service_role;

create or replace function mindmap_private.enqueue_signup_confirmation(
  p_intent_id uuid,
  p_lease_token_hash text,
  p_outbox_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_intent mindmap_private.signup_intents%rowtype;
  v_outbox_id uuid;
begin
  if p_intent_id is null or p_outbox_id is null
    or p_lease_token_hash is null or p_lease_token_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_SIGNUP_DELIVERY_ENQUEUE' using errcode = '22023';
  end if;

  -- Keep lock order consistent with worker completion: outbox row, then intent.
  perform 1
  from mindmap_private.signup_delivery_outbox
  where signup_intent_id = p_intent_id and purpose = 'email_confirmation'
  for update;

  select * into v_intent
  from mindmap_private.signup_intents
  where id = p_intent_id
  for update;

  if not found or v_intent.auth_user_id is null then
    raise exception 'SIGNUP_DELIVERY_ENQUEUE_REJECTED' using errcode = '23514';
  end if;

  -- A committed enqueue is idempotent even after the short identity lease is released.
  if v_intent.state = 'delivery_pending' then
    select id into v_outbox_id
    from mindmap_private.signup_delivery_outbox
    where signup_intent_id = p_intent_id and purpose = 'email_confirmation';
    if found then
      return pg_catalog.jsonb_build_object('kind','enqueued','outbox_id',v_outbox_id);
    end if;
  end if;

  if v_intent.state <> 'identity_created'
    or v_intent.lease_token_hash <> p_lease_token_hash
    or v_intent.lease_expires_at is null
    or v_intent.lease_expires_at <= pg_catalog.now() then
    raise exception 'SIGNUP_DELIVERY_ENQUEUE_REJECTED' using errcode = '23514';
  end if;

  insert into mindmap_private.signup_delivery_outbox (id, signup_intent_id)
  values (p_outbox_id, p_intent_id)
  on conflict (signup_intent_id, purpose) do nothing;

  select id into v_outbox_id
  from mindmap_private.signup_delivery_outbox
  where signup_intent_id = p_intent_id and purpose = 'email_confirmation';

  update mindmap_private.signup_intents
  set state = 'delivery_pending', lease_expires_at = null, updated_at = pg_catalog.now()
  where id = p_intent_id and state = 'identity_created';

  return pg_catalog.jsonb_build_object('kind','enqueued','outbox_id',v_outbox_id);
end;
$function$;

create or replace function mindmap_private.claim_signup_confirmation(
  p_lease_token_hash text,
  p_lease_seconds integer default 120
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item mindmap_private.signup_delivery_outbox%rowtype;
  v_auth_user_id uuid;
begin
  if p_lease_token_hash is null or p_lease_token_hash !~ '^[0-9a-f]{64}$'
    or p_lease_seconds is null or p_lease_seconds not between 30 and 900 then
    raise exception 'INVALID_SIGNUP_DELIVERY_LEASE' using errcode = '22023';
  end if;

  -- An expired send is ambiguous. Never silently put it back into pending.
  update mindmap_private.signup_delivery_outbox
  set state = 'delivery_unknown', lease_token_hash = null, lease_expires_at = null,
      failure_code = 'WORKER_LEASE_EXPIRED', updated_at = pg_catalog.now()
  where state = 'sending' and lease_expires_at <= pg_catalog.now();

  update mindmap_private.signup_intents i
  set state = 'delivery_unknown', updated_at = pg_catalog.now()
  from mindmap_private.signup_delivery_outbox o
  where o.signup_intent_id = i.id and o.state = 'delivery_unknown'
    and i.state = 'sending';

  select o.* into v_item
  from mindmap_private.signup_delivery_outbox o
  join mindmap_private.signup_intents i on i.id = o.signup_intent_id
  where o.state = 'pending' and o.next_attempt_at <= pg_catalog.now()
    and o.attempt_count < 12
    and i.state = 'delivery_pending' and i.auth_user_id is not null
  order by o.next_attempt_at, o.created_at
  limit 1
  for update of o skip locked;

  if not found then
    return pg_catalog.jsonb_build_object('kind','empty');
  end if;

  select i.auth_user_id into v_auth_user_id
  from mindmap_private.signup_intents i
  where i.id = v_item.signup_intent_id;

  update mindmap_private.signup_delivery_outbox
  set state = 'sending', attempt_count = attempt_count + 1,
      lease_token_hash = p_lease_token_hash,
      lease_expires_at = pg_catalog.now() + pg_catalog.make_interval(secs => p_lease_seconds),
      updated_at = pg_catalog.now()
  where id = v_item.id;

  update mindmap_private.signup_intents
  set state = 'sending', updated_at = pg_catalog.now()
  where id = v_item.signup_intent_id and state = 'delivery_pending';

  return pg_catalog.jsonb_build_object(
    'kind','claimed','outbox_id',v_item.id,'intent_id',v_item.signup_intent_id,
    'auth_user_id',v_auth_user_id,'attempt',v_item.attempt_count + 1
  );
end;
$function$;

create or replace function mindmap_private.finish_signup_confirmation(
  p_outbox_id uuid,
  p_lease_token_hash text,
  p_outcome text,
  p_provider_message_id text default null,
  p_failure_code text default null,
  p_retry_after_seconds integer default 60
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item mindmap_private.signup_delivery_outbox%rowtype;
  v_next text;
begin
  if p_outbox_id is null or p_lease_token_hash is null
    or p_lease_token_hash !~ '^[0-9a-f]{64}$'
    or p_outcome is null or p_outcome not in ('accepted','retryable','permanent','ambiguous')
    or p_retry_after_seconds is null or p_retry_after_seconds not between 1 and 86400
    or (p_provider_message_id is not null and length(p_provider_message_id) > 200)
    or (p_failure_code is not null and length(p_failure_code) > 80) then
    raise exception 'INVALID_SIGNUP_DELIVERY_OUTCOME' using errcode = '22023';
  end if;

  select * into v_item
  from mindmap_private.signup_delivery_outbox
  where id = p_outbox_id
  for update;

  if not found or v_item.state <> 'sending'
    or v_item.lease_token_hash <> p_lease_token_hash
    or v_item.lease_expires_at <= pg_catalog.now() then
    raise exception 'SIGNUP_DELIVERY_LEASE_REJECTED' using errcode = '23514';
  end if;

  v_next := case p_outcome
    when 'accepted' then 'sent'
    when 'retryable' then case when v_item.attempt_count >= 12 then 'manual_review' else 'pending' end
    when 'permanent' then 'failed_permanent'
    else 'delivery_unknown'
  end;

  update mindmap_private.signup_delivery_outbox
  set state = v_next,
      next_attempt_at = case when v_next = 'pending'
        then pg_catalog.now() + pg_catalog.make_interval(secs => p_retry_after_seconds)
        else next_attempt_at end,
      lease_token_hash = null,
      lease_expires_at = null,
      provider_message_id = case when p_outcome = 'accepted' then p_provider_message_id else provider_message_id end,
      failure_code = p_failure_code,
      sent_at = case when p_outcome = 'accepted' then pg_catalog.now() else null end,
      updated_at = pg_catalog.now()
  where id = p_outbox_id;

  update mindmap_private.signup_intents
  set state = case when v_next = 'pending' then 'delivery_pending' else v_next end,
      updated_at = pg_catalog.now(), failure_code = p_failure_code
  where id = v_item.signup_intent_id;

  return pg_catalog.jsonb_build_object('kind',v_next,'attempt',v_item.attempt_count);
end;
$function$;

create or replace function mindmap_private.resolve_unknown_signup_confirmation(
  p_outbox_id uuid,
  p_resolution text,
  p_evidence_code text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item mindmap_private.signup_delivery_outbox%rowtype;
  v_next text;
begin
  if p_outbox_id is null
    or p_resolution is null or p_resolution not in ('accepted','not_accepted','manual_review')
    or p_evidence_code is null or length(p_evidence_code) not between 3 and 80 then
    raise exception 'INVALID_SIGNUP_DELIVERY_RECONCILIATION' using errcode = '22023';
  end if;

  select * into v_item
  from mindmap_private.signup_delivery_outbox
  where id = p_outbox_id and state = 'delivery_unknown'
  for update;

  if not found then
    raise exception 'SIGNUP_DELIVERY_RECONCILIATION_REJECTED' using errcode = '23514';
  end if;

  v_next := case p_resolution
    when 'accepted' then 'sent'
    when 'not_accepted' then case
      when v_item.attempt_count >= 12 then 'manual_review'
      else 'pending'
    end
    else 'manual_review'
  end;

  update mindmap_private.signup_delivery_outbox
  set state = v_next,
      next_attempt_at = pg_catalog.now(),
      sent_at = case when v_next = 'sent' then pg_catalog.now() else null end,
      failure_code = p_evidence_code,
      updated_at = pg_catalog.now()
  where id = p_outbox_id;

  update mindmap_private.signup_intents
  set state = case when v_next = 'pending' then 'delivery_pending' else v_next end,
      failure_code = p_evidence_code, updated_at = pg_catalog.now()
  where id = v_item.signup_intent_id;

  return pg_catalog.jsonb_build_object('kind',v_next);
end;
$function$;

revoke all on function mindmap_private.enqueue_signup_confirmation(uuid,text,uuid) from public, anon, authenticated;
revoke all on function mindmap_private.claim_signup_confirmation(text,integer) from public, anon, authenticated;
revoke all on function mindmap_private.finish_signup_confirmation(uuid,text,text,text,text,integer) from public, anon, authenticated;
revoke all on function mindmap_private.resolve_unknown_signup_confirmation(uuid,text,text) from public, anon, authenticated;
grant execute on function mindmap_private.enqueue_signup_confirmation(uuid,text,uuid) to service_role;
grant execute on function mindmap_private.claim_signup_confirmation(text,integer) to service_role;
grant execute on function mindmap_private.finish_signup_confirmation(uuid,text,text,text,text,integer) to service_role;
grant execute on function mindmap_private.resolve_unknown_signup_confirmation(uuid,text,text) to service_role;

comment on table mindmap_private.signup_delivery_outbox is
  'Private transactional email-confirmation outbox. Expired worker leases become delivery_unknown and require reconciliation before retry.';
commit;
