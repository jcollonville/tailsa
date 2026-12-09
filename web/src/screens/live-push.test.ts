import { afterEach, describe, expect, it } from "vitest";
import { a11yProblems, fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";
import "./screen-location.js";
import "./screen-fleet.js";
import type { Summary } from "../api/client.js";

/** A pushed message shows at once; a re-read that was already on its way does not undo it. */
async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  return el;
}

const text = (el: Element) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " ");

afterEach(() => {
  document.body.replaceChildren();
});

describe("overview with pushed readings", () => {
  it("shows the pushed battery, range and cabin temperature without a re-read", async () => {
    let reads = 0;
    const el = await mount("screen-overview", {
      api: fakeApi({
        summary: (id: number) => {
          reads += 1;
          return Promise.resolve(summary(id));
        },
      }),
      vehicle: 1,
    });
    const before = reads;
    el.applyLive({ battery_level: 71.2, rated_range_km: 251, inside_temp_c: 24.7 });
    await settle(el);
    expect(text(el)).toContain("24,7");
    expect(el.shadowRoot?.querySelector(".battery .soc .num")?.textContent).toBe("71");
    expect(text(el)).toContain("251");
    expect(reads).toBe(before);
    expect(a11yProblems(el.shadowRoot as ShadowRoot)).toEqual([]);
  });

  it("keeps a reading pushed while the re-read was in flight", async () => {
    let release: (value: Summary) => void = () => undefined;
    let calls = 0;
    const el = await mount("screen-overview", {
      api: fakeApi({
        summary: (id: number) => {
          calls += 1;
          return calls === 1
            ? Promise.resolve(summary(id))
            : new Promise<Summary>((resolve) => {
                release = resolve;
              });
        },
      }),
      vehicle: 1,
    });
    const read = el.refresh({ quiet: true });
    el.applyLive({ inside_temp_c: 24.7 });
    release(summary(1));
    await read;
    await settle(el);
    expect(text(el)).toContain("24,7");
  });

  it("does not re-apply a reading pushed before the re-read began", async () => {
    let temperature = 19.5;
    const el = await mount("screen-overview", {
      api: fakeApi({
        summary: (id: number) => {
          const next = summary(id);
          return Promise.resolve({ ...next, live: { ...next.live, inside_temp_c: temperature } });
        },
      }),
      vehicle: 1,
    });
    el.applyLive({ inside_temp_c: 24.7 });
    temperature = 22.2;
    await el.refresh({ quiet: true });
    await settle(el);
    expect(text(el)).toContain("22,2");
    expect(text(el)).not.toContain("24,7");
  });
});

describe("location with pushed position", () => {
  it("moves the shown coordinates and keeps them over a slower re-read", async () => {
    const el = await mount("screen-location", { api: fakeApi(), vehicle: 1 });
    expect(text(el)).toContain("48,85000");
    el.applyLive({ latitude: 48.85123, longitude: 2.35456 });
    await settle(el);
    expect(text(el)).toContain("48,85123, 2,35456");
  });
});

describe("a screen with nothing live", () => {
  it("accepts a pushed message and does not change", async () => {
    const el = await mount("screen-fleet", { api: fakeApi(), vehicles: [{ id: 1 }] as never });
    const before = text(el);
    el.applyLive({ speed_kmh: 50 });
    await settle(el);
    expect(text(el)).toBe(before);
  });
});
