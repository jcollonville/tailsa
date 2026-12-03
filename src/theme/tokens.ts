/**
 * Tailsa colour tokens, defined once here. `tokens.css` is generated from this
 * file at build time and the unit tests check every text/background pair.
 */
export const themes = {
  light: {
    bg: "#f4f4f4",
    surface: "#ffffff",
    "surface-2": "#eeeeee",
    text: "#171a20",
    muted: "#5c5e62",
    accent: "#3e6ae1",
    "on-accent": "#ffffff",
    link: "#2c55c4",
    success: "#14713b",
    warning: "#7f5300",
    danger: "#b42b27",
    "control-border": "#7d8087",
    focus: "#3e6ae1",
    "chart-1": "#3e6ae1",
    "chart-2": "#9a5f00",
    "chart-3": "#6a4fd6",
    "chart-4": "#14713b",
    /** Pill behind the active icon of the mobile bottom bar: an accent tint on surface. */
    "nav-active": "#e4eafb",
  },
  dark: {
    bg: "#0b0b0c",
    surface: "#161618",
    "surface-2": "#232326",
    text: "#f4f4f4",
    muted: "#a2a3a7",
    accent: "#3e6ae1",
    "on-accent": "#ffffff",
    link: "#93adff",
    success: "#5cd98a",
    warning: "#f2b441",
    danger: "#ff7b76",
    "control-border": "#808389",
    focus: "#93adff",
    "chart-1": "#8fabff",
    "chart-2": "#f2b441",
    "chart-3": "#b4a2ff",
    "chart-4": "#5cd98a",
    "nav-active": "#111a33",
  },
} as const;

export type TokenName = keyof (typeof themes)["light"];

/** Text on a background: WCAG 1.4.3, 4.5:1. */
export const TEXT_PAIRS: readonly (readonly [TokenName, TokenName])[] = [
  ["text", "bg"],
  ["text", "surface"],
  ["text", "surface-2"],
  ["muted", "bg"],
  ["muted", "surface"],
  ["muted", "surface-2"],
  ["link", "surface"],
  ["link", "bg"],
  ["on-accent", "accent"],
  ["success", "surface"],
  ["warning", "surface"],
  ["danger", "surface"],
  ["chart-1", "surface"],
  ["chart-2", "surface"],
  ["chart-3", "surface"],
  ["chart-4", "surface"],
];

/** Controls, focus ring and chart strokes: WCAG 1.4.11, 3:1. */
export const UI_PAIRS: readonly (readonly [TokenName, TokenName])[] = [
  ["control-border", "surface"],
  ["control-border", "bg"],
  ["focus", "surface"],
  ["focus", "bg"],
  ["accent", "surface"], // also the border of the active pill in the mobile bottom bar
  // Mobile bottom bar (surface background): inactive icons, and the active one on its pill.
  ["muted", "surface"],
  ["accent", "nav-active"],
];

function block(theme: Record<string, string>): string {
  return Object.entries(theme)
    .map(([name, value]) => `  --ts-${name}: ${value};`)
    .join("\n");
}

/**
 * Colour tokens: the system scheme by default, or the one chosen in Réglages
 * (`data-theme="light"` or `"dark"` on the root element).
 */
export function tokensCss(): string {
  const light = block(themes.light);
  const dark = block(themes.dark);
  return [
    `:root,\n:root[data-theme="light"] {\n  color-scheme: light;\n${light}\n}`,
    `@media (prefers-color-scheme: dark) {\n  :root:not([data-theme="light"]) {\n  color-scheme: dark;\n${dark}\n  }\n}`,
    `:root[data-theme="dark"] {\n  color-scheme: dark;\n${dark}\n}`,
  ].join("\n") + "\n";
}
