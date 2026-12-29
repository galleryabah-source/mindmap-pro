"use client";

import type { SourcePageSpan } from "@/lib/domain/source-page-map";

export const AI_PDF_OCR_LIMITS = {
  maxFileBytes: 4_000_000,
  maxPages: 5,
  maxRenderedDimension: 1_600,
  minConfidence: 75,
  maxTextCharacters: 200_000,
  timeoutMs: 60_000,
} as const;

export type PdfOcrProgress = {
  page: number;
  totalPages: number;
  status: string;
  progress: number;
};

export type BrowserOcrResult = {
  text: string;
  pageSpans: SourcePageSpan[];
  metadata: {
    fileName: string;
    mediaType: "application/pdf";
    byteSize: number;
    characterCount: number;
    pageCount: number;
    extractionMethod: "ocr";
    averageConfidence: number;
    lowConfidencePages: number[];
  };
};

export class BrowserPdfOcrError extends Error {
  constructor(
    message: string,
    readonly code:
      | "OCR_UNSUPPORTED_DOCUMENT"
      | "OCR_DOCUMENT_TOO_LARGE"
      | "OCR_PAGE_LIMIT"
      | "OCR_TEXT_LIMIT"
      | "OCR_NO_TEXT"
      | "OCR_TIMEOUT"
      | "OCR_ENGINE_UNAVAILABLE"
      | "OCR_RENDER_FAILED",
  ) {
    super(message);
    this.name = "BrowserPdfOcrError";
  }
}

function sanitizeFileName(fileName: string): string {
  return fileName.split(/[\\/]/).pop()
    ?.replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, 120) ?? "";
}

