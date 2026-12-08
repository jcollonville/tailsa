import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/client.js";
import { controls, fakeApi, settle, summary } from "../test/fixtures.js";
import type { Toast } from "../components/toast.js";
import "./screen-controls.js";
import "./screen-overview.js";

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el: el as HTMLElementTagNameMap[K] & Element & { updateComplete: Promise<boolean> }, root };
}

function card(root: ShadowRoot, name: string) {
  return [...root.querySelectorAll<HTMLButtonElement>(".control button.cover")].find((b) => b.getAttribute("aria-label")?.startsWith(name));
}

/** The visible banner of the status region (the old command banner). */
function banner(root: ShadowRoot) {
  return root.querySelector("p.notice:not(.visually-hidden)");
}

function toast(root: ShadowRoot): { tone: string; text: string } | null {
  const el = root.querySelector<HTMLElement & { toast: Toast | null }>("ts-toast");
  const value = el?.toast ?? null;
  return value === null ? null : { tone: value.tone, text: value.text };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  document.body.replaceChildren();
  localStorage.removeItem("tailsa.controls");
});

describe("controls page toasts", () => {
  it("shows a success toast instead of a banner once a command is sent", async () => {
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: () => Promise.resolve({ woke: false }) }),
      vehicle: 1,
    });
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "success", text: "Climatisation : commande envoyée." });
  });

  it("mentions the wake in the success toast when the car was woken", async () => {
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: () => Promise.resolve({ woke: true }) }),
      vehicle: 1,
    });
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    expect(toast(root)?.text).toBe("Climatisation : commande envoyée. La voiture a été réveillée pour l'occasion.");
  });

  it("shows a pending toast while the command is on its way, without a banner", async () => {
    const pending = deferred<{ woke: boolean }>();
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: () => pending.promise }),
      vehicle: 1,
    });
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "pending", text: "Envoi de la commande…" });
    pending.resolve({ woke: false });
    await settle(el);
    expect(toast(root)?.tone).toBe("success");
  });

  it("shows an error toast, not a banner, when the command fails", async () => {
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: () => Promise.reject(new ApiError(422, "busy")) }),
      vehicle: 1,
    });
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "error", text: "La voiture est occupée : réessayez dans un instant." });
  });

  it("clears the toast when it asks to be dismissed", async () => {
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: () => Promise.resolve({ woke: false }) }),
      vehicle: 1,
    });
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    root.querySelector("ts-toast")?.dispatchEvent(new CustomEvent("ts-toast-dismiss", { bubbles: true, composed: true }));
    await settle(el);
    expect(toast(root)).toBeNull();
  });
});

describe("overview quick button toasts", () => {
  it("shows a success toast instead of a banner after a quick command", async () => {
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, locked: false } }),
        command: () => Promise.resolve({ woke: false }),
      }),
      vehicle: 1,
    });
    await settle(el);
    root.querySelector<HTMLButtonElement>(".quick button")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "success", text: "Verrouiller : commande envoyée." });
  });

  it("says the car is being woken while a quick command waits on a sleeping car", async () => {
    const pending = deferred<{ woke: boolean }>();
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => Promise.resolve({ ...summary(id), status: "asleep", live: { ...summary(id).live, locked: false } }),
        command: () => pending.promise,
      }),
      vehicle: 1,
    });
    await settle(el);
    root.querySelector<HTMLButtonElement>(".quick button")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "pending", text: "Réveil de la voiture…" });
    expect(root.querySelector('.quick button[aria-busy="true"]')).not.toBeNull();
    pending.resolve({ woke: true });
    await settle(el);
    expect(toast(root)?.tone).toBe("success");
  });

  it("shows an error toast when a quick command fails", async () => {
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, locked: false } }),
        command: () => Promise.reject(new ApiError(422, "vehicle_unavailable")),
      }),
      vehicle: 1,
    });
    await settle(el);
    root.querySelector<HTMLButtonElement>(".quick button")?.click();
    await settle(el);
    expect(banner(root)).toBeNull();
    expect(toast(root)).toEqual({ tone: "error", text: "La voiture ne répond pas (hors ligne ou endormie)." });
  });

  it("keeps the unavailable-controls notice as a banner on the controls page", async () => {
    const { root } = await mount("screen-controls", {
      api: fakeApi({ controls: () => Promise.resolve({ ...controls, available: false, reason: "no_key" }) }),
      vehicle: 1,
    });
    expect(banner(root)).not.toBeNull();
  });
});
