import { describe, expect, it } from "vitest";
import {
  knowledgeDraftToCanonicalGraph,
  validateKnowledgeDraft,
} from "../lib/domain/ai-knowledge-draft";

const sourceText = "Strategi organisasi dimulai dari tujuan yang terukur. Risiko perlu dipantau secara berkala.";
const quote = "tujuan yang terukur";
const start = sourceText.indexOf(quote);

function validDraft() {
  return {
    title: "Strategi Organisasi",
    topics: [
      {
        draftId: "goals",
        parentDraftId: null,
        label: "Tujuan",
        explanation: "Tujuan perlu dirumuskan secara terukur.",
        sourceReferences: [{ start, end: start + quote.length, quote, section: "Pendahuluan" }],
      },
      {
        draftId: "metrics",
        parentDraftId: "goals",
        label: "Indikator",
        explanation: "Gunakan indikator untuk memantau hasil.",
        sourceReferences: [{
          start: sourceText.indexOf("Risiko perlu dipantau secara berkala."),
          end: sourceText.indexOf("Risiko perlu dipantau secara berkala.") + "Risiko perlu dipantau secara berkala.".length,
          quote: "Risiko perlu dipantau secara berkala.",
        }],
      },
    ],
    edges: [{
      draftId: "goal-metric",
      sourceDraftId: "goals",
      targetDraftId: "metrics",
      relationType: "supports",
      label: "diukur melalui",
      confidence: 0.91,
    }],
    warnings: ["Draft perlu ditinjau sebelum diterima."],
    provenance: { sourceId: "pasted-text-1", extractionMethod: "text" },
  };
}

describe("AI knowledge draft validation", () => {
  it("validates source spans and converts the draft to the canonical graph", () => {
    const draft = validateKnowledgeDraft(validDraft(), sourceText);
    const graph = knowledgeDraftToCanonicalGraph(draft);
    expect(graph.nodes.map((node) => node.id)).toEqual(["root", "topic:goals", "topic:metrics"]);
    expect(graph.nodes[2].parentId).toBe("topic:goals");
    expect(graph.nodes[1].data.sourceReferences).toEqual([{ start, end: start + quote.length, quote, section: "Pendahuluan" }]);
    expect(graph.edges[0]).toMatchObject({
      id: "cross:goal-metric",
      source: "topic:goals",
      target: "topic:metrics",
      type: "cross_link",
      data: {
        relation: "cross_link",
        draftId: "goal-metric",
        relationType: "supports",
        confidence: 0.91,
      },
    });
  });

  it("validates page spans and derives citation page from exact character offsets", () => {
    const pageSource = "Tujuan halaman satu.\fRisiko halaman dua.";
    const secondQuote = "Risiko halaman dua.";
    const start = pageSource.indexOf(secondQuote);
    const draft = validDraft();
    draft.topics = [draft.topics[0]];
    draft.edges = [];
    draft.topics[0].sourceReferences[0] = {
      start,
      end: start + secondQuote.length,
      quote: secondQuote,
    };
    const pageSpans = [
      { page: 1, start: 0, end: "Tujuan halaman satu.".length },
      { page: 2, start: pageSource.indexOf("Risiko"), end: pageSource.length },
    ];
    const validated = validateKnowledgeDraft(draft, pageSource, pageSpans);
    expect(validated.topics[0].sourceReferences[0].page).toBe(2);
    expect(() => validateKnowledgeDraft(draft, pageSource, [
      { page: 1, start: 0, end: pageSource.length },
      { page: 2, start: 5, end: pageSource.length },
    ])).toThrow(/rentang halaman/i);
  });

  it("rejects citation page values when no trusted page map exists", () => {
    const draft = validDraft();
    (draft.topics[0].sourceReferences[0] as { page?: number }).page = 7;
    expect(() => validateKnowledgeDraft(draft, sourceText)).toThrow(/nomor halaman/i);
  });

  it("rejects fabricated or mismatched source quotations", () => {
    const draft = validDraft();
    draft.topics[0].sourceReferences[0].quote = "kutipan yang tidak ada";
    expect(() => validateKnowledgeDraft(draft, sourceText)).toThrow(/tidak cocok/i);
  });

  it("rejects source spans outside the extracted text", () => {
    const draft = validDraft();
    draft.topics[0].sourceReferences[0].end = sourceText.length + 1;
    expect(() => validateKnowledgeDraft(draft, sourceText)).toThrow(/referensi sumber/i);
  });

  it("rejects missing parents and cyclic topic hierarchies", () => {
    const missingParent = validDraft();
    missingParent.topics[1].parentDraftId = "absent";
    expect(() => validateKnowledgeDraft(missingParent, sourceText)).toThrow(/parent.*tidak ditemukan/i);

    const cycle = validDraft();
    cycle.topics[0].parentDraftId = "metrics";
    expect(() => validateKnowledgeDraft(cycle, sourceText)).toThrow(/siklus hierarki/i);
  });

  it("rejects cross-links with unknown endpoints and duplicate undirected pairs", () => {
    const missingEndpoint = validDraft();
    missingEndpoint.edges[0].targetDraftId = "unknown";
    expect(() => validateKnowledgeDraft(missingEndpoint, sourceText)).toThrow(/cross-link.*tidak valid/i);

    const duplicate = validDraft();
    duplicate.edges.push({
      draftId: "reverse",
      sourceDraftId: "metrics",
      targetDraftId: "goals",
      relationType: "related_to",
      label: "berkaitan",
      confidence: 0.5,
    });
    expect(() => validateKnowledgeDraft(duplicate, sourceText)).toThrow(/duplikat/i);
  });

  it("rejects invalid confidence and unsupported provenance methods", () => {
    const invalidConfidence = validDraft();
    invalidConfidence.edges[0].confidence = 1.5;
    expect(() => validateKnowledgeDraft(invalidConfidence, sourceText)).toThrow(/cross-link.*tidak valid/i);

    const invalidMethod = validDraft();
    invalidMethod.provenance.extractionMethod = "unknown";
    expect(() => validateKnowledgeDraft(invalidMethod, sourceText)).toThrow(/provenance/i);
  });

  it("enforces source and draft size limits", () => {
    expect(() => validateKnowledgeDraft(validDraft(), "x".repeat(200_001))).toThrow(/200\.000/i);
    const tooMany = validDraft();
    tooMany.topics = Array.from({ length: 201 }, (_, index) => ({
      draftId: `topic-${index}`,
      parentDraftId: null,
      label: `Topik ${index}`,
      explanation: "",
      sourceReferences: [],
    }));
    expect(() => validateKnowledgeDraft(tooMany, sourceText)).toThrow(/melewati batas/i);
  });
});
