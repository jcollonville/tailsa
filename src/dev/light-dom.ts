/**
 * Dev-only, opt-in: render Lit into the light DOM so tools (Cursor picker, etc.) can
 * select inner nodes. Production and Vitest keep Shadow DOM.
 *
 * Off by default: without shadow roots, every component's element rules (`a`, `button`,
 * `.card`…) apply to the whole page, so the dev view no longer matches production.
 * Turn it on with `VITE_TAILSA_LIGHT_DOM=1 npm run dev`.
 *
 * Must be imported before any LitElement subclass modules.
 */
import { LitElement, type CSSResultOrNative } from "lit";

function rewriteHost(cssText: string, tag: string): string {
  return cssText.replace(/:host\(([^)]+)\)/g, `${tag}$1`).replace(/:host/g, tag);
}

function sheetText(style: CSSResultOrNative): string {
  if (style instanceof CSSStyleSheet) {
    return [...style.cssRules].map((rule) => rule.cssText).join("");
  }
  return style.cssText;
}

const cssCache = new WeakMap<object, string>();

function cssFor(ctor: typeof LitElement, tag: string): string {
  const hit = cssCache.get(ctor);
  if (hit !== undefined) return hit;
  const text = rewriteHost(ctor.elementStyles.map(sheetText).join("\n"), tag);
  cssCache.set(ctor, text);
  return text;
}

function install(): void {
  // `createRenderRoot` is protected; assign via the prototype for the DEV patch.
  Object.defineProperty(LitElement.prototype, "createRenderRoot", {
    configurable: true,
    enumerable: false,
    writable: true,
    value(this: LitElement) {
      if (this.querySelector(":scope > style[data-tailsa-light-dom]") === null) {
        const style = document.createElement("style");
        style.setAttribute("data-tailsa-light-dom", "");
        style.textContent = cssFor(this.constructor as typeof LitElement, this.localName);
        this.prepend(style);
      }
      return this;
    },
  });

  console.info("[tailsa] light DOM enabled (dev only)");
}

if (import.meta.env.DEV && import.meta.env["VITE_TAILSA_LIGHT_DOM"] === "1") {
  install();
}
