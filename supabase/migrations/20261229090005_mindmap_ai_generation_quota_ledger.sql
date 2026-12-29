-- Server-side AI generation quota and audit ledger.
-- No source documents or generated graph content are stored in this table.
begin;

create table if not exists mindmap.ai_generation_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references mindmap.workspaces(id) on delete cascade,
  request_key text not null check (length(request_key) between 8 and 128),
  usage_date date not null default (timezone('Asia/Jakarta', now()))::date,
  input_characters integer not null check (input_characters between 1 and 50000),
  status text not null default 'pending' check (status in ('pending', 'succeeded', 'failed')),
  provider text check (provider is null or length(provider) <= 80),
  model text check (model is null or length(model) <= 160),
  prompt_tokens integer check (prompt_tokens is null or prompt_tokens between 0 and 1000000),
  completion_tokens integer check (completion_tokens is null or completion_tokens between 0 and 1000000),
  error_code text check (error_code is null or length(error_code) <= 80),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  constraint ai_generation_requests_user_key_unique unique (user_id, request_key)
);

create index if not exists ai_generation_requests_daily_usage_idx
  on mindmap.ai_generation_requests (user_id, usage_date, created_at desc);

alter table mindmap.ai_generation_requests enable row level security;
revoke all on mindmap.ai_generation_requests from public, anon, authenticated;

create or replace function mindmap.reserve_ai_generation_request(
  p_workspace_id uuid,
  p_request_key text,
  p_input_characters integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_usage_date date := (timezone('Asia/Jakarta', now()))::date;
  v_request_count integer;
  v_character_count bigint;
  v_request_id uuid;
begin
  if v_user_id is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_workspace_id is null
    or p_request_key is null
    or length(p_request_key) not between 8 and 128
    or p_input_characters is null
    or p_input_characters not between 1 and 50000 then
    raise exception 'INVALID_AI_REQUEST' using errcode = '22023';
  end if;

  if not exists (
    select 1 from mindmap.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = v_user_id
      and wm.role in ('owner', 'admin', 'editor')
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  -- Serialize reservations per user to prevent concurrent requests bypassing quotas.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text, 0)
  );

  if exists (
    select 1 from mindmap.ai_generation_requests r
    where r.user_id = v_user_id and r.request_key = p_request_key
  ) then
    raise exception 'AI_REQUEST_DUPLICATE' using errcode = '23505';
  end if;

  select count(*)::integer, coalesce(sum(input_characters), 0)
    into v_request_count, v_character_count
  from mindmap.ai_generation_requests r
  where r.user_id = v_user_id and r.usage_date = v_usage_date;

  if v_request_count >= 2 or v_character_count + p_input_characters > 100000 then
    raise exception 'AI_QUOTA_EXCEEDED' using errcode = 'P0001';
  end if;

  insert into mindmap.ai_generation_requests (
    user_id, workspace_id, request_key, usage_date, input_characters
  ) values (
    v_user_id, p_workspace_id, p_request_key, v_usage_date, p_input_characters
  ) returning id into v_request_id;

  return pg_catalog.jsonb_build_object(
    'request_id', v_request_id,
    'daily_requests', v_request_count + 1,
    'daily_characters', v_character_count + p_input_characters,
    'remaining_requests', 2 - v_request_count
  );
end;
$$;

create or replace function mindmap.complete_ai_generation_request(
  p_request_key text,
  p_status text,
  p_provider text default null,
  p_model text default null,
  p_prompt_tokens integer default null,
  p_completion_tokens integer default null,
  p_error_code text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user_id uuid := auth.uid();
  v_updated integer;
begin
  if v_user_id is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_request_key is null or length(p_request_key) not between 8 and 128
    or p_status is null or p_status not in ('succeeded', 'failed')
    or (p_provider is not null and length(p_provider) > 80)
    or (p_model is not null and length(p_model) > 160)
    or (p_prompt_tokens is not null and p_prompt_tokens not between 0 and 1000000)
    or (p_completion_tokens is not null and p_completion_tokens not between 0 and 1000000)
    or (p_error_code is not null and length(p_error_code) > 80) then
    raise exception 'INVALID_AI_COMPLETION' using errcode = '22023';
  end if;

  update mindmap.ai_generation_requests
  set status = p_status,
      provider = p_provider,
      model = p_model,
      prompt_tokens = p_prompt_tokens,
      completion_tokens = p_completion_tokens,
      error_code = p_error_code,
      completed_at = now()
  where user_id = v_user_id
    and request_key = p_request_key
    and status = 'pending';

  get diagnostics v_updated = row_count;
  if v_updated <> 1 then
    raise exception 'AI_REQUEST_NOT_PENDING' using errcode = 'P0002';
  end if;
end;
$$;

revoke all on function mindmap.reserve_ai_generation_request(uuid, text, integer) from public, anon;
revoke all on function mindmap.complete_ai_generation_request(text, text, text, text, integer, integer, text) from public, anon;
grant execute on function mindmap.reserve_ai_generation_request(uuid, text, integer) to authenticated;
grant execute on function mindmap.complete_ai_generation_request(text, text, text, text, integer, integer, text) to authenticated;

comment on table mindmap.ai_generation_requests is
  'Minimal per-user AI generation quota and audit ledger. Source text and generated graph payloads are never stored.';
comment on function mindmap.reserve_ai_generation_request(uuid, text, integer) is
  'Atomically reserves one daily AI request (2/day, 100k source characters/day) for an authorized workspace editor.';
commit;
