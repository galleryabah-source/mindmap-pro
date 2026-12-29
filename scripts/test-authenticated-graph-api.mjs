import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";

const baseUrl = process.env.MINDMAP_BASE_URL ?? "http://127.0.0.1:3000";
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error("Local Supabase URL, anon key, and service-role test key are required.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
  db: { schema: "mindmap" },
});
const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
const users = [];
let workspaceId = null;

async function createSession(label) {
  const email = `mindmap-${label}-${suffix}@example.test`;
  const password = `Local-Test-${suffix}-Aa1!`;
  const created = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { test_run: suffix, test_label: label },
  });
  if (created.error || !created.data.user) {
    throw new Error(`Could not create local auth test user: ${created.error?.message ?? "missing user"}`);
  }
  users.push(created.data.user.id);

  const cookies = new Map();
  const sessionClient = createServerClient(supabaseUrl, anonKey, {
    db: { schema: "mindmap" },
    cookies: {
      getAll() {
        return [...cookies.entries()].map(([name, value]) => ({ name, value }));
      },
      setAll(values) {
        for (const item of values) cookies.set(item.name, item.value);
      },
    },
  });
  const signedIn = await sessionClient.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.session) {
    throw new Error(`Local auth sign-in failed: ${signedIn.error?.message ?? "missing session"}`);
  }
  const cookieHeader = [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
  if (!cookieHeader) throw new Error("Supabase SSR did not issue an auth cookie.");
  return { userId: created.data.user.id, cookie: cookieHeader, sessionClient };
}

async function request(path, { cookie, method = "GET", body, origin = baseUrl, idempotencyKey } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    headers["idempotency-key"] = idempotencyKey ?? `integration-${suffix}-${Math.random().toString(16).slice(2)}`;
  }
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

