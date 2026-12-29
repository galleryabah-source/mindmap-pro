import { assertCanonicalGraph, type CanonicalGraph } from "./graph-commands";
import { resolveSourcePage, validateSourcePageSpans, type SourcePageSpan } from "./source-page-map";

export const AI_DRAFT_LIMITS = {
  sourceCharacters: 200_000,
  topics: 200,
  edges: 500,
  warnings: 100,
  explanationCharacters: 8_000,
  quoteCharacters: 2_000,
} as const;

export type SourceReference = {
  start: number;
  end: number;
  quote: string;
  page?: number;
  section?: string;
};

export type KnowledgeDraft = {
  title: string;
  topics: Array<{
    draftId: string;
    parentDraftId: string | null;
    label: string;
    explanation: string;
    sourceReferences: SourceReference[];
  }>;
  edges: Array<{
    draftId: string;
    sourceDraftId: string;
    targetDraftId: string;
    relationType: string;
    label: string;
    confidence: number;
  }>;
  warnings: string[];
  provenance: {
    sourceId: string;
    extractionMethod: "text" | "pdf-text" | "ocr" | "manual";
    provider?: string;
    model?: string;
    modelVersion?: string;
  };
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number, required = false): value is string {
  return typeof value === "string"
    && value.length <= max
    && (!required || value.trim().length > 0);
}

function assertSourceReference(value: unknown, sourceText: string, topicId: string, pageSpans?: readonly SourcePageSpan[]): SourceReference {
  if (!isRecord(value)
    || !Number.isSafeInteger(value.start)
    || !Number.isSafeInteger(value.end)
    || (value.start as number) < 0
    || (value.end as number) <= (value.start as number)
    || (value.end as number) > sourceText.length
    || !boundedString(value.quote, AI_DRAFT_LIMITS.quoteCharacters, true)
    || value.quote !== sourceText.slice(value.start as number, value.end as number)
    || (value.page !== undefined && (!Number.isSafeInteger(value.page) || (value.page as number) < 1))
    || (value.section !== undefined && !boundedString(value.section, 300))) {
    throw new Error(`Referensi sumber topik ${topicId} tidak valid atau tidak cocok dengan teks sumber.`);
  }
  const resolvedPage = pageSpans
    ? resolveSourcePage(value.start as number, value.end as number, pageSpans)
    : null;
  if (value.page !== undefined && value.page !== resolvedPage) {
    throw new Error(`Nomor halaman kutipan topik ${topicId} tidak cocok dengan pemetaan halaman sumber.`);
  }
  return {
    start: value.start as number,
    end: value.end as number,
    quote: value.quote,
    ...(resolvedPage === null ? {} : { page: resolvedPage }),
    ...(value.section === undefined ? {} : { section: value.section as string }),
  };
}

