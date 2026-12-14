import { afterEach, describe, expect, it } from "vitest";
import type { Api, Location } from "../api/client.js";
import { fakeApi, settle, summary } from "../test/fixtures.js";
import { listRoute } from "../app/routes.js";
import { forgetReads } from "./reads.js";
import "./screen-location.js";
import "./screen-list.js";
import "./screen-overview.js";

/**
 * Going back to a page shows what the last visit read at once and reads again behind it,
 * instead of blanking the page to « Chargement… » (the whole screen collapsed, then came back).
 */
afterEach(() => {
  document.body.replaceChildren();
});

async function visit(tag: string, props: Record<string, unknown>) {
  const el = document.createElement(tag) as HTMLElement & { updateComplete: Promise<boolean> };
  Object.assign(el, props);
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

const where = (name: string): Location => ({
  latitude: 48.85,
  longitude: 2.35,
  heading_deg: 90,
  place: { name, short: name, geofence: true },
  updated_at: new Date().toISOString(),
});

/** An API whose next `location` read stays pending until `answer` is called. */
function slowLocation(first: Location) {
  let answer: (value: Location) => void = () => undefined;
  let reject: (error: Error) => void = () => undefined;
  let calls = 0;
  const api = fakeApi({
    location: () => {
      calls += 1;
      if (calls === 1) return Promise.resolve(first);
      return new Promise<Location>((resolve, fail) => {
        answer = resolve;
        reject = fail;
      });
    },
  });
  return {
    api,
    answer: (value: Location) => {
      answer(value);
    },
    fail: (error: Error) => {
      reject(error);
    },
  };
}

describe("revisiting a page", () => {
  it("shows the last reading at once and swaps in the new one when it arrives", async () => {
    const { api, answer } = slowLocation(where("Maison"));
    const first = await visit("screen-location", { api, vehicle: 1 });
    expect(first.root.textContent).toContain("Maison");
    first.el.remove();

    const again = await visit("screen-location", { api, vehicle: 1 });
    expect(again.root.textContent).not.toContain("Chargement");
    expect(again.root.textContent).toContain("Maison");
    answer(where("Travail"));
    await settle(again.el);
    expect(again.root.textContent).toContain("Travail");
  });

  it("keeps the old reading, without a refresh error notice, when the new read fails", async () => {
    const { api, fail } = slowLocation(where("Maison"));
    (await visit("screen-location", { api, vehicle: 1 })).el.remove();
    const again = await visit("screen-location", { api, vehicle: 1 });
    fail(new Error("offline"));
    await settle(again.el);
    expect(again.root.textContent).toContain("Maison");
    expect(again.root.querySelector(".notice.alert")).toBeNull();
  });

  it("does not leak a reading to another car", async () => {
    const { api } = slowLocation(where("Maison"));
    (await visit("screen-location", { api, vehicle: 1 })).el.remove();
    const other = await visit("screen-location", { api, vehicle: 2 });
    expect(other.root.textContent).not.toContain("Maison");
  });

  it("starts from « Chargement… » again once the session is forgotten", async () => {
    const { api } = slowLocation(where("Maison"));
    (await visit("screen-location", { api, vehicle: 1 })).el.remove();
    forgetReads(api);
    const again = await visit("screen-location", { api, vehicle: 1 });
    expect(again.root.textContent).toContain("Chargement");
    expect(again.root.textContent).not.toContain("Maison");
  });

  it("keeps the first load's space so the page does not collapse", async () => {
    const api = fakeApi({ location: () => new Promise<Location>(() => undefined) });
    const { root } = await visit("screen-location", { api, vehicle: 1 });
    const loading = root.querySelector(".loading");
    expect(loading).not.toBeNull();
    expect(loading?.textContent).toContain("Chargement");
    expect(loading?.getAttribute("role")).toBe("status");
  });

  it("shows the drive list again at once when the filters change back", async () => {
    let calls = 0;
    const base = fakeApi();
    const api: Api = {
      ...base,
      driveList: (vehicle, query) => {
        calls += 1;
        return calls === 1 ? base.driveList(vehicle, query) : new Promise(() => undefined);
      },
    };
    const route = listRoute("drives", 1);
    (await visit("screen-list", { api, route })).el.remove();
    const again = await visit("screen-list", { api, route });
    expect(again.root.querySelectorAll("ts-drive-row").length).toBeGreaterThan(0);
    expect(again.root.textContent).not.toContain("Chargement");
  });

  it("shows the car card again at once, map position included", async () => {
    let calls = 0;
    const base = fakeApi();
    const api: Api = {
      ...base,
      summary: (id) => {
        calls += 1;
        return calls === 1 ? Promise.resolve(summary(id)) : new Promise(() => undefined);
      },
    };
    (await visit("screen-overview", { api, vehicle: 1 })).el.remove();
    const again = await visit("screen-overview", { api, vehicle: 1 });
    expect(again.root.textContent).not.toContain("Chargement");
    expect(again.root.querySelector(".scene")).not.toBeNull();
  });
});

describe("what the screens remember", () => {
  it("is dropped after a successful write", async () => {
    const { api } = slowLocation(where("Maison"));
    const { el } = await visit("screen-location", { api, vehicle: 1 });
    el.remove();
    const writer = (await visit("screen-location", { api, vehicle: 1 })).el as unknown as {
      perform(work: (api: Api) => Promise<unknown>, success: string): Promise<string | null>;
    };
    await writer.perform(() => Promise.resolve(), "ok");
    const again = await visit("screen-location", { api, vehicle: 1 });
    expect(again.root.textContent).toContain("Chargement");
  });
});
