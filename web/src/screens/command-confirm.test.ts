import { afterEach, describe, expect, it } from "vitest";
import { a11yProblems, controls, fakeApi, settle, summary } from "../test/fixtures.js";
import { CRITICAL_COMMANDS, isCriticalCommand } from "../lib/critical-commands.js";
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

function dialog(root: ShadowRoot) {
  return root.querySelector<HTMLDialogElement>("dialog#confirm");
}

function buttons(root: ShadowRoot) {
  const all = [...(dialog(root)?.querySelectorAll<HTMLButtonElement>(".actions button") ?? [])];
  return {
    cancel: all.find((b) => b.textContent.trim() === "Annuler"),
    confirm: all.find((b) => b.textContent.trim() !== "Annuler"),
  };
}

/** Card of the controls page whose accessible name starts with `name` (e.g. "Ouvrir · Coffre avant"). */
function card(root: ShadowRoot, name: string) {
  return [...root.querySelectorAll<HTMLButtonElement>(".control button.cover")].find((b) => b.getAttribute("aria-label")?.startsWith(name));
}

afterEach(() => {
  document.body.replaceChildren();
  localStorage.removeItem("tailsa.controls");
});

describe("critical commands", () => {
  it("lists unlock, both trunks, both window commands and both sentry commands, and nothing else", () => {
    expect([...CRITICAL_COMMANDS].sort()).toEqual(["actuate_trunk", "close_windows", "open_frunk", "sentry_off", "sentry_on", "unlock", "vent_windows"]);
    for (const command of ["lock", "climate_on", "set_charge_limit", "honk", "flash_lights", "wake"]) {
      expect(isCriticalCommand(command as never)).toBe(false);
    }
  });
});

describe("controls page confirmation", () => {
  const cases: [string, string, string][] = [
    ["unlock", "Déverrouiller · Portes", "Déverrouiller"],
    ["open_frunk", "Ouvrir · Coffre avant", "Ouvrir"],
    ["actuate_trunk", "Ouvrir ou fermer · Coffre", "Ouvrir ou fermer"],
    ["vent_windows", "Entrouvrir · Fenêtres", "Entrouvrir"],
  ];

  for (const [command, name, confirmLabel] of cases) {
    it(`asks before ${command}, and sends it only once confirmed`, async () => {
      const sent: string[] = [];
      const { el, root } = await mount("screen-controls", {
        api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }),
        vehicle: 1,
      });
      const button = card(root, name);
      expect(button, name).toBeDefined();
      button?.focus();
      button?.click();
      await settle(el);
      expect(sent).toEqual([]);
      const open = dialog(root);
      expect(open?.open).toBe(true);
      expect(open?.querySelector("h2")?.textContent).toMatch(/\?$/);
      expect(open?.textContent).toMatch(/40\s?s/);
      const { cancel, confirm } = buttons(root);
      expect(confirm?.textContent.trim()).toBe(confirmLabel);
      expect(confirm?.classList.contains("danger")).toBe(true);
      expect(root.activeElement).toBe(cancel);
      expect(a11yProblems(root)).toEqual([]);

      confirm?.click();
      await settle(el);
      expect(sent).toEqual([command]);
      expect(dialog(root)).toBeNull();
      expect(root.activeElement).toBe(button);
    });
  }

  it("asks before closing the windows", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({
        controls: () => Promise.resolve({ ...controls, windows_open: true }),
        command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    card(root, "Fermer · Fenêtres")?.click();
    await settle(el);
    expect(sent).toEqual([]);
    const { confirm } = buttons(root);
    expect(confirm?.textContent.trim()).toBe("Fermer");
  });

  it("sends nothing when the confirmation is cancelled, and gives the focus back", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    const button = card(root, "Ouvrir · Coffre avant");
    button?.focus();
    button?.click();
    await settle(el);
    buttons(root).cancel?.click();
    await settle(el);
    expect(sent).toEqual([]);
    expect(dialog(root)).toBeNull();
    expect(root.activeElement).toBe(button);
  });

  it("sends nothing when the dialog is dismissed with Escape", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    const button = card(root, "Entrouvrir · Fenêtres");
    button?.focus();
    button?.click();
    await settle(el);
    // What the browser does on Escape in a modal <dialog>: a cancelable "cancel" event, then close().
    const open = dialog(root);
    open?.dispatchEvent(new Event("cancel", { cancelable: true }));
    open?.close();
    await settle(el);
    expect(sent).toEqual([]);
    expect(dialog(root)).toBeNull();
    expect(root.activeElement).toBe(button);
  });

  it("keeps one-tap commands unchanged: lock, climate", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({
        controls: () => Promise.resolve({ ...controls, locked: false }),
        command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    card(root, "Verrouiller · Portes")?.click();
    await settle(el);
    card(root, "Allumer · Climatisation")?.click();
    await settle(el);
    expect(dialog(root)).toBeNull();
    expect(sent).toEqual(["lock", "climate_on"]);
  });
});

