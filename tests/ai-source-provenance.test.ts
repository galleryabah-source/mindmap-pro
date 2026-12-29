import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSourceProvenanceToken,
  SourceProvenanceError,
  verifySourceProvenanceToken,
} from "../lib/server/ai-source-provenance";

const sourceText = "Halaman pertama.\\n\\f\\nHalaman kedua.";
const pageSpans = [
  { page: 1, start: 0, end: "Halaman pertama.".length },
  { page: 2, start: sourceText.indexOf("Halaman kedua"), end: sourceText.length },
];

describe("signed source provenance tokens", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("binds the source hash, page map, workspace and authenticated user", () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "test-secret-with-at-least-32-characters");
    const token = createSourceProvenanceToken({
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      pageSpans,
      now: 1_000_000,
    });
    expect(verifySourceProvenanceToken({
      token,
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      now: 1_001_000,
    })).toEqual(pageSpans);
  });

  it("rejects tampered source text, workspace and user context", () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "test-secret-with-at-least-32-characters");
    const token = createSourceProvenanceToken({
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      pageSpans,
      now: 1_000_000,
    });
    expect(() => verifySourceProvenanceToken({
      token,
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText: sourceText + "diubah",
      now: 1_001_000,
    })).toThrowError(SourceProvenanceError);
    expect(() => verifySourceProvenanceToken({
      token,
      workspaceId: "workspace-2",
      userId: "user-1",
      sourceText,
      now: 1_001_000,
    })).toThrowError(SourceProvenanceError);
    expect(() => verifySourceProvenanceToken({
      token,
      workspaceId: "workspace-1",
      userId: "user-2",
      sourceText,
      now: 1_001_000,
    })).toThrowError(SourceProvenanceError);
  });

  it("rejects expired, malformed and unsigned tokens", () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "test-secret-with-at-least-32-characters");
    const token = createSourceProvenanceToken({
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      pageSpans,
      now: 1_000_000,
    });
    expect(() => verifySourceProvenanceToken({
      token,
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      now: 1_000_000 + 31 * 60 * 1000,
    })).toThrow(/kedaluwarsa/i);
    expect(() => verifySourceProvenanceToken({
      token: "forged.payload",
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
    })).toThrow(/tanda tangan/i);
  });

  it("requires a server-only secret with at least 32 characters", () => {
    vi.stubEnv("AI_SOURCE_PROVENANCE_SECRET", "short");
    expect(() => createSourceProvenanceToken({
      workspaceId: "workspace-1",
      userId: "user-1",
      sourceText,
      pageSpans,
    })).toThrowError(SourceProvenanceError);
  });
});
