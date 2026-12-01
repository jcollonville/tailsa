/**
 * Tailsa colour tokens, defined once here. `tokens.css` is generated from this
 * file at build time and the unit tests check every text/background pair.
 */
export const themes = {
  light: {
    bg: "#f4f4f4",
    surface: "#ffffff",
    "surface-2": "#f0f1f3",
    text: "#171a20",
    muted: "#55585e",
    accent: "#2f56c6",
    "on-accent": "#ffffff",
    link: "#2448b0",
    success: "#14713b",
    warning: "#7f5300",
    danger: "#b42b27",
    "control-border": "#7d8087",
    focus: "#2f56c6",
    "chart-1": "#2f56c6",
    "chart-2": "#9a5f00",
    "chart-3": "#6a4fd6",
    "chart-4": "#14713b",
    /** Pill behind the active icon of the mobile bottom bar: an accent tint on surface. */
    "nav-active": "#e2e7f7",
  },
  dark: {
    bg: "#111318",
    surface: "#181b21",
    "surface-2": "#20242b",
    text: "#f2f3f5",
    muted: "#a9acb3",
    accent: "#8fabff",
    "on-accent": "#0b1430",
    link: "#9db6ff",
    success: "#5cd98a",
    warning: "#f2b441",
    danger: "#ff7b76",
    "control-border": "#80848c",
    focus: "#8fabff",
    "chart-1": "#8fabff",
    "chart-2": "#f2b441",
    "chart-3": "#b4a2ff",
    "chart-4": "#5cd98a",
    "nav-active": "#323b52",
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

export function tokensCss(): string {
  return `:root {\n  color-scheme: light;\n${block(themes.light)}\n}\n@media (prefers-color-scheme: dark) {\n  :root {\n  color-scheme: dark;\n${block(themes.dark)}\n  }\n}\n`;
}
