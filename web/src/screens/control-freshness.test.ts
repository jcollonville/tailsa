import { afterEach, describe, expect, it } from "vitest";
import type { Controls } from "../api/client.js";
import { controls, fakeApi, settle } from "../test/fixtures.js";
import "./screen-controls.js";

async function mount(api: ReturnType<typeof fakeApi>, followUpMs?: readonly number[]) {
  const el = document.createElement("screen-controls");
  Object.assign(el, { api, vehicle: 1, ...(followUpMs ? { followUpMs } : {}) });
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

const cardOf = (root: ShadowRoot, title: string) =>
  [...root.querySelectorAll<HTMLElement>(".control")].find((c) => c.querySelector("h2")?.textContent.trim() === title);

const withAges = (ages: Partial<Controls["age_s"]>): Controls => ({ ...controls, age_s: { ...controls.age_s, ...ages } });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

afterEach(() => {
  document.body.replaceChildren();
});

describe("controls page: how old the state is", () => {
  it("dims a state the car has not confirmed for a while and says how old it is", async () => {
    const { root } = await mount(fakeApi({ controls: () => Promise.resolve(withAges({ climate_on: 720 })) }));
    const card = cardOf(root, "Climatisation");
    expect(card?.classList.contains("stale")).toBe(true);
    expect(card?.querySelector(".state")?.textContent).toMatch(/vu il y a 12\s?min/);
    // Not a colour-only cue: the button's name carries it too.
    expect(card?.querySelector("button.cover")?.getAttribute("aria-label")).toMatch(/vu il y a 12\s?min/);
  });

  it("shows nothing more for a fresh state", async () => {
    const { root } = await mount(fakeApi());
    const card = cardOf(root, "Climatisation");
    expect(card?.classList.contains("stale")).toBe(false);
    expect(card?.querySelector(".state")?.textContent).not.toMatch(/vu il y a/);
  });

  it("says when the car never confirmed the value", async () => {
    const { root } = await mount(fakeApi({ controls: () => Promise.resolve(withAges({ locked: null })) }));
    expect(cardOf(root, "Portes")?.querySelector(".state")?.textContent).toMatch(/non confirmé/);
  });

  it("reads the car again about 2 s and 12 s after a command, and waits for its confirmation", async () => {
    let reads = 0;
    const { el, root } = await mount(
      fakeApi({
        controls: () => {
          reads += 1;
          return Promise.resolve(withAges({ climate_on: 600 }));
        },
        command: () => Promise.resolve({ woke: false }),
      }),
      [20, 60],
    );
    const before = reads;
    root.querySelector<HTMLButtonElement>(".control button.cover[aria-label^='Allumer · Climatisation']")?.click();
    await settle(el);
    expect(cardOf(root, "Climatisation")?.querySelector(".state")?.textContent).toMatch(/en attente de confirmation/);
    const afterSend = reads;
    expect(afterSend).toBeGreaterThan(before);
    await sleep(30);
    await settle(el);
    expect(reads).toBe(afterSend + 1);
    await sleep(50);
    await settle(el);
    expect(reads).toBe(afterSend + 2);
  });
});

describe("overview quick buttons", () => {
  it("read the car again about 2 s and 12 s after a quick command", async () => {
    const { summary } = await import("../test/fixtures.js");
    await import("./screen-overview.js");
    let reads = 0;
    const el = document.createElement("screen-overview");
    Object.assign(el, {
      api: fakeApi({
        summary: (id) => {
          reads += 1;
          return Promise.resolve({ ...summary(id), live: { ...summary(id).live, locked: false } });
        },
        command: () => Promise.resolve({ woke: false }),
      }),
      vehicle: 1,
      followUpMs: [20, 60],
    });
    document.body.append(el);
    await settle(el);
    el.shadowRoot?.querySelector<HTMLButtonElement>(".quick button")?.click();
    await settle(el);
    const afterSend = reads;
    await sleep(30);
    await settle(el);
    expect(reads).toBe(afterSend + 1);
    await sleep(50);
    await settle(el);
    expect(reads).toBe(afterSend + 2);
  });
});
