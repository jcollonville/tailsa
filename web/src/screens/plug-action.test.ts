import { afterEach, describe, expect, it } from "vitest";
import type { Summary } from "../api/client.js";
import { ApiError } from "../api/client.js";
import { link } from "../app/link.js";
import type { Toast } from "../components/toast.js";
import { en } from "../i18n/en.js";
import { fr } from "../i18n/fr.js";
import { useLocaleForTests } from "../i18n/i18n.js";
import { controls, fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

async function mount(props: Partial<HTMLElementTagNameMap["screen-overview"]>) {
  const el = document.createElement("screen-overview");
  Object.assign(el, props);
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

function cssOf(el: Element): string {
  const ctor = el.constructor as unknown as { styles: { cssText: string } | { cssText: string }[] };
  const styles = Array.isArray(ctor.styles) ? ctor.styles : [ctor.styles];
  return styles.map((s) => s.cssText).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
}

/** Declarations of the rules whose selector list contains `selector` exactly. */
function declarations(cssText: string, selector: string): string {
  const out: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(cssText)) !== null) {
    if ((m[1] as string).split(",").map((s) => s.trim()).includes(selector)) out.push(m[2] as string);
  }
  return out.join(";");
}

const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";

function withStatus(status: Summary["status"], live: Partial<Summary["live"]> = {}) {
  return (id: number) =>
    Promise.resolve({
      ...summary(id),
      status,
      live: { ...summary(id).live, charger_power_kw: 7.2, charge_energy_added_kwh: 12.4, ...live },
    });
}

const action = (root: ShadowRoot) => root.querySelector<HTMLButtonElement>("section.car button.plug-action");

