import { createClient } from "@supabase/supabase-js";
import { createServerClient } from "@supabase/ssr";
import { spawn } from "node:child_process";

const baseUrl = process.env.MINDMAP_BASE_URL ?? "http://127.0.0.1:3000";
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
  throw new Error("Local Supabase URL, anon key, and service-role test key are required.");
}

const admin = createClient(supabaseUrl, serviceRoleKey, {
  auth: { autoRefreshToken: false, persistSession: false },
});
const publicClient = createClient(supabaseUrl, anonKey, {
  auth: { autoRefreshToken: false, persistSession: false },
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

async function request(path, { cookie, method = "GET", body, origin = baseUrl } = {}) {
  const headers = { origin };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) {
    headers["content-type"] = "application/json";
    headers["idempotency-key"] = `integration-${suffix}-${Math.random().toString(16).slice(2)}`;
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

  const unauthenticated = await request("/api/maps?workspaceId=aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  if (unauthenticated.response.status !== 401) {
    throw new Error(`Expected unauthenticated API request to return 401; got ${unauthenticated.response.status}`);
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

  const outsiderList = await request(`/api/maps?workspaceId=${workspace.data}`, { cookie: outsider.cookie });
  if (outsiderList.response.status !== 200 || outsiderList.payload?.data?.length !== 0) {
    throw new Error("Cross-tenant map listing leaked data or returned an unexpected status.");
  }

  const outsiderRead = await request(`/api/maps/${mapId}`, { cookie: outsider.cookie });
  if (outsiderRead.response.status !== 404 || outsiderRead.payload?.error?.code !== "MAP_NOT_FOUND") {
    throw new Error("Cross-tenant map read did not return the non-disclosing MAP_NOT_FOUND response.");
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
  console.log("PASS: owner can list its own map; a second authenticated tenant cannot enumerate or read it.");
  console.log("PASS: unauthenticated requests return 401 and cross-origin mutations return 403.");
} finally {
  if (workspaceId) {
    const removedWorkspace = await admin.from("workspaces").delete().eq("id", workspaceId);
    if (removedWorkspace.error) {
      throw new Error(`Could not clean up auth integration workspace: ${removedWorkspace.error.message}`);
    }
  }
  const cleanup = await Promise.all(createdUserIds.map((id) => admin.auth.admin.deleteUser(id)));
  const cleanupError = cleanup.find((result) => result.error)?.error;
  if (cleanupError) throw new Error(`Could not clean up auth integration users: ${cleanupError.message}`);
}
