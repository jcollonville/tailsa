import { describe, expect, it } from "vitest";
import { contrastRatio } from "./contrast.js";
import { TEXT_PAIRS, UI_PAIRS, themes, tokensCss } from "./tokens.js";

describe("colour tokens", () => {
  for (const [name, theme] of Object.entries(themes)) {
    for (const [fg, bg] of TEXT_PAIRS) {
      it(`${name}: ${fg} on ${bg} reaches 4.5:1`, () => {
        expect(contrastRatio(theme[fg], theme[bg])).toBeGreaterThanOrEqual(4.5);
      });
    }
    for (const [fg, bg] of UI_PAIRS) {
      it(`${name}: ${fg} against ${bg} reaches 3:1`, () => {
        expect(contrastRatio(theme[fg], theme[bg])).toBeGreaterThanOrEqual(3);
      });
    }
  }

  it("checks the bottom bar icons (muted / accent on surface) and menu current tint reach 3:1", () => {
    expect(UI_PAIRS).toContainEqual(["muted", "surface"]);
    expect(UI_PAIRS).toContainEqual(["accent", "surface"]);
    expect(UI_PAIRS).toContainEqual(["nav-ink", "nav-active"]);
    for (const theme of Object.values(themes)) {
      expect(contrastRatio(theme.accent, theme.surface)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(theme["nav-ink"], theme["nav-active"])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("follows the system scheme unless Réglages forces one", () => {
    const css = tokensCss();
    // light (default and forced), dark (system), dark (forced)
    expect(css.match(/--ts-text:/g)).toHaveLength(3);
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).toContain(':root:not([data-theme="light"])');
    expect(css).toContain(':root[data-theme="dark"]');
  });

  it("light and dark themes define the same tokens", () => {
    expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
  });
});
