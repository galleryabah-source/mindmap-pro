import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifySourceProvenanceToken } from "../lib/server/ai-source-provenance";
import type { SourcePageSpan } from "../lib/domain/source-page-map";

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


function makeSinglePagePdf(text: string): Uint8Array {
  const safeText = text.replaceAll("\\\\", "\\\\\\\\").replaceAll("(", "\\\\(").replaceAll(")", "\\\\)");
  const stream = `BT /F1 12 Tf 72 720 Td (${safeText}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = "%PDF-1.7\n%-----\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(new TextEncoder().encode(pdf).length);
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = new TextEncoder().encode(pdf).length;
  pdf += `xref\n0 6\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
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

  afterEach(() => vi.unstubAllEnvs());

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


  it("extracts PDF into page-aware text and returns a signed provenance token", async () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "test-secret-with-at-least-32-characters");
    const sourceText = "Keputusan berbasis bukti.";
    const response = await POST(uploadRequest(
      new File([makeSinglePagePdf(sourceText)], "memo.pdf", { type: "application/pdf" }),
    ));
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      data: {
        text: string;
        metadata: { extractionMethod: string; pageCount: number };
        pageSpans: SourcePageSpan[];
        provenanceToken: string;
      };
    };
    expect(payload.data.text).toContain(sourceText);
    expect(payload.data.metadata).toMatchObject({ extractionMethod: "pdf-text", pageCount: 1 });
    expect(payload.data.pageSpans).toHaveLength(1);
    expect(verifySourceProvenanceToken({
      token: payload.data.provenanceToken,
      workspaceId,
      userId: "user-1",
      sourceText: payload.data.text,
    })).toEqual(payload.data.pageSpans);
    expect(supabase.rpc).toHaveBeenCalledWith("reserve_ai_source_document_request", expect.objectContaining({
      p_file_extension: ".pdf",
    }));
  });

  it("does not reserve quota or return PDF page metadata without a provenance secret", async () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "");
    const response = await POST(uploadRequest(
      new File([makeSinglePagePdf("Konten PDF.")], "memo.pdf", { type: "application/pdf" }),
    ));
    expect(response.status).toBe(503);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("rejects absent and unsupported files", async () => {
    const absent = await POST(uploadRequest());
    expect(absent.status).toBe(422);

    const pdf = await POST(uploadRequest(
      new File(["%PDF-1.7"], "document.pdf", { type: "application/pdf" }),
    ));
    expect(pdf.status).toBe(422);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("returns a safe no-native-text signal for scanned PDFs without reserving quota", async () => {
    const response = await POST(uploadRequest(
      new File([makeSinglePagePdf("")], "scanned.pdf", { type: "application/pdf" }),
    ));
    expect(response.status).toBe(422);
    const payload = await response.json() as { error?: { code?: string } };
    expect(payload.error?.code).toBe("PDF_NO_TEXT");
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
    const oversized = new Uint8Array(4_100_000).fill(65);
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
        "Content-Length": "5000000",
        "Idempotency-Key": "document-upload-0004",
      },
      body: "--abc--",
    });
    const response = await POST(request);
    expect(response.status).toBe(413);
  });
});
