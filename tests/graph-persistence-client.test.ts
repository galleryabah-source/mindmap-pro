import { describe, expect, it, vi } from "vitest";
import { createGraphPersistenceClient, GraphPersistenceError } from "@/lib/client/graph-persistence";
import type { CanonicalGraph } from "@/lib/domain/graph-commands";

const graph: CanonicalGraph = {
  version: 1,
  title: "Rencana",
  nodes: [{ id: "root", parentId: null, position: { x: 0, y: 0 }, data: { label: "Root" } }],
  edges: [],
};

function response(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("canonical graph persistence client", () => {
  it("lists maps using a no-store same-origin request and normalizes database fields", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: [{
      id: "map-1",
      workspace_id: "workspace-1",
      title: "Rencana",
      description: null,
      revision: 2,
      schema_version: 1,
      created_at: "2026-01-01T00:00:00Z",
      updated_at: "2026-01-02T00:00:00Z",
    }] }));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.listMaps("workspace with space")).resolves.toMatchObject([{
      id: "map-1",
      workspaceId: "workspace-1",
      title: "Rencana",
      revision: 2,
      schemaVersion: 1,
    }]);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/maps?workspaceId=workspace%20with%20space",
      expect.objectContaining({ method: "GET", credentials: "same-origin", cache: "no-store" }),
    );
  });

  it("lists map revisions and validates revision metadata", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: [{
      revision: 3,
      schema_version: 1,
      created_at: "2026-01-03T00:00:00Z",
      created_by: "user-1",
      note: "Manual save",
    }, {
      revision: 2,
      schema_version: 1,
      created_at: "2026-01-02T00:00:00Z",
      created_by: null,
      note: null,
    }], pagination: { limit: 20, hasMore: false, nextBefore: null } }));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.listRevisions("map/1", 20)).resolves.toMatchObject([
      { revision: 3, schema_version: 1, note: "Manual save" },
      { revision: 2, schema_version: 1, note: null },
    ]);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/maps/map%2F1/revisions?limit=20",
      expect.objectContaining({ method: "GET", credentials: "same-origin", cache: "no-store" }),
    );

    const malformed = createGraphPersistenceClient(vi.fn().mockResolvedValue(response({ data: [{
      revision: 0, schema_version: 1, created_at: "2026-01-01T00:00:00Z",
    }] })));
    await expect(malformed.listRevisions("map-1")).rejects.toMatchObject({
      code: "INVALID_PERSISTENCE_RESPONSE",
      status: 502,
    });
  });

  it("loads a map snapshot and preserves its canonical graph", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: {
      id: "map-1",
      workspaceId: "workspace-1",
      title: "Rencana",
      description: null,
      revision: 1,
      schemaVersion: 1,
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-01-01T00:00:00Z",
      graph,
    } }));
    const client = createGraphPersistenceClient(fetcher);
    await expect(client.loadMap("map/1")).resolves.toMatchObject({ id: "map-1", graph });
    expect(fetcher).toHaveBeenCalledWith("/api/maps/map%2F1", expect.any(Object));
  });

  it("creates a map with a caller-owned idempotency key", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: {
      map_id: "map-1", revision: 1, schema_version: 1, graph,
    } }, 201));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.createMap({
      workspaceId: "workspace-1", title: "Rencana", graph, requestId: "create-001",
    })).resolves.toMatchObject({ map_id: "map-1", revision: 1, graph });
    expect(fetcher).toHaveBeenCalledWith("/api/maps", expect.objectContaining({
      method: "POST",
      credentials: "same-origin",
      headers: expect.objectContaining({ "Idempotency-Key": "create-001" }),
    }));
  });

  it("saves with the expected revision and stable request ID", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: {
      map_id: "map-1", revision: 2, schema_version: 1, graph,
    } }));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.saveMap({
      mapId: "map-1", expectedRevision: 1, graph, note: "Autosave", requestId: "save-001",
    })).resolves.toMatchObject({ map_id: "map-1", revision: 2 });
    expect(fetcher).toHaveBeenCalledWith("/api/maps/map-1", expect.objectContaining({
      method: "PATCH",
      headers: expect.objectContaining({ "Idempotency-Key": "save-001" }),
    }));
  });

  it("restores a revision as a new revision using the restore endpoint", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({ data: {
      map_id: "map-1", revision: 4, schema_version: 1, graph,
    } }));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.restoreRevision({
      mapId: "map-1", sourceRevision: 2, expectedRevision: 3, requestId: "restore-001",
    })).resolves.toMatchObject({ revision: 4 });
    expect(fetcher).toHaveBeenCalledWith("/api/maps/map-1/restore", expect.objectContaining({
      method: "POST",
      headers: expect.objectContaining({ "Idempotency-Key": "restore-001" }),
    }));
  });

  it("surfaces revision conflicts without retrying or replacing the local draft", async () => {
    const fetcher = vi.fn().mockResolvedValue(response({
      error: { code: "REVISION_CONFLICT", message: "Versi mind map berubah." },
    }, 409));
    const client = createGraphPersistenceClient(fetcher);

    await expect(client.saveMap({
      mapId: "map-1", expectedRevision: 1, graph, requestId: "save-conflict",
    })).rejects.toMatchObject({
      name: "GraphPersistenceError",
      status: 409,
      code: "REVISION_CONFLICT",
      message: "Versi mind map berubah.",
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("rejects malformed responses and mismatched map identity", async () => {
    const malformed = createGraphPersistenceClient(vi.fn().mockResolvedValue(response({ nope: true })));
    await expect(malformed.listMaps("workspace-1")).rejects.toBeInstanceOf(GraphPersistenceError);

    const mismatched = createGraphPersistenceClient(vi.fn().mockResolvedValue(response({ data: {
      map_id: "other-map", revision: 2, schema_version: 1, graph,
    } })));
    await expect(mismatched.saveMap({
      mapId: "map-1", expectedRevision: 1, graph, requestId: "save-mismatch",
    })).rejects.toMatchObject({ code: "INVALID_PERSISTENCE_RESPONSE", status: 502 });
  });

  it("rejects invalid idempotency keys before making a network request", async () => {
    const fetcher = vi.fn();
    const client = createGraphPersistenceClient(fetcher);
    await expect(client.createMap({
      workspaceId: "workspace-1", graph, requestId: "bad\\nkey",
    })).rejects.toMatchObject({ code: "INVALID_REQUEST_ID", status: 422 });
    expect(fetcher).not.toHaveBeenCalled();
  });
});
