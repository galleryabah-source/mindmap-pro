export type EditorTheme = "light" | "dark";

export const EDITOR_PREFERENCES_KEY = "mindmap-pro:preferences:v1";
export const EDITOR_PREFERENCES_EVENT = "mindmap-pro:preferences-changed";

export type EditorPreferences = {
  theme: EditorTheme;
};

const DEFAULT_PREFERENCES: EditorPreferences = { theme: "light" };

export function readEditorPreferences(
  storage: Pick<Storage, "getItem">,
): EditorPreferences {
  try {
    const raw = storage.getItem(EDITOR_PREFERENCES_KEY);
    if (!raw) return DEFAULT_PREFERENCES;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
      return DEFAULT_PREFERENCES;
    }
    const theme = (value as Record<string, unknown>).theme;
    return { theme: theme === "dark" ? "dark" : "light" };
  } catch {
    return DEFAULT_PREFERENCES;
  }
}

export function writeEditorPreferences(
  storage: Pick<Storage, "setItem">,
  preferences: EditorPreferences,
): boolean {
  try {
    storage.setItem(EDITOR_PREFERENCES_KEY, JSON.stringify(preferences));
    return true;
  } catch {
    return false;
  }
}
