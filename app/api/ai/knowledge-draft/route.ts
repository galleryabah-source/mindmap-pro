import {
  AI_PROVIDER_LIMITS,
  AIProviderError,
  generateKnowledgeDraft,
  getAIKnowledgeConfig,
} from "@/lib/server/ai-knowledge-provider";
import {
  graphDatabaseErrorResponse,
  graphProblemResponse,
  requireAuthenticatedSupabase,
  requireSameOriginMutation,
} from "@/lib/server/graph-route";
import { isUuid, parseRequestId } from "@/lib/server/graph-api";
import { privateJson, readJsonBody } from "@/lib/server/private-json";
import { verifySourceProvenanceToken, SourceProvenanceError } from "@/lib/server/ai-source-provenance";
import type { SourcePageSpan } from "@/lib/domain/source-page-map";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_REQUEST_BYTES = 900_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapQuotaError(error: { code?: string; message?: string }) {
  if (error.code === "23505" || error.message?.includes("AI_REQUEST_DUPLICATE")) {
    return graphProblemResponse(409, "AI_REQUEST_DUPLICATE", "Kunci permintaan sudah pernah digunakan. Buat permintaan baru jika ingin menjalankan generasi ulang.");
  }
  if (error.code === "P0001" || error.message?.includes("AI_QUOTA_EXCEEDED")) {
    return graphProblemResponse(429, "AI_QUOTA_EXCEEDED", "Batas harian AI tercapai: maksimal 2 permintaan dan 100.000 karakter sumber per pengguna per hari.");
  }
  if (error.code === "42501") {
    return graphProblemResponse(403, "AI_FORBIDDEN", "Akun tidak memiliki izin untuk menggunakan AI pada workspace ini.");
  }
  return graphDatabaseErrorResponse(error);
}

export async function GET() {
  try {
    const auth = await requireAuthenticatedSupabase();
    if (!auth.supabase) return auth.response;
    const config = getAIKnowledgeConfig();
    return privateJson({
      data: {
        enabled: config !== null,
        provider: "vercel-ai-gateway",
        limits: {
          maxSourceCharacters: AI_PROVIDER_LIMITS.maxSourceCharacters,
          maxRequestsPerJakartaDay: AI_PROVIDER_LIMITS.maxRequestsPerJakartaDay,
          maxSourceCharactersPerJakartaDay: AI_PROVIDER_LIMITS.maxSourceCharactersPerJakartaDay,
          maxOutputTokens: AI_PROVIDER_LIMITS.maxOutputTokens,
        },
      },
    });
  } catch {
    return graphProblemResponse(503, "AI_STATUS_UNAVAILABLE", "Status layanan AI belum tersedia.");
  }
}

