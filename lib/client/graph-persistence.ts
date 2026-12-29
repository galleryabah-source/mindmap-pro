import { assertCanonicalGraph, type CanonicalGraph } from "@/lib/domain/graph-commands";

export type CloudMapSummary = {
  id: string;
  workspaceId: string;
  title: string;
  description: string | null;
  revision: number;
  schemaVersion: number;
  createdAt: string;
  updatedAt: string;
};

export type CloudMapDocument = CloudMapSummary & {
  graph: CanonicalGraph;
};

export type GraphPersistenceProblem = {
  status: number;
  code: string;
  message: string;
};

export class GraphPersistenceError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(problem: GraphPersistenceProblem) {
    super(problem.message);
    this.name = "GraphPersistenceError";
    this.status = problem.status;
    this.code = problem.code;
  }
}

type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type ApiEnvelope<T> = { data: T };
type RpcMutationResult = {
  map_id: string;
  revision: number;
  schema_version: number;
  graph: CanonicalGraph;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: `Respons layanan mind map tidak memiliki field ${field} yang valid.`,
    });
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: `Respons layanan mind map tidak memiliki field ${field} yang valid.`,
    });
  }
  return value as number;
}

function parseSummary(value: unknown): CloudMapSummary {
  if (!isRecord(value)) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Metadata mind map dari server tidak valid.",
    });
  }
  return {
    id: requiredString(value.id, "id"),
    workspaceId: requiredString(value.workspaceId, "workspaceId"),
    title: requiredString(value.title, "title"),
    description: value.description === null || typeof value.description === "string" ? value.description : null,
    revision: positiveInteger(value.revision, "revision"),
    schemaVersion: positiveInteger(value.schemaVersion, "schemaVersion"),
    createdAt: requiredString(value.createdAt, "createdAt"),
    updatedAt: requiredString(value.updatedAt, "updatedAt"),
  };
}

async function parseResponse<T>(response: Response): Promise<T> {
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new GraphPersistenceError({
      status: response.status || 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Server mengirim respons yang tidak dapat dibaca.",
    });
  }

  if (!response.ok) {
    const error = isRecord(payload) && isRecord(payload.error) ? payload.error : null;
    throw new GraphPersistenceError({
      status: response.status,
      code: typeof error?.code === "string" ? error.code : "PERSISTENCE_ERROR",
      message: typeof error?.message === "string" ? error.message : "Permintaan mind map tidak dapat diselesaikan.",
    });
  }

  if (!isRecord(payload) || !("data" in payload)) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Respons layanan mind map tidak mengikuti kontrak API.",
    });
  }
  return (payload as ApiEnvelope<T>).data;
}

function assertRequestId(requestId: string): void {
  if (!requestId.trim() || requestId.length > 128 || /[\\u0000-\\u001f\\u007f]/.test(requestId)) {
    throw new GraphPersistenceError({
      status: 422,
      code: "INVALID_REQUEST_ID",
      message: "ID permintaan harus unik, tidak kosong, dan maksimal 128 karakter.",
    });
  }
}

