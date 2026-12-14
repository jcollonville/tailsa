import { html } from "lit";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { link } from "../app/link.js";
import { fakeApi, settle } from "../test/fixtures.js";
import { Screen } from "./common.js";
import "./screen-controls.js";
import "./screen-overview.js";

type Settled = Element & { updateComplete: Promise<boolean> };

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Settled);
  return el as HTMLElementTagNameMap[K] & Settled;
}

async function connect(...els: Settled[]) {
  link.report("rest", true);
  for (const el of els) await settle(el);
}

beforeEach(() => {
  Object.defineProperty(document.scrollingElement ?? document.documentElement, "scrollTop", { configurable: true, value: 0, writable: true });
});

afterEach(() => {
  link.end();
  document.body.replaceChildren();
  localStorage.removeItem("tailsa.controls");
  vi.useRealTimers();
});

/** Every command button of the controls page: the card covers, pairs, steppers and « set ». */
const commandButtons = (el: Element) => [...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".control button") ?? [])];

class Probe extends Screen {
  static override properties = { ...Screen.properties };
  runs: string[] = [];
  refresh() {
    return Promise.resolve();
  }
  write() {
    return this.perform(() => {
      this.runs.push("write");
      return Promise.resolve();
    }, "ok");
  }
  override render() {
    return html`<button id="save" ?disabled=${this.locked}>save</button>`;
  }
}
customElements.define("probe-screen", Probe);

describe("controls while the server is not connected", () => {
  it("disables every command button of the controls page, and enables them once connected", async () => {
    link.begin();
    const sent: string[] = [];
    const el = await mount("screen-controls", { api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }), vehicle: 1 });
    const all = commandButtons(el);
    expect(all.length).toBeGreaterThan(5);
    expect(all.every((b) => b.disabled)).toBe(true);
    all[0]?.click();
    await settle(el);
    expect(sent).toEqual([]);

    await connect(el);
    expect(commandButtons(el).some((b) => b.disabled)).toBe(false);
  });

  it("disables them again when the connection drops later, and refuses a forced click", async () => {
    link.begin();
    link.report("socket", true);
    const sent: string[] = [];
    const el = await mount("screen-controls", { api: fakeApi({ command: (_v, c) => (sent.push(c), Promise.resolve({ woke: false })) }), vehicle: 1 });
    expect(commandButtons(el).some((b) => b.disabled)).toBe(false);
    link.report("socket", false);
    await settle(el);
    expect(commandButtons(el).every((b) => b.disabled)).toBe(true);
    // A click that reaches the handler anyway (programmatic) still sends nothing.
    commandButtons(el)[0]?.removeAttribute("disabled");
    commandButtons(el)[0]?.click();
    await settle(el);
    expect(sent).toEqual([]);
  });

  it("keeps the page's own, local choice of cards usable", async () => {
    link.begin();
    const el = await mount("screen-controls", { api: fakeApi(), vehicle: 1 });
    const edit = el.shadowRoot?.querySelector<HTMLButtonElement>(".title-row button");
    expect(edit?.disabled).toBe(false);
  });

  it("disables the overview quick buttons", async () => {
    link.begin();
    const el = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const quick = [...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".quick button") ?? [])];
    expect(quick.length).toBeGreaterThan(0);
    expect(quick.every((b) => b.disabled)).toBe(true);
    await connect(el);
    expect([...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>(".quick button") ?? [])].some((b) => !b.disabled)).toBe(true);
  });
});

describe("pull-to-refresh while the server is not connected", () => {
  const touch = (el: HTMLElement, type: string, y: number) => {
    el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), { touches: type === "touchend" ? [] : [{ clientY: y }] }));
  };

  it("re-opens the connection and reads again, but does not wake the car", async () => {
    link.begin();
    const wake = vi.fn(() => Promise.resolve({ status: "online" as const }));
    const el = await mount("screen-overview", { api: fakeApi({ wake }), vehicle: 1 });
    const reconnect = vi.fn();
    el.addEventListener("ts-reconnect", reconnect);
    touch(el, "touchstart", 0);
    touch(el, "touchmove", 100);
    touch(el, "touchend", 100);
    await settle(el);
    expect(reconnect).toHaveBeenCalledOnce();
    expect(wake).not.toHaveBeenCalled();
  });
});

describe("writes through perform()", () => {
  it("are refused with the offline message while not connected, and run once connected", async () => {
    link.begin();
    const el = await mount("probe-screen" as never, { api: fakeApi() } as never) as unknown as Probe & Settled;
    expect(el.shadowRoot?.querySelector<HTMLButtonElement>("#save")?.disabled).toBe(true);
    expect(await el.write()).toBe("Le serveur ne répond pas. Rien n'a été modifié ; réessayez dans un instant.");
    expect(el.runs).toEqual([]);

    await connect(el);
    expect(el.shadowRoot?.querySelector<HTMLButtonElement>("#save")?.disabled).toBe(false);
    expect(await el.write()).toBeNull();
    expect(el.runs).toEqual(["write"]);
  });
});
