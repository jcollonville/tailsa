import { render } from "lit";
import { describe, expect, it } from "vitest";
import { loader } from "./loader.js";

function mount(template: ReturnType<typeof loader>): HTMLElement {
  const host = document.createElement("div");
  render(template, host);
  return host;
}

describe("loader", () => {
  it("shows a spinner and keeps the label for screen readers only", () => {
    const status = mount(loader("Chargement…")).querySelector('[role="status"]');
    expect(status?.classList.contains("loader")).toBe(true);
    expect(status?.querySelector(".spinner")?.getAttribute("aria-hidden")).toBe("true");
    expect(status?.querySelector(".visually-hidden")?.textContent).toBe("Chargement…");
  });

  it("takes the inline size and extra classes", () => {
    const inline = mount(loader("Loading…", { inline: true, className: "loading" })).querySelector(".loader");
    expect(inline?.className).toBe("loader inline loading");
  });
});
