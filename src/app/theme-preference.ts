/** Light or dark: follow the system, or the choice saved in Réglages (this device only). */
export type ThemePreference = "system" | "light" | "dark";

const STORAGE_KEY = "tailsa.theme";

export function themePreference(): ThemePreference {
  try {
    const stored = globalThis.localStorage.getItem(STORAGE_KEY);
    return stored === "light" || stored === "dark" ? stored : "system";
  } catch {
    return "system";
  }
}

function apply(choice: ThemePreference) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (choice === "system") delete root.dataset["theme"];
  else root.dataset["theme"] = choice;
}

export function setThemePreference(choice: ThemePreference): void {
  try {
    if (choice === "system") globalThis.localStorage.removeItem(STORAGE_KEY);
    else globalThis.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Blocked storage: the choice lasts until the page reloads.
  }
  apply(choice);
}

/** Applies the saved choice; called once at startup. */
export function applyThemePreference(): void {
  apply(themePreference());
}
