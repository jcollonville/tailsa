import { html, type TemplateResult } from "lit";

/**
 * Centered loading spinner (styles `.loader`, `.spinner` in theme/shared.ts) in place of a
 * "Chargement…" line. The label stays in the page for screen readers (`role="status"`), hidden on
 * screen. `inline`: a small spinner for a row appended below content (next page of a list).
 * `className` adds classes, e.g. `loading` for a screen's first load.
 */
export function loader(label: string, options: { inline?: boolean; className?: string } = {}): TemplateResult {
  const classes = ["loader", options.inline ? "inline" : "", options.className ?? ""].filter(Boolean).join(" ");
  return html`<div class=${classes} role="status">
    <span class="spinner" aria-hidden="true"></span><span class="visually-hidden">${label}</span>
  </div>`;
}
