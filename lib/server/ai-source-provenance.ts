import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import {
  validateSourcePageSpans,
  type SourcePageSpan,
} from "@/lib/domain/source-page-map";

const TOKEN_TTL_MS = 30 * 60 * 1000;
const TOKEN_VERSION = 1;

type SourceProvenancePayload = {
  version: 1;
  workspaceId: string;
  userId: string;
  sourceSha256: string;
  pageSpans: SourcePageSpan[];
  issuedAt: number;
  expiresAt: number;
};

export class SourceProvenanceError extends Error {
  constructor(
    message: string,
    readonly code: "SOURCE_PROVENANCE_NOT_CONFIGURED" | "SOURCE_PROVENANCE_INVALID" | "SOURCE_PROVENANCE_EXPIRED",
    readonly status: number,
  ) {
    super(message);
    this.name = "SourceProvenanceError";
  }
}

function getSecret(): string {
  const secret = process.env.AI_SOURCE_PROVENANCE_SECRET?.trim();
  if (!secret || secret.length < 32) {
    throw new SourceProvenanceError(
      "Verifikasi provenance dokumen belum dikonfigurasi di server.",
      "SOURCE_PROVENANCE_NOT_CONFIGURED",
      503,
    );
  }
  return secret;
}

function sign(encodedPayload: string, secret: string): string {
  return createHmac("sha256", secret).update(encodedPayload).digest("base64url");
}

function sourceHash(sourceText: string): string {
  return createHash("sha256").update(sourceText, "utf8").digest("hex");
}

export function createSourceProvenanceToken(input: {
  workspaceId: string;
  userId: string;
  sourceText: string;
  pageSpans: SourcePageSpan[];
  now?: number;
}): string {
  const secret = getSecret();
  const now = input.now ?? Date.now();
  const payload: SourceProvenancePayload = {
    version: TOKEN_VERSION,
    workspaceId: input.workspaceId,
    userId: input.userId,
    sourceSha256: sourceHash(input.sourceText),
    pageSpans: validateSourcePageSpans(input.pageSpans, input.sourceText),
    issuedAt: now,
    expiresAt: now + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  return `${encoded}.${sign(encoded, secret)}`;
}

export function verifySourceProvenanceToken(input: {
  token: unknown;
  workspaceId: string;
  userId: string;
  sourceText: string;
  now?: number;
}): SourcePageSpan[] {
  if (typeof input.token !== "string" || input.token.length > 20_000) {
    throw new SourceProvenanceError(
      "Token provenance dokumen tidak valid.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }

  const secret = getSecret();
  const parts = input.token.split(".");
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new SourceProvenanceError(
      "Token provenance dokumen tidak valid.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }

  const expected = Buffer.from(sign(parts[0], secret), "base64url");
  const actual = Buffer.from(parts[1], "base64url");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new SourceProvenanceError(
      "Tanda tangan provenance dokumen tidak cocok.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
  } catch {
    throw new SourceProvenanceError(
      "Payload provenance dokumen tidak dapat dibaca.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new SourceProvenanceError(
      "Payload provenance dokumen tidak valid.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }
  const value = payload as Record<string, unknown>;
  const now = input.now ?? Date.now();
  if (value.version !== TOKEN_VERSION
    || value.workspaceId !== input.workspaceId
    || value.userId !== input.userId
    || typeof value.sourceSha256 !== "string"
    || value.sourceSha256 !== sourceHash(input.sourceText)
    || !Number.isSafeInteger(value.issuedAt)
    || !Number.isSafeInteger(value.expiresAt)
    || (value.issuedAt as number) > now + 60_000) {
    throw new SourceProvenanceError(
      "Provenance tidak cocok dengan pengguna, workspace, atau teks sumber.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }
  if ((value.expiresAt as number) < now || (value.expiresAt as number) - (value.issuedAt as number) > TOKEN_TTL_MS) {
    throw new SourceProvenanceError(
      "Token provenance dokumen sudah kedaluwarsa. Unggah ulang PDF sumber.",
      "SOURCE_PROVENANCE_EXPIRED",
      422,
    );
  }

  try {
    return validateSourcePageSpans(value.pageSpans, input.sourceText);
  } catch {
    throw new SourceProvenanceError(
      "Pemetaan halaman pada token provenance tidak valid.",
      "SOURCE_PROVENANCE_INVALID",
      422,
    );
  }
}
