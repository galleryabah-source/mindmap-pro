-- Shared Auth boundary: prevent MindMap Pro signups from creating Gallery Abah POS profiles.
-- Legacy signups without app_context retain the existing Gallery Abah profile behavior.
begin;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.raw_app_meta_data ->> 'app_context' is distinct from 'mindmap-pro'
     and pg_catalog.to_regclass('public.user_profiles') is not null then
    insert into public.user_profiles (id, email, display_name, role, active)
    values (
      new.id,
      new.email,
      coalesce(new.raw_user_meta_data ->> 'display_name', pg_catalog.split_part(coalesce(new.email, ''), '@', 1)),
      'kasir',
      true
    )
    on conflict (id) do update set email = excluded.email;
  end if;

  return new;
end;
$function$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
after insert on auth.users
for each row execute function public.handle_new_user();

revoke all on function public.handle_new_user() from public, anon, authenticated;

comment on function public.handle_new_user() is
  'Creates Gallery Abah POS profiles for legacy/default Gallery Abah registrations; only server-provisioned MindMap Pro identities carrying trusted app_metadata do not create POS profiles; user metadata is not trusted.';

commit;
