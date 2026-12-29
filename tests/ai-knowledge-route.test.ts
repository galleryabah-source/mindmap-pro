import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  requireOrigin: vi.fn(),
  getConfig: vi.fn(),
  generate: vi.fn(),
}));

vi.mock("@/lib/server/graph-route", () => ({
  requireAuthenticatedSupabase: mocks.requireAuth,
  requireSameOriginMutation: mocks.requireOrigin,
  graphProblemResponse: (status: number, code: string, message: string) =>
    Response.json({ error: { code, message } }, { status }),
  graphDatabaseErrorResponse: () =>
    Response.json({ error: { code: "PERSISTENCE_ERROR", message: "Persistence error" } }, { status: 500 }),
}));

vi.mock("@/lib/server/ai-knowledge-provider", () => ({
  AI_PROVIDER_LIMITS: {
    maxSourceCharacters: 200000,
    maxRequestsPerJakartaDay: 3,
    maxSourceCharactersPerJakartaDay: 300000,
    maxOutputTokens: 6000,
  },
  AIProviderError: class AIProviderError extends Error {
    code: string;
    status: number;
    constructor(message: string, code: string, status: number) {
      super(message);
      this.code = code;
      this.status = status;
    }
  },
  getAIKnowledgeConfig: mocks.getConfig,
  generateKnowledgeDraft: mocks.generate,
}));

import { GET, POST } from "../app/api/ai/knowledge-draft/route";

const workspaceId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const sourceText = "Tujuan organisasi harus terukur.";

function createSupabase(role = "editor") {
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn(() => query),
    maybeSingle: vi.fn(async () => ({ data: { role }, error: null })),
  };
  return {
    auth: { getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } }, error: null })) },
    from: vi.fn(() => query),
    rpc: vi.fn(async () => ({ data: { request_id: "request-1" }, error: null })),
  };
}

function request(body: unknown, key = "ai-request-0001") {
  return new Request("https://mindmap.example/api/ai/knowledge-draft", {
    method: "POST",
    headers: {
      Origin: "https://mindmap.example",
      "Content-Type": "application/json",
      "Idempotency-Key": key,
    },
    body: JSON.stringify(body),
  });
}

describe("AI knowledge generation route", () => {
  let supabase: ReturnType<typeof createSupabase>;

  beforeEach(() => {
    vi.clearAllMocks();
    supabase = createSupabase();
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
    mocks.requireOrigin.mockReturnValue(null);
    mocks.getConfig.mockReturnValue(null);
  });

  it("exposes provider readiness only to authenticated sessions", async () => {
    const response = await GET();
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: { enabled: false, provider: "vercel-ai-gateway" },
    });
  });

  it("rejects malformed source input before reserving quota", async () => {
    const response = await POST(request({ workspaceId, sourceText: "  ", extractionMethod: "text" }));
    expect(response.status).toBe(422);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("rejects viewer role before checking provider configuration", async () => {
    supabase = createSupabase("viewer");
    mocks.requireAuth.mockResolvedValue({ supabase, response: null });
    const response = await POST(request({ workspaceId, sourceText, extractionMethod: "text" }));
    expect(response.status).toBe(403);
    expect(mocks.getConfig).not.toHaveBeenCalled();
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it("does not reserve quota or call a provider when the kill switch is off", async () => {
    const response = await POST(request({ workspaceId, sourceText, extractionMethod: "text" }));
    expect(response.status).toBe(503);
    expect(supabase.rpc).not.toHaveBeenCalled();
    expect(mocks.generate).not.toHaveBeenCalled();
  });

  it("reserves quota, calls the server adapter and finalizes the audit ledger", async () => {
    const draft = {
      title: "Tujuan",
      topics: [{
        draftId: "goal",
        parentDraftId: null,
        label: "Tujuan terukur",
        explanation: "",
        sourceReferences: [{ start: 0, end: sourceText.length, quote: sourceText }],
      }],
      edges: [],
      warnings: [],
      provenance: {
        sourceId: "request:ai-request-0001",
        extractionMethod: "text",
        provider: "vercel-ai-gateway",
        model: "provider/model",
      },
    };
    mocks.getConfig.mockReturnValue({ apiKey: "server-secret", model: "provider/model" });
    mocks.generate.mockResolvedValue({
      draft,
      provider: "vercel-ai-gateway",
      model: "provider/model",
      promptTokens: 100,
      completionTokens: 80,
    });

    const response = await POST(request({ workspaceId, sourceText, extractionMethod: "text" }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      data: {
        draft: { title: "Tujuan" },
        usage: { provider: "vercel-ai-gateway", model: "provider/model", promptTokens: 100, completionTokens: 80 },
      },
    });
    expect(supabase.rpc).toHaveBeenNthCalledWith(1, "reserve_ai_generation_request", expect.objectContaining({
      p_workspace_id: workspaceId,
      p_request_key: "ai-request-0001",
      p_input_characters: sourceText.length,
    }));
    expect(supabase.rpc).toHaveBeenNthCalledWith(2, "complete_ai_generation_request", expect.objectContaining({
      p_request_key: "ai-request-0001",
      p_status: "succeeded",
      p_provider: "vercel-ai-gateway",
    }));
  });
});
