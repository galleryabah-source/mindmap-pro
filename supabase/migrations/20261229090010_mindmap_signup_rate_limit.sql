-- Durable shared signup throttling for trusted server-side signup.
-- Email and client-network identifiers are HMACed by the server; raw values never enter this table.
begin;

create table if not exists mindmap.signup_rate_limit_buckets (
  dimension text not null check (dimension in ('email', 'network', 'global')),
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  window_started_at timestamptz not null,
  hit_count integer not null check (hit_count between 1 and 1001),
  updated_at timestamptz not null default now(),
  primary key (dimension, key_hash, window_started_at)
);

create index if not exists signup_rate_limit_buckets_expiry_idx
  on mindmap.signup_rate_limit_buckets (window_started_at);

alter table mindmap.signup_rate_limit_buckets enable row level security;
revoke all on mindmap.signup_rate_limit_buckets from public, anon, authenticated;

create or replace function mindmap.reserve_signup_rate_limit(
  p_email_hash text,
  p_network_hash text,
  p_global_hash text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_window timestamptz := pg_catalog.date_trunc('hour', now());
  v_email_count integer;
  v_network_count integer;
  v_global_count integer;
  v_allowed boolean;
  v_retry_after integer;
  v_item record;
begin
  if p_email_hash is null or p_email_hash !~ '^[0-9a-f]{64}$'
    or p_network_hash is null or p_network_hash !~ '^[0-9a-f]{64}$'
    or p_global_hash is null or p_global_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'INVALID_SIGNUP_RATE_LIMIT_KEY' using errcode = '22023';
  end if;

  -- Retain only the current and previous hourly windows; the indexed delete bounds storage growth.
  delete from mindmap.signup_rate_limit_buckets
  where window_started_at < v_window - interval '1 hour';

  -- Acquire locks in deterministic order to avoid deadlocks across concurrent signup requests.
  for v_item in
    select dimension, key_hash
    from (values
      ('email'::text, p_email_hash),
      ('network'::text, p_network_hash),
      ('global'::text, p_global_hash)
    ) as keys(dimension, key_hash)
    order by dimension, key_hash
  loop
    perform pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended(v_item.dimension || ':' || v_item.key_hash, 9137)
    );
  end loop;

  insert into mindmap.signup_rate_limit_buckets as bucket
    (dimension, key_hash, window_started_at, hit_count)
  values
    ('email', p_email_hash, v_window, 1)
  on conflict (dimension, key_hash, window_started_at)
  do update set
    hit_count = least(bucket.hit_count + 1, 6),
    updated_at = now()
  returning hit_count into v_email_count;

  insert into mindmap.signup_rate_limit_buckets as bucket
    (dimension, key_hash, window_started_at, hit_count)
  values
    ('network', p_network_hash, v_window, 1)
  on conflict (dimension, key_hash, window_started_at)
  do update set
    hit_count = least(bucket.hit_count + 1, 21),
    updated_at = now()
  returning hit_count into v_network_count;

  insert into mindmap.signup_rate_limit_buckets as bucket
    (dimension, key_hash, window_started_at, hit_count)
  values
    ('global', p_global_hash, v_window, 1)
  on conflict (dimension, key_hash, window_started_at)
  do update set
    hit_count = least(bucket.hit_count + 1, 1001),
    updated_at = now()
  returning hit_count into v_global_count;

  v_allowed := v_email_count <= 5
    and v_network_count <= 20
    and v_global_count <= 1000;
  v_retry_after := greatest(
    1,
    ceil(extract(epoch from ((v_window + interval '1 hour') - now())))::integer
  );

  return pg_catalog.jsonb_build_object(
    'allowed', v_allowed,
    'retry_after_seconds', case when v_allowed then 0 else v_retry_after end
  );
end;
$$;

revoke all on function mindmap.reserve_signup_rate_limit(text, text, text) from public, anon, authenticated;
grant execute on function mindmap.reserve_signup_rate_limit(text, text, text) to service_role;

comment on table mindmap.signup_rate_limit_buckets is
  'Hourly signup throttle buckets keyed only by server-generated HMAC digests; raw email and network identifiers are not stored.';
comment on function mindmap.reserve_signup_rate_limit(text, text, text) is
  'Atomically reserves signup capacity: 5/hour per email, 20/hour per trusted network identity, and 1000/hour globally. service_role only.';

commit;