function toastOf(root: ShadowRoot): { tone: string; text: string } | null {
  const el = root.querySelector<HTMLElement & { toast: Toast | null }>("ts-toast");
  const value = el?.toast ?? null;
  return value === null ? null : { tone: value.tone, text: value.text };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const follows = (before: Element, after: Element) =>
  (before.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

afterEach(() => {
  link.end();
  useLocaleForTests("fr");
  document.body.replaceChildren();
});

describe("charge action under the battery bar", () => {
  it("is hidden unless the car is charging or plugged in", async () => {
    for (const status of ["parked", "driving", "asleep", "offline", "updating", "unknown"] as const) {
      const { root } = await mount({ api: fakeApi({ summary: withStatus(status) }), vehicle: 1 });
      expect(action(root), status).toBeNull();
      document.body.replaceChildren();
    }
  });

  it("stays hidden when the car is shown offline even if the cable is still in", async () => {
    const { root } = await mount({
      api: fakeApi({
        summary: (id) =>
          Promise.resolve({
            ...summary(id),
            status: "offline",
            schedule: { charge: false, departure: false, off_peak: false, plugged_idle: true },
          }),
      }),
      vehicle: 1,
    });
    expect(action(root)).toBeNull();
  });

  it("shows one stop button under the bar and above the power figures while charging", async () => {
    const { el, root } = await mount({ api: fakeApi({ summary: withStatus("charging") }), vehicle: 1 });
    const button = action(root);
    const card = root.querySelector("section.car");
    const bar = card?.querySelector("ts-battery");
    const figures = card?.querySelector("dl.live");
    expect(button).not.toBeNull();
    expect(root.querySelectorAll("button.plug-action")).toHaveLength(1);
    expect(text(button)).toBe("Arrêter la charge");
    expect(button?.querySelector("svg path")).toBeNull();
    expect(button?.querySelector("svg rect")).not.toBeNull();
    expect(button?.classList.contains("stop")).toBe(true);
    expect(button?.disabled).toBe(false);
    expect(bar).not.toBeNull();
    expect(figures).not.toBeNull();
    expect(follows(bar as Element, button as Element)).toBe(true);
    expect(follows(button as Element, figures as Element)).toBe(true);
    expect((bar as unknown as { limitLabel: boolean }).limitLabel).toBe(false);
    expect(button?.hasAttribute("style")).toBe(false);
    expect(declarations(cssOf(el), "button.plug-action")).toMatch(/width:\s*100%/);
    expect(declarations(cssOf(el), "button.plug-action")).toMatch(/min-height:\s*44px/);
    expect(declarations(cssOf(el), "button.plug-action")).toMatch(/border-radius:\s*var\(--ts-radius-pill\)/);
    expect(declarations(cssOf(el), "button.plug-action")).toMatch(/white-space:\s*nowrap/);
    expect(declarations(cssOf(el), "button.plug-action.stop")).toMatch(/background:\s*var\(--ts-charge-soft\)/);
    expect(declarations(cssOf(el), "button.plug-action.stop")).toMatch(/color:\s*var\(--ts-charge\)/);
  });

  it("shows one unlock button under the bar and its charge-limit caption while plugged in", async () => {
    const { el, root } = await mount({ api: fakeApi({ summary: withStatus("plugged") }), vehicle: 1 });
    const button = action(root);
    const card = root.querySelector("section.car");
    const bar = card?.querySelector("ts-battery");
    expect(button).not.toBeNull();
    expect(root.querySelectorAll("button.plug-action")).toHaveLength(1);
    expect(text(button)).toBe("Déverrouiller la prise");
    expect(button?.querySelector("svg path")).not.toBeNull();
    expect(button?.classList.contains("primary")).toBe(true);
    expect(card?.querySelector("dl.live")).toBeNull();
    expect(follows(bar as Element, button as Element)).toBe(true);
    expect(follows(button as Element, card?.querySelector(".foot") as Element)).toBe(true);
    expect((bar as unknown as { limitLabel: boolean }).limitLabel).toBe(true);
    expect(declarations(cssOf(el), "button.primary")).toMatch(/background:\s*var\(--ts-accent\)/);
    expect(declarations(cssOf(el), "button.primary")).toMatch(/color:\s*var\(--ts-on-accent\)/);
  });

  it("sends charge_stop in one tap, with the quick-command toast and no dialog", async () => {
    const sent: string[] = [];
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("charging"),
        command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    action(root)?.click();
    await settle(el);
    expect(root.querySelector("dialog#confirm")).toBeNull();
    expect(sent).toEqual(["charge_stop"]);
    expect(toastOf(root)).toEqual({ tone: "success", text: "Arrêt de la charge : commande envoyée." });
  });

  it("sends open_charge_port in one tap while plugged in, with the same toast path", async () => {
    const sent: string[] = [];
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("plugged"),
        command: (_v, command) => (sent.push(command), Promise.resolve({ woke: true })),
      }),
      vehicle: 1,
    });
    action(root)?.click();
    await settle(el);
    expect(root.querySelector("dialog#confirm")).toBeNull();
    expect(sent).toEqual(["open_charge_port"]);
    expect(toastOf(root)?.tone).toBe("success");
    expect(toastOf(root)?.text).toBe("Déverrouillage de la prise : commande envoyée. La voiture a été réveillée pour l'occasion.");
  });

  it("switches to the unlock button once the car reports plugged after the charge stops", async () => {
    let stopped = false;
    const sent: string[] = [];
    const { el, root } = await mount({
      api: fakeApi({
        summary: (id) => withStatus(stopped ? "plugged" : "charging")(id),
        command: (_v, command) => {
          sent.push(command);
          if (command === "charge_stop") stopped = true;
          return Promise.resolve({ woke: false });
        },
      }),
      vehicle: 1,
    });
    expect(text(action(root))).toBe("Arrêter la charge");
    action(root)?.click();
    await settle(el);
    expect(sent).toEqual(["charge_stop"]);
    expect(text(action(root))).toBe("Déverrouiller la prise");
    expect(action(root)?.classList.contains("primary")).toBe(true);
    action(root)?.click();
    await settle(el);
    expect(sent).toEqual(["charge_stop", "open_charge_port"]);
    expect(root.querySelector("dialog#confirm")).toBeNull();
  });

  it("reports a failed command with the same error toast as the quick buttons", async () => {
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("charging"),
        command: () => Promise.reject(new ApiError(422, "vehicle_unavailable")),
      }),
      vehicle: 1,
    });
    action(root)?.click();
    await settle(el);
    expect(toastOf(root)).toEqual({ tone: "error", text: "La voiture ne répond pas (hors ligne ou endormie)." });
    expect(text(action(root))).toBe("Arrêter la charge");
  });

  it("stays inactive while a command is already being sent", async () => {
    const pending = deferred<{ woke: boolean }>();
    const sent: string[] = [];
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("charging"),
        command: (_v, command) => (sent.push(command), pending.promise),
      }),
      vehicle: 1,
    });
    action(root)?.click();
    await settle(el);
    const button = action(root);
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("aria-busy")).toBe("true");
    expect(toastOf(root)).toEqual({ tone: "pending", text: "Envoi : Arrêt de la charge…" });
    button?.click();
    await settle(el);
    expect(sent).toEqual(["charge_stop"]);
    pending.resolve({ woke: false });
    await settle(el);
    expect(action(root)?.disabled).toBe(false);
    expect(action(root)?.getAttribute("aria-busy")).toBe("false");
  });

  it("is inactive while another overview command is on its way", async () => {
    const pending = deferred<{ woke: boolean }>();
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("plugged"),
        command: () => pending.promise,
      }),
      vehicle: 1,
    });
    root.querySelector<HTMLButtonElement>(".quick button.climate")?.click();
    await settle(el);
    const button = action(root);
    expect(button?.disabled).toBe(true);
    expect(button?.getAttribute("aria-busy")).toBe("false");
    pending.resolve({ woke: false });
    await settle(el);
    expect(action(root)?.disabled).toBe(false);
  });

  it("is inactive while the server is not reachable, and sends nothing if forced", async () => {
    link.begin();
    const sent: string[] = [];
    const { el, root } = await mount({
      api: fakeApi({
        summary: withStatus("charging"),
        command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    const button = action(root);
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(true);
    expect(button?.title ?? "").not.toMatch(/lecture seule/);
    button?.click();
    await settle(el);
    expect(sent).toEqual([]);
    button?.removeAttribute("disabled");
    button?.click();
    await settle(el);
    expect(sent).toEqual([]);

    link.report("rest", true);
    await settle(el);
    expect(action(root)?.disabled).toBe(false);
  });

  it("stays a disabled read-only control when the user cannot command the car", async () => {
    const sent: string[] = [];
    const { root } = await mount({
      api: fakeApi({
        summary: withStatus("plugged"),
        controls: () => Promise.resolve({ ...controls, available: false }),
        command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    const button = action(root);
    expect(button).not.toBeNull();
    expect(button?.disabled).toBe(true);
    expect(button?.title).toMatch(/Déverrouiller la prise/);
    expect(button?.title).toMatch(/lecture seule/);
    button?.click();
    button?.removeAttribute("disabled");
    button?.click();
    expect(sent).toEqual([]);
    expect(root.querySelector("dialog#confirm")).toBeNull();
  });

  it("uses the English labels", async () => {
    expect(fr["overview.stopCharge"]).toBe("Arrêter la charge");
    expect(fr["overview.unlockPort"]).toBe("Déverrouiller la prise");
    expect(en["overview.stopCharge"]).toBe("Stop charging");
    expect(en["overview.unlockPort"]).toBe("Unlock charge port");
    useLocaleForTests("en");
    const charging = await mount({ api: fakeApi({ summary: withStatus("charging") }), vehicle: 1 });
    expect(text(action(charging.root))).toBe("Stop charging");
    document.body.replaceChildren();
    const plugged = await mount({ api: fakeApi({ summary: withStatus("plugged") }), vehicle: 1 });
    expect(text(action(plugged.root))).toBe("Unlock charge port");
  });

  it("does not put a charge icon back on the 30-day card or add a refresh button", async () => {
    const { root } = await mount({ api: fakeApi({ summary: withStatus("charging") }), vehicle: 1 });
    const card = [...root.querySelectorAll<HTMLElement>(".tile-card")].find((c) => c.querySelector(".name")?.textContent.trim() === "30 derniers jours");
    expect(card?.querySelector("dl.lines svg")).toBeNull();
    expect(root.querySelector("section.car .refresh")).toBeNull();
    expect(root.querySelector('section.car [aria-label*="Actualiser"], section.car [aria-label*="Rafraîchir"]')).toBeNull();
  });
});
