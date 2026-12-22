import { afterEach, describe, expect, it } from "vitest";
import { a11yProblems, settle } from "../test/fixtures.js";
import { useLocaleForTests } from "../i18n/i18n.js";
import "./update-toast.js";

async function mount(open: boolean) {
  const el = document.createElement("ts-update-toast");
  el.open = open;
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

afterEach(() => {
  document.body.replaceChildren();
  useLocaleForTests("fr");
});

describe("ts-update-toast", () => {
  it("renders nothing until a new version is available", async () => {
    const { root } = await mount(false);
    expect(root.querySelector(".toast")).toBeNull();
  });

  it("is a persistent polite status with a reload button", async () => {
    const { el, root } = await mount(true);
    const box = root.querySelector(".toast");
    expect(box?.getAttribute("role")).toBe("status");
    expect(box?.getAttribute("aria-live")).toBe("polite");
    expect(box?.textContent).toContain("Nouvelle version disponible");
    const button = root.querySelector("button");
    expect(button?.textContent).toBe("Recharger");
    const reloads: number[] = [];
    el.addEventListener("ts-update-reload", () => reloads.push(1));
    button?.click();
    expect(reloads).toHaveLength(1);
    expect(a11yProblems(root)).toEqual([]);
    expect(root.querySelector("[style]")).toBeNull();
  });

  it("uses the English catalogue when that language is selected", async () => {
    useLocaleForTests("en");
    const { root } = await mount(true);
    expect(root.querySelector(".toast")?.textContent).toContain("New version available");
    expect(root.querySelector("button")?.textContent).toBe("Reload");
  });
});