export function validateKnowledgeDraft(input: unknown, sourceText: string, pageSpansInput?: unknown): KnowledgeDraft {
  if (!boundedString(sourceText, AI_DRAFT_LIMITS.sourceCharacters, true) || !sourceText.trim()) {
    throw new Error("Teks sumber wajib diisi dan maksimal 200.000 karakter.");
  }
  if (!isRecord(input)
    || !boundedString(input.title, 240, true)
    || !Array.isArray(input.topics)
    || input.topics.length < 1
    || input.topics.length > AI_DRAFT_LIMITS.topics
    || !Array.isArray(input.edges)
    || input.edges.length > AI_DRAFT_LIMITS.edges
    || !Array.isArray(input.warnings)
    || input.warnings.length > AI_DRAFT_LIMITS.warnings
    || !isRecord(input.provenance)) {
    throw new Error("Struktur draft pengetahuan tidak valid atau melewati batas.");
  }

  const pageSpans = pageSpansInput === undefined
    ? undefined
    : validateSourcePageSpans(pageSpansInput, sourceText);

  const provenance = input.provenance;
  if (!boundedString(provenance.sourceId, 128, true)
    || !["text", "pdf-text", "ocr", "manual"].includes(String(provenance.extractionMethod))
    || (provenance.provider !== undefined && !boundedString(provenance.provider, 120))
    || (provenance.model !== undefined && !boundedString(provenance.model, 160))
    || (provenance.modelVersion !== undefined && !boundedString(provenance.modelVersion, 80))) {
    throw new Error("Metadata provenance draft tidak valid.");
  }

  const topicIds = new Set<string>();
  const topics: KnowledgeDraft["topics"] = input.topics.map((candidate, index) => {
    if (!isRecord(candidate)
      || !boundedString(candidate.draftId, 80, true)
      || !/^[a-zA-Z0-9_-]+$/.test(candidate.draftId)
      || topicIds.has(candidate.draftId)
      || (candidate.parentDraftId !== null && !boundedString(candidate.parentDraftId, 80, true))
      || !boundedString(candidate.label, 2_000, true)
      || !boundedString(candidate.explanation, AI_DRAFT_LIMITS.explanationCharacters)
      || !Array.isArray(candidate.sourceReferences)
      || candidate.sourceReferences.length < 1
      || candidate.sourceReferences.length > 30) {
      throw new Error(`Struktur topik draft ke-${index + 1} tidak valid.`);
    }
    topicIds.add(candidate.draftId);
    return {
      draftId: candidate.draftId,
      parentDraftId: candidate.parentDraftId as string | null,
      label: candidate.label,
      explanation: candidate.explanation,
      sourceReferences: candidate.sourceReferences.map((reference) =>
        assertSourceReference(reference, sourceText, candidate.draftId as string, pageSpans)),
    };
  });

  const topicById = new Map(topics.map((topic) => [topic.draftId, topic]));
  for (const topic of topics) {
    if (topic.parentDraftId !== null && !topicById.has(topic.parentDraftId)) {
      throw new Error(`Parent draft untuk topik ${topic.draftId} tidak ditemukan.`);
    }
    if (topic.parentDraftId === topic.draftId) {
      throw new Error(`Topik ${topic.draftId} tidak boleh menjadi parent dirinya sendiri.`);
    }
  }

  const resolved = new Set<string>();
  for (const topic of topics) {
    const path = new Set<string>();
    let cursor: KnowledgeDraft["topics"][number] | undefined = topic;
    while (cursor && cursor.parentDraftId !== null && !resolved.has(cursor.draftId)) {
      if (path.has(cursor.draftId)) {
        throw new Error(`Siklus hierarki ditemukan pada topik ${cursor.draftId}.`);
      }
      path.add(cursor.draftId);
      cursor = topicById.get(cursor.parentDraftId);
    }
    for (const id of path) resolved.add(id);
  }

  const edgeIds = new Set<string>();
  const pairs = new Set<string>();
  const edges: KnowledgeDraft["edges"] = input.edges.map((candidate, index) => {
    if (!isRecord(candidate)
      || !boundedString(candidate.draftId, 80, true)
      || !/^[a-zA-Z0-9_-]+$/.test(candidate.draftId)
      || edgeIds.has(candidate.draftId)
      || !boundedString(candidate.sourceDraftId, 80, true)
      || !boundedString(candidate.targetDraftId, 80, true)
      || candidate.sourceDraftId === candidate.targetDraftId
      || !topicById.has(candidate.sourceDraftId)
      || !topicById.has(candidate.targetDraftId)
      || !boundedString(candidate.relationType, 80, true)
      || !boundedString(candidate.label, 500)
      || typeof candidate.confidence !== "number"
      || !Number.isFinite(candidate.confidence)
      || candidate.confidence < 0
      || candidate.confidence > 1) {
      throw new Error(`Cross-link draft ke-${index + 1} tidak valid.`);
    }
    const pair = [candidate.sourceDraftId, candidate.targetDraftId].sort().join("\u0000");
    if (pairs.has(pair)) throw new Error("Cross-link duplikat ditemukan.");
    edgeIds.add(candidate.draftId);
    pairs.add(pair);
    return {
      draftId: candidate.draftId,
      sourceDraftId: candidate.sourceDraftId,
      targetDraftId: candidate.targetDraftId,
      relationType: candidate.relationType,
      label: candidate.label,
      confidence: candidate.confidence,
    };
  });

  const warnings = input.warnings.map((warning, index) => {
    if (!boundedString(warning, 500, true)) {
      throw new Error(`Peringatan draft ke-${index + 1} tidak valid.`);
    }
    return warning;
  });

  return {
    title: input.title,
    topics,
    edges,
    warnings,
    provenance: {
      sourceId: provenance.sourceId,
      extractionMethod: provenance.extractionMethod as KnowledgeDraft["provenance"]["extractionMethod"],
      ...(provenance.provider === undefined ? {} : { provider: provenance.provider as string }),
      ...(provenance.model === undefined ? {} : { model: provenance.model as string }),
      ...(provenance.modelVersion === undefined ? {} : { modelVersion: provenance.modelVersion as string }),
    },
  };
}

export function knowledgeDraftToCanonicalGraph(draft: KnowledgeDraft): CanonicalGraph {
  const idByDraftId = new Map(draft.topics.map((topic) => [topic.draftId, `topic:${topic.draftId}`]));
  const nodes: CanonicalGraph["nodes"] = [
    {
      id: "root",
      parentId: null,
      position: { x: 0, y: 0 },
      data: { label: draft.title, notes: "Root dari draft pengetahuan yang telah divalidasi." },
    },
    ...draft.topics.map((topic, index) => ({
      id: idByDraftId.get(topic.draftId) as string,
      parentId: topic.parentDraftId === null
        ? "root"
        : idByDraftId.get(topic.parentDraftId) as string,
      position: {
        x: (index % 4) * 280 - 420,
        y: Math.floor(index / 4) * 150 + 120,
      },
      data: {
        label: topic.label,
        notes: topic.explanation,
        sourceReferences: topic.sourceReferences,
        provenance: draft.provenance,
      },
    })),
  ];
  const edges: CanonicalGraph["edges"] = draft.edges.map((edge) => ({
    id: `cross:${edge.draftId}`,
    source: idByDraftId.get(edge.sourceDraftId) as string,
    target: idByDraftId.get(edge.targetDraftId) as string,
    type: "cross_link",
    ...(edge.label ? { label: edge.label } : {}),
    data: {
      relation: "cross_link",
      draftId: edge.draftId,
      relationType: edge.relationType,
      confidence: edge.confidence,
    },
  }));

  return assertCanonicalGraph({ version: 1, title: draft.title, nodes, edges });
}
