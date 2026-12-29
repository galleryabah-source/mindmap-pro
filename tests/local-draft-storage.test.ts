import { describe, expect, it, vi } from "vitest";
import {
  preserveRecoveryCopy,
  writeVerifiedDraft,
  type DraftStoragePort,
} from "../lib/client/local-draft-storage";

function memoryStorage(initial: Record<string, string> = {}): DraftStoragePort {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
  };
}

describe("local draft storage", () => {
  it("verifies a successful draft write by reading back the exact payload", () => {
    const storage = memoryStorage();
    writeVerifiedDraft(storage, "draft", '{"version":2}');
    expect(storage.getItem("draft")).toBe('{"version":2}');
  });

  it("fails when storage silently returns a different payload", () => {
    const storage: DraftStoragePort = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(),
    };
    expect(() => writeVerifiedDraft(storage, "draft", "payload"))
      .toThrow("Draft storage verification failed.");
  });

  it("propagates quota and security errors instead of reporting a successful save", () => {
    const storage: DraftStoragePort = {
      getItem: vi.fn(() => null),
      setItem: vi.fn(() => { throw new DOMException("Quota exceeded", "QuotaExceededError"); }),
    };
    expect(() => writeVerifiedDraft(storage, "draft", "payload"))
      .toThrow("Quota exceeded");
  });

  it("creates and verifies a recovery copy when no prior backup exists", () => {
    const storage = memoryStorage();
    expect(preserveRecoveryCopy(storage, "recovery", "original-draft")).toBe(true);
    expect(storage.getItem("recovery")).toBe("original-draft");
  });

  it("never overwrites an existing recovery copy", () => {
    const storage = memoryStorage({ recovery: "first-backup" });
    expect(preserveRecoveryCopy(storage, "recovery", "new-payload")).toBe(false);
    expect(storage.getItem("recovery")).toBe("first-backup");
  });

  it("recognizes an existing identical recovery copy without rewriting it", () => {
    const storage = memoryStorage({ recovery: "same-payload" });
    const setItem = vi.spyOn(storage, "setItem");
    expect(preserveRecoveryCopy(storage, "recovery", "same-payload")).toBe(true);
    expect(setItem).not.toHaveBeenCalled();
  });
});
