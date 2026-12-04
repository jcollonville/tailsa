# Dev light DOM (design)

## Goal

In `npm run dev` only, render Lit components into the light DOM so Cursor’s element picker can select sub-elements. Production build and Vitest keep Shadow DOM.

## Approach

- New module `src/dev/light-dom.ts`, imported from `main.ts` **before** any component modules.
- When `import.meta.env.DEV`: patch `LitElement.prototype.createRenderRoot` to return `this`, inject a `<style data-tailsa-light-dom>` with CSS where `:host` / `:host(...)` is rewritten to the element’s `localName`.
- Do not use `adoptStyles` on the host (only Document/ShadowRoot support `adoptedStyleSheets`).
- Vitest never imports `main.ts` → no patch in tests.
- Prod: `import.meta.env.DEV` is false → patch is a no-op (DCE).

## Non-goals

- Pixel-identical styling vs Shadow DOM (selector leakage across nested components is accepted).
- Changing individual components or shared stylesheets.
