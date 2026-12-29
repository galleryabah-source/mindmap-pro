begin;
create extension if not exists pgtap with schema extensions;
select plan(10);

select has_table('mindmap', 'signup_rate_limit_buckets',
  'signup throttle uses a durable database bucket table');
select has_function('mindmap', 'reserve_signup_rate_limit',
  array['text','text','text'], 'atomic signup reservation RPC exists');
select ok(pg_catalog.has_function_privilege(
  'service_role',
  'mindmap.reserve_signup_rate_limit(text,text,text)',
  'EXECUTE'
), 'service_role can reserve signup capacity');
select ok(not pg_catalog.has_function_privilege(
  'authenticated',
  'mindmap.reserve_signup_rate_limit(text,text,text)',
  'EXECUTE'
), 'authenticated role cannot reserve signup capacity directly');
select ok(not pg_catalog.has_function_privilege(
  'anon',
  'mindmap.reserve_signup_rate_limit(text,text,text)',
  'EXECUTE'
), 'anonymous role cannot reserve signup capacity');

select ok(not pg_catalog.has_table_privilege(
  'authenticated',
  'mindmap.signup_rate_limit_buckets',
  'SELECT'
), 'authenticated role cannot read signup throttle buckets');

select ok(not pg_catalog.has_table_privilege(
  'anon',
  'mindmap.signup_rate_limit_buckets',
  'SELECT'
), 'anonymous role cannot read signup throttle buckets');

-- Only the trusted server role can call the RPC. Each key below is a synthetic
-- 64-character HMAC digest; no raw email or network identifier is stored.
set local role service_role;

select is((
  select bool_and((mindmap.reserve_signup_rate_limit(
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
  )->>'allowed')::boolean)
  from generate_series(1,5)
), true, 'first five hourly attempts for an email are allowed');

select is(
  (mindmap.reserve_signup_rate_limit(
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'
  )->>'allowed')::boolean,
  false,
  'sixth hourly attempt for the same email is throttled'
);

select throws_ok($$
  select mindmap.reserve_signup_rate_limit('not-a-digest',
    'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc')
$$, '22023', 'INVALID_SIGNUP_RATE_LIMIT_KEY',
  'RPC rejects malformed digest input');

select * from finish();
rollback;
