import { describe, expect, it } from "vitest";
import {
  AI_PROVIDER_LIMITS,
  getAIKnowledgeConfig,
  resolveProviderDraft,
} from "../lib/server/ai-knowledge-provider";

const source = "Tujuan organisasi harus terukur. Risiko ditinjau berkala.";
const quote = "Tujuan organisasi harus terukur.";
const start = source.indexOf(quote);

function output() {
  return {
    title: "Rencana Organisasi",
    topics: [{
      draftId: "goal",
      parentDraftId: null,
      label: "Tujuan",
      explanation: "Tujuan harus terukur.",
      sourceReferences: [{ quote, page: null, section: "Pendahuluan" }],
    }],
    edges: [],
    warnings: [],
  };
}

const provenance = {
  sourceId: "request:ai-request-0001",
  extractionMethod: "text" as const,
  provider: "vercel-ai-gateway",
  model: "provider/model",
};

describe("server-side AI provider adapter", () => {
  it("keeps generation disabled unless the server kill switch and credentials are present", () => {
    expect(getAIKnowledgeConfig({})).toBeNull();
    expect(getAIKnowledgeConfig({
      AI_KNOWLEDGE_ENABLED: "false",
      AI_GATEWAY_API_KEY: "secret",
      AI_KNOWLEDGE_MODEL: "provider/model",
    })).toBeNull();
    expect(getAIKnowledgeConfig({
      AI_KNOWLEDGE_ENABLED: "true",
      AI_GATEWAY_API_KEY: "secret",
      AI_KNOWLEDGE_MODEL: "provider/model",
    })).toEqual({ apiKey: "secret", model: "provider/model" });
  });

  it("rejects an invalid model identifier or missing gateway key", () => {
    expect(getAIKnowledgeConfig({
      AI_KNOWLEDGE_ENABLED: "true",
      AI_GATEWAY_API_KEY: "secret",
      AI_KNOWLEDGE_MODEL: "model-without-provider",
    })).toBeNull();
    expect(getAIKnowledgeConfig({
      AI_KNOWLEDGE_ENABLED: "true",
      AI_KNOWLEDGE_MODEL: "provider/model",
    })).toBeNull();
  });

  it("resolves source offsets on the server and preserves provenance", () => {
    const draft = resolveProviderDraft(output(), source, provenance);
    expect(draft.topics[0].sourceReferences).toEqual([{
      start,
      end: start + quote.length,
      quote,
      section: "Pendahuluan",
    }]);
    expect(draft.provenance).toEqual(provenance);
  });

  it("rejects fabricated quotations instead of accepting unsupported evidence", () => {
    const invalid = output();
    invalid.topics[0].sourceReferences[0].quote = "Klaim yang tidak ada di sumber.";
    expect(() => resolveProviderDraft(invalid, source, provenance)).toThrow(/tidak ditemukan persis/i);
  });

  it("adds a warning when an exact quote occurs more than once", () => {
    const repeatedSource = `${source} ${quote}`;
    const draft = resolveProviderDraft(output(), repeatedSource, provenance);
    expect(draft.warnings.some((warning) => warning.includes("muncul berulang"))).toBe(true);
  });

  it("enforces fixed server-side source, output and daily request ceilings", () => {
    expect(AI_PROVIDER_LIMITS.maxSourceCharacters).toBe(200000);
    expect(AI_PROVIDER_LIMITS.maxOutputTokens).toBe(6000);
    expect(AI_PROVIDER_LIMITS.maxRequestsPerJakartaDay).toBe(3);
    expect(AI_PROVIDER_LIMITS.maxSourceCharactersPerJakartaDay).toBe(300000);
  });
});
