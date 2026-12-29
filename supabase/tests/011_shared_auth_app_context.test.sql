begin;
create extension if not exists pgtap with schema extensions;
select plan(6);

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

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
values ('dddddddd-0000-4000-8000-000000000004','authenticated','authenticated','mindmap-user@example.test','',
  '{"app_context":"mindmap-pro","display_name":"MindMap User"}'::jsonb,now(),now());

select is((select count(*)::integer from public.user_profiles where id = 'dddddddd-0000-4000-8000-000000000004'),0,
  'MindMap Pro signup does not create a Gallery Abah POS profile');

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
values ('eeeeeeee-0000-4000-8000-000000000005','authenticated','authenticated','galleryabah-user@example.test','',
  '{"display_name":"Gallery Abah User"}'::jsonb,now(),now());

select is((select role from public.user_profiles where id = 'eeeeeeee-0000-4000-8000-000000000005'),'kasir',
  'legacy signup still creates the default Gallery Abah POS profile');

insert into auth.users (id, aud, role, email, encrypted_password, raw_user_meta_data, created_at, updated_at)
values ('ffffffff-0000-4000-8000-000000000006','authenticated','authenticated','unknown-context@example.test','',
  '{"app_context":"unknown-app","display_name":"Unknown Context User"}'::jsonb,now(),now());

select is((select role from public.user_profiles where id = 'ffffffff-0000-4000-8000-000000000006'),'kasir',
  'unknown app context cannot suppress the legacy Gallery Abah profile');

select * from finish();
rollback;