export async function extractScannedPdfInBrowser(
  file: File,
  onProgress?: (progress: PdfOcrProgress) => void,
): Promise<BrowserOcrResult> {
  const fileName = sanitizeFileName(file.name);
  if (!fileName.toLowerCase().endsWith(".pdf") || file.type !== "application/pdf") {
    throw new BrowserPdfOcrError(
      "OCR hanya menerima file PDF dengan MIME application/pdf.",
      "OCR_UNSUPPORTED_DOCUMENT",
    );
  }
  if (file.size < 1 || file.size > AI_PDF_OCR_LIMITS.maxFileBytes) {
    throw new BrowserPdfOcrError(
      "Ukuran PDF untuk OCR harus antara 1 byte dan 4 MB.",
      "OCR_DOCUMENT_TOO_LARGE",
    );
  }

  const pdfTaskRef: { current: ReturnType<typeof import("pdfjs-dist/legacy/build/pdf.mjs").getDocument> | null } = { current: null };
  const workerRef: { current: Awaited<ReturnType<typeof import("tesseract.js").createWorker>> | null } = { current: null };
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;

  const timeoutPromise = new Promise<never>((_, reject) => {
    timeoutHandle = setTimeout(() => {
      timedOut = true;
      if (pdfTaskRef.current) void pdfTaskRef.current.destroy();
      reject(new BrowserPdfOcrError(
        "OCR melewati batas waktu 60 detik. Coba PDF yang lebih ringkas atau resolusi lebih rendah.",
        "OCR_TIMEOUT",
      ));
    }, AI_PDF_OCR_LIMITS.timeoutMs);
  });

  const processing = (async () => {
    try {
      const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
      pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@6.5.438/legacy/build/pdf.worker.min.mjs";

      const pdfLoadingTask = pdfjs.getDocument({
        data: await file.arrayBuffer(),
        enableXfa: false,
        stopAtErrors: true,
      });
      pdfTaskRef.current = pdfLoadingTask;
      if (timedOut) {
        await pdfLoadingTask.destroy();
        throw new BrowserPdfOcrError("OCR melewati batas waktu.", "OCR_TIMEOUT");
      }
      const pdfDocument = await pdfLoadingTask.promise;

      if (pdfDocument.numPages < 1 || pdfDocument.numPages > AI_PDF_OCR_LIMITS.maxPages) {
        throw new BrowserPdfOcrError(
          "OCR lokal dibatasi maksimal 5 halaman per dokumen. Pisahkan PDF menjadi beberapa bagian.",
          "OCR_PAGE_LIMIT",
        );
      }

      const tesseract = await import("tesseract.js");
      const ocrWorker = await tesseract.createWorker("ind", 1, {
        workerPath: "https://cdn.jsdelivr.net/npm/tesseract.js@7.0.0/dist/worker.min.js",
        corePath: "https://cdn.jsdelivr.net/npm/tesseract.js-core@7.0.0",
        langPath: "https://cdn.jsdelivr.net/gh/tesseract-ocr/tessdata_fast@87416418657359cb625c412a48b6e1d6d41c29bd",
        gzip: false,
        cacheMethod: "write",
        logger: (message: { status?: string; progress?: number }) => {
          onProgress?.({
            page: 0,
            totalPages: pdfDocument.numPages,
            status: message.status ?? "Menyiapkan OCR",
            progress: typeof message.progress === "number" ? message.progress : 0,
          });
        },
      });
      workerRef.current = ocrWorker;
      if (timedOut) {
        await ocrWorker.terminate();
        throw new BrowserPdfOcrError("OCR melewati batas waktu.", "OCR_TIMEOUT");
      }

      const textParts: string[] = [];
      const pageSpans: SourcePageSpan[] = [];
      const confidences: number[] = [];
      const lowConfidencePages: number[] = [];
      let text = "";

      for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber += 1) {
        if (timedOut) {
          throw new BrowserPdfOcrError("OCR melewati batas waktu.", "OCR_TIMEOUT");
        }

        onProgress?.({
          page: pageNumber,
          totalPages: pdfDocument.numPages,
          status: `Merender halaman ${pageNumber} dari ${pdfDocument.numPages}`,
          progress: (pageNumber - 1) / pdfDocument.numPages,
        });

        const page = await pdfDocument.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(
          1.5,
          AI_PDF_OCR_LIMITS.maxRenderedDimension / Math.max(baseViewport.width, baseViewport.height),
        );
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        const context = canvas.getContext("2d", { alpha: false });
        if (!context) {
          page.cleanup();
          throw new BrowserPdfOcrError("Browser tidak dapat membuat canvas untuk OCR.", "OCR_RENDER_FAILED");
        }

        try {
          await page.render({
            canvas,
            canvasContext: context,
            viewport,
          }).promise;
          const result = await ocrWorker.recognize(canvas);
          const pageText = result.data.text.trim();
          const confidence = Number.isFinite(result.data.confidence)
            ? Math.max(0, Math.min(100, result.data.confidence))
            : 0;

          if (pageNumber > 1) text += "\\n\\f\\n";
          const start = text.length;
          text += pageText;
          const end = text.length;
          textParts.push(pageText);
          confidences.push(confidence);
          if (confidence < AI_PDF_OCR_LIMITS.minConfidence) lowConfidencePages.push(pageNumber);
          pageSpans.push({
            page: pageNumber,
            start,
            end,
            method: "ocr",
            confidence,
            ...(pageText ? {} : { empty: true }),
          });

          if (text.length > AI_PDF_OCR_LIMITS.maxTextCharacters) {
            throw new BrowserPdfOcrError(
              "Teks hasil OCR melebihi batas 200.000 karakter.",
              "OCR_TEXT_LIMIT",
            );
          }
          onProgress?.({
            page: pageNumber,
            totalPages: pdfDocument.numPages,
            status: `OCR halaman ${pageNumber} selesai`,
            progress: pageNumber / pdfDocument.numPages,
          });
        } finally {
          page.cleanup();
          canvas.width = 0;
          canvas.height = 0;
        }
      }

      if (!textParts.some((part) => part.trim())) {
        throw new BrowserPdfOcrError(
          "OCR tidak menemukan teks yang dapat dibaca pada PDF ini.",
          "OCR_NO_TEXT",
        );
      }

      const averageConfidence = confidences.length
        ? Math.round(confidences.reduce((sum, value) => sum + value, 0) / confidences.length)
        : 0;

      return {
        text,
        pageSpans,
        metadata: {
          fileName,
          mediaType: "application/pdf" as const,
          byteSize: file.size,
          characterCount: text.length,
          pageCount: pdfDocument.numPages,
          extractionMethod: "ocr" as const,
          averageConfidence,
          lowConfidencePages,
        },
      };
    } catch (error) {
      if (error instanceof BrowserPdfOcrError) throw error;
      throw new BrowserPdfOcrError(
        "Mesin OCR tidak tersedia atau gagal memproses PDF. Periksa koneksi untuk mengunduh model Bahasa Indonesia, lalu coba kembali.",
        "OCR_ENGINE_UNAVAILABLE",
      );
    }
  })();

  try {
    return await Promise.race([processing, timeoutPromise]);
  } finally {
    if (timeoutHandle) clearTimeout(timeoutHandle);
    if (timedOut && workerRef.current) {
      try {
        await workerRef.current.terminate();
      } catch {
        // Timeout cleanup must not mask the original OCR error.
      }
    } else if (workerRef.current) {
      await workerRef.current.terminate();
    }
    if (pdfTaskRef.current) {
      try {
        await pdfTaskRef.current.destroy();
      } catch {
        // PDF cleanup errors do not replace the extraction result.
      }
    }
  }
}
