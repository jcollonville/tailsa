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

  it("defines each token once per theme in the generated CSS", () => {
    const css = tokensCss();
    expect(css.match(/--ts-text:/g)).toHaveLength(2);
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("light and dark themes define the same tokens", () => {
    expect(Object.keys(themes.dark).sort()).toEqual(Object.keys(themes.light).sort());
  });
});
