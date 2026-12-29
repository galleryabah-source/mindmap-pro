import { createHash } from "node:crypto";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import type { SourcePageSpan } from "@/lib/domain/source-page-map";

export const AI_PDF_LIMITS = {
  maxFileBytes: 5_000_000,
  maxPages: 100,
  maxTextCharacters: 200_000,
  timeoutMs: 15_000,
} as const;

export type ExtractedPdfDocument = {
  text: string;
  pageSpans: SourcePageSpan[];
  metadata: {
    fileName: string;
    mediaType: "application/pdf";
    byteSize: number;
    characterCount: number;
    pageCount: number;
    sha256: string;
    extractionMethod: "pdf-text";
  };
};

export class PdfDocumentError extends Error {
  constructor(
    message: string,
    readonly code:
      | "UNSUPPORTED_DOCUMENT"
      | "DOCUMENT_TOO_LARGE"
      | "INVALID_PDF"
      | "PDF_PASSWORD_REQUIRED"
      | "PDF_PAGE_LIMIT"
      | "PDF_TEXT_LIMIT"
      | "PDF_TIMEOUT"
      | "PDF_NO_TEXT",
    readonly status: number,
  ) {
    super(message);
    this.name = "PdfDocumentError";
  }
}

function sanitizeFileName(fileName: string): string {
  return fileName.split(/[\\/]/).pop()
    ?.replace(/[\\u0000-\\u001f\\u007f]/g, "")
    .trim()
    .slice(0, 120) ?? "";
}

function isPasswordError(error: unknown): boolean {
  return typeof error === "object" && error !== null
    && "name" in error && (error as { name?: unknown }).name === "PasswordException";
}

function extractPageText(items: unknown[]): string {
  let output = "";
  for (const candidate of items) {
    if (!candidate || typeof candidate !== "object" || !("str" in candidate)
      || typeof (candidate as { str?: unknown }).str !== "string") continue;
    const item = candidate as { str: string; hasEOL?: boolean };
    if (!item.str) continue;
    if (output && !/[\\s]$/.test(output) && !/^[\\s,.;:!?)]/.test(item.str)) {
      output += " ";
    }
    output += item.str;
    if (item.hasEOL && !output.endsWith("\\n")) output += "\\n";
  }
  return output.trim();
}

export async function extractPdfDocument(
  fileName: string,
  mediaType: string,
  bytes: Uint8Array,
): Promise<ExtractedPdfDocument> {
  const safeName = sanitizeFileName(fileName);
  const normalizedType = mediaType.split(";")[0]?.trim().toLowerCase();
  if (!safeName.toLowerCase().endsWith(".pdf") || normalizedType !== "application/pdf") {
    throw new PdfDocumentError(
      "Format dokumen tidak cocok. Unggah file PDF dengan MIME application/pdf.",
      "UNSUPPORTED_DOCUMENT",
      415,
    );
  }
  if (bytes.byteLength === 0) {
    throw new PdfDocumentError("Dokumen PDF kosong.", "INVALID_PDF", 422);
  }
  if (bytes.byteLength > AI_PDF_LIMITS.maxFileBytes) {
    throw new PdfDocumentError("Ukuran PDF melebihi batas 5 MB.", "DOCUMENT_TOO_LARGE", 413);
  }

  const header = new TextDecoder("latin1").decode(bytes.slice(0, 1024));
  if (!header.includes("%PDF-")) {
    throw new PdfDocumentError("Header PDF tidak ditemukan atau file bukan PDF yang valid.", "INVALID_PDF", 422);
  }

  let loadingTask: ReturnType<typeof getDocument> | null = null;
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    if (loadingTask) void loadingTask.destroy();
  }, AI_PDF_LIMITS.timeoutMs);

  try {
    loadingTask = getDocument({
      data: bytes,
      isEvalSupported: false,
      enableXfa: false,
      stopAtErrors: true,
      useSystemFonts: false,
      disableFontFace: true,
    });
    const document = await loadingTask.promise;
    if (document.numPages < 1 || document.numPages > AI_PDF_LIMITS.maxPages) {
      throw new PdfDocumentError(
        "PDF harus berisi antara 1 dan 100 halaman.",
        "PDF_PAGE_LIMIT",
        413,
      );
    }

    const pageTexts: string[] = [];
    const pageSpans: SourcePageSpan[] = [];
    let text = "";

    for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
      const page = await document.getPage(pageNumber);
      const content = await page.getTextContent({ includeMarkedContent: false });
      const pageText = extractPageText(content.items as unknown[]);
      page.cleanup();

      if (pageNumber > 1) text += "\\n\\f\\n";
      const start = text.length;
      text += pageText;
      const end = text.length;
      pageTexts.push(pageText);
      pageSpans.push({
        page: pageNumber,
        start,
        end,
        ...(pageText ? {} : { empty: true }),
      });

      if (text.length > AI_PDF_LIMITS.maxTextCharacters) {
        throw new PdfDocumentError(
          "Teks hasil ekstraksi PDF melebihi batas 200.000 karakter.",
          "PDF_TEXT_LIMIT",
          413,
        );
      }
    }

    if (!pageTexts.some((pageText) => pageText.trim())) {
      throw new PdfDocumentError(
        "PDF tidak memiliki lapisan teks yang dapat diekstrak. Dokumen hasil scan memerlukan OCR yang belum diaktifkan.",
        "PDF_NO_TEXT",
        422,
      );
    }

    return {
      text,
      pageSpans,
      metadata: {
        fileName: safeName,
        mediaType: "application/pdf",
        byteSize: bytes.byteLength,
        characterCount: text.length,
        pageCount: document.numPages,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        extractionMethod: "pdf-text",
      },
    };
  } catch (error) {
    if (error instanceof PdfDocumentError) throw error;
    if (timedOut) {
      throw new PdfDocumentError(
        "Pemrosesan PDF melewati batas waktu 15 detik.",
        "PDF_TIMEOUT",
        408,
      );
    }
    if (isPasswordError(error)) {
      throw new PdfDocumentError(
        "PDF terenkripsi atau memerlukan kata sandi. PDF terlindungi belum didukung.",
        "PDF_PASSWORD_REQUIRED",
        422,
      );
    }
    throw new PdfDocumentError(
      "PDF rusak, tidak didukung, atau gagal diproses secara aman.",
      "INVALID_PDF",
      422,
    );
  } finally {
    clearTimeout(timeout);
    if (loadingTask) {
      try {
        await loadingTask.destroy();
      } catch {
        // Cleanup errors do not replace the extraction result.
      }
    }
  }
}
