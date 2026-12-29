import { describe, expect, it } from "vitest";
import { createAIEditorHandoff, parseAIEditorHandoff, AI_EDITOR_HANDOFF_TTL_MS } from "../lib/domain/ai-editor-handoff";
import type { CanonicalGraph } from "../lib/domain/graph-commands";

function graph(title: string): CanonicalGraph {
  return {
    version: 1,
    title,
    nodes: [{ id: "root", type: "input", position: { x: 0, y: 0 }, data: { label: title }, parentId: null }],
    edges: [],
  };
}

describe("AI editor handoff", () => {
  const now = 1_800_000_000_000;

  it("creates a short-lived canonical document handoff", () => {
    const handoff = createAIEditorHandoff(graph("Rencana"), now);
    expect(handoff.expiresAt).toBe(now + AI_EDITOR_HANDOFF_TTL_MS);
    expect(handoff.document).toMatchObject({ format: "mindmap-pro", version: 2, graph: { title: "Rencana" } });
    expect(parseAIEditorHandoff(JSON.stringify(handoff), now).title).toBe("Rencana");
  });

  it("rejects malformed, expired and excessively long-lived handoffs", () => {
    expect(() => parseAIEditorHandoff("{", now)).toThrow(/JSON/i);
    expect(() => parseAIEditorHandoff(JSON.stringify({ expiresAt: now, document: {} }), now)).toThrow(/kedaluwarsa/i);
    expect(() => parseAIEditorHandoff(JSON.stringify({
      expiresAt: now + AI_EDITOR_HANDOFF_TTL_MS + 60_000,
      document: {},
    }), now)).toThrow(/waktu payload/i);
  });

  it("revalidates the canonical graph before it can reach the editor", () => {
    const handoff = createAIEditorHandoff(initialGraph("Rencana"), now);
    handoff.document.graph.nodes[0].parentId = "missing";
    expect(() => parseAIEditorHandoff(JSON.stringify(handoff), now)).toThrow();
  });
});
