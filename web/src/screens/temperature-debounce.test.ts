import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.js";
import { link } from "../app/link.js";
import type { Toast } from "../components/toast.js";
import { controls, fakeApi } from "../test/fixtures.js";
import "./screen-controls.js";

type ControlsScreen = HTMLElement & { updateComplete: Promise<boolean>; refresh(options?: { quiet?: boolean }): Promise<void> };

async function flush(el: ControlsScreen): Promise<void> {
  for (let i = 0; i < 8; i += 1) {
    await Promise.resolve();
    await el.updateComplete;
  }
}

async function mount(overrides: Parameters<typeof fakeApi>[0] = {}): Promise<ControlsScreen> {
  const el = document.createElement("screen-controls") as ControlsScreen;
  Object.assign(el, { api: fakeApi(overrides), vehicle: 1 });
  document.body.append(el);
  await flush(el);
  return el;
}

const card = (el: ControlsScreen, id: string) => el.shadowRoot?.querySelector<HTMLElement>(`[data-control="${id}"]`);
const valueOf = (el: ControlsScreen) => (card(el, "temperature")?.querySelector(".value")?.textContent ?? "").replace(/\s+/g, " ").trim();
const plus = (el: ControlsScreen) => card(el, "temperature")?.querySelectorAll<HTMLButtonElement>(".stepper button")[1];
const minus = (el: ControlsScreen) => card(el, "temperature")?.querySelectorAll<HTMLButtonElement>(".stepper button")[0];
const toastOf = (el: ControlsScreen): { tone: string; text: string } | null => {
  const value = el.shadowRoot?.querySelector<HTMLElement & { toast: Toast | null }>("ts-toast")?.toast ?? null;
  return value === null ? null : { tone: value.tone, text: value.text };
};

afterEach(() => {
  link.end();
  document.body.replaceChildren();
  localStorage.removeItem("tailsa.controls");
  vi.useRealTimers();
});

describe("temperature control", () => {
  it("has no Appliquer button; the charge limit still does", async () => {
    localStorage.setItem("tailsa.controls", JSON.stringify(["temperature", "charge_limit"]));
    const el = await mount();
    expect(card(el, "temperature")?.textContent).not.toMatch(/Appliquer/);
    expect(card(el, "charge_limit")?.textContent).toMatch(/Appliquer/);
  });

  it("updates the number at once and sends it one second after the last tap", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const el = await mount({
      command: (_vehicle, command, value) => {
        if (command === "set_temperature" && typeof value === "number") sent.push(value);
        return Promise.resolve({ woke: false });
      },
    });
    plus(el)?.click();
    await flush(el);
    expect(valueOf(el)).toBe("21,5 °C");
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(999);
    expect(sent).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await flush(el);
    expect(sent).toEqual([21.5]);
    expect(card(el, "temperature")?.textContent).not.toMatch(/Envoi…|Envoyé/);
    expect(toastOf(el)).toEqual({ tone: "success", text: "Consigne 21,5 °C : commande envoyée." });
  });

  it("shows one toast that goes from sending to confirmation, without stacking", async () => {
    vi.useFakeTimers();
    let finish: (value: { woke: boolean }) => void = () => undefined;
    const el = await mount({
      command: () => new Promise((resolve) => {
        finish = resolve;
      }),
    });
    plus(el)?.click();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush(el);
    expect(toastOf(el)).toEqual({ tone: "pending", text: "Envoi : Consigne 21,5 °C…" });
    expect(el.shadowRoot?.querySelectorAll("ts-toast")).toHaveLength(1);
    finish({ woke: false });
    await flush(el);
    expect(toastOf(el)).toEqual({ tone: "success", text: "Consigne 21,5 °C : commande envoyée." });
    expect(el.shadowRoot?.querySelectorAll("ts-toast")).toHaveLength(1);
  });

  it("skips the command when the value is back to the server setpoint", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const el = await mount({
      command: (_vehicle, command, value) => {
        if (command === "set_temperature" && typeof value === "number") sent.push(value);
        return Promise.resolve({ woke: false });
      },
    });
    plus(el)?.click();
    minus(el)?.click();
    await flush(el);
    expect(valueOf(el)).toBe("21,0 °C");
    await vi.advanceTimersByTimeAsync(1_000);
    await flush(el);
    expect(sent).toEqual([]);
    expect(toastOf(el)).toBeNull();
  });

  it("does not send when the server setpoint changes on its own", async () => {
    vi.useFakeTimers();
    let setpoint = 21;
    const sent: number[] = [];
    const el = await mount({
      controls: () => Promise.resolve({ ...controls, driver_temp_c: setpoint }),
      command: (_vehicle, command, value) => {
        if (command === "set_temperature" && typeof value === "number") sent.push(value);
        return Promise.resolve({ woke: false });
      },
    });
    setpoint = 22.5;
    await el.refresh({ quiet: true });
    await flush(el);
    expect(valueOf(el)).toBe("22,5 °C");
    await vi.advanceTimersByTimeAsync(1_000);
    await flush(el);
    expect(sent).toEqual([]);
  });

  it("reverts to the server setpoint and shows the error when the command fails", async () => {
    vi.useFakeTimers();
    const el = await mount({
      command: () => Promise.reject(new ApiError(422, "failed")),
    });
    plus(el)?.click();
    await flush(el);
    expect(valueOf(el)).toBe("21,5 °C");
    await vi.advanceTimersByTimeAsync(1_000);
    await flush(el);
    expect(valueOf(el)).toBe("21,0 °C");
    const note = card(el, "temperature")?.querySelector(".temp-note");
    expect(note?.classList.contains("error")).toBe(true);
    expect(note?.textContent).toBe("La commande a échoué.");
    expect(toastOf(el)).toEqual({ tone: "error", text: "La commande a échoué." });
  });

  it("cancels a pending command when the control goes away", async () => {
    vi.useFakeTimers();
    const sent: number[] = [];
    const el = await mount({
      command: (_vehicle, command, value) => {
        if (command === "set_temperature" && typeof value === "number") sent.push(value);
        return Promise.resolve({ woke: false });
      },
    });
    plus(el)?.click();
    el.remove();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sent).toEqual([]);
  });

  it("shows a saving note while the command is in flight, without hiding the number", async () => {
    vi.useFakeTimers();
    let finish: (value: { woke: boolean }) => void = () => undefined;
    const el = await mount({
      command: () => new Promise((resolve) => {
        finish = resolve;
      }),
    });
    plus(el)?.click();
    await vi.advanceTimersByTimeAsync(1_000);
    await flush(el);
    expect(valueOf(el)).toBe("21,5 °C");
    expect(card(el, "temperature")?.textContent).not.toMatch(/Envoi…|Envoyé/);
    expect(card(el, "temperature")?.querySelector(".stepper")?.getAttribute("aria-busy")).toBe("true");
    expect(toastOf(el)).toEqual({ tone: "pending", text: "Envoi : Consigne 21,5 °C…" });
    finish({ woke: false });
    await flush(el);
    expect(card(el, "temperature")?.textContent).not.toMatch(/Envoi…|Envoyé/);
    expect(toastOf(el)).toEqual({ tone: "success", text: "Consigne 21,5 °C : commande envoyée." });
  });
});
