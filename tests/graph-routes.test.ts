import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireSameOrigin: vi.fn(),
}));

vi.mock("@/lib/server/graph-route", () => ({
  requireAuthenticatedSupabase: mocks.requireAuth,
  requireSameOriginMutation: mocks.requireSameOrigin,
  graphDatabaseErrorResponse: (error: { code?: string; message?: string } | null | undefined) =>
    Response.json({ error: { code: error?.code ?? "PERSISTENCE_ERROR", message: "Persistence error" } }, { status: 500 }),
  graphProblemResponse: (status: number, code: string, message: string) =>
    Response.json({ error: { code, message } }, { status }),
}));

import { GET as listMaps, POST as createMap } from "../app/api/maps/route";
import { GET as readMap, PATCH as saveMap } from "../app/api/maps/[mapId]/route";
import { GET as listRevisions } from "../app/api/maps/[mapId]/revisions/route";
import { POST as restoreMap } from "../app/api/maps/[mapId]/restore/route";

const mapId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const graph = {
  version: 1,
  title: "Integration Test Map",
  nodes: [
    { id: "root", parentId: null, position: { x: 0, y: 0 }, data: { label: "Root" } },
    { id: "child", parentId: "root", position: { x: 10, y: 20 }, data: { label: "Child" } },
  ],
  edges: [],
};

type QueryResult = { data: unknown; error: null | { code?: string; message?: string } };

function createQuery(result: QueryResult) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "is", "order", "limit", "lt"]) {
    query[method] = vi.fn(() => query);
  }
  query.maybeSingle = vi.fn(async () => result);
  query.then = (resolve: (value: QueryResult) => unknown, reject?: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return query;
}

function createSupabase(results: QueryResult[] = [], rpcResult: QueryResult = { data: null, error: null }) {
  let index = 0;
  const from = vi.fn(() => createQuery(results[index++] ?? { data: [], error: null }));
  const rpc = vi.fn(async () => rpcResult);
  return { from, rpc };
}

function authenticated(supabase: ReturnType<typeof createSupabase>) {
  mocks.requireAuth.mockResolvedValue({ supabase, response: null });
}

function mutationRequest(url: string, body: unknown, idempotencyKey = "request-123") {
  return new Request(url, {
    method: "POST",
    headers: {
      origin: new URL(url).origin,
      "content-type": "application/json",
      "idempotency-key": idempotencyKey,
    },
    body: JSON.stringify(body),
  });
}

function rpcGraphResult(revision: number) {
  return {
    map_id: mapId,
    revision,
    schema_version: 1,
    graph,
  };
}

