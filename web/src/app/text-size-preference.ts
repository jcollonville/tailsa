/**
 * Text size chosen in Settings (this device only). It is a `data-text-size` attribute on
 * the root element; global.css turns it into the root font-size, so every rem follows.
 * `public/text-size.js` applies the saved choice before the first paint and must use the
 * same storage key and values.
 */
export type TextSize = "xsmall" | "small" | "medium" | "large";

export const TEXT_SIZES: readonly TextSize[] = ["xsmall", "small", "medium", "large"];
export const DEFAULT_TEXT_SIZE: TextSize = "medium";

const STORAGE_KEY = "tailsa.text-size";

function isTextSize(value: unknown): value is TextSize {
  return TEXT_SIZES.includes(value as TextSize);
}

export function textSizePreference(): TextSize {
  try {
    const stored = globalThis.localStorage.getItem(STORAGE_KEY);
    return isTextSize(stored) ? stored : DEFAULT_TEXT_SIZE;
  } catch {
    return DEFAULT_TEXT_SIZE;
  }
}

function apply(choice: TextSize) {
  if (typeof document === "undefined") return;
  document.documentElement.dataset["textSize"] = choice;
}

export function setTextSizePreference(choice: TextSize): void {
  try {
    globalThis.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Blocked storage: the choice lasts until the page reloads.
  }
  apply(choice);
}

/** Applies the saved choice; called once at startup. */
export function applyTextSizePreference(): void {
  apply(textSizePreference());
}
