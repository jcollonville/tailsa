import { ref } from "lit/directives/ref.js";

/**
 * Inline style properties set through the CSSOM, as an element binding: `<span ${cssom({ width: "40%" })}>`.
 * The server's `style-src 'self'` blocks style attributes, including the one Lit's `styleMap`
 * writes on first render; `element.style.setProperty` is allowed.
 */
export function cssom(properties: Record<string, string>) {
  return ref((element?: Element) => {
    if (!(element instanceof HTMLElement || element instanceof SVGElement)) return;
    for (const [name, value] of Object.entries(properties)) element.style.setProperty(name, value);
  });
}
