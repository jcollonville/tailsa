/**
 * Icons from Lucide (https://lucide.dev), lucide-static 1.85.0, copied as inline SVG (no
 * dependency). Lucide is under the ISC License, Copyright (c) 2026 Lucide Icons and
 * Contributors: see LICENSE-LUCIDE at the root of the repository.
 */
import { svg, type SVGTemplateResult } from "lit";

export const ICONS = {
  gauge: svg`<path d="m12 14 4-4" /><path d="M3.34 19a10 10 0 1 1 17.32 0" />`,
  route: svg`<path d="M9 5h8.5a1 1 0 010 7h-11a1 1 0 000 7H15" /><circle cx="18" cy="19" r="3" /><circle cx="6" cy="5" r="3" />`,
  "plug-zap": svg`<path d="M6.3 20.3a2.4 2.4 0 0 0 3.4 0L12 18l-6-6-2.3 2.3a2.4 2.4 0 0 0 0 3.4Z" /><path d="m2 22 3-3" /><path d="M7.5 13.5 10 11" /><path d="M10.5 16.5 13 14" /><path d="m18 3-4 4h6l-4 4" />`,
  "chart-column": svg`<path d="M3 3v16a2 2 0 0 0 2 2h16" /><path d="M18 17V9" /><path d="M13 17V5" /><path d="M8 17v-3" />`,
  menu: svg`<path d="M4 5h16" /><path d="M4 12h16" /><path d="M4 19h16" />`,
  "chevron-left": svg`<path d="m15 18-6-6 6-6" />`,
  "chevron-down": svg`<path d="m6 9 6 6 6-6" />`,
  "circle-user": svg`<circle cx="12" cy="12" r="10" /><circle cx="12" cy="10" r="3" /><path d="M7 20.662V19a2 2 0 0 1 2-2h6a2 2 0 0 1 2 2v1.662" />`,
  x: svg`<path d="M18 6 6 18" /><path d="m6 6 12 12" />`,
} as const;

export type IconName = keyof typeof ICONS;

/** A decorative 24 px line icon in the text colour; the active one has a thicker stroke. */
export function icon(name: IconName, active = false): SVGTemplateResult {
  return svg`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width=${active ? "2.5" : "2"} stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${ICONS[name]}</svg>`;
}
