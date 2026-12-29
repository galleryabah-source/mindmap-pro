import { describe, expect, it } from "vitest";
import {
  AI_PDF_OCR_LIMITS,
  BrowserPdfOcrError,
  extractScannedPdfInBrowser,
} from "../lib/client/ai-pdf-ocr";

describe("browser-side PDF OCR input guardrails", () => {
  it("rejects non-PDF MIME types before loading the OCR engine", async () => {
    const file = new File(["not a PDF"], "scan.pdf", { type: "text/plain" });
    await expect(extractScannedPdfInBrowser(file)).rejects.toMatchObject({
      code: "OCR_UNSUPPORTED_DOCUMENT",
    });
  });

  it("rejects empty and oversized files before loading PDF.js or Tesseract", async () => {
    const empty = new File([], "empty.pdf", { type: "application/pdf" });
    await expect(extractScannedPdfInBrowser(empty)).rejects.toBeInstanceOf(BrowserPdfOcrError);

    const oversized = new File(
      [new Uint8Array(AI_PDF_OCR_LIMITS.maxFileBytes + 1)],
      "large.pdf",
      { type: "application/pdf" },
    );
    await expect(extractScannedPdfInBrowser(oversized)).rejects.toMatchObject({
      code: "OCR_DOCUMENT_TOO_LARGE",
    });
  });
});
