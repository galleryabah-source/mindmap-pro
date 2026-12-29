import {
  parseStoredMapDocument,
  type PersistedMapDocument,
} from "./document-lifecycle";
import type { CanonicalGraph } from "./graph-commands";

export const AI_EDITOR_HANDOFF_KEY = "mindmap-pro:pending-ai-import:v1";
export const AI_EDITOR_HANDOFF_TTL_MS = 5 * 60 * 1000;

export type AIEditorHandoff = {
  expiresAt: number;
  document: PersistedMapDocument;
};

export function createAIEditorHandoff(
  graph: CanonicalGraph,
  now = Date.now(),
): AIEditorHandoff {
  return {
    expiresAt: now + AI_EDITOR_HANDOFF_TTL_MS,
    document: {
      format: "mindmap-pro",
      version: 2,
      graph,
    },
  };
}

export function parseAIEditorHandoff(
  raw: string,
  now = Date.now(),
) {
  let input: unknown;
  try {
    input = JSON.parse(raw) as unknown;
  } catch {
    throw new Error("Payload handoff AI bukan JSON yang valid.");
  }

  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Payload handoff AI tidak valid.");
  }
  const envelope = input as Record<string, unknown>;
  if (!Number.isSafeInteger(envelope.expiresAt)
    || (envelope.expiresAt as number) <= now
    || (envelope.expiresAt as number) > now + AI_EDITOR_HANDOFF_TTL_MS + 30_000) {
    throw new Error("Handoff AI kedaluwarsa atau waktu payload tidak valid.");
  }

  const loaded = parseStoredMapDocument(envelope.document);
  if (loaded.migrated) {
    throw new Error("Handoff AI harus menggunakan dokumen kanonis versi 2.");
  }
  return {
    title: loaded.title,
    nodes: loaded.nodes,
    edges: loaded.edges,
  };
}