describe("authenticated graph API route integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireSameOrigin.mockReturnValue(null);
  });

  it("rejects unauthenticated reads before querying tenant data", async () => {
    mocks.requireAuth.mockResolvedValue({
      supabase: null,
      response: Response.json({ error: { code: "AUTH_REQUIRED" } }, { status: 401 }),
    });

    const response = await listMaps(new Request(`https://app.example/api/maps?workspaceId=${workspaceId}`));

    expect(response.status).toBe(401);
    expect(mocks.requireAuth).toHaveBeenCalledOnce();
  });

  it("rejects cross-origin mutations before authentication or database access", async () => {
    const denied = Response.json({ error: { code: "ORIGIN_NOT_ALLOWED" } }, { status: 403 });
    mocks.requireSameOrigin.mockReturnValue(denied);

    const response = await createMap(mutationRequest("https://app.example/api/maps", {
      workspaceId,
      graph,
    }));

    expect(response.status).toBe(403);
    expect(mocks.requireAuth).not.toHaveBeenCalled();
  });

  it("creates a map through the authenticated RPC and returns private no-store headers", async () => {
    const supabase = createSupabase([], { data: rpcGraphResult(1), error: null });
    authenticated(supabase);

    const response = await createMap(mutationRequest("https://app.example/api/maps", {
      workspaceId,
      title: "Integration Test Map",
      graph,
    }));
    const body = await response.json();

    expect(response.status).toBe(201);
    expect(body.data).toMatchObject({ mapId, revision: 1, schemaVersion: 1 });
    expect(supabase.rpc).toHaveBeenCalledWith("create_map", {
      p_workspace_id: workspaceId,
      p_title: "Integration Test Map",
      p_initial_graph: graph,
      p_request_id: "request-123",
    });
    expect(response.headers.get("cache-control")).toContain("private, no-store");
    expect(response.headers.get("vary")).toBe("Cookie, Authorization");
  });

  it("lists maps through the caller-scoped Supabase client", async () => {
    const rows = [{ id: mapId, workspace_id: workspaceId, title: "Map A", revision: 1 }];
    const supabase = createSupabase([{ data: rows, error: null }]);
    authenticated(supabase);

    const response = await listMaps(new Request(`https://app.example/api/maps?workspaceId=${workspaceId}`));

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ data: rows });
    expect(supabase.from).toHaveBeenCalledWith("maps");
  });

  it("reads map metadata only when the current immutable snapshot matches its revision", async () => {
    const map = {
      id: mapId,
      workspace_id: workspaceId,
      title: "Map A",
      description: null,
      revision: 3,
      schema_version: 1,
      created_at: "2026-12-29T00:00:00Z",
      updated_at: "2026-12-29T00:00:00Z",
    };
    const revision = { revision: 3, schema_version: 1, snapshot: graph, created_at: map.updated_at };
    const supabase = createSupabase([
      { data: map, error: null },
      { data: revision, error: null },
    ]);
    authenticated(supabase);

    const response = await readMap(new Request(`https://app.example/api/maps/${mapId}`), {
      params: Promise.resolve({ mapId }),
    });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ id: mapId, workspaceId, revision: 3, graph });
    expect(supabase.from).toHaveBeenNthCalledWith(1, "maps");
    expect(supabase.from).toHaveBeenNthCalledWith(2, "map_revisions");
  });

  it("saves a canonical snapshot with optimistic revision and idempotency key", async () => {
    const supabase = createSupabase([], { data: rpcGraphResult(4), error: null });
    authenticated(supabase);

    const response = await saveMap(mutationRequest(`https://app.example/api/maps/${mapId}`, {
      expectedRevision: 3,
      graph,
      note: "checkpoint",
    }), { params: Promise.resolve({ mapId }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ data: { mapId, revision: 4 } });
    expect(supabase.rpc).toHaveBeenCalledWith("save_map_snapshot", {
      p_map_id: mapId,
      p_expected_revision: 3,
      p_graph: graph,
      p_note: "checkpoint",
      p_request_id: "request-123",
    });
  });

  it("paginates revision metadata without exposing snapshots", async () => {
    const revisions = [
      { revision: 8, schema_version: 1, note: "eight" },
      { revision: 7, schema_version: 1, note: "seven" },
      { revision: 6, schema_version: 1, note: "six" },
    ];
    const supabase = createSupabase([
      { data: { id: mapId }, error: null },
      { data: revisions, error: null },
    ]);
    authenticated(supabase);

    const response = await listRevisions(
      new Request(`https://app.example/api/maps/${mapId}/revisions?limit=2&before=9`),
      { params: Promise.resolve({ mapId }) },
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.data).toEqual(revisions.slice(0, 2));
    expect(body.pagination).toEqual({ limit: 2, hasMore: true, nextBefore: 7 });
    expect(body.data[0]).not.toHaveProperty("snapshot");
  });

  it("restores a prior revision as a new revision through the atomic RPC", async () => {
    const supabase = createSupabase([], { data: rpcGraphResult(5), error: null });
    authenticated(supabase);

    const response = await restoreMap(mutationRequest(`https://app.example/api/maps/${mapId}/restore`, {
      sourceRevision: 2,
      expectedRevision: 4,
    }), { params: Promise.resolve({ mapId }) });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { mapId, revision: 5, sourceRevision: 2 },
    });
    expect(supabase.rpc).toHaveBeenCalledWith("restore_map_revision", {
      p_map_id: mapId,
      p_source_revision: 2,
      p_expected_revision: 4,
      p_request_id: "request-123",
    });
  });

  it("rejects a mismatched RPC identity instead of returning another map's graph", async () => {
    const supabase = createSupabase([], {
      data: { ...rpcGraphResult(2), map_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc" },
      error: null,
    });
    authenticated(supabase);

    const response = await saveMap(mutationRequest(`https://app.example/api/maps/${mapId}`, {
      expectedRevision: 1,
      graph,
    }), { params: Promise.resolve({ mapId }) });

    expect(response.status).toBe(502);
    await expect(response.json()).resolves.toMatchObject({
      error: { code: "INVALID_PERSISTENCE_RESPONSE" },
    });
  });
});
