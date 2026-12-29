-- Extend the source-document quota contract to bounded PDF ingestion.
-- Daily limits remain 10 documents and 10 MB per authenticated user in Asia/Jakarta.
begin;

alter table mindmap.ai_source_document_requests
  drop constraint if exists ai_source_document_requests_file_bytes_check,
  drop constraint if exists ai_source_document_requests_file_extension_check;

alter table mindmap.ai_source_document_requests
  add constraint ai_source_document_requests_file_bytes_check
    check (file_bytes between 1 and 4000000),
  add constraint ai_source_document_requests_file_extension_check
    check (file_extension in ('.txt', '.md', '.markdown', '.csv', '.tsv', '.pdf'));

create or replace function mindmap.reserve_ai_source_document_request(
  p_workspace_id uuid,
  p_request_key text,
  p_file_bytes integer,
  p_file_extension text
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
  v_byte_count bigint;
  v_request_id uuid;
begin
  if v_user_id is null then
    raise exception 'AUTH_REQUIRED' using errcode = '42501';
  end if;
  if p_workspace_id is null
    or p_request_key is null
    or length(p_request_key) not between 8 and 128
    or p_file_bytes is null
    or p_file_bytes not between 1 and 4000000
    or p_file_extension is null
    or p_file_extension not in ('.txt', '.md', '.markdown', '.csv', '.tsv', '.pdf') then
    raise exception 'INVALID_SOURCE_DOCUMENT_REQUEST' using errcode = '22023';
  end if;

  if not exists (
    select 1 from mindmap.workspace_members wm
    where wm.workspace_id = p_workspace_id
      and wm.user_id = v_user_id
      and wm.role in ('owner', 'admin', 'editor')
  ) then
    raise exception 'FORBIDDEN' using errcode = '42501';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(v_user_id::text, 1)
  );

  if exists (
    select 1 from mindmap.ai_source_document_requests r
    where r.user_id = v_user_id and r.request_key = p_request_key
  ) then
    raise exception 'AI_SOURCE_DOCUMENT_DUPLICATE' using errcode = '23505';
  end if;

  select count(*)::integer, coalesce(sum(file_bytes), 0)
    into v_request_count, v_byte_count
  from mindmap.ai_source_document_requests r
  where r.user_id = v_user_id and r.usage_date = v_usage_date;

  if v_request_count >= 10 or v_byte_count + p_file_bytes > 10000000 then
    raise exception 'AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED' using errcode = 'P0001';
  end if;

  insert into mindmap.ai_source_document_requests (
    user_id, workspace_id, request_key, usage_date, file_bytes, file_extension
  ) values (
    v_user_id, p_workspace_id, p_request_key, v_usage_date, p_file_bytes, p_file_extension
  ) returning id into v_request_id;

  return pg_catalog.jsonb_build_object(
    'request_id', v_request_id,
    'daily_documents', v_request_count + 1,
    'daily_bytes', v_byte_count + p_file_bytes,
    'remaining_documents', 9 - v_request_count
  );
end;
$$;

revoke all on function mindmap.reserve_ai_source_document_request(uuid, text, integer, text) from public, anon;
grant execute on function mindmap.reserve_ai_source_document_request(uuid, text, integer, text) to authenticated;

comment on table mindmap.ai_source_document_requests is
  'Minimal metadata-only daily quota ledger for authenticated text/PDF source extraction. No raw content or hashes are retained.';
comment on function mindmap.reserve_ai_source_document_request(uuid, text, integer, text) is
  'Atomically reserves up to 10 source document extractions and 10 MB per user per Asia/Jakarta day; individual files are limited to 4 MB.';
commit;
