import {
  extractTextDocument,
  SourceDocumentError,
  AI_SOURCE_DOCUMENT_LIMITS,
} from "@/lib/server/ai-source-document";
import { AI_PDF_LIMITS, extractPdfDocument, PdfDocumentError } from "@/lib/server/ai-pdf-document";
import { createSourceProvenanceToken, SourceProvenanceError } from "@/lib/server/ai-source-provenance";
import {
  graphDatabaseErrorResponse,
  graphProblemResponse,
  requireAuthenticatedSupabase,
  requireSameOriginMutation,
} from "@/lib/server/graph-route";
import { isUuid, parseRequestId } from "@/lib/server/graph-api";
import { privateJson } from "@/lib/server/private-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_MULTIPART_BYTES = AI_PDF_LIMITS.maxFileBytes + 64_000;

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

function mapDocumentQuotaError(error: { code?: string; message?: string }) {
  if (error.code === "23505" || error.message?.includes("AI_SOURCE_DOCUMENT_DUPLICATE")) {
    return graphProblemResponse(409, "AI_SOURCE_DOCUMENT_DUPLICATE", "Kunci permintaan unggah sudah pernah digunakan.");
  }
  if (error.code === "P0001" || error.message?.includes("AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED")) {
    return graphProblemResponse(429, "AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED", "Batas unggah harian tercapai: maksimal 10 dokumen dan 10 MB per pengguna per hari.");
  }
  if (error.code === "42501") {
    return graphProblemResponse(403, "AI_SOURCE_DOCUMENT_FORBIDDEN", "Akun tidak memiliki izin pada workspace tujuan.");
  }
  return graphDatabaseErrorResponse(error);
}

export async function POST(request: Request) {
  const originProblem = requireSameOriginMutation(request);
  if (originProblem) return originProblem;

  const auth = await requireAuthenticatedSupabase();
  if (!auth.supabase) return auth.response;
  const supabase = auth.supabase;

  const contentType = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (contentType !== "multipart/form-data") {
    return graphProblemResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Unggah dokumen harus menggunakan multipart/form-data.");
  }

  const requestKey = parseRequestId(request.headers.get("idempotency-key"));
  if (!requestKey) {
    return graphProblemResponse(422, "INVALID_REQUEST_ID", "Header Idempotency-Key wajib diisi (8–128 karakter).");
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
      return graphProblemResponse(413, "PAYLOAD_TOO_LARGE", "Ukuran permintaan unggah melebihi batas 4 MB plus metadata multipart.");
    }
    return graphProblemResponse(400, "INVALID_MULTIPART", "Form unggahan tidak dapat dibaca.");
  }

  const candidate = form.get("file");
  const workspaceId = form.get("workspaceId");
  if (!(candidate instanceof File)) {
    return graphProblemResponse(422, "FILE_REQUIRED", "Pilih satu dokumen teks untuk diproses.");
  }
  if (typeof workspaceId !== "string" || !isUuid(workspaceId)) {
    return graphProblemResponse(422, "INVALID_WORKSPACE", "Workspace tujuan tidak valid.");
  }
  const isPdfUpload = candidate.name.toLowerCase().endsWith(".pdf");
  const maxFileBytes = isPdfUpload ? AI_PDF_LIMITS.maxFileBytes : AI_SOURCE_DOCUMENT_LIMITS.maxFileBytes;
  if (candidate.size > maxFileBytes) {
    return graphProblemResponse(413, "DOCUMENT_TOO_LARGE", isPdfUpload ? "Ukuran PDF maksimal 4 MB." : "Ukuran file teks maksimal 1 MB.");
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return graphProblemResponse(401, "AUTH_REQUIRED", "Silakan masuk sebelum mengunggah dokumen.");
  }

  const { data: membership, error: membershipError } = await supabase
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", workspaceId)
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (membershipError) return graphDatabaseErrorResponse(membershipError);
  if (!membership || !["owner", "admin", "editor"].includes(membership.role)) {
    return graphProblemResponse(403, "AI_SOURCE_DOCUMENT_FORBIDDEN", "Hanya owner, admin, atau editor workspace yang dapat mengunggah dokumen.");
  }

  try {
    const bytes = new Uint8Array(await candidate.arrayBuffer());
    const userId = userData.user.id;

    if (isPdfUpload) {
      const extracted = await extractPdfDocument(candidate.name, candidate.type, bytes);
      const provenanceToken = createSourceProvenanceToken({
        workspaceId,
        userId,
        sourceText: extracted.text,
        pageSpans: extracted.pageSpans,
      });
      const { error: quotaError } = await supabase.rpc("reserve_ai_source_document_request", {
        p_workspace_id: workspaceId,
        p_request_key: requestKey,
        p_file_bytes: bytes.byteLength,
        p_file_extension: ".pdf",
      });
      if (quotaError) return mapDocumentQuotaError(quotaError);
      return privateJson({
        data: {
          text: extracted.text,
          metadata: extracted.metadata,
          pageSpans: extracted.pageSpans,
          provenanceToken,
          quota: { maxDocumentsPerJakartaDay: 10, maxBytesPerJakartaDay: 10000000 },
        },
      });
    }

    const extracted = extractTextDocument(candidate.name, candidate.type, bytes);
    const extension = extracted.metadata.fileName.toLowerCase().match(/\\.[a-z0-9]+$/)?.[0];
    if (!extension) return graphProblemResponse(415, "UNSUPPORTED_DOCUMENT", "Ekstensi dokumen tidak didukung.");

    const { error: quotaError } = await supabase.rpc("reserve_ai_source_document_request", {
      p_workspace_id: workspaceId,
      p_request_key: requestKey,
      p_file_bytes: bytes.byteLength,
      p_file_extension: extension,
    });
    if (quotaError) return mapDocumentQuotaError(quotaError);

    return privateJson({
      data: {
        text: extracted.text,
        metadata: extracted.metadata,
        quota: { maxDocumentsPerJakartaDay: 10, maxBytesPerJakartaDay: 10000000 },
      },
    });
  } catch (cause) {
    if (cause instanceof PdfDocumentError || cause instanceof SourceProvenanceError) {
      return graphProblemResponse(cause.status, cause.code, cause.message);
    }
    if (cause instanceof SourceDocumentError) {
      return graphProblemResponse(cause.status, cause.code, cause.message);
    }
    return graphProblemResponse(422, "DOCUMENT_EXTRACTION_FAILED", "Dokumen tidak dapat diekstrak sebagai teks.");
  }
}
