import { describe, expect, it } from "vitest";
import {
  resolveSourcePage,
  validateSourcePageSpans,
  type SourcePageSpan,
} from "../lib/domain/source-page-map";

describe("source page map OCR metadata", () => {
  const sourceText = "Hasil OCR halaman satu.\\n\\f\\nHasil OCR halaman dua.";

  it("preserves page-level OCR confidence and method after validation", () => {
    const spans: SourcePageSpan[] = [
      { page: 1, start: 0, end: "Hasil OCR halaman satu.".length, method: "ocr", confidence: 88 },
      { page: 2, start: sourceText.indexOf("Hasil OCR halaman dua"), end: sourceText.length, method: "ocr", confidence: 61 },
    ];
    expect(validateSourcePageSpans(spans, sourceText)).toEqual(spans);
    expect(resolveSourcePage(spans[1].start, spans[1].end, spans)).toBe(2);
  });

  it("rejects missing OCR confidence and invalid confidence ranges", () => {
    expect(() => validateSourcePageSpans([
      { page: 1, start: 0, end: sourceText.length, method: "ocr" },
    ], sourceText)).toThrow(/rentang halaman/i);
    expect(() => validateSourcePageSpans([
      { page: 1, start: 0, end: sourceText.length, method: "ocr", confidence: 101 },
    ], sourceText)).toThrow(/rentang halaman/i);
    expect(() => validateSourcePageSpans([
      { page: 1, start: 0, end: sourceText.length, method: "pdf-text", confidence: 90 },
    ], sourceText)).toThrow(/rentang halaman/i);
  });

  it("keeps empty OCR pages in the page map without inventing text", () => {
    const spans: SourcePageSpan[] = [
      { page: 1, start: 0, end: 0, empty: true, method: "ocr", confidence: 0 },
      { page: 2, start: 3, end: sourceText.length, method: "ocr", confidence: 85 },
    ];
    const text = "\\n\\f\\nHasil OCR halaman dua.";
    expect(validateSourcePageSpans(spans, text)).toEqual(spans);
    expect(resolveSourcePage(3, text.length, spans)).toBe(2);
  });
});
