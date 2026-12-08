import { afterEach, describe, expect, it, vi } from "vitest";
import { a11yProblems, settle } from "../test/fixtures.js";
import { TOAST_SUCCESS_MS, type Toast } from "./toast.js";
import "./toast.js";

async function mount(toast: Toast | null) {
  const el = document.createElement("ts-toast");
  el.toast = toast;
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  const dismissed: number[] = [];
  el.addEventListener("ts-toast-dismiss", () => dismissed.push(1));
  return { el, root, dismissed };
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("ts-toast", () => {
  it("is a polite status for a success, and goes away by itself after about 3 s", async () => {
    const { el, root, dismissed } = await mount({ tone: "success", text: "Portes : commande envoyée." });
    const box = root.querySelector(".toast");
    expect(box?.getAttribute("role")).toBe("status");
    expect(box?.getAttribute("aria-live")).toBe("polite");
    expect(box?.textContent).toContain("Portes : commande envoyée.");
    await new Promise((resolve) => setTimeout(resolve, TOAST_SUCCESS_MS - 500));
    expect(dismissed).toHaveLength(0);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(dismissed).toHaveLength(1);
    expect(TOAST_SUCCESS_MS).toBeLessThanOrEqual(4000);
    expect(el).toBeDefined();
  });

  it("keeps an error until it is closed, as an alert with a close button", async () => {
    const { root, dismissed } = await mount({ tone: "error", text: "La commande a échoué." });
    const box = root.querySelector(".toast");
    expect(box?.getAttribute("role")).toBe("alert");
    expect(dismissed).toHaveLength(0);
    const close = root.querySelector<HTMLButtonElement>("button.close");
    expect(close?.getAttribute("aria-label")).toBe("Fermer le message");
    close?.click();
    expect(dismissed).toHaveLength(1);
  });

  it("shows a pending message without dismissing it", async () => {
    const { root, dismissed } = await mount({ tone: "pending", text: "Envoi de la commande…" });
    expect(root.querySelector(".toast")?.getAttribute("aria-busy")).toBe("true");
    expect(root.querySelector("button.close")).toBeNull();
    expect(dismissed).toHaveLength(0);
  });

  it("renders nothing when there is no toast, and is accessible", async () => {
    const { root } = await mount(null);
    expect(root.querySelector(".toast")).toBeNull();
    const shown = await mount({ tone: "error", text: "Erreur" });
    expect(a11yProblems(shown.root)).toEqual([]);
  });
});

describe("ts-toast timer", () => {
  it("does not restart the 3 s timer when the screen re-renders with the same toast", async () => {
    const toast: Toast = { tone: "success", text: "Envoyée." };
    const { el, dismissed } = await mount(toast);
    await new Promise((resolve) => setTimeout(resolve, 1500));
    el.requestUpdate();
    await el.updateComplete;
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(dismissed).toHaveLength(1);
  });
});
