import { afterEach, describe, expect, it } from "vitest";
import "./tailsa-app.js";
import type { TailsaApp } from "./tailsa-app.js";

async function mount(): Promise<TailsaApp> {
  const el = document.createElement("tailsa-app");
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("<tailsa-app>", () => {
  it("shows the Tailsa brand in a banner", async () => {
    const el = await mount();
    const header = el.shadowRoot?.querySelector("header");
    expect(header?.textContent).toContain("Tailsa");
  });

  it("has a skip link to the main landmark", async () => {
    const el = await mount();
    const skip = el.shadowRoot?.querySelector<HTMLAnchorElement>("a.skip-link");
    const main = el.shadowRoot?.querySelector("main");
    expect(skip?.textContent.trim()).toBe("Aller au contenu");
    expect(main?.id).toBe("contenu");
    expect(skip?.getAttribute("href")).toBe("#contenu");
  });

  it("moves focus to main when the skip link is used", async () => {
    const el = await mount();
    const skip = el.shadowRoot?.querySelector<HTMLAnchorElement>("a.skip-link");
    skip?.click();
    expect(el.shadowRoot?.activeElement?.id).toBe("contenu");
  });
});