describe("overview quick buttons confirmation", () => {
  it("asks before unlocking from the car card, sends only once confirmed", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    await settle(el);
    const lock = root.querySelector<HTMLButtonElement>(".quick button");
    expect(lock?.getAttribute("aria-pressed")).toBe("true");
    expect(lock?.title).toMatch(/Déverrouiller$/);
    lock?.focus();
    lock?.click();
    await settle(el);
    expect(sent).toEqual([]);
    expect(dialog(root)?.open).toBe(true);
    expect(dialog(root)?.querySelector("h2")?.textContent).toBe("Déverrouiller la voiture ?");
    const { cancel, confirm } = buttons(root);
    expect(root.activeElement).toBe(cancel);
    confirm?.click();
    await settle(el);
    expect(sent).toEqual(["unlock"]);
    expect(root.activeElement).toBe(lock);
  });

  it("cancelling the quick unlock sends nothing", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    await settle(el);
    root.querySelector<HTMLButtonElement>(".quick button")?.click();
    await settle(el);
    buttons(root).cancel?.click();
    await settle(el);
    expect(sent).toEqual([]);
    expect(dialog(root)).toBeNull();
  });

  it("locks an unlocked car in one tap, but asks before turning sentry on and sends it only once confirmed", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, locked: false } }),
        command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    await settle(el);
    const quick = [...root.querySelectorAll<HTMLButtonElement>(".quick button")];
    quick[0]?.click();
    await settle(el);
    quick[1]?.click();
    await settle(el);
    expect(sent).toEqual(["lock"]);
    expect(dialog(root)?.open).toBe(true);
    expect(dialog(root)?.querySelector("h2")?.textContent).toBe("Activer le mode Sentinelle ?");
    buttons(root).confirm?.click();
    await settle(el);
    expect(sent).toEqual(["lock", "sentry_on"]);
  });

  it("asks before turning sentry off from the car card, and sends nothing when cancelled", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, sentry: true } }),
        command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })),
      }),
      vehicle: 1,
    });
    await settle(el);
    root.querySelector<HTMLButtonElement>(".quick button.sentry")?.click();
    await settle(el);
    expect(sent).toEqual([]);
    expect(dialog(root)?.querySelector("h2")?.textContent).toBe("Désactiver le mode Sentinelle ?");
    buttons(root).cancel?.click();
    await settle(el);
    expect(sent).toEqual([]);
  });
});

describe("controls page: sentry is critical too", () => {
  it("asks before turning sentry on and off, and sends only once confirmed", async () => {
    for (const [on, title] of [[false, "Activer le mode Sentinelle ?"], [true, "Désactiver le mode Sentinelle ?"]] as const) {
      const sent: string[] = [];
      const { el, root } = await mount("screen-controls", {
        api: fakeApi({
          controls: () => Promise.resolve({ ...controls, sentry: on }),
          command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })),
        }),
        vehicle: 1,
      });
      const button = card(root, on ? "Désactiver · Sentinelle" : "Activer · Sentinelle");
      expect(button, "sentry button").toBeDefined();
      button?.click();
      await settle(el);
      expect(sent).toEqual([]);
      expect(dialog(root)?.querySelector("h2")?.textContent).toBe(title);
      buttons(root).confirm?.click();
      await settle(el);
      expect(sent).toEqual([on ? "sentry_off" : "sentry_on"]);
      el.remove();
    }
  });
});
