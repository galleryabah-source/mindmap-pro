export type SourcePageSpan = {
  page: number;
  start: number;
  end: number;
  empty?: boolean;
  method?: "pdf-text" | "ocr";
  confidence?: number;
};

export function validateSourcePageSpans(
  value: unknown,
  sourceText: string,
): SourcePageSpan[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 500) {
    throw new Error("Pemetaan halaman sumber harus berisi 1–500 halaman.");
  }

  let previousEnd = 0;
  return value.map((candidate, index) => {
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) {
      throw new Error(`Rentang halaman ke-${index + 1} tidak valid.`);
    }
    const span = candidate as Record<string, unknown>;
    if (span.page !== index + 1
      || !Number.isSafeInteger(span.start)
      || !Number.isSafeInteger(span.end)
      || (span.start as number) < previousEnd
      || (span.end as number) < (span.start as number)
      || (span.end as number) > sourceText.length
      || (span.empty === true
        ? (span.end as number) !== (span.start as number)
        : (span.end as number) === (span.start as number)
          || !sourceText.slice(span.start as number, span.end as number).trim())
      || (span.empty !== undefined && typeof span.empty !== "boolean")
      || (span.method !== undefined && span.method !== "pdf-text" && span.method !== "ocr")
      || (span.confidence !== undefined
        && (typeof span.confidence !== "number" || !Number.isFinite(span.confidence)
          || span.confidence < 0 || span.confidence > 100))
      || (span.method === "ocr" && span.confidence === undefined)
      || (span.method === "pdf-text" && span.confidence !== undefined)) {
      throw new Error(`Rentang halaman ke-${index + 1} tidak valid, tumpang tindih, atau di luar teks sumber.`);
    }
    previousEnd = span.end as number;
    return {
      page: span.page as number,
      start: span.start as number,
      end: span.end as number,
      ...(span.empty === true ? { empty: true } : {}),
      ...(span.method === undefined ? {} : { method: span.method }),
      ...(span.confidence === undefined ? {} : { confidence: span.confidence as number }),
    };
  });
}

export function resolveSourcePage(
  start: number,
  end: number,
  pageSpans: readonly SourcePageSpan[],
): number | null {
  const containing = pageSpans.find((span) => start >= span.start && end <= span.end);
  if (containing) return containing.page;

  if (pageSpans.some((span) => start < span.end && end > span.start)) {
    throw new Error("Kutipan sumber melintasi batas halaman; kutipan harus dipisahkan per halaman.");
  }
  throw new Error("Kutipan sumber tidak berada di dalam rentang halaman dokumen.");
}
