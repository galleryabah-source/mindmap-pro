-- Durable signup intent ledger and atomic Auth identity binding.
-- This migration is for isolated local/CI proof only; do not apply to hosted Supabase.
begin;

create table if not exists mindmap_private.signup_intents (
  id uuid primary key,
  email_digest text not null check (email_digest ~ '^[0-9a-f]{64}$'),
  request_key_digest text not null unique check (request_key_digest ~ '^[0-9a-f]{64}$'),
  lease_token_hash text not null check (lease_token_hash ~ '^[0-9a-f]{64}$'),
  state text not null default 'reserved'
    check (state in ('reserved', 'identity_created', 'delivery_pending', 'sending',
      'sent', 'delivery_unknown', 'manual_review', 'failed_permanent', 'confirmed', 'expired')),
  auth_user_id uuid unique references auth.users(id) on delete cascade,
  expires_at timestamptz not null,
  created_at timestamptz not null default pg_catalog.now(),
  updated_at timestamptz not null default pg_catalog.now(),
  failure_code text check (failure_code is null or length(failure_code) <= 80),
  constraint signup_intents_identity_state_check
    check ((auth_user_id is null and state in ('reserved', 'expired', 'failed_permanent', 'manual_review'))
      or (auth_user_id is not null and state not in ('reserved', 'expired')))
);

create unique index if not exists signup_intents_one_active_email_idx
  on mindmap_private.signup_intents (email_digest)
  where state in ('reserved', 'identity_created', 'delivery_pending', 'sending',
    'sent', 'delivery_unknown', 'manual_review');

create index if not exists signup_intents_expiry_idx
  on mindmap_private.signup_intents (expires_at)
  where state = 'reserved';

alter table mindmap_private.signup_intents enable row level security;
revoke all on schema mindmap_private from public, anon, authenticated;
grant usage on schema mindmap_private to service_role;
revoke all on mindmap_private.signup_intents from public, anon, authenticated, service_role;

create or replace function mindmap_private.claim_signup_intent(
  p_intent_id uuid,
  p_email_digest text,
  p_request_key_digest text,
  p_lease_token_hash text,
  p_ttl_seconds integer default 1800
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_existing mindmap_private.signup_intents%rowtype;
begin
  if p_intent_id is null
    or p_email_digest is null or p_email_digest !~ '^[0-9a-f]{64}$'
    or p_request_key_digest is null or p_request_key_digest !~ '^[0-9a-f]{64}$'
    or p_lease_token_hash is null or p_lease_token_hash !~ '^[0-9a-f]{64}$'
    or p_ttl_seconds is null or p_ttl_seconds not between 60 and 3600 then
    raise exception 'INVALID_SIGNUP_INTENT_CLAIM' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('mindmap-signup:' || p_email_digest, 4419)
  );

  select * into v_existing
  from mindmap_private.signup_intents
  where request_key_digest = p_request_key_digest
  for update;

  if found then
    if v_existing.email_digest <> p_email_digest then
      raise exception 'SIGNUP_REQUEST_KEY_CONFLICT' using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object(
      'kind', 'existing_request',
      'intent_id', v_existing.id,
      'state', v_existing.state
    );
  end if;

  update mindmap_private.signup_intents
  set state = 'expired', updated_at = pg_catalog.now()
  where email_digest = p_email_digest
    and state = 'reserved'
    and auth_user_id is null
    and expires_at <= pg_catalog.now();

  select * into v_existing
  from mindmap_private.signup_intents
  where email_digest = p_email_digest
    and state in ('reserved', 'identity_created', 'delivery_pending', 'sending',
      'sent', 'delivery_unknown', 'manual_review')
  order by created_at desc
  limit 1
  for update;

  if found then
    return pg_catalog.jsonb_build_object(
      'kind', 'already_active',
      'intent_id', v_existing.id,
      'state', v_existing.state
    );
  end if;

  insert into mindmap_private.signup_intents (
    id, email_digest, request_key_digest, lease_token_hash, state, expires_at
  ) values (
    p_intent_id, p_email_digest, p_request_key_digest, p_lease_token_hash,
    'reserved', pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds)
  );

  return pg_catalog.jsonb_build_object(
    'kind', 'claimed',
    'intent_id', p_intent_id,
    'state', 'reserved'
  );
end;
$function$;

create or replace function mindmap_private.bind_auth_user_to_signup_intent()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_intent_id uuid;
  v_email_digest text;
  v_updated integer;
begin
  if new.raw_app_meta_data ->> 'app_context' is distinct from 'mindmap-pro' then
    return new;
  end if;

  begin
    v_intent_id := (new.raw_app_meta_data ->> 'mindmap_signup_intent_id')::uuid;
  exception when others then
    raise exception 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED' using errcode = '23514';
  end;
  v_email_digest := new.raw_app_meta_data ->> 'mindmap_signup_email_digest';

  if v_intent_id is null or v_email_digest is null
    or v_email_digest !~ '^[0-9a-f]{64}$' then
    raise exception 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED' using errcode = '23514';
  end if;

  update mindmap_private.signup_intents
  set auth_user_id = new.id,
      state = 'identity_created',
      updated_at = pg_catalog.now()
  where id = v_intent_id
    and email_digest = v_email_digest
    and state = 'reserved'
    and auth_user_id is null
    and expires_at > pg_catalog.now();

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED' using errcode = '23514';
  end if;

  return new;
end;
$function$;

drop trigger if exists mindmap_bind_signup_intent on auth.users;
create trigger mindmap_bind_signup_intent
after insert on auth.users
for each row
when (new.raw_app_meta_data ->> 'app_context' = 'mindmap-pro')
execute function mindmap_private.bind_auth_user_to_signup_intent();

revoke all on function mindmap_private.claim_signup_intent(uuid, text, text, text, integer)
  from public, anon, authenticated;
grant execute on function mindmap_private.claim_signup_intent(uuid, text, text, text, integer)
  to service_role;
revoke all on function mindmap_private.bind_auth_user_to_signup_intent()
  from public, anon, authenticated, service_role;

comment on table mindmap_private.signup_intents is
  'Private signup intent ledger. Email, request, and lease identifiers are keyed digests only; raw credentials are never stored.';
comment on function mindmap_private.bind_auth_user_to_signup_intent() is
  'Binds trusted MindMap Auth app_metadata to one unexpired reserved intent in the same Auth user insert transaction.';

commit;
