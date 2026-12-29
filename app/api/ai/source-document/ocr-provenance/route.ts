import { createHash } from "node:crypto";
import { validateSourcePageSpans, type SourcePageSpan } from "@/lib/domain/source-page-map";
import { createSourceProvenanceToken, SourceProvenanceError } from "@/lib/server/ai-source-provenance";
import {
  graphDatabaseErrorResponse,
  graphProblemResponse,
  requireAuthenticatedSupabase,
  requireSameOriginMutation,
} from "@/lib/server/graph-route";
import { isUuid, parseRequestId } from "@/lib/server/graph-api";
import { privateJson, readJsonBody } from "@/lib/server/private-json";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_REQUEST_BYTES = 900_000;
const MAX_FILE_BYTES = 4_000_000;
const MAX_TEXT_CHARACTERS = 200_000;
const MAX_OCR_PAGES = 5;
const LOW_CONFIDENCE_THRESHOLD = 75;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function safeFileName(value: string): string {
  return value.split(/[\\/]/).pop()
    ?.replace(/[\\u0000-\\u001f\\u007f]/g, "")
    .trim()
    .slice(0, 120) ?? "";
}

function mapQuotaError(error: { code?: string; message?: string }) {
  if (error.code === "23505" || error.message?.includes("AI_SOURCE_DOCUMENT_DUPLICATE")) {
    return graphProblemResponse(409, "AI_SOURCE_DOCUMENT_DUPLICATE", "Kunci permintaan OCR sudah pernah digunakan.");
  }
  if (error.code === "P0001" || error.message?.includes("AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED")) {
    return graphProblemResponse(429, "AI_SOURCE_DOCUMENT_QUOTA_EXCEEDED", "Batas harian ekstraksi sumber tercapai.");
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

  if (request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return graphProblemResponse(415, "UNSUPPORTED_MEDIA_TYPE", "Permintaan OCR harus menggunakan application/json.");
  }

  const requestKey = parseRequestId(request.headers.get("idempotency-key"));
  if (!requestKey) {
    return graphProblemResponse(422, "INVALID_REQUEST_ID", "Header Idempotency-Key wajib diisi (8–128 karakter).");
  }

  const body = await readJsonBody(request, MAX_REQUEST_BYTES);
  if (!body.ok) return graphProblemResponse(body.status, body.code, body.message);
  if (!isRecord(body.value)
    || !isUuid(body.value.workspaceId)
    || typeof body.value.fileName !== "string"
    || typeof body.value.fileByteSize !== "number"
    || !Number.isSafeInteger(body.value.fileByteSize)
    || body.value.fileByteSize < 1
    || body.value.fileByteSize > MAX_FILE_BYTES
    || typeof body.value.sourceText !== "string"
    || !body.value.sourceText.trim()
    || body.value.sourceText.length > MAX_TEXT_CHARACTERS
    || !Array.isArray(body.value.pageSpans)
    || body.value.pageSpans.length < 1
    || body.value.pageSpans.length > MAX_OCR_PAGES) {
    return graphProblemResponse(422, "INVALID_OCR_INPUT", "Metadata PDF, teks OCR, atau pemetaan halaman tidak valid. OCR dibatasi maksimal 5 halaman dan 200.000 karakter.");
  }

  const fileName = safeFileName(body.value.fileName);
  if (!fileName.toLowerCase().endsWith(".pdf")) {
    return graphProblemResponse(415, "UNSUPPORTED_DOCUMENT", "Nama file sumber harus berakhiran .pdf.");
  }

  let pageSpans: SourcePageSpan[];
  try {
    pageSpans = validateSourcePageSpans(body.value.pageSpans, body.value.sourceText);
    if (pageSpans.some((span) => span.method !== "ocr" || span.confidence === undefined)) {
      return graphProblemResponse(422, "INVALID_OCR_PROVENANCE", "Setiap halaman OCR harus memiliki metode dan nilai confidence dari engine.");
    }
  } catch {
    return graphProblemResponse(422, "INVALID_OCR_PROVENANCE", "Pemetaan halaman OCR tidak valid.");
  }

  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) {
    return graphProblemResponse(401, "AUTH_REQUIRED", "Silakan masuk sebelum memproses dokumen.");
  }

  const { data: membership, error: membershipError } = await supabase
    .from("workspace_members")
    .select("role")
    .eq("workspace_id", body.value.workspaceId)
    .eq("user_id", userData.user.id)
    .maybeSingle();

  if (membershipError) return graphDatabaseErrorResponse(membershipError);
  if (!membership || !["owner", "admin", "editor"].includes(membership.role)) {
    return graphProblemResponse(403, "AI_SOURCE_DOCUMENT_FORBIDDEN", "Hanya owner, admin, atau editor workspace yang dapat memproses OCR.");
  }

  let provenanceToken: string;
  try {
    provenanceToken = createSourceProvenanceToken({
      workspaceId: body.value.workspaceId,
      userId: userData.user.id,
      sourceText: body.value.sourceText,
      pageSpans,
    });
  } catch (error) {
    if (error instanceof SourceProvenanceError) {
      return graphProblemResponse(error.status, error.code, error.message);
    }
    return graphProblemResponse(503, "SOURCE_PROVENANCE_NOT_CONFIGURED", "Verifikasi provenance OCR belum tersedia.");
  }

  // The PDF remains in the browser. Charge the exact UTF-8 OCR text bytes,
  // not a client-asserted PDF byte count, against the shared daily byte quota.
  const billableTextBytes = new TextEncoder().encode(body.value.sourceText).byteLength;
  const { error: quotaError } = await supabase.rpc("reserve_ai_source_document_request", {
    p_workspace_id: body.value.workspaceId,
    p_request_key: requestKey,
    p_file_bytes: billableTextBytes,
    p_file_extension: ".pdf",
  });
  if (quotaError) return mapQuotaError(quotaError);

  const confidenceValues = pageSpans.map((span) => span.confidence ?? 0);
  const averageConfidence = Math.round(
    confidenceValues.reduce((sum, value) => sum + value, 0) / confidenceValues.length,
  );
  const lowConfidencePages = pageSpans
    .filter((span) => (span.confidence ?? 0) < LOW_CONFIDENCE_THRESHOLD)
    .map((span) => span.page);

  return privateJson({
    data: {
      text: body.value.sourceText,
      pageSpans,
      provenanceToken,
      metadata: {
        fileName,
        mediaType: "application/pdf",
        byteSize: body.value.fileByteSize,
        characterCount: body.value.sourceText.length,
        pageCount: pageSpans.length,
        sha256: createHash("sha256").update(body.value.sourceText, "utf8").digest("hex"),
        extractionMethod: "ocr",
        averageConfidence,
        lowConfidencePages,
        confidenceSource: "browser-tesseract-advisory",
      },
      quota: { maxDocumentsPerJakartaDay: 10, maxBytesPerJakartaDay: 10000000 },
    },
  });
}
