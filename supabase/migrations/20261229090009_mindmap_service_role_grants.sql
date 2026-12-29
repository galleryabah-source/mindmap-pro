-- Allow trusted server-side service-role clients to access MindMap data.
-- Browser roles remain constrained by table grants and RLS.
begin;

grant usage on schema mindmap to service_role;
grant all privileges on all tables in schema mindmap to service_role;
grant all privileges on all sequences in schema mindmap to service_role;

commit;
