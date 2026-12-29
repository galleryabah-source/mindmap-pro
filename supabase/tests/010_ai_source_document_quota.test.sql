begin;
create extension if not exists pgtap with schema extensions;
select plan(9);

insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values
 ('aaaaaaaa-4444-4444-8444-444444444444','authenticated','authenticated','document-editor@example.test','',now(),now()),
 ('bbbbbbbb-5555-4555-8555-555555555555','authenticated','authenticated','document-viewer@example.test','',now(),now());

insert into mindmap.workspaces (id,name,slug,created_by)
values ('cccccccc-6666-4666-8666-666666666666','Document Workspace','document-workspace',
        'aaaaaaaa-4444-4444-8444-444444444444');
insert into mindmap.workspace_members (workspace_id,user_id,role)
values
 ('cccccccc-6666-4666-8666-666666666666','aaaaaaaa-4444-4444-8444-444444444444','editor'),
 ('cccccccc-6666-4666-8666-666666666666','bbbbbbbb-5555-4555-8555-555555555555','viewer');

set local role authenticated;
select set_config('request.jwt.claim.sub','aaaaaaaa-4444-4444-8444-444444444444',true);

select lives_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-quota-0001', 1000, '.txt'
  );
$$,'authorized workspace editor can reserve text extraction');

select throws_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-quota-0001', 1000, '.txt'
  );
$$,'23505','AI_SOURCE_DOCUMENT_DUPLICATE','document extraction idempotency key cannot be reused');

select lives_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-pdf-0001', 4000000, '.pdf'
  );
$$,'authorized editor can reserve a PDF at the four-megabyte per-file limit');

select throws_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-pdf-too-large', 4000001, '.pdf'
  );
$$,'22023','INVALID_SOURCE_DOCUMENT_REQUEST','PDF larger than five megabytes is rejected');

select throws_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-invalid-extension', 100, '.exe'
  );
$$,'22023','INVALID_SOURCE_DOCUMENT_REQUEST','unsupported extension is rejected by the database boundary');

select lives_ok($$
  do $block$
  declare
    v_index integer;
  begin
    for v_index in 3..10 loop
      perform mindmap.reserve_ai_source_document_request(
        'cccccccc-6666-4666-8666-666666666666',
        'document-quota-' || lpad(v_index::text, 4, '0'),
        500000,
        '.csv'
      );
    end loop;
  end
  $block$;
$$,'daily quota permits ten documents within the ten-megabyte aggregate cap');

select throws_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-quota-0011', 1, '.txt'
  );
$$,'P0001','AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED','eleventh daily document is rejected');

select set_config('request.jwt.claim.sub','bbbbbbbb-5555-4555-8555-555555555555',true);
select throws_ok($$
  select mindmap.reserve_ai_source_document_request(
    'cccccccc-6666-4666-8666-666666666666',
    'document-viewer-0001', 100, '.txt'
  );
$$,'42501','FORBIDDEN','viewer cannot reserve document extraction');

select ok(not pg_catalog.has_table_privilege('authenticated','mindmap.ai_source_document_requests','SELECT'),
         'authenticated clients cannot read the document quota ledger directly');

select * from finish();
rollback;