export async function POST(request: Request) {
  let reservationMade = false;
  let supabase: Awaited<ReturnType<typeof requireAuthenticatedSupabase>>["supabase"] = null;
  let requestKey: string | null = null;
  let providerConfig: ReturnType<typeof getAIKnowledgeConfig> = null;

  try {
    const originProblem = requireSameOriginMutation(request);
    if (originProblem) return originProblem;

    const auth = await requireAuthenticatedSupabase();
    if (!auth.supabase) return auth.response;
    supabase = auth.supabase;

    const requestId = parseRequestId(request.headers.get("idempotency-key"));
    if (!requestId) {
      return graphProblemResponse(422, "INVALID_REQUEST_ID", "Header Idempotency-Key wajib diisi (8–128 karakter).");
    }
    requestKey = requestId;

    const body = await readJsonBody(request, MAX_REQUEST_BYTES);
    if (!body.ok) return graphProblemResponse(body.status, body.code, body.message);
    if (!isRecord(body.value)
      || !isUuid(body.value.workspaceId)
      || typeof body.value.sourceText !== "string"
      || body.value.sourceText.trim().length === 0
      || body.value.sourceText.length > AI_PROVIDER_LIMITS.maxSourceCharacters
      || (body.value.extractionMethod !== "text" && body.value.extractionMethod !== "pdf-text" && body.value.extractionMethod !== "ocr" && body.value.extractionMethod !== "manual")) {
      return graphProblemResponse(422, "INVALID_AI_INPUT", "Workspace, teks sumber, atau metode ekstraksi tidak valid. Batas teks sumber 50.000 karakter untuk generasi AI.");
    }

    const { data: userData, error: userError } = await supabase.auth.getUser();
    if (userError || !userData.user) {
      return graphProblemResponse(401, "AUTH_REQUIRED", "Silakan masuk sebelum menggunakan AI.");
    }

    const { data: membership, error: membershipError } = await supabase
      .from("workspace_members")
      .select("role")
      .eq("workspace_id", body.value.workspaceId)
      .eq("user_id", userData.user.id)
      .maybeSingle();

    if (membershipError) return graphDatabaseErrorResponse(membershipError);
    if (!membership || !["owner", "admin", "editor"].includes(membership.role)) {
      return graphProblemResponse(403, "AI_FORBIDDEN", "Hanya owner, admin, atau editor workspace yang dapat menggunakan AI.");
    }

    let verifiedPageSpans: SourcePageSpan[] | undefined;
    if (body.value.extractionMethod === "pdf-text" || body.value.extractionMethod === "ocr") {
      try {
        verifiedPageSpans = verifySourceProvenanceToken({
          token: body.value.sourceProvenanceToken,
          workspaceId: body.value.workspaceId,
          userId: userData.user.id,
          sourceText: body.value.sourceText,
        });
      } catch (error) {
        if (error instanceof SourceProvenanceError) {
          return graphProblemResponse(error.status, error.code, error.message);
        }
        return graphProblemResponse(422, "SOURCE_PROVENANCE_INVALID", "Provenance PDF tidak dapat diverifikasi.");
      }
    } else if (body.value.sourceProvenanceToken !== undefined) {
      return graphProblemResponse(422, "SOURCE_PROVENANCE_INVALID", "Token provenance hanya berlaku untuk hasil ekstraksi PDF atau OCR.");
    }

    providerConfig = getAIKnowledgeConfig();
    if (!providerConfig) {
      return graphProblemResponse(503, "AI_NOT_CONFIGURED", "Generasi AI belum diaktifkan. Admin harus mengonfigurasi AI_KNOWLEDGE_ENABLED, AI_GATEWAY_API_KEY, dan AI_KNOWLEDGE_MODEL di lingkungan server.");
    }

    const { error: reserveError } = await supabase.rpc("reserve_ai_generation_request", {
      p_workspace_id: body.value.workspaceId,
      p_request_key: requestId,
      p_input_characters: body.value.sourceText.length,
    });
    if (reserveError) return mapQuotaError(reserveError);
    reservationMade = true;

    const result = await generateKnowledgeDraft(providerConfig, {
      sourceText: body.value.sourceText,
      extractionMethod: body.value.extractionMethod,
      sourceId: `request:${requestId}`,
      pageSpans: verifiedPageSpans,
    });

    const { error: completionError } = await supabase.rpc("complete_ai_generation_request", {
      p_request_key: requestId,
      p_status: "succeeded",
      p_provider: result.provider,
      p_model: result.model,
      p_prompt_tokens: result.promptTokens,
      p_completion_tokens: result.completionTokens,
      p_error_code: null,
    });
    if (completionError) {
      try {
        await supabase.rpc("complete_ai_generation_request", {
          p_request_key: requestId,
          p_status: "failed",
          p_provider: result.provider,
          p_model: result.model,
          p_prompt_tokens: result.promptTokens,
          p_completion_tokens: result.completionTokens,
          p_error_code: "AI_AUDIT_UNAVAILABLE",
        });
      } catch {
        // Keep the original audit failure as the authoritative response.
      }
      reservationMade = false;
      return graphProblemResponse(503, "AI_AUDIT_UNAVAILABLE", "Hasil AI tidak dapat dikembalikan karena pencatatan audit belum berhasil.");
    }
    reservationMade = false;

    return privateJson({
      data: {
        draft: result.draft,
        usage: {
          provider: result.provider,
          model: result.model,
          promptTokens: result.promptTokens,
          completionTokens: result.completionTokens,
        },
      },
    });
  } catch (error) {
    if (reservationMade && supabase && requestKey) {
      const providerError = error instanceof AIProviderError ? error : null;
      try {
        await supabase.rpc("complete_ai_generation_request", {
          p_request_key: requestKey,
          p_status: "failed",
          p_provider: "vercel-ai-gateway",
          p_model: providerConfig?.model ?? null,
          p_prompt_tokens: null,
          p_completion_tokens: null,
          p_error_code: providerError?.code ?? "AI_INTERNAL_ERROR",
        });
      } catch {
        // The request remains reserved and counted; never retry provider work automatically.
      }
    }
    if (error instanceof AIProviderError) {
      return graphProblemResponse(error.status, error.code, error.message);
    }
    return graphProblemResponse(503, "AI_GENERATION_UNAVAILABLE", "Permintaan AI tidak dapat diselesaikan. Batas kuota tetap berlaku untuk permintaan yang sudah direservasi.");
  }
}
