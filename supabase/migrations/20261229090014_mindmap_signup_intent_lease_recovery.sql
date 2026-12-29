-- Recoverable short leases for durable signup-intent ownership.
-- Isolated branch/CI only; never apply to hosted Supabase without approval.
begin;

alter table mindmap_private.signup_intents
  add column if not exists lease_expires_at timestamptz;

create index if not exists signup_intents_lease_expiry_idx
  on mindmap_private.signup_intents (lease_expires_at)
  where state in ('reserved','identity_created');

-- Fence Auth inserts with the currently active short lease, not only the longer intent expiry.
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
    or v_email_digest !~ '^[0-9a-f]{64}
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
  v_lease_expiry timestamptz;
begin
  if p_intent_id is null
    or p_email_digest is null or p_email_digest !~ '^[0-9a-f]{64}$'
    or p_request_key_digest is null or p_request_key_digest !~ '^[0-9a-f]{64}$'
    or p_lease_token_hash is null or p_lease_token_hash !~ '^[0-9a-f]{64}$'
    or p_ttl_seconds is null or p_ttl_seconds not between 60 and 3600 then
    raise exception 'INVALID_SIGNUP_INTENT_CLAIM' using errcode = '22023';
  end if;

  v_lease_expiry := pg_catalog.now()
    + pg_catalog.make_interval(secs => least(p_ttl_seconds, 300));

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

    if v_existing.state in ('reserved','identity_created')
      and (v_existing.lease_expires_at is null or v_existing.lease_expires_at <= pg_catalog.now())
      and v_existing.expires_at > pg_catalog.now() then
      update mindmap_private.signup_intents
      set lease_token_hash = p_lease_token_hash,
          lease_expires_at = v_lease_expiry,
          updated_at = pg_catalog.now()
      where id = v_existing.id;

      return pg_catalog.jsonb_build_object(
        'kind','claimed','intent_id',v_existing.id,
        'auth_user_id',v_existing.auth_user_id,'state',v_existing.state
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'kind','already_active','intent_id',v_existing.id,'state',v_existing.state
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
    and state in ('reserved','identity_created','delivery_pending','sending',
      'sent','delivery_unknown','manual_review')
  order by created_at desc
  limit 1
  for update;

  if found then
    if v_existing.state in ('reserved','identity_created')
      and (v_existing.lease_expires_at is null or v_existing.lease_expires_at <= pg_catalog.now())
      and v_existing.expires_at > pg_catalog.now() then
      update mindmap_private.signup_intents
      set lease_token_hash = p_lease_token_hash,
          lease_expires_at = v_lease_expiry,
          updated_at = pg_catalog.now()
      where id = v_existing.id;

      return pg_catalog.jsonb_build_object(
        'kind','claimed','intent_id',v_existing.id,
        'auth_user_id',v_existing.auth_user_id,'state',v_existing.state
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'kind','already_active','intent_id',v_existing.id,'state',v_existing.state
    );
  end if;

  insert into mindmap_private.signup_intents (
    id,email_digest,request_key_digest,lease_token_hash,lease_expires_at,state,expires_at
  ) values (
    p_intent_id,p_email_digest,p_request_key_digest,p_lease_token_hash,
    v_lease_expiry,'reserved',
    pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds)
  );

  return pg_catalog.jsonb_build_object(
    'kind','claimed','intent_id',p_intent_id,'auth_user_id',null,'state','reserved'
  );
end;
$function$;

revoke all on function mindmap_private.claim_signup_intent(uuid,text,text,text,integer)
  from public,anon,authenticated;
grant execute on function mindmap_private.claim_signup_intent(uuid,text,text,text,integer)
  to service_role;

comment on column mindmap_private.signup_intents.lease_expires_at is
  'Short claim lease for crash recovery; separate from the bounded intent retention expiry.';
commit;
 then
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
    and expires_at > pg_catalog.now()
    and lease_expires_at > pg_catalog.now();

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'MINDMAP_SIGNUP_INTENT_BINDING_REJECTED' using errcode = '23514';
  end if;

  return new;
end;
$function$;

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
  v_lease_expiry timestamptz;
begin
  if p_intent_id is null
    or p_email_digest is null or p_email_digest !~ '^[0-9a-f]{64}$'
    or p_request_key_digest is null or p_request_key_digest !~ '^[0-9a-f]{64}$'
    or p_lease_token_hash is null or p_lease_token_hash !~ '^[0-9a-f]{64}$'
    or p_ttl_seconds is null or p_ttl_seconds not between 60 and 3600 then
    raise exception 'INVALID_SIGNUP_INTENT_CLAIM' using errcode = '22023';
  end if;

  v_lease_expiry := pg_catalog.now()
    + pg_catalog.make_interval(secs => least(p_ttl_seconds, 300));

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

    if v_existing.state in ('reserved','identity_created')
      and (v_existing.lease_expires_at is null or v_existing.lease_expires_at <= pg_catalog.now())
      and v_existing.expires_at > pg_catalog.now() then
      update mindmap_private.signup_intents
      set lease_token_hash = p_lease_token_hash,
          lease_expires_at = v_lease_expiry,
          updated_at = pg_catalog.now()
      where id = v_existing.id;

      return pg_catalog.jsonb_build_object(
        'kind','claimed','intent_id',v_existing.id,
        'auth_user_id',v_existing.auth_user_id,'state',v_existing.state
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'kind','already_active','intent_id',v_existing.id,'state',v_existing.state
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
    and state in ('reserved','identity_created','delivery_pending','sending',
      'sent','delivery_unknown','manual_review')
  order by created_at desc
  limit 1
  for update;

  if found then
    if v_existing.state in ('reserved','identity_created')
      and (v_existing.lease_expires_at is null or v_existing.lease_expires_at <= pg_catalog.now())
      and v_existing.expires_at > pg_catalog.now() then
      update mindmap_private.signup_intents
      set lease_token_hash = p_lease_token_hash,
          lease_expires_at = v_lease_expiry,
          updated_at = pg_catalog.now()
      where id = v_existing.id;

      return pg_catalog.jsonb_build_object(
        'kind','claimed','intent_id',v_existing.id,
        'auth_user_id',v_existing.auth_user_id,'state',v_existing.state
      );
    end if;

    return pg_catalog.jsonb_build_object(
      'kind','already_active','intent_id',v_existing.id,'state',v_existing.state
    );
  end if;

  insert into mindmap_private.signup_intents (
    id,email_digest,request_key_digest,lease_token_hash,lease_expires_at,state,expires_at
  ) values (
    p_intent_id,p_email_digest,p_request_key_digest,p_lease_token_hash,
    v_lease_expiry,'reserved',
    pg_catalog.now() + pg_catalog.make_interval(secs => p_ttl_seconds)
  );

  return pg_catalog.jsonb_build_object(
    'kind','claimed','intent_id',p_intent_id,'auth_user_id',null,'state','reserved'
  );
end;
$function$;

revoke all on function mindmap_private.claim_signup_intent(uuid,text,text,text,integer)
  from public,anon,authenticated;
grant execute on function mindmap_private.claim_signup_intent(uuid,text,text,text,integer)
  to service_role;

comment on column mindmap_private.signup_intents.lease_expires_at is
  'Short claim lease for crash recovery; separate from the bounded intent retention expiry.';
commit;
