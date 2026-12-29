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
}));

import { POST } from "../app/api/ai/source-document/route";

function uploadRequest(file?: File, origin = "https://mindmap.example") {
  const form = new FormData();
  if (file) form.set("file", file);
  return new Request("https://mindmap.example/api/ai/source-document", {
    method: "POST",
    headers: { Origin: origin },
    body: form,
  });
}

describe("AI source document route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireAuth.mockResolvedValue({ supabase: {}, response: null });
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

  it("returns extracted source and metadata without a persistence call", async () => {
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
      },
    });
    expect(response.headers.get("cache-control")).toContain("no-store");
  });

  it("rejects absent and unsupported files", async () => {
    const absent = await POST(uploadRequest());
    expect(absent.status).toBe(422);

    const pdf = await POST(uploadRequest(
      new File(["%PDF-1.7"], "document.pdf", { type: "application/pdf" }),
    ));
    expect(pdf.status).toBe(415);
  });

  it("bounds streamed multipart bodies even when Content-Length is absent", async () => {
    const boundary = "safe-boundary";
    const oversized = new Uint8Array(1_100_000).fill(65);
    const request = new Request("https://mindmap.example/api/ai/source-document", {
      method: "POST",
      headers: {
        Origin: "https://mindmap.example",
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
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
      },
      body: "--abc--",
    });
    const response = await POST(request);
    expect(response.status).toBe(413);
  });
});