const createdUserIds = users;
try {
  const owner = await createSession("owner");
  const outsider = await createSession("outsider");
  const editor = await createSession("editor");
  const viewer = await createSession("viewer");

  const unauthenticated = await request("/api/maps?workspaceId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  if (unauthenticated.response.status !== 401) {
    throw new Error(`Expected unauthenticated API request to return 401; got HTTP ${unauthenticated.response.status}; response=${JSON.stringify(unauthenticated.payload)}`);
  }

  const workspaceSlug = `auth-api-${suffix.toLowerCase().replace(/[^a-z0-9-]/g, "-")}`;
  const workspace = await owner.sessionClient.rpc("create_workspace", {
    p_name: "Auth API Integration Workspace",
    p_slug: workspaceSlug,
  });
  if (workspace.error || !workspace.data) {
    throw new Error(`Could not create auth integration workspace: ${workspace.error?.message ?? "missing workspace"}`);
  }

  workspaceId = workspace.data;
  const roleMemberships = await admin.from("workspace_members").insert([
    { workspace_id: workspaceId, user_id: editor.userId, role: "editor" },
    { workspace_id: workspaceId, user_id: viewer.userId, role: "viewer" },
  ]);
  if (roleMemberships.error) {
    throw new Error(`Could not provision API role integration memberships: ${roleMemberships.error.message}`);
  }

  const graph = {
    version: 1,
    title: "Auth API Integration Map",
    nodes: [{ id: "root", parentId: null, position: { x: 0, y: 0 }, data: { label: "Root" } }],
    edges: [],
  };
  const created = await request("/api/maps", {
    cookie: owner.cookie,
    method: "POST",
    body: { workspaceId: workspace.data, title: graph.title, graph },
  });
  if (created.response.status !== 201 || !created.payload?.data?.mapId) {
    throw new Error(`Authenticated map creation failed: HTTP ${created.response.status} ${JSON.stringify(created.payload)}`);
  }
  const mapId = created.payload.data.mapId;

  const ownList = await request(`/api/maps?workspaceId=${workspace.data}`, { cookie: owner.cookie });
  if (ownList.response.status !== 200 || !ownList.payload?.data?.some((row) => row.id === mapId)) {
    throw new Error("Owner cannot list the map created through the authenticated API.");
  }

  const initialRead = await request(`/api/maps/${mapId}`, { cookie: owner.cookie });
  if (initialRead.response.status !== 200 || initialRead.payload?.data?.revision !== 1) {
    throw new Error("Owner cannot read the initial canonical graph snapshot.");
  }

  const outsiderList = await request(`/api/maps?workspaceId=${workspace.data}`, { cookie: outsider.cookie });
  if (outsiderList.response.status !== 200 || outsiderList.payload?.data?.length !== 0) {
    throw new Error("Cross-tenant map listing leaked data or returned an unexpected status.");
  }

  const outsiderRead = await request(`/api/maps/${mapId}`, { cookie: outsider.cookie });
  if (outsiderRead.response.status !== 404 || outsiderRead.payload?.error?.code !== "MAP_NOT_FOUND") {
    throw new Error("Cross-tenant map read did not return the non-disclosing MAP_NOT_FOUND response.");
  }

  const updatedGraph = {
    ...graph,
    title: "Authenticated API Revision 2",
    nodes: [{ id: "root", parentId: null, position: { x: 20, y: 30 }, data: { label: "Revision 2" } }],
  };
  const saveKey = `integration-save-${suffix}`;
  const saveBody = { expectedRevision: 1, graph: updatedGraph, note: "Auth API integration save" };
  const saved = await request(`/api/maps/${mapId}`, {
    cookie: owner.cookie, method: "PATCH", body: saveBody, idempotencyKey: saveKey,
  });
  if (saved.response.status !== 200 || saved.payload?.data?.revision !== 2) {
    throw new Error(`Authenticated graph save failed: HTTP ${saved.response.status} ${JSON.stringify(saved.payload)}`);
  }

  const replayedSave = await request(`/api/maps/${mapId}`, {
    cookie: owner.cookie, method: "PATCH", body: saveBody, idempotencyKey: saveKey,
  });
  if (replayedSave.response.status !== 200 || replayedSave.payload?.data?.revision !== 2) {
    throw new Error("Retrying an identical idempotent save did not return the original revision 2 result.");
  }

  const revisions = await request(`/api/maps/${mapId}/revisions?limit=10`, { cookie: owner.cookie });
  if (revisions.response.status !== 200
    || revisions.payload?.data?.length !== 2
    || revisions.payload.data[0]?.revision !== 2
    || revisions.payload.data[1]?.revision !== 1) {
    throw new Error("Revision history is missing or not ordered newest-first.");
  }

  const restored = await request(`/api/maps/${mapId}/restore`, {
    cookie: owner.cookie,
    method: "POST",
    body: { sourceRevision: 1, expectedRevision: 2 },
  });
  if (restored.response.status !== 200 || restored.payload?.data?.revision !== 3
    || restored.payload?.data?.sourceRevision !== 1) {
    throw new Error(`Revision restore failed: HTTP ${restored.response.status} ${JSON.stringify(restored.payload)}`);
  }

  const afterRestore = await request(`/api/maps/${mapId}`, { cookie: owner.cookie });
  if (afterRestore.response.status !== 200 || afterRestore.payload?.data?.revision !== 3
    || afterRestore.payload?.data?.graph?.nodes?.[0]?.data?.label !== "Root") {
    throw new Error("Restored canonical snapshot does not match source revision 1.");
  }

  const editorSave = await request(`/api/maps/${mapId}`, {
    cookie: editor.cookie,
    method: "PATCH",
    body: {
      expectedRevision: 3,
      graph: {
        ...graph,
        title: "Editor API Revision 4",
        nodes: [{ id: "root", parentId: null, position: { x: 40, y: 50 }, data: { label: "Editor Revision" } }],
      },
      note: "Editor role API integration save",
    },
    idempotencyKey: `integration-editor-save-${suffix}`,
  });
  if (editorSave.response.status !== 200 || editorSave.payload?.data?.revision !== 4) {
    throw new Error(`Editor API save should succeed as revision 4: HTTP ${editorSave.response.status} ${JSON.stringify(editorSave.payload)}`);
  }

  const viewerRead = await request(`/api/maps/${mapId}`, { cookie: viewer.cookie });
  if (viewerRead.response.status !== 200 || viewerRead.payload?.data?.revision !== 4) {
    throw new Error("Viewer should be allowed to read the current graph snapshot.");
  }

  const viewerSave = await request(`/api/maps/${mapId}`, {
    cookie: viewer.cookie,
    method: "PATCH",
    body: {
      expectedRevision: 4,
      graph: {
        ...graph,
        title: "Viewer Must Be Denied",
        nodes: [{ id: "root", parentId: null, position: { x: 99, y: 99 }, data: { label: "Unauthorized" } }],
      },
      note: "Viewer forbidden API integration save",
    },
    idempotencyKey: `integration-viewer-save-${suffix}`,
  });
  if (viewerSave.response.status !== 403 || viewerSave.payload?.error?.code !== "FORBIDDEN") {
    throw new Error(`Viewer API save must be rejected with 403 FORBIDDEN: HTTP ${viewerSave.response.status} ${JSON.stringify(viewerSave.payload)}`);
  }

  const afterViewerDenied = await request(`/api/maps/${mapId}`, { cookie: owner.cookie });
  if (afterViewerDenied.response.status !== 200 || afterViewerDenied.payload?.data?.revision !== 4
    || afterViewerDenied.payload?.data?.graph?.nodes?.[0]?.data?.label !== "Editor Revision") {
    throw new Error("Viewer's denied mutation changed the canonical graph or revision.");
  }

  const crossOrigin = await request("/api/maps", {
    cookie: owner.cookie,
    method: "POST",
    origin: "https://attacker.example",
    body: { workspaceId: workspace.data, title: graph.title, graph },
  });
  if (crossOrigin.response.status !== 403 || crossOrigin.payload?.error?.code !== "ORIGIN_NOT_ALLOWED") {
    throw new Error("Cross-origin authenticated mutation was not rejected.");
  }

  console.log("PASS: Supabase Auth created and authenticated two independent users.");
  console.log("PASS: authenticated owner created a workspace and map through the real Next.js API.");
  console.log("PASS: owner can list and read its map; a second authenticated tenant cannot enumerate or read it.");
  console.log("PASS: graph save, idempotent retry, revision history and restore all completed through the real API.");
  console.log("PASS: editor can save through the API; viewer can read but receives 403 on save with no revision mutation.");
  console.log("PASS: unauthenticated requests return 401 and cross-origin mutations return 403.");
} finally {
  if (workspaceId) {
    // Remove graph records first because their created_by foreign keys intentionally
    // restrict Auth-user deletion. Cascades then remove topics, edges, revisions and audit rows.
    const removedMaps = await admin.from("maps").delete().eq("workspace_id", workspaceId);
    if (removedMaps.error) {
      throw new Error(`Could not clean up auth integration maps: ${removedMaps.error.message}`);
    }
    const removedWorkspace = await admin.from("workspaces").delete().eq("id", workspaceId);
    if (removedWorkspace.error) {
      throw new Error(`Could not clean up auth integration workspace: ${removedWorkspace.error.message}`);
    }
  }
  const removedRequests = await admin
    .from("graph_mutation_requests")
    .delete()
    .in("actor_user_id", createdUserIds);
  if (removedRequests.error) {
    throw new Error(`Could not clean up auth integration mutation requests: ${removedRequests.error.message}`);
  }
  const cleanup = await Promise.all(createdUserIds.map((id) => admin.auth.admin.deleteUser(id)));
  const cleanupError = cleanup.find((result) => result.error)?.error;
  if (cleanupError) throw new Error(`Could not clean up auth integration users: ${cleanupError.message}`);
}
