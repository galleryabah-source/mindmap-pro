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

import { POST } from "../app/api/ai/source-document/ocr-provenance/route";

const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sourceText = "Dokumen hasil OCR Bahasa Indonesia.";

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

let supabase: ReturnType<typeof createSupabase>;

function request(
  pageSpans: SourcePageSpan[] = [{
    page: 1,
    start: 0,
    end: sourceText.length,
    method: "ocr",
    confidence: 92,
  }],
) {
  return new Request("https://mindmap.example/api/ai/source-document/ocr-provenance", {
    method: "POST",
    headers: {
      Origin: "https://mindmap.example",
      "Content-Type": "application/json",
      "Idempotency-Key": "ocr-provenance-0001",
    },
    body: JSON.stringify({
      workspaceId,
      fileName: "scan.pdf",
      fileByteSize: 125_000,
      sourceText,
      pageSpans,
    }),
  });
}

describe("local OCR provenance route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "test-secret-with-at-least-32-characters");
    supabase = createSupabase();
    mocks.requireOrigin.mockReturnValue(null);
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("signs page spans and reserves quota using extracted UTF-8 text bytes", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    const payload = await response.json() as {
      data: {
        text: string;
        pageSpans: SourcePageSpan[];
        provenanceToken: string;
        metadata: { extractionMethod: string; averageConfidence: number; lowConfidencePages: number[] };
      };
    };
    expect(payload.data.metadata).toMatchObject({
      extractionMethod: "ocr",
      averageConfidence: 92,
      lowConfidencePages: [],
    });
    expect(verifySourceProvenanceToken({
      token: payload.data.provenanceToken,
      workspaceId,
      userId: "user-1",
      sourceText,
    })).toEqual(payload.data.pageSpans);
    expect(supabase.rpc).toHaveBeenCalledWith("reserve_ai_source_document_request", {
      p_workspace_id: workspaceId,
      p_request_key: "ocr-provenance-0001",
      p_file_bytes: new TextEncoder().encode(sourceText).byteLength,
      p_file_extension: ".pdf",
    });
  });

  it("rejects untrusted page maps and confidence values outside 0-100", async () => {
    const response = await POST(request([{
      page: 1,
      start: 0,
      end: sourceText.length,
      method: "ocr",
      confidence: 101,
    }]));
    expect(response.status).toBe(422);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("rejects OCR without server provenance configuration before reserving quota", async () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "");
    const response = await POST(request());
    expect(response.status).toBe(503);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("requires an editor-level workspace role", async () => {
    supabase = createSupabase("viewer");
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
    const response = await POST(request());
    expect(response.status).toBe(403);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });
});
