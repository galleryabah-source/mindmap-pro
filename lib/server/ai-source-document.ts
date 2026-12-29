import { createHash } from "node:crypto";

export const AI_SOURCE_DOCUMENT_LIMITS = {
  maxFileBytes: 1_000_000,
  maxTextCharacters: 200_000,
} as const;

const ALLOWED_TYPES: Record<string, readonly string[]> = {
  ".txt": ["text/plain", "application/octet-stream"],
  ".md": ["text/markdown", "text/plain", "application/octet-stream"],
  ".markdown": ["text/markdown", "text/plain", "application/octet-stream"],
  ".csv": ["text/csv", "application/vnd.ms-excel", "text/plain", "application/octet-stream"],
  ".tsv": ["text/tab-separated-values", "text/plain", "application/octet-stream"],
};

export type ExtractedTextDocument = {
  text: string;
  metadata: {
    fileName: string;
    mediaType: string;
    byteSize: number;
    characterCount: number;
    sha256: string;
    extractionMethod: "text";
  };
};

export class SourceDocumentError extends Error {
  constructor(
    message: string,
    readonly code: "UNSUPPORTED_DOCUMENT" | "DOCUMENT_TOO_LARGE" | "INVALID_TEXT_ENCODING" | "BINARY_CONTENT" | "EMPTY_DOCUMENT",
    readonly status: number,
  ) {
    super(message);
    this.name = "SourceDocumentError";
  }
}

export function extractTextDocument(
  fileName: string,
  mediaType: string,
  bytes: Uint8Array,
): ExtractedTextDocument {
  const safeName = fileName.split(/[\\/]/).pop()?.replace(/[\\u0000-\\u001f\\u007f]/g, "").trim().slice(0, 120) ?? "";
  const extension = safeName.toLowerCase().match(/\\.[a-z0-9]+$/)?.[0] ?? "";
  const allowedMediaTypes = ALLOWED_TYPES[extension];
  const normalizedMediaType = mediaType.split(";")[0]?.trim().toLowerCase() || "application/octet-stream";

  if (!safeName || !allowedMediaTypes || !allowedMediaTypes.includes(normalizedMediaType)) {
    throw new SourceDocumentError(
      "Format dokumen belum didukung. Gunakan TXT, Markdown, CSV, atau TSV UTF-8.",
      "UNSUPPORTED_DOCUMENT",
      415,
    );
  }
  if (bytes.byteLength === 0) {
    throw new SourceDocumentError("Dokumen kosong.", "EMPTY_DOCUMENT", 422);
  }
  if (bytes.byteLength > AI_SOURCE_DOCUMENT_LIMITS.maxFileBytes) {
    throw new SourceDocumentError("Ukuran file melebihi batas 1 MB.", "DOCUMENT_TOO_LARGE", 413);
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new SourceDocumentError("Dokumen harus menggunakan encoding UTF-8 yang valid.", "INVALID_TEXT_ENCODING", 422);
  }

  if (text.includes("\\u0000") || /[\\u0001-\\u0008\\u000b\\u000c\\u000e-\\u001f]/.test(text)) {
    throw new SourceDocumentError("Konten terindikasi biner dan tidak dapat diproses sebagai teks.", "BINARY_CONTENT", 422);
  }
  if (text.length > AI_SOURCE_DOCUMENT_LIMITS.maxTextCharacters) {
    throw new SourceDocumentError("Teks hasil ekstraksi melebihi batas 200.000 karakter.", "DOCUMENT_TOO_LARGE", 413);
  }
  if (!text.trim()) {
    throw new SourceDocumentError("Dokumen tidak berisi teks yang dapat diproses.", "EMPTY_DOCUMENT", 422);
  }

  return {
    text,
    metadata: {
      fileName: safeName,
      mediaType: normalizedMediaType,
      byteSize: bytes.byteLength,
      characterCount: text.length,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      extractionMethod: "text",
    },
  };
}
