import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import "./ts-heading-puck.js";

/**
 * Production serves the app with `style-src 'self'` (web/docker/Caddyfile), which blocks every
 * `style` attribute, the one Lit writes for `style=${...}` included. A rotation carried by a style
 * attribute is silently dropped, so the heading arrow stayed pointing north. SVG presentation
 * attributes (`transform="rotate(...)"`) and CSSOM writes (`cssom()`) are not blocked.
 */
afterEach(() => {
  document.body.replaceChildren();
});

describe("heading puck under the production CSP", () => {
  it("turns the arrow with the SVG transform attribute, not a style attribute", async () => {
    const el = document.createElement("ts-heading-puck");
    el.heading = 60;
    document.body.append(el);
    await el.updateComplete;
    const root = el.shadowRoot;
    const turned = root?.querySelector("[transform]");
    expect(turned?.getAttribute("transform")).toBe("rotate(60 12 12)");
    expect(root?.querySelector("[style]")).toBeNull();
  });
});

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

/** `style=` / `style="` bindings in Lit templates (not `.style` in code, not `style-src`). */
export function styleAttributeBindings(source: string): string[] {
  return [...source.matchAll(/(?<![.\w-])style\s*=\s*(?:\$\{|"|')/g)].map(
    (m) => m[0],
  );
}

describe("no style attribute in the templates", () => {
  it("finds none in web/src (use cssom() or an SVG attribute)", () => {
    const offenders = sources(join(process.cwd(), "src"))
      .filter(
        (path) => styleAttributeBindings(readFileSync(path, "utf8")).length > 0,
      )
      .map((path) => path.replace(`${process.cwd()}/`, ""));
    expect(offenders).toEqual([]);
  });
});
