import { describe, expect, it, vi } from "vitest";
import { attachSink, forgetReads, hydrate, remember, remembered, type ReadsSink } from "./reads.js";

function sink(): ReadsSink & { saved: [string, unknown][]; cleared: number } {
  const saved: [string, unknown][] = [];
  const state = {
    saved,
    cleared: 0,
    save: (key: string, data: unknown) => {
      saved.push([key, data]);
    },
    clear: () => {
      state.cleared += 1;
    },
  };
  return state;
}

describe("reads", () => {
  it("remembers per API object", () => {
    const a = {};
    const b = {};
    remember(a, "summary:1", { soc: 50 });
    expect(remembered(a, "summary:1")).toEqual({ soc: 50 });
    expect(remembered(b, "summary:1")).toBeUndefined();
  });

  it("hands every remembered read to the attached sink", () => {
    const api = {};
    const out = sink();
    attachSink(api, out);
    remember(api, "summary:1", { soc: 50 });
    expect(out.saved).toEqual([["summary:1", { soc: 50 }]]);
  });

  it("hydrates from the persistent cache without writing it back", () => {
    const api = {};
    const out = sink();
    attachSink(api, out);
    hydrate(api, [["summary:1", { soc: 40 }]]);
    expect(remembered(api, "summary:1")).toEqual({ soc: 40 });
    expect(out.saved).toEqual([]);
  });

  it("forgets memory and the persistent copy together", () => {
    const api = {};
    const out = sink();
    attachSink(api, out);
    remember(api, "summary:1", 1);
    forgetReads(api);
    expect(remembered(api, "summary:1")).toBeUndefined();
    expect(out.cleared).toBe(1);
  });

  it("still keeps the 60 latest reads in memory", () => {
    const api = {};
    for (let i = 0; i < 70; i += 1) remember(api, `k${String(i)}`, i);
    expect(remembered(api, "k0")).toBeUndefined();
    expect(remembered(api, "k69")).toBe(69);
  });

  it("does not let a failing sink break remembering", () => {
    const api = {};
    attachSink(api, {
      save: vi.fn(() => {
        throw new Error("boom");
      }),
      clear: vi.fn(),
    });
    expect(() => {
      remember(api, "a", 1);
    }).not.toThrow();
    expect(remembered(api, "a")).toBe(1);
  });
});
