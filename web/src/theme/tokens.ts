/**
 * Tailsa colour tokens, defined once here. `tokens.css` is generated from this
 * file at build time and the unit tests check every text/background pair.
 */
export const themes = {
  light: {
    bg: "#f2f3f5",
    surface: "#ffffff",
    "surface-2": "#ebedf0",
    text: "#0d1015",
    muted: "#596070",
    accent: "#4b4ee8",
    "on-accent": "#ffffff",
    link: "#3b3ed4",
    success: "#0f7a43",
    warning: "#8a5300",
    danger: "#c0302b",
    /** Text on a `danger` background (the connection error banner). */
    "on-danger": "#ffffff",
    /** Climate button when the climate is running. */
    climate: "#0b5cad",
    "control-border": "#80858f",
    focus: "#4b4ee8",
    "chart-1": "#4b4ee8",
    "chart-2": "#b05600",
    "chart-3": "#8a3fd1",
    "chart-4": "#0f7a43",
    /** Accent tint on surface: current item in menus / sheets, current tab capsule. */
    "nav-active": "#e9e9fd",
    /** Icon and label colour of the current item on `nav-active`. */
    "nav-ink": "#3b3ed4",
    /** Activity colours: drives, AC charging, DC charging, parked. Each has a soft tile tint. */
    drive: "#4b4ee8",
    "drive-soft": "#ebebfd",
    charge: "#0f7a43",
    "charge-soft": "#e0f3e8",
    dc: "#a35200",
    "dc-soft": "#fcecd9",
  },
  dark: {
    bg: "#0b0c0f",
    surface: "#16181d",
    "surface-2": "#20232a",
    text: "#f3f4f6",
    muted: "#a0a6b2",
    accent: "#5457ee",
    "on-accent": "#ffffff",
    link: "#a9abff",
    success: "#4ade80",
    warning: "#fbbf24",
    danger: "#ff7b76",
    "on-danger": "#16181d",
    climate: "#6cb6ff",
    "control-border": "#80858f",
    focus: "#a9abff",
    "chart-1": "#9396ff",
    "chart-2": "#fbbf24",
    "chart-3": "#d0a6ff",
    "chart-4": "#4ade80",
    "nav-active": "#272a5e",
    "nav-ink": "#c9caff",
    drive: "#9396ff",
    "drive-soft": "#222452",
    charge: "#4ade80",
    "charge-soft": "#0f2e1c",
    dc: "#fbbf24",
    "dc-soft": "#33270d",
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
  ["on-danger", "danger"],
  ["chart-1", "surface"],
  ["chart-2", "surface"],
  ["chart-3", "surface"],
  ["chart-4", "surface"],
  ["text", "nav-active"],
  ["nav-ink", "nav-active"],
  ["drive", "surface"],
  ["charge", "surface"],
  ["dc", "surface"],
  ["text", "drive-soft"],
  ["text", "charge-soft"],
  ["text", "dc-soft"],
];

/** Controls, focus ring and chart strokes: WCAG 1.4.11, 3:1. */
export const UI_PAIRS: readonly (readonly [TokenName, TokenName])[] = [
  ["control-border", "surface"],
  ["control-border", "bg"],
  ["focus", "surface"],
  ["focus", "bg"],
  ["accent", "surface"], // active bottom-bar icon/label, and menu current-item accent
  // Mobile bottom bar (surface background): inactive and active icons.
  ["muted", "surface"],
  ["nav-ink", "nav-active"], // current item in menus, sheets and the bottom bar
  // Activity icons on their tile tint.
  ["drive", "drive-soft"],
  // Climate button icon on its soft tint, when the climate is running.
  ["climate", "surface"],
  ["charge", "charge-soft"],
  ["dc", "dc-soft"],
  ["drive", "bg"],
  ["charge", "bg"],
];

function block(theme: Record<string, string>): string {
  return Object.entries(theme)
    .map(([name, value]) => `  --ts-${name}: ${value};`)
    .join("\n");
}

/**
 * Colour tokens: the system scheme by default, or the one chosen in Settings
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
