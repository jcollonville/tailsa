import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

async function mountOverview(status: Summary["status"]) {
  const el = document.createElement("screen-overview");
  Object.assign(el, {
    api: fakeApi({
      summary: (id: number) =>
        Promise.resolve({ ...summary(id), status, live: { ...summary(id).live, speed_kmh: 72 } }),
    }),
    vehicle: 1,
  });
  document.body.append(el);
  await settle(el);
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

/** Specificity (ids, classes/attributes/pseudo-classes, elements) of a selector without combinators. */
function specificity(selector: string): [number, number, number] {
  const ids = (selector.match(/#[\w-]+/g) ?? []).length;
  const classes = (selector.match(/\.[\w-]+|\[[^\]]+\]|:(?!:)[\w-]+/g) ?? []).length;
  const elements = (selector.replace(/[#.:[][\w-]+(\])?/g, " ").match(/\b[a-z][\w-]*/g) ?? []).length;
  return [ids, classes, elements];
}

function compare(a: [number, number, number], b: [number, number, number]): number {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] as number) - (b[i] as number);
  return 0;
}

type Rule = { selector: string; color: string; order: number };

/** Colour declarations of every style rule of the component, pseudo-elements removed. */
function colorRules(cssText: string): Rule[] {
  const rules: Rule[] = [];
  cssText = cssText.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cssText)) !== null) {
    const color = /(?:^|;)\s*color\s*:\s*([^;]+)/.exec(m[2] as string)?.[1]?.trim();
    if (color === undefined) continue;
    for (const selector of (m[1] as string).split(",")) {
      rules.push({ selector: selector.trim().replace(/::?[\w-]+(\([^)]*\))?/g, ""), color, order: rules.length });
    }
  }
  return rules;
}

/** Winning colour for an element: highest specificity, then last in source order. */
function winningColor(rules: Rule[], el: Element): string | null {
  let best: Rule | null = null;
  for (const rule of rules) {
    let hit: boolean;
    try {
      hit = el.matches(rule.selector);
    } catch {
      continue;
    }
    if (!hit) continue;
    if (
      best === null ||
      compare(specificity(rule.selector), specificity(best.selector)) > 0 ||
      (compare(specificity(rule.selector), specificity(best.selector)) === 0 && rule.order > best.order)
    ) {
      best = rule;
    }
  }
  return best?.color ?? null;
}

function overviewRules(el: Element): Rule[] {
  const ctor = el.constructor as unknown as { styles: { cssText: string } | { cssText: string }[] };
  const styles = Array.isArray(ctor.styles) ? ctor.styles : [ctor.styles];
  return colorRules(styles.map((s) => s.cssText).join("\n"));
}

describe("overview: the bold speed and place under « En route » use a neutral colour", () => {
  it("have the main text colour, not the green of the driving status", async () => {
    const el = await mountOverview("driving");
    const rules = overviewRules(el);
    const values = [...(el.shadowRoot?.querySelectorAll(".driving-line .driving-value") ?? [])];
    expect(values).toHaveLength(2);
    for (const value of values) expect(winningColor(rules, value)).toBe("var(--ts-text)");
  });

  it("keeps the « En route » label itself in the status colour", async () => {
    const el = await mountOverview("driving");
    const label = el.shadowRoot?.querySelector(".status-line strong");
    expect(label).toBeTruthy();
    expect(winningColor(overviewRules(el), label as Element)).toBe("var(--ts-success)");
  });
});
