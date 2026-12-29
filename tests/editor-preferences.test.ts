import { describe, expect, it } from "vitest";
import {
  EDITOR_PREFERENCES_KEY,
  readEditorPreferences,
  writeEditorPreferences,
} from "../lib/client/editor-preferences";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    values,
  };
}

describe("editor preferences", () => {
  it("defaults to light theme when no preference exists", () => {
    expect(readEditorPreferences(memoryStorage())).toEqual({ theme: "light" });
  });

  it("persists and reads the selected dark theme", () => {
    const storage = memoryStorage();
    expect(writeEditorPreferences(storage, { theme: "dark" })).toBe(true);
    expect(storage.values.get(EDITOR_PREFERENCES_KEY)).toBe('{"theme":"dark"}');
    expect(readEditorPreferences(storage)).toEqual({ theme: "dark" });
  });

  it("falls back safely for malformed or unsupported stored values", () => {
    const malformed = memoryStorage({ [EDITOR_PREFERENCES_KEY]: "not-json" });
    const unsupported = memoryStorage({ [EDITOR_PREFERENCES_KEY]: '{"theme":"auto"}' });
    expect(readEditorPreferences(malformed)).toEqual({ theme: "light" });
    expect(readEditorPreferences(unsupported)).toEqual({ theme: "light" });
  });

  it("does not throw when browser storage rejects writes", () => {
    const blockedStorage = {
      setItem: () => { throw new Error("storage blocked"); },
    };
    expect(writeEditorPreferences(blockedStorage, { theme: "dark" })).toBe(false);
  });

  it("does not throw when browser storage rejects reads", () => {
    const blockedStorage = {
      getItem: () => { throw new Error("storage blocked"); },
    };
    expect(readEditorPreferences(blockedStorage)).toEqual({ theme: "light" });
  });
});
