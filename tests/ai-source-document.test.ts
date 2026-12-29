import { describe, expect, it } from "vitest";
import {
  AI_SOURCE_DOCUMENT_LIMITS,
  extractTextDocument,
  SourceDocumentError,
} from "../lib/server/ai-source-document";

const encoder = new TextEncoder();

describe("AI source document extraction", () => {
  it("extracts UTF-8 plain text and returns content hash and bounded metadata", () => {
    const text = "Ringkasan kebijakan: keputusan harus berbasis bukti.\n";
    const result = extractTextDocument("memo.txt", "text/plain", encoder.encode(text));
    expect(result.text).toBe(text);
    expect(result.metadata).toMatchObject({
      fileName: "memo.txt",
      mediaType: "text/plain",
      byteSize: encoder.encode(text).byteLength,
      characterCount: text.length,
      extractionMethod: "text",
    });
    expect(result.metadata.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("supports Markdown, CSV and TSV without changing their original text", () => {
    const cases = [
      ["report.md", "text/markdown", "# Laporan\nIsi"],
      ["table.csv", "text/csv", "nama,nilai\nA,10"],
      ["table.tsv", "text/tab-separated-values", "nama\tnilai\nA\t10"],
    ] as const;
    for (const [name, mime, text] of cases) {
      expect(extractTextDocument(name, mime, encoder.encode(text)).text).toBe(text);
    }
  });

  it("rejects unsupported formats, invalid MIME and executable document formats", () => {
    for (const [name, mime] of [
      ["document.pdf", "application/pdf"],
      ["script.js", "text/plain"],
      ["document.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
      ["memo.txt", "application/pdf"],
    ]) {
      expect(() => extractTextDocument(name, mime, encoder.encode("content")))
        .toThrowError(SourceDocumentError);
    }
  });

  it("rejects malformed UTF-8 and binary control bytes", () => {
    expect(() => extractTextDocument("memo.txt", "text/plain", new Uint8Array([0xc3, 0x28])))
      .toThrow(/UTF-8/i);
    expect(() => extractTextDocument("memo.txt", "text/plain", new Uint8Array([65, 0, 66])))
      .toThrow(/biner/i);
  });

  it("rejects empty content and enforces file and extracted character limits", () => {
    expect(() => extractTextDocument("empty.txt", "text/plain", new Uint8Array()))
      .toThrow(/kosong/i);
    expect(() => extractTextDocument(
      "large.txt",
      "text/plain",
      encoder.encode("a".repeat(AI_SOURCE_DOCUMENT_LIMITS.maxTextCharacters + 1)),
    )).toThrow(/200.000 karakter/i);
    expect(() => extractTextDocument(
      "large.txt",
      "text/plain",
      new Uint8Array(AI_SOURCE_DOCUMENT_LIMITS.maxFileBytes + 1).fill(65),
    )).toThrow(/1 MB/i);
  });

  it("strips path traversal from the displayed filename", () => {
    const result = extractTextDocument("../../private/memo.txt", "text/plain", encoder.encode("safe"));
    expect(result.metadata.fileName).toBe("memo.txt");
  });
});
