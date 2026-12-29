import {
  extractTextDocument,
  SourceDocumentError,
  AI_SOURCE_DOCUMENT_LIMITS,
} from "@/lib/server/ai-source-document";
import {
  graphProblemResponse,
  requireAuthenticatedSupabase,
  requireSameOriginMutation,
} from "@/lib/server/graph-route";
import { privateJson } from "@/lib/server/private-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MULTIPART_BYTES = AI_SOURCE_DOCUMENT_LIMITS.maxFileBytes + 64_000;

async function readBoundedFormData(request: Request): Promise<FormData> {
  if (!request.body) throw new Error("INVALID_MULTIPART");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_MULTIPART_BYTES) {
        await reader.cancel();
        throw new Error("PAYLOAD_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const response = new Response(body, {
    headers: { "Content-Type": request.headers.get("content-type") ?? "" },
  });
  return response.formData();
}

export async function POST(request: Request) {
  const originProblem = requireSameOriginMutation(request);
  if (originProblem) return originProblem;

  const auth = await requireAuthenticatedSupabase();
  if (!auth.supabase) return auth.response;

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "multipart/form-data") {
    return graphProblemResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Unggah dokumen harus menggunakan multipart/form-data.");
  }

  const declaredLength = Number(request.headers.get("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > MAX_MULTIPART_BYTES) {
    return graphProblemResponse(413, "PAYLOAD_TOO_LARGE", "Ukuran permintaan unggah melebihi batas.");
  }

  let form: FormData;
  try {
    form = await readBoundedFormData(request);
  } catch (cause) {
    if (cause instanceof Error && cause.message === "PAYLOAD_TOO_LARGE") {
      return graphProblemResponse(413, "PAYLOAD_TOO_LARGE", "Ukuran permintaan unggah melebihi batas 1 MB plus metadata multipart.");
    }
    return graphProblemResponse(400, "INVALID_MULTIPART", "Form unggahan tidak dapat dibaca.");
  }

  const candidate = form.get("file");
  if (!(candidate instanceof File)) {
    return graphProblemResponse(422, "FILE_REQUIRED", "Pilih satu dokumen teks untuk diproses.");
  }
  if (candidate.size > AI_SOURCE_DOCUMENT_LIMITS.maxFileBytes) {
    return graphProblemResponse(413, "DOCUMENT_TOO_LARGE", "Ukuran file maksimal 1 MB.");
  }

  try {
    const bytes = new Uint8Array(await candidate.arrayBuffer());
    const extracted = extractTextDocument(candidate.name, candidate.type, bytes);
    return privateJson({
      data: {
        text: extracted.text,
        metadata: extracted.metadata,
      },
    });
  } catch (cause) {
    if (cause instanceof SourceDocumentError) {
      return graphProblemResponse(cause.status, cause.code, cause.message);
    }
    return graphProblemResponse(422, "DOCUMENT_EXTRACTION_FAILED", "Dokumen tidak dapat diekstrak sebagai teks.");
  }
}
