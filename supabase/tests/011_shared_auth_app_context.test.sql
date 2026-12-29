begin;
create extension if not exists pgtap with schema extensions;
select plan(7);

create table if not exists public.user_profiles (
  id uuid primary key,
  email text,
  display_name text,
  role text,
  active boolean
);

select has_function('public', 'handle_new_user', array[]::text[], 'shared Auth profile trigger function remains installed');
select has_trigger('auth', 'users', 'on_auth_user_created', 'shared Auth profile trigger remains installed');
select ok(not has_function_privilege('authenticated', 'public.handle_new_user()', 'EXECUTE'), 'authenticated users cannot invoke the profile trigger function directly');

-- Trusted app_metadata is written only by the server-side Admin API.
-- A MindMap identity must carry a valid, unexpired server-reserved intent.
insert into mindmap_private.signup_intents (
  id, email_digest, request_key_digest, lease_token_hash, lease_expires_at, state, expires_at
) values (
  '10000000-0000-4000-8000-000000000011',
  repeat('1',64), repeat('2',64), repeat('3',64), now() + interval '5 minutes', 'reserved', now() + interval '30 minutes'
);

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('dddddddd-0000-4000-8000-000000000004','authenticated','authenticated','mindmap-user@example.test','',
  '{"display_name":"MindMap User"}'::jsonb,
  jsonb_build_object(
    'app_context','mindmap-pro',
    'mindmap_signup_intent_id','10000000-0000-4000-8000-000000000011',
    'mindmap_signup_email_digest',repeat('1',64)
  ),now(),now());

select is((select count(*)::integer from public.user_profiles where id = 'dddddddd-0000-4000-8000-000000000004'),0,
  'trusted server-set app_metadata routes MindMap identity away from Gallery Abah POS provisioning');

-- This is the important adversarial case: browser-controlled user metadata must not suppress POS provisioning.
insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('abababab-0000-4000-8000-000000000007','authenticated','authenticated','forged-mindmap-marker@example.test','',
  '{"app_context":"mindmap-pro","display_name":"Forged Marker"}'::jsonb,
  '{}'::jsonb,now(),now());

select is((select role from public.user_profiles where id = 'abababab-0000-4000-8000-000000000007'),'kasir',
  'client-controlled user_metadata cannot suppress Gallery Abah POS provisioning');

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('eeeeeeee-0000-4000-8000-000000000005','authenticated','authenticated','galleryabah-user@example.test','',
  '{"display_name":"Gallery Abah User"}'::jsonb,'{}'::jsonb,now(),now());

select is((select role from public.user_profiles where id = 'eeeeeeee-0000-4000-8000-000000000005'),'kasir',
  'legacy signup still creates the default Gallery Abah POS profile');

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, raw_app_meta_data, created_at, updated_at)
values ('ffffffff-0000-4000-8000-000000000006','authenticated','authenticated','unknown-context@example.test','',
  '{"app_context":"unknown-app","display_name":"Unknown Context User"}'::jsonb,'{}'::jsonb,now(),now());

select is((select role from public.user_profiles where id = 'ffffffff-0000-4000-8000-000000000006'),'kasir',
  'unknown app context cannot suppress the legacy Gallery Abah profile');

select * from finish();
rollback;
