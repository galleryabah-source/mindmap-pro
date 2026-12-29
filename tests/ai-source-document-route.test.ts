import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireOrigin: vi.fn(),
}));

vi.mock("@/lib/server/graph-route", () => ({
  requireAuthenticatedSupabase: mocks.requireAuth,
  requireSameOriginMutation: mocks.requireOrigin,
  graphProblemResponse: (status: number, code: string, message: string) =>
    Response.json({ error: { code, message } }, { status }),
  graphDatabaseErrorResponse: () =>
    Response.json({ error: { code: "PERSISTENCE_ERROR", message: "Persistence error" } }, { status: 500 }),
}));

import { POST } from "../app/api/ai/source-document/route";

const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function createSupabase(role = "editor") {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => ({ data: { role }, error: null })),
  };
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } }, error: null })) },
    from: vi.fn(() => query),
    rpc: vi.fn(async () => ({ data: null as unknown, error: null as { code?: string; message?: string } | null })),
  };
}

function uploadRequest(file?: File, targetWorkspace = workspaceId, requestKey = "document-upload-0001") {
  const form = new FormData();
  if (file) form.set("file", file);
  if (targetWorkspace) form.set("workspaceId", targetWorkspace);
  return new Request("https://mindmap.example/api/ai/source-document", {
    method: "POST",
    headers: {
      Origin: "https://mindmap.example",
      "Idempotency-Key": requestKey,
    },
    body: form,
  });
}

describe("AI source document route", () => {
  let supabase: ReturnType<typeof createSupabase>;

  beforeEach(() => {
    vi.clearAllMocks();
    supabase = createSupabase();
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
    mocks.requireOrigin.mockReturnValue(null);
  });

  it("requires same-origin authenticated multipart upload", async () => {
    mocks.requireOrigin.mockReturnValue(Response.json({ error: { code: "ORIGIN_NOT_ALLOWED" } }, { status: 403 }));
    const denied = await POST(uploadRequest(new File(["teks"], "memo.txt", { type: "text/plain" })));
    expect(denied.status).toBe(403);
    expect(mocks.requireAuth).not.toHaveBeenCalled();

    mocks.requireOrigin.mockReturnValue(null);
    mocks.requireAuth.mockResolvedValue({ supabase: null, response: Response.json({}, { status: 401 }) });
    const unauthenticated = await POST(uploadRequest(new File(["teks"], "memo.txt", { type: "text/plain" })));
    expect(unauthenticated.status).toBe(401);
  });

  it("requires a valid workspace and editor-level membership", async () => {
    const invalidWorkspace = await POST(uploadRequest(
      new File(["teks"], "memo.txt", { type: "text/plain" }),
      "not-a-uuid",
    ));
    expect(invalidWorkspace.status).toBe(422);
    expect(supabase.auth.getUser).not.toHaveBeenCalled();

    supabase = createSupabase("viewer");
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
    const viewer = await POST(uploadRequest(new File(["teks"], "memo.txt", { type: "text/plain" })));
    expect(viewer.status).toBe(403);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("returns extracted source and metadata after reserving workspace quota", async () => {
    const response = await POST(uploadRequest(
      new File(["Keputusan harus berbasis bukti."], "memo.txt", { type: "text/plain" }),
    ));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        text: "Keputusan harus berbasis bukti.",
        metadata: {
          fileName: "memo.txt",
          mediaType: "text/plain",
          extractionMethod: "text",
        },
        quota: { maxDocumentsPerJakartaDay: 10, maxBytesPerJakartaDay: 10000000 },
      },
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(supabase.rpc).toHaveBeenCalledWith("reserve_ai_source_document_request", expect.objectContaining({
      p_workspace_id: workspaceId,
      p_request_key: "document-upload-0001",
      p_file_extension: ".txt",
    }));
  });

  it("rejects absent and unsupported files", async () => {
    const absent = await POST(uploadRequest());
    expect(absent.status).toBe(422);

    const pdf = await POST(uploadRequest(
      new File(["%PDF-1.7"], "document.pdf", { type: "application/pdf" }),
    ));
    expect(pdf.status).toBe(415);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("maps duplicate and exhausted document quotas to safe responses", async () => {
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: "23505", message: "AI_SOURCE_DOCUMENT_DUPLICATE" } });
    const duplicate = await POST(uploadRequest(new File(["teks"], "memo.txt", { type: "text/plain" })));
    expect(duplicate.status).toBe(409);

    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED" } });
    const limited = await POST(uploadRequest(
      new File(["teks"], "memo.txt", { type: "text/plain" }),
      workspaceId,
      "document-upload-0002",
    ));
    expect(limited.status).toBe(429);
  });

  it("bounds streamed multipart bodies even when Content-Length is absent", async () => {
    const boundary = "safe-boundary";
    const oversized = new Uint8Array(1_100_000).fill(65);
    const request = new Request("https://mindmap.example/api/ai/source-document", {
      method: "POST",
      headers: {
        Origin: "https://mindmap.example",
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Idempotency-Key": "document-upload-0003",
      },
      body: oversized,
    });
    const response = await POST(request);
    expect(response.status).toBe(413);
  });

  it("rejects declared oversized multipart requests before parsing", async () => {
    const request = new Request("https://mindmap.example/api/ai/source-document", {
      method: "POST",
      headers: {
        Origin: "https://mindmap.example",
        "Content-Type": "multipart/form-data; boundary=abc",
        "Content-Length": "2000000",
        "Idempotency-Key": "document-upload-0004",
      },
      body: "--abc--",
    });
    const response = await POST(request);
    expect(response.status).toBe(413);
  });
});