export function createGraphPersistenceClient(fetcher: FetchLike = fetch) {
  async function get<T>(path: string): Promise<T> {
    const response = await fetcher(path, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
      headers: { Accept: "application/json" },
    });
    return parseResponse<T>(response);
  }

  async function mutate<T>(
    path: string,
    method: "POST" | "PATCH",
    body: unknown,
    requestId: string,
  ): Promise<T> {
    assertRequestId(requestId);
    const response = await fetcher(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "Idempotency-Key": requestId,
      },
      body: JSON.stringify(body),
    });
    return parseResponse<T>(response);
  }

  return {
    async listRevisions(mapId: string, limit = 20): Promise<Array<{ revision: number; schema_version: number; created_at: string; created_by: string | null; note: string | null }>> {
      const data = await get<unknown>(`/api/maps/${encodeURIComponent(mapId)}/revisions?limit=${limit}`);
      if (!Array.isArray(data)) {
        throw new GraphPersistenceError({
          status: 502,
          code: "INVALID_PERSISTENCE_RESPONSE",
          message: "Riwayat revisi dari server tidak valid.",
        });
      }
      return data.map((item) => {
        if (!isRecord(item) || !Number.isSafeInteger(item.revision) || (item.revision as number) < 1
          || !Number.isSafeInteger(item.schema_version) || typeof item.created_at !== "string") {
          throw new GraphPersistenceError({
            status: 502,
            code: "INVALID_PERSISTENCE_RESPONSE",
            message: "Metadata revisi dari server tidak valid.",
          });
        }
        return {
          revision: item.revision as number,
          schema_version: item.schema_version as number,
          created_at: item.created_at,
          created_by: typeof item.created_by === "string" ? item.created_by : null,
          note: typeof item.note === "string" ? item.note : null,
        };
      });
    },

    async listMaps(workspaceId: string): Promise<CloudMapSummary[]> {
      const data = await get<unknown>(`/api/maps?workspaceId=${encodeURIComponent(workspaceId)}`);
      if (!Array.isArray(data)) {
        throw new GraphPersistenceError({
          status: 502,
          code: "INVALID_PERSISTENCE_RESPONSE",
          message: "Daftar mind map dari server tidak valid.",
        });
      }
      return data.map((item) => {
        if (!isRecord(item)) {
          throw new GraphPersistenceError({
            status: 502,
            code: "INVALID_PERSISTENCE_RESPONSE",
            message: "Metadata mind map dari server tidak valid.",
          });
        }
        return parseSummary({
          id: item.id,
          workspaceId: item.workspace_id,
          title: item.title,
          description: item.description ?? null,
          revision: item.revision,
          schemaVersion: item.schema_version,
          createdAt: item.created_at,
          updatedAt: item.updated_at,
        });
      });
    },

    async loadMap(mapId: string): Promise<CloudMapDocument> {
      const data = await get<unknown>(`/api/maps/${encodeURIComponent(mapId)}`);
      if (!isRecord(data) || !isRecord(data.graph)) {
        throw new GraphPersistenceError({
          status: 502,
          code: "INVALID_PERSISTENCE_RESPONSE",
          message: "Dokumen mind map dari server tidak valid.",
        });
      }
      return { ...parseSummary(data), graph: parseGraph(data.graph) };
    },

    async createMap(input: {
      workspaceId: string;
      title?: string | null;
      graph: CanonicalGraph;
      requestId: string;
    }): Promise<RpcMutationResult> {
      const { requestId, ...body } = input;
      const data = await mutate<unknown>("/api/maps", "POST", body, requestId);
      return parseMutationResult(data);
    },

    async saveMap(input: {
      mapId: string;
      expectedRevision: number;
      graph: CanonicalGraph;
      note?: string;
      requestId: string;
    }): Promise<RpcMutationResult> {
      const { mapId, requestId, ...body } = input;
      const data = await mutate<unknown>(`/api/maps/${encodeURIComponent(mapId)}`, "PATCH", body, requestId);
      return parseMutationResult(data, mapId);
    },

    async restoreRevision(input: {
      mapId: string;
      sourceRevision: number;
      expectedRevision: number;
      requestId: string;
    }): Promise<RpcMutationResult> {
      const { mapId, requestId, ...body } = input;
      const data = await mutate<unknown>(
        `/api/maps/${encodeURIComponent(mapId)}/restore`,
        "POST",
        body,
        requestId,
      );
      return parseMutationResult(data, mapId);
    },
  };
}

function parseGraph(value: unknown): CanonicalGraph {
  try {
    return assertCanonicalGraph(value as CanonicalGraph);
  } catch {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Snapshot canonical dari server tidak lolos validasi.",
    });
  }
}

function parseMutationResult(value: unknown, expectedMapId?: string): RpcMutationResult {
  if (!isRecord(value)) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Database mengembalikan hasil perubahan mind map yang tidak valid.",
    });
  }
  const mapId = requiredString(value.map_id, "map_id");
  if (expectedMapId && mapId !== expectedMapId) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Identitas mind map pada respons server tidak sesuai permintaan.",
    });
  }
  if (!isRecord(value.graph)) {
    throw new GraphPersistenceError({
      status: 502,
      code: "INVALID_PERSISTENCE_RESPONSE",
      message: "Snapshot canonical pada respons server tidak valid.",
    });
  }
  return {
    map_id: mapId,
    revision: positiveInteger(value.revision, "revision"),
    schema_version: positiveInteger(value.schema_version, "schema_version"),
    graph: parseGraph(value.graph),
  };
}
