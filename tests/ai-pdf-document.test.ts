import { describe, expect, it } from "vitest";
import { extractPdfDocument, PdfDocumentError, AI_PDF_LIMITS } from "../lib/server/ai-pdf-document";
import { validateSourcePageSpans } from "../lib/domain/source-page-map";

const encoder = new TextEncoder();

function makePdf(pages: string[]): Uint8Array {
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${pages.map((_, index) => `${4 + index * 2} 0 R`).join(" ")}] /Count ${pages.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];

  for (let index = 0; index < pages.length; index += 1) {
    const pageObjectId = 4 + index * 2;
    const contentObjectId = pageObjectId + 1;
    const pageText = pages[index].replaceAll("\\\\", "\\\\\\\\").replaceAll("(", "\\\\(").replaceAll(")", "\\\\)");
    const stream = pageText
      ? `BT /F1 12 Tf 72 720 Td (${pageText}) Tj ET`
      : "";
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjectId} 0 R >>`,
    );
    objects.push(`<< /Length ${stream.length} >>\\nstream\\n${stream}\\nendstream`);
  }

  let pdf = "%PDF-1.7\\n%-----\\n";
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(encoder.encode(pdf).length);
    pdf += `${index + 1} 0 obj\\n${object}\\nendobj\\n`;
  });
  const xrefOffset = encoder.encode(pdf).length;
  pdf += `xref\\n0 ${objects.length + 1}\\n0000000000 65535 f \\n`;
  for (const offset of offsets.slice(1)) {
    pdf += `${String(offset).padStart(10, "0")} 00000 n \\n`;
  }
  pdf += `trailer\\n<< /Size ${objects.length + 1} /Root 1 0 R >>\\nstartxref\\n${xrefOffset}\\n%%EOF\\n`;
  return encoder.encode(pdf);
}

describe("native PDF text extraction", () => {
  it("extracts text page by page and returns exact page spans", async () => {
    const bytes = makePdf(["Tujuan halaman satu", "Risiko halaman dua"]);
    const result = await extractPdfDocument("memo.pdf", "application/pdf", bytes);
    expect(result.text).toContain("Tujuan halaman satu");
    expect(result.text).toContain("Risiko halaman dua");
    expect(result.metadata).toMatchObject({
      fileName: "memo.pdf",
      mediaType: "application/pdf",
      pageCount: 2,
      extractionMethod: "pdf-text",
    });
    expect(result.metadata.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(result.pageSpans).toHaveLength(2);
    expect(result.text.slice(result.pageSpans[0].start, result.pageSpans[0].end)).toContain("Tujuan halaman satu");
    expect(result.text.slice(result.pageSpans[1].start, result.pageSpans[1].end)).toContain("Risiko halaman dua");
    expect(validateSourcePageSpans(result.pageSpans, result.text)).toHaveLength(2);
  });

  it("preserves page numbering when the source contains an empty page", async () => {
    const result = await extractPdfDocument("three-pages.pdf", "application/pdf", makePdf(["Halaman satu", "", "Halaman tiga"]));
    expect(result.pageSpans).toHaveLength(3);
    expect(result.pageSpans[1]).toMatchObject({ page: 2, empty: true });
    expect(result.pageSpans[2].page).toBe(3);
    expect(result.text.slice(result.pageSpans[2].start, result.pageSpans[2].end)).toContain("Halaman tiga");
  });

  it("rejects invalid MIME, invalid headers and empty PDFs", async () => {
    await expect(extractPdfDocument("memo.pdf", "text/plain", encoder.encode("%PDF-1.7")))
      .rejects.toBeInstanceOf(PdfDocumentError);
    await expect(extractPdfDocument("memo.pdf", "application/pdf", encoder.encode("not a PDF")))
      .rejects.toMatchObject({ code: "INVALID_PDF" });
    await expect(extractPdfDocument("memo.pdf", "application/pdf", new Uint8Array()))
      .rejects.toMatchObject({ code: "INVALID_PDF" });
  });

  it("rejects PDFs with no extractable text and over the page limit", async () => {
    await expect(extractPdfDocument("blank.pdf", "application/pdf", makePdf(["", ""])))
      .rejects.toMatchObject({ code: "PDF_NO_TEXT" });
    await expect(extractPdfDocument(
      "many-pages.pdf",
      "application/pdf",
      makePdf(Array.from({ length: AI_PDF_LIMITS.maxPages + 1 }, () => "Page")),
    )).rejects.toMatchObject({ code: "PDF_PAGE_LIMIT" });
  });

  it("enforces the bounded PDF byte limit", async () => {
    await expect(extractPdfDocument(
      "large.pdf",
      "application/pdf",
      new Uint8Array(AI_PDF_LIMITS.maxFileBytes + 1),
    )).rejects.toMatchObject({ code: "DOCUMENT_TOO_LARGE" });
  });
});
