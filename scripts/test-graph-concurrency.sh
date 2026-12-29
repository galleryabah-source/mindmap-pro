#!/usr/bin/env bash
set -euo pipefail

DB_URL="${SUPABASE_DB_URL:-postgresql://postgres:postgres@127.0.0.1:54322/postgres}"
RUN_SUFFIX="$(date +%s%N)"
TMP_DIR="$(mktemp -d)"
LOCK_MARKER="$TMP_DIR/writer-a-holds-map-lock"
A_LOG="$TMP_DIR/writer-a.log"
B_LOG="$TMP_DIR/writer-b.log"

if ! command -v psql >/dev/null 2>&1; then
  echo "psql client is required for the two-session concurrency test" >&2
  exit 1
fi

export PGPASSWORD="${SUPABASE_DB_PASSWORD:-postgres}"

# Use isolated fixture identities for every run. The test can be repeated
# without colliding with stale rows left by an interrupted previous run.
ACTOR_ID="$(psql "$DB_URL" -X -A -t -v ON_ERROR_STOP=1 -c 'select gen_random_uuid()')"
WORKSPACE_ID="$(psql "$DB_URL" -X -A -t -v ON_ERROR_STOP=1 -c 'select gen_random_uuid()')"

cleanup() {
  psql "$DB_URL" -X -v ON_ERROR_STOP=1 >/dev/null 2>&1 <<SQL || true
delete from mindmap.workspaces where id = '$WORKSPACE_ID';
delete from auth.users where id = '$ACTOR_ID';
SQL
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

psql "$DB_URL" -X -v ON_ERROR_STOP=1 >/dev/null <<SQL
insert into auth.users (id, aud, role, email, encrypted_password, created_at, updated_at)
values ('$ACTOR_ID','authenticated','authenticated','concurrency-test-$RUN_SUFFIX@example.test','',now(),now());

insert into mindmap.workspaces (id,name,slug,created_by)
values ('$WORKSPACE_ID','Concurrency Test Workspace','concurrency-test-$RUN_SUFFIX','$ACTOR_ID');

insert into mindmap.workspace_members (workspace_id,user_id,role)
values ('$WORKSPACE_ID','$ACTOR_ID','owner');
SQL

MAP_ID="$(
  psql "$DB_URL" -X -A -t -v ON_ERROR_STOP=1 <<SQL | tail -n 1
set role authenticated;
select set_config('request.jwt.claim.sub','$ACTOR_ID',false);
select mindmap.create_map(
  '$WORKSPACE_ID',
  'Concurrent save race',
  '{"version":1,"title":"Initial","nodes":[{"id":"root","parentId":null,"position":{"x":0,"y":0},"data":{"label":"Root"}}],"edges":[]}'::jsonb,
  'race-create-$RUN_SUFFIX'
)->>'map_id';
SQL
)"

if [[ ! "$MAP_ID" =~ ^[0-9a-fA-F-]{36}$ ]]; then
  echo "Could not create concurrency fixture map; returned: $MAP_ID" >&2
  exit 1
fi

# Writer A obtains the map row lock, saves revision 2, then deliberately keeps
# its transaction open. The marker is created only after the RPC returned.
(
  psql "$DB_URL" -X -v ON_ERROR_STOP=1 >"$A_LOG" 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','$ACTOR_ID',true);
select mindmap.save_map_snapshot(
  '$MAP_ID', 1,
  '{"version":1,"title":"Writer A","nodes":[{"id":"root","parentId":null,"position":{"x":10,"y":10},"data":{"label":"Root A"}}],"edges":[]}'::jsonb,
  'concurrency writer A',
  'race-writer-a-$RUN_SUFFIX'
);
\! touch "$LOCK_MARKER"
select pg_sleep(3);
commit;
SQL
) &
A_PID=$!

# Do not start writer B until A has completed the RPC and is holding the row
# lock inside an uncommitted transaction.
for _ in $(seq 1 200); do
  [[ -f "$LOCK_MARKER" ]] && break
  if ! kill -0 "$A_PID" 2>/dev/null; then
    cat "$A_LOG" >&2 || true
    echo "Writer A exited before acquiring the row lock" >&2
    exit 1
  fi
  sleep 0.05
done

if [[ ! -f "$LOCK_MARKER" ]]; then
  cat "$A_LOG" >&2 || true
  echo "Timed out waiting for writer A to hold the map row lock" >&2
  exit 1
fi

# Writer B uses the same expected revision from a genuinely separate
# PostgreSQL connection. It must wait for A, then fail with REVISION_CONFLICT.
if psql "$DB_URL" -X -v ON_ERROR_STOP=1 >"$B_LOG" 2>&1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub','$ACTOR_ID',true);
select mindmap.save_map_snapshot(
  '$MAP_ID', 1,
  '{"version":1,"title":"Writer B","nodes":[{"id":"root","parentId":null,"position":{"x":20,"y":20},"data":{"label":"Root B"}}],"edges":[]}'::jsonb,
  'concurrency writer B',
  'race-writer-b-$RUN_SUFFIX'
);
commit;
SQL
then
  cat "$B_LOG" >&2
  echo "FAIL: second concurrent writer unexpectedly committed" >&2
  wait "$A_PID"
  exit 1
fi

if ! grep -q "REVISION_CONFLICT" "$B_LOG"; then
  cat "$B_LOG" >&2
  wait "$A_PID" || true
  echo "FAIL: second writer failed for a reason other than REVISION_CONFLICT" >&2
  exit 1
fi

wait "$A_PID" || {
  cat "$A_LOG" >&2
  echo "Writer A transaction did not commit successfully" >&2
  exit 1
}

RESULT="$(
  psql "$DB_URL" -X -A -t -v ON_ERROR_STOP=1 -c "
    select revision::text || ':' ||
      (select count(*)::text from mindmap.map_revisions where map_id='$MAP_ID') || ':' ||
      (select count(*)::text from mindmap.audit_events
       where resource_id='$MAP_ID' and action='map.snapshot_saved')
    from mindmap.maps where id='$MAP_ID';
  "
)"

if [[ "$RESULT" != "2:2:1" ]]; then
  echo "FAIL: expected map revision/revision rows/save audit = 2:2:1; got: $RESULT" >&2
  exit 1
fi

echo "PASS: two independent PostgreSQL sessions raced on expected revision 1."
echo "PASS: writer A committed revision 2; writer B received REVISION_CONFLICT."
echo "PASS: exactly 2 immutable revisions and 1 snapshot-save audit event remain."
