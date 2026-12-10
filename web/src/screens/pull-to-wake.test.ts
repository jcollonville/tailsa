import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Api, WakeStatus } from "../api/client.js";
import { ApiError } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import "./screen-overview.js";

type Overview = HTMLElement & { updateComplete: Promise<boolean> };

/** A wake the test answers when it wants. */
function pendingWake() {
  let answer: (status: WakeStatus) => void = () => undefined;
  let fail: (error: unknown) => void = () => undefined;
  const promise = new Promise<{ status: WakeStatus }>((resolve, reject) => {
    answer = (status) => {
      resolve({ status });
    };
    fail = reject;
  });
  return { promise, answer, fail };
}

async function mountOverview(overrides: Partial<Api> = {}) {
  const el = document.createElement("screen-overview") as Overview;
  Object.assign(el, { api: fakeApi(overrides), vehicle: 1 });
  document.body.append(el);
  await settle(el);
  return el;
}

const touch = (el: HTMLElement, type: string, y: number) => {
  const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), {
    touches: type === "touchend" ? [] : [{ clientY: y }],
  });
  el.dispatchEvent(event);
};

async function pull(el: Overview) {
  touch(el, "touchstart", 0);
  touch(el, "touchmove", 100);
  touch(el, "touchend", 100);
  await el.updateComplete;
}

const ptr = (el: Element) => el.shadowRoot?.querySelector(".ptr");
const ptrText = (el: Element) => ptr(el)?.textContent.trim() ?? "";
const flush = async (el: Overview) => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve();
    await el.updateComplete;
  }
};

beforeEach(() => {
  Object.defineProperty(document.scrollingElement ?? document.documentElement, "scrollTop", {
    configurable: true,
    value: 0,
    writable: true,
  });
});

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe("pull down on the overview wakes the car", () => {
  it("asks the server to wake the car, says so in the status region, then reads the car again", async () => {
    const wake = pendingWake();
    const wakeCar = vi.fn(() => wake.promise);
    const summaryCalls = vi.fn((id: number) => Promise.resolve(summary(id)));
    const el = await mountOverview({ wake: wakeCar, summary: summaryCalls });
    const readsBefore = summaryCalls.mock.calls.length;

    await pull(el);
    expect(wakeCar).toHaveBeenCalledExactlyOnceWith(1);
    expect(ptr(el)?.getAttribute("role")).toBe("status");
    expect(ptrText(el)).toBe("Réveil de la voiture…");
    expect(summaryCalls.mock.calls.length).toBe(readsBefore);

    wake.answer("online");
    await flush(el);
    expect(summaryCalls.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(ptrText(el)).toBe("Connectée");
  });

  it("says the car does not answer when it stays asleep", async () => {
    const el = await mountOverview({ wake: () => Promise.resolve({ status: "asleep_timeout" as const }) });
    await pull(el);
    await flush(el);
    expect(ptrText(el)).toBe("La voiture ne répond pas");
  });

  it("says the wake failed on an error status", async () => {
    const el = await mountOverview({ wake: () => Promise.resolve({ status: "error" as const }) });
    await pull(el);
    await flush(el);
    expect(ptrText(el)).toBe("Réveil impossible");
  });

  it("still reloads quietly when the user may not wake the car (viewer, no key)", async () => {
    const summaryCalls = vi.fn((id: number) => Promise.resolve(summary(id)));
    const el = await mountOverview({
      wake: () => Promise.reject(new ApiError(403, "forbidden")),
      summary: summaryCalls,
    });
    const readsBefore = summaryCalls.mock.calls.length;
    await pull(el);
    await flush(el);
    expect(summaryCalls.mock.calls.length).toBeGreaterThan(readsBefore);
    expect(ptrText(el)).toBe("");
  });

  it("asks the app to re-open the live connection", async () => {
    const el = await mountOverview();
    const reconnect = vi.fn();
    el.addEventListener("ts-reconnect", reconnect);
    await pull(el);
    await flush(el);
    expect(reconnect).toHaveBeenCalledOnce();
  });

  it("does nothing while the page is scrolled down", async () => {
    const wakeCar = vi.fn(() => Promise.resolve({ status: "online" as const }));
    const el = await mountOverview({ wake: wakeCar });
    Object.assign(document.scrollingElement ?? document.documentElement, { scrollTop: 80 });
    await pull(el);
    await flush(el);
    expect(wakeCar).not.toHaveBeenCalled();
  });

  it("does nothing for a short pull", async () => {
    const wakeCar = vi.fn(() => Promise.resolve({ status: "online" as const }));
    const el = await mountOverview({ wake: wakeCar });
    touch(el, "touchstart", 0);
    touch(el, "touchmove", 30);
    touch(el, "touchend", 30);
    await flush(el);
    expect(wakeCar).not.toHaveBeenCalled();
  });

  it("wakes once when the user pulls again while it is running", async () => {
    const wake = pendingWake();
    const wakeCar = vi.fn(() => wake.promise);
    const el = await mountOverview({ wake: wakeCar });
    await pull(el);
    await pull(el);
    wake.answer("online");
    await flush(el);
    expect(wakeCar).toHaveBeenCalledOnce();
  });

  it("clears the result after a few seconds", async () => {
    const el = await mountOverview();
    vi.useFakeTimers();
    await pull(el);
    await flush(el);
    expect(ptrText(el)).toBe("Connectée");
    await vi.advanceTimersByTimeAsync(4_000);
    await el.updateComplete;
    expect(ptrText(el)).toBe("");
    expect(ptr(el)?.classList.contains("active")).toBe(false);
  });

  it("reads the car again after the wake, as after a command", async () => {
    const summaryCalls = vi.fn((id: number) => Promise.resolve(summary(id)));
    const el = await mountOverview({ summary: summaryCalls });
    vi.useFakeTimers();
    await pull(el);
    await flush(el);
    const afterWake = summaryCalls.mock.calls.length;
    await vi.advanceTimersByTimeAsync(2_500);
    expect(summaryCalls.mock.calls.length).toBeGreaterThan(afterWake);
  });

  it("has no refresh button: the gesture is the only trigger", async () => {
    const el = await mountOverview();
    const names = [...(el.shadowRoot?.querySelectorAll("button") ?? [])].map(
      (b) => `${b.getAttribute("aria-label") ?? ""} ${b.textContent}`.toLowerCase(),
    );
    expect(names.filter((n) => /actualis|rafra|refresh|réveil/.test(n))).toEqual([]);
  });

  it("keeps the indicator free of animation, and obeys prefers-reduced-motion", async () => {
    const el = await mountOverview();
    const ctor = el.constructor as unknown as { styles: { cssText: string }[] };
    const css = ctor.styles.map((s) => s.cssText).join("\n");
    expect(css).toMatch(/prefers-reduced-motion:\s*reduce/);
    const rule = /\.ptr\s*\{[^}]*\}/.exec(css)?.[0] ?? "";
    expect(rule).not.toMatch(/animation/);
  });
});
