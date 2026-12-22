import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError } from "../api/client.js";
import { NNBSP } from "../lib/format.js";
import { useLocaleForTests } from "../i18n/i18n.js";
import { a11yProblems, controls, driveDetail, fakeApi, settle, summary } from "../test/fixtures.js";
import { contrastRatio } from "../theme/contrast.js";
import { themes } from "../theme/tokens.js";
import "./screen-charge.js";
import "./screen-drive.js";
import "./screen-fleet.js";
import "./screen-list.js";
import "./screen-overview.js";
import "./screen-location.js";
import "./screen-controls.js";
import "./screen-tyres.js";
import "./screen-stats.js";
import { bucketLabel, statsCharts } from "./stats-model.js";
import { listRoute } from "../app/routes.js";

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("overview", () => {
  it("follows the mockup: car card, VIN and cabin, then cards that open each page", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const car = root.querySelector("section.car");
    expect(car).not.toBeNull();
    expect(car?.querySelector("a.where")?.getAttribute("href")).toBe("/v/1/location");
    // Parked (the fixture): no address line under the mini-map; no odometer on the card.
    expect(car?.querySelector("a.where .label")).toBeNull();
    expect(car?.querySelector(".odo")).toBeNull();
    expect(car?.querySelector(".status strong")).not.toBeNull();
    expect(car?.querySelector(".battery .soc .num")?.textContent).toBe("75");
    expect(car?.querySelector("ts-battery")).not.toBeNull();
    // The cabin temperatures and the three round buttons close the card; no VIN/temperature row under it.
    expect(car?.querySelector(".foot .temps")).not.toBeNull();
    expect(root.querySelector(".meta")).toBeNull();
    // The VIN closes the page, centred.
    const vin = root.querySelector(".stack > p.vin");
    expect(vin?.textContent).toContain(summary(1).vin);
    expect(root.querySelector(".stack > p.vin")).toBe([...root.querySelectorAll(".stack > *")].filter((el) => el.tagName === "P").at(-1));
    const links = [...root.querySelectorAll(".tiles a.tile-card")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/v/1/controls", "/v/1/charges", "/v/1/drives", expect.stringMatching(/^\/v\/1\/stats/), "/v/1/tyres"]);
    const cards = root.querySelectorAll(".tiles .tile-card");
    expect(cards).toHaveLength(6);
    expect(cards[1]?.querySelector(".value")?.textContent.trim()).toBe(String(summary(1).totals.charges));
    expect(root.querySelector("h1.visually-hidden")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("opens the tyres page from a real link that keeps the figures", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const tile = root.querySelector<HTMLAnchorElement>('.tiles a.tile-card[href="/v/1/tyres"]');
    expect(tile).not.toBeNull();
    expect(tile?.querySelector(".name")?.textContent).toBe("Pneus");
    expect(tile?.querySelector(".value")?.textContent).toContain("2,9");
    expect(tile?.querySelector(".sub")?.textContent).toBe("Pression correcte");
    expect(tile?.querySelector(".more")?.textContent).toContain("2,9 · 2,9 / 3,0 · 2,9");
  });

  it("asks to check the tyres when one is low, and has no link target without readings", async () => {
    const low = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) =>
          Promise.resolve({ ...summary(id), live: { ...summary(id).live, tyres_bar: { front_left: 2.4, front_right: 2.9, rear_left: 2.9, rear_right: 2.9 } } }),
      }),
      vehicle: 1,
    });
    expect(low.root.querySelector('a[href="/v/1/tyres"] .sub.warn')?.textContent).toBe("À vérifier");
    expect(low.root.querySelector('a[href="/v/1/tyres"] .value')?.textContent).toContain("2,4");
    document.body.replaceChildren();
    const warned = await mount("screen-overview", {
      api: fakeApi({
        summary: (id) => {
          const live = summary(id).live;
          const detail = live.tyres_detail;
          const rear = detail?.rear_right;
          if (!detail || !rear) throw new Error("fixture");
          return Promise.resolve({ ...summary(id), live: { ...live, tyres_detail: { ...detail, rear_right: { ...rear, soft_warning: true } } } });
        },
      }),
      vehicle: 1,
    });
    expect(warned.root.querySelector('a[href="/v/1/tyres"] .sub.warn')?.textContent).toBe("À vérifier");
    document.body.replaceChildren();
    const none = await mount("screen-overview", {
      api: fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, tyres_bar: null } }) }),
      vehicle: 1,
    });
    expect(none.root.querySelector('a[href="/v/1/tyres"] .value')?.textContent).toBe("—");
  });

  it("marks a pending software update with a dot", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), live: { ...summary(id).live, update_available: true } }) }),
      vehicle: 1,
    });
    expect(root.querySelector(".tile-card .badge")).not.toBeNull();
  });

  it("sends lock and sentry from the car card when controls are available", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({ command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    await settle(el);
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".quick button")];
    expect(buttons.length).toBeGreaterThan(0);
    expect(buttons[0]?.disabled).toBe(false);
    buttons[0]?.click();
    await settle(el);
    // The car is locked: the button unlocks, a critical command that asks first.
    expect(sent).toHaveLength(0);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settle(el);
    expect(sent).toEqual(["unlock"]);
  });

  it("reports a missing session to the shell", async () => {
    const events: string[] = [];
    document.addEventListener("ts-auth-required", () => events.push("auth"));
    await mount("screen-overview", { api: fakeApi({ summary: () => Promise.reject(new AuthRequiredError()) }), vehicle: 1 });
    expect(events).toEqual(["auth"]);
  });

  it("shows the car render, decorative", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), image_url: "/renders/test-car.svg" }) }),
      vehicle: 1,
    });
    const image = root.querySelector("section.car ts-car-image");
    expect((image as HTMLElement & { src: string } | null)?.src).toBe("/renders/test-car.svg");
    expect(image?.closest("[aria-hidden=\"true\"]")).not.toBeNull();
  });

  it("omits the render when the server has none", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    expect(root.querySelector("ts-car-image")).toBeNull();
  });

  it("announces the update time so the shell can place it under the car name", async () => {
    const subtitles: string[] = [];
    const { root, el } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    el.addEventListener("ts-subtitle", (event) => subtitles.push(String((event as CustomEvent).detail)));
    subtitles.length = 0;
    await el.refresh();
    expect(subtitles).toHaveLength(1);
    expect(subtitles[0]).toMatch(/^Mis à jour /);
    expect(root.querySelector(".status .freshness")?.textContent).toMatch(/^· /);
    expect(root.querySelector(".status .when")).toBeNull();
  });
});

describe("location", () => {
  it("shows the map, the place and the written address", async () => {
    const { root } = await mount("screen-location", { api: fakeApi(), vehicle: 1 });
    expect(root.querySelector("ts-route-map")).not.toBeNull();
    expect(root.textContent).toContain("Adresse");
    expect(root.querySelector('a[href^="https://www.openstreetmap.org"]')).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });
});

describe("controls", () => {
  it("shows the default controls and sends a command", async () => {
    localStorage.removeItem("tailsa.controls");
    const sent: string[] = [];
    const { el, root } = await mount("screen-controls", {
      api: fakeApi({ command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    const cards = root.querySelectorAll(".grid > li");
    expect(cards.length).toBe(8);
    root.querySelector<HTMLButtonElement>(".grid button")?.click();
    await settle(el);
    // The first card is the doors, locked: unlocking asks for a confirmation.
    expect(sent).toHaveLength(0);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settle(el);
    expect(sent).toEqual(["unlock"]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("lets the user choose which controls are shown, and remembers it", async () => {
    localStorage.removeItem("tailsa.controls");
    const { el, root } = await mount("screen-controls", { api: fakeApi(), vehicle: 1 });
    root.querySelector<HTMLButtonElement>(".title-row button")?.click();
    await settle(el);
    const boxes = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
    expect(boxes.length).toBeGreaterThan(8);
    const extra = boxes.find((box) => !box.checked);
    extra?.click();
    await settle(el);
    root.querySelector<HTMLButtonElement>(".title-row button")?.click();
    await settle(el);
    expect(root.querySelectorAll(".grid > li")).toHaveLength(9);
    expect(JSON.parse(localStorage.getItem("tailsa.controls") ?? "[]")).toHaveLength(9);
  });

  it("explains why controls are unavailable", async () => {
    const { root } = await mount("screen-controls", {
      api: fakeApi({ controls: () => Promise.resolve({ ...controls, available: false, reason: "no_key" }) }),
      vehicle: 1,
    });
    expect(root.querySelector(".notice")).not.toBeNull();
  });
});

describe("fleet", () => {
  it("shows one card per car, linked to its overview", async () => {
    const api = fakeApi();
    const { root } = await mount("screen-fleet", { api, vehicles: await api.vehicles() });
    const cards = [...root.querySelectorAll("ts-vehicle-card")];
    expect(cards.map((card) => card.getAttribute("href"))).toEqual(["/v/1", "/v/2"]);
  });
});

describe("drive and charge lists", () => {
  it("groups drives by day with a labelled date filter and a CSV link", async () => {
    const { el, root } = await mount("screen-list", {
      api: fakeApi(),
      route: listRoute("drives", 1, { from: "2026-11-01" }),
    });
    expect(root.querySelectorAll("section.day")).toHaveLength(1);
    expect(root.querySelector("ts-drive-row")?.getAttribute("href")).toBe("/v/1/drives/41");
    el.filtersOpen = true;
    await settle(el);
    expect(root.querySelector<HTMLInputElement>("#from")?.value).toBe("2026-11-01");
    expect(root.querySelector("details.tools a[download]")?.getAttribute("href")).toMatch(/^\/v\/1\/drives\.csv\?from=/);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("navigates when the filter is applied", async () => {
    const { el, root } = await mount("screen-list", {
      api: fakeApi(),
      route: listRoute("charges", 1),
    });
    expect(root.querySelector('.list-toolbar a[href="/v/1/charges/new"]')).not.toBeNull();
    el.filtersOpen = true;
    await settle(el);
    const targets: string[] = [];
    el.addEventListener("ts-navigate", (event) => targets.push(String((event as CustomEvent).detail)));
    const from = root.querySelector<HTMLInputElement>("#from");
    if (from) from.value = "2026-10-01";
    root.querySelector("form")?.requestSubmit();
    expect(targets).toEqual(["/v/1/charges?from=2026-10-01"]);
  });
});

describe("details", () => {
  it("shows a drive with figures, a map and accessible charts", async () => {
    const { root } = await mount("screen-drive", { api: fakeApi(), vehicle: 1, drive: 41 });
    expect(root.querySelector("h1")?.textContent).toMatch(/Trajet (d'hier|d'aujourd'hui|du )/);
    expect(root.querySelector("ts-route-map")).not.toBeNull();
    expect(root.querySelectorAll("ts-chart")).toHaveLength(5);
    const temps = [...root.querySelectorAll("ts-chart")].map((chart) => chart.data).find((data) => data?.title === "Température");
    expect(temps?.series.map((series) => series.label)).toEqual(["Extérieur", "Habitacle"]);
    const altitude = [...root.querySelectorAll("ts-chart")].map((chart) => chart.data).find((data) => data?.title.startsWith("Altitude"));
    expect(altitude?.kind).toBe("area");
    expect(altitude?.title).toBe("Altitude (estimée d'après le relief)");
    expect(altitude?.note).toBe("estimée d'après le relief");
    expect(altitude?.series[0]?.missing).toBe("non mesurée");
    const facts = root.querySelector("ts-summary-strip")?.facts ?? [];
    const denivele = facts.find((fact) => fact.label === "Dénivelé");
    expect(denivele?.value).toBe(`+20${NNBSP}m / −10${NNBSP}m`);
    expect(denivele?.spoken).toBe(`montée 20${NNBSP}m, descente 10${NNBSP}m`);
    expect(denivele?.detail).toBe("estimée d'après le relief");
    const strip = root.querySelector("ts-summary-strip")?.shadowRoot;
    expect(strip?.querySelector("[aria-hidden=true]")?.textContent).toBe(`+20${NNBSP}m / −10${NNBSP}m`);
    expect(strip?.querySelector(".visually-hidden")?.textContent).toBe(`montée 20${NNBSP}m, descente 10${NNBSP}m`);
    expect(facts.find((fact) => fact.label === "Altitude")?.value).toContain("min.");
    expect(facts.find((fact) => fact.label === "Altitude")?.value).toContain("max.");
    expect(facts.find((fact) => fact.label === "Température extérieure")).toEqual({
      label: "Température extérieure",
      value: `moy. 4,2${NNBSP}°C`,
      detail: `min. 3,5${NNBSP}°C, max. 5,0${NNBSP}°C`,
    });
    expect(facts.find((fact) => fact.label === "Température habitacle")?.value).toBe(`moy. 19,4${NNBSP}°C`);
    expect(root.querySelector<HTMLInputElement>("input#cursor")?.getAttribute("aria-valuetext")).toContain("altitude 100 m");
    expect(root.querySelector<HTMLInputElement>("input#cursor")?.getAttribute("aria-valuetext")).toContain("extérieur 4 °C, habitacle 18 °C");
    expect(root.querySelector<HTMLInputElement>("input#cursor[type=range]")).not.toBeNull();
    expect(root.querySelector("form#edit-form")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("says when a drive has no temperature, never 0 °C", async () => {
    const bare = {
      ...driveDetail,
      outside_temp_avg_c: null,
      inside_temp_avg_c: null,
      temperatures: {},
      series: driveDetail.series.map((sample) => ({ ...sample, outside_temp_c: null, inside_temp_c: null })),
    };
    const { root } = await mount("screen-drive", { api: fakeApi({ drive: () => Promise.resolve(bare) }), vehicle: 1, drive: 41 });
    expect(root.querySelectorAll("ts-chart")).toHaveLength(4);
    const facts = root.querySelector("ts-summary-strip")?.facts ?? [];
    expect(facts.filter((fact) => fact.label.startsWith("Température")).map((fact) => fact.value)).toEqual(["non mesurée", "non mesurée"]);
    expect(root.querySelector("#no-temps")?.textContent).toContain("Température : non mesurée sur ce trajet.");
    expect(root.querySelector<HTMLInputElement>("input#cursor")?.getAttribute("aria-valuetext")).not.toContain("°C");
  });

  it("says when a drive has no elevation change, never +— / −—", async () => {
    const bare = {
      ...driveDetail,
      elevation_gain_m: null,
      elevation_loss_m: null,
      elevation: { min_m: null, max_m: null, origin: null },
      series: driveDetail.series.map((sample) => ({ ...sample, elevation_m: null })),
    };
    const { root } = await mount("screen-drive", { api: fakeApi({ drive: () => Promise.resolve(bare) }), vehicle: 1, drive: 41 });
    const facts = root.querySelector("ts-summary-strip")?.facts ?? [];
    const denivele = facts.find((fact) => fact.label === "Dénivelé");
    expect(denivele?.value).toBe("non mesuré");
    expect(denivele?.spoken).toBeUndefined();
    const cell = [...(root.querySelector("ts-summary-strip")?.shadowRoot?.querySelectorAll("div") ?? [])]
      .find((row) => row.querySelector("dt")?.textContent === "Dénivelé")
      ?.querySelector("dd");
    expect(cell?.textContent).toBe("non mesuré");
    expect(cell?.textContent).not.toContain("—");
    // A single missing side is also « non mesuré »: gain and loss are written as a pair.
    const half = { ...driveDetail, elevation_gain_m: 20, elevation_loss_m: null };
    const { root: halfRoot } = await mount("screen-drive", { api: fakeApi({ drive: () => Promise.resolve(half) }), vehicle: 1, drive: 41 });
    expect((halfRoot.querySelector("ts-summary-strip")?.facts ?? []).find((fact) => fact.label === "Dénivelé")?.value).toBe("non mesuré");
  });

  it("shows a charge with its curves", async () => {
    const { root } = await mount("screen-charge", { api: fakeApi(), vehicle: 1, charge: 7 });
    expect(root.querySelector("h1")?.textContent).toMatch(/Charge (d'hier|d'aujourd'hui|du )/);
    expect(root.querySelectorAll("ts-chart")).toHaveLength(3);
  });

  it("explains a missing drive", async () => {
    const { ApiError } = await import("../api/client.js");
    const { root } = await mount("screen-drive", {
      api: fakeApi({ drive: () => Promise.reject(new ApiError(404, "not found")) }),
      vehicle: 1,
      drive: 999,
    });
    expect(root.querySelector("[role=alert]")?.textContent).toContain("n'existe pas");
  });
});

describe("stats", () => {
  it("draws the seven charts and the detailed table", async () => {
    const { root } = await mount("screen-stats", {
      api: fakeApi(),
      route: { name: "stats", vehicle: 1, period: "month", count: 12 },
    });
    expect(root.querySelectorAll("ts-chart")).toHaveLength(7);
    expect(root.querySelectorAll("details.fold #detail")).toHaveLength(1);
    expect(root.querySelector("#detail")?.closest("details")?.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(root.querySelector(".current dl.stats")).not.toBeNull();
    expect(root.querySelector("ts-tabs")).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("labels buckets in the local calendar", () => {
    expect(bucketLabel("2026-10-31T23:00:00Z", "month", "Europe/Paris")).toBe("nov. 2026");
    expect(bucketLabel("2026-10-31T23:00:00Z", "year", "Europe/Paris")).toBe("2026");
    expect(bucketLabel("2026-11-01T23:00:00Z", "week", "Europe/Paris")).toBe("2 nov.");
  });

  it("splits charged energy into AC and DC series", () => {
    const charts = statsCharts([], [], "month", "UTC");
    expect(charts.map((chart) => chart.series.length)).toEqual([1, 1, 2, 1, 1, 1, 1]);
  });
});

describe("tyres", () => {
  /** `detail`: the car's `tyres_detail` (the fixture's by default; null as an older server sends it). */
  const withTyres = (tyres: unknown, updatedAt?: string, detail?: unknown) =>
    fakeApi({
      summary: (id) =>
        Promise.resolve({
          ...summary(id),
          ...(updatedAt === undefined ? {} : { updated_at: updatedAt }),
          live: { ...summary(id).live, tyres_bar: tyres as never, ...(detail === undefined ? {} : { tyres_detail: detail as never }) },
        }),
    });
  const iso = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  const quiet = { soft_warning: false, hard_warning: false };
  const even = { front_left: 2.9, front_right: 2.9, rear_left: 2.9, rear_right: 2.9 };

  it("shows each wheel with its pressure in bar, its state and the time of the last data", async () => {
    const { root } = await mount("screen-tyres", { api: fakeApi(), vehicle: 1 });
    expect(root.querySelector("h1")?.textContent).toBe("Pneus");
    const rows = [...root.querySelectorAll("ul.wheels > li")];
    expect(rows.map((row) => row.getAttribute("data-wheel"))).toEqual(["front_left", "front_right", "rear_left", "rear_right"]);
    expect(rows[0]?.querySelector(".name")?.textContent).toBe("Avant gauche");
    expect(rows[3]?.querySelector(".name")?.textContent).toBe("Arrière droit");
    expect(rows[2]?.querySelector(".value")?.textContent).toMatch(/^2,95\s?bar$/);
    expect(rows[0]?.querySelector(".state")?.textContent).toContain("Pression correcte");
    expect(root.querySelector(".updated")?.textContent).toMatch(/Mis à jour/);
    expect(root.querySelector(".stale")).toBeNull();
    expect(root.querySelector(".empty")).toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("draws the car from above, drawn here, with the four pressures at the wheels", async () => {
    const { root } = await mount("screen-tyres", { api: fakeApi(), vehicle: 1 });
    const view = root.querySelector(".topview");
    expect(view?.getAttribute("aria-hidden")).toBe("true");
    expect(view?.querySelector("svg")).not.toBeNull();
    expect(view?.querySelector("img")).toBeNull();
    const pills = [...(view?.querySelectorAll(".pill") ?? [])];
    expect(pills.map((pill) => pill.getAttribute("data-wheel"))).toEqual(["front_left", "front_right", "rear_left", "rear_right"]);
    expect(pills.map((pill) => pill.querySelector("strong")?.textContent)).toEqual(["2,90", "2,90", "2,95", "2,90"]);
  });

  it("says in words, with an icon, which tyre needs a check", async () => {
    const { root } = await mount("screen-tyres", {
      api: withTyres({ front_left: 2.4, front_right: 3.2, rear_left: 2.85, rear_right: 3.2 }),
      vehicle: 1,
    });
    const rows = [...root.querySelectorAll("ul.wheels > li")];
    expect(rows.map((row) => row.getAttribute("data-status"))).toEqual(["low", "ok", "uneven", "ok"]);
    expect(rows[0]?.querySelector(".state")?.textContent).toContain("Pression basse");
    expect(rows[0]?.querySelector(".state svg")).not.toBeNull();
    expect(rows[2]?.querySelector(".state")?.textContent).toContain("Plus basse que les autres");
    expect(rows[2]?.querySelector(".gap")?.textContent).toMatch(/0,35\s?bar/);
    expect(rows[1]?.querySelector(".gap")).toBeNull();
    expect(root.querySelector('.pill[data-wheel="front_left"]')?.getAttribute("data-status")).toBe("low");
    expect(root.querySelector('.pill[data-wheel="front_left"] svg')).not.toBeNull();
    expect(root.querySelector('.pill[data-wheel="front_right"] svg')).not.toBeNull();
  });

  it("keeps a missing wheel as a dash", async () => {
    const { root } = await mount("screen-tyres", {
      api: withTyres({ front_left: 2.9, front_right: null, rear_left: 2.9, rear_right: 2.9 }),
      vehicle: 1,
    });
    const row = root.querySelector('ul.wheels > li[data-wheel="front_right"]');
    expect(row?.getAttribute("data-status")).toBe("unknown");
    expect(row?.querySelector(".value")?.textContent).toBe("—");
    expect(row?.querySelector(".state")?.textContent).toContain("Pas de mesure");
    expect(root.querySelector('.pill[data-wheel="front_right"] strong')?.textContent).toBe("—");
    expect(root.querySelector('.pill[data-wheel="front_right"] svg')).toBeNull();
  });

  it("warns when the readings may be old", async () => {
    const old = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const { root } = await mount("screen-tyres", { api: withTyres(even, old, null), vehicle: 1 });
    const stale = root.querySelector(".stale");
    expect(stale?.getAttribute("role")).toBe("status");
    expect(stale?.textContent).toContain("peuvent dater");
    expect(root.querySelectorAll("ul.wheels > li")).toHaveLength(4);
  });

  it("explains that there is nothing to show yet", async () => {
    for (const tyres of [null, {}, { front_left: null }]) {
      document.body.replaceChildren();
      const { root } = await mount("screen-tyres", { api: withTyres(tyres), vehicle: 1 });
      expect(root.querySelector(".empty")?.textContent).toContain("Aucune pression reçue");
      expect(root.querySelector("ul.wheels")).toBeNull();
      expect(root.querySelector(".topview")).toBeNull();
    }
  });

  it("says the recommended pressure is unknown, instead of inventing one, when the car gave none", async () => {
    const { root } = await mount("screen-tyres", { api: withTyres(even, undefined, null), vehicle: 1 });
    const note = root.querySelector(".thresholds")?.textContent ?? "";
    expect(note).toMatch(/2,6\s?bar/);
    expect(note).toMatch(/0,3\s?bar/);
    expect(note).toContain("pas encore envoyé la pression recommandée");
    expect(root.querySelector(".reco")).toBeNull();
    expect(root.querySelector(".seen")).toBeNull();
    expect(root.querySelector(".warning")).toBeNull();
    expect(root.querySelectorAll("ul.wheels > li")).toHaveLength(4);
    expect(root.querySelector(".stale")).toBeNull();
  });

  it("shows when the car measured each wheel", async () => {
    const { root } = await mount("screen-tyres", {
      api: withTyres(even, undefined, {
        front_left: { last_seen_at: iso(5), ...quiet },
        front_right: { last_seen_at: iso(90), ...quiet },
        rear_left: { last_seen_at: null, ...quiet },
        recommended_front_bar: 2.9,
        recommended_rear_bar: 2.9,
      }),
      vehicle: 1,
    });
    const seen = (wheel: string) => root.querySelector(`ul.wheels > li[data-wheel="${wheel}"] .seen`)?.textContent.replace(/\s/g, " ");
    expect(seen("front_left")).toBe("Mesurée il y a 5 min");
    expect(seen("front_right")).toBe("Mesurée il y a 1 h");
    expect(seen("rear_left")).toBeUndefined();
    expect(seen("rear_right")).toBeUndefined();
  });

  it("compares each wheel with the recommended pressure of its axle", async () => {
    const { root } = await mount("screen-tyres", {
      api: withTyres({ front_left: 2.8, front_right: 2.9, rear_left: 3.2, rear_right: 3.05 }, undefined, {
        front_left: { last_seen_at: null, ...quiet },
        front_right: { last_seen_at: null, ...quiet },
        rear_left: { last_seen_at: null, ...quiet },
        rear_right: { last_seen_at: null, ...quiet },
        recommended_front_bar: 2.9,
        recommended_rear_bar: 3.1,
      }),
      vehicle: 1,
    });
    const reco = (wheel: string) => root.querySelector(`ul.wheels > li[data-wheel="${wheel}"] .reco`)?.textContent.replace(/\s/g, " ");
    expect(reco("front_left")).toMatch(/^Recommandée : 2,90 bar · 0,10 bar en dessous$/);
    expect(reco("front_right")).toMatch(/^Recommandée : 2,90 bar · conforme$/);
    expect(reco("rear_left")).toMatch(/^Recommandée : 3,10 bar · 0,10 bar au-dessus$/);
    expect(reco("rear_right")).toMatch(/^Recommandée : 3,10 bar · conforme$/);
    const note = root.querySelector(".thresholds")?.textContent ?? "";
    expect(note).toMatch(/0,2\s?bar sous la pression recommandée/);
    expect(note).not.toContain("pas encore envoyé");
  });

  it("flags a tyre under the recommended pressure even above the fixed threshold", async () => {
    const { root } = await mount("screen-tyres", { api: withTyres({ ...even, front_left: 2.65 }), vehicle: 1 });
    const row = root.querySelector('ul.wheels > li[data-wheel="front_left"]');
    expect(row?.getAttribute("data-status")).toBe("low");
    expect(row?.querySelector(".state")?.textContent).toContain("Pression basse");
    expect(root.querySelector('.pill[data-wheel="front_left"] svg')).not.toBeNull();
  });

  it("states the car's own warnings with an icon and words, and says which is severe", async () => {
    const { root } = await mount("screen-tyres", {
      api: withTyres(even, undefined, {
        front_left: { last_seen_at: null, soft_warning: true, hard_warning: false },
        front_right: { last_seen_at: null, soft_warning: true, hard_warning: true },
        rear_left: { last_seen_at: null, ...quiet },
        rear_right: { last_seen_at: null, soft_warning: null, hard_warning: null },
        recommended_front_bar: 2.9,
        recommended_rear_bar: 2.9,
      }),
      vehicle: 1,
    });
    const row = (wheel: string) => root.querySelector(`ul.wheels > li[data-wheel="${wheel}"]`);
    expect(row("front_left")?.getAttribute("data-status")).toBe("alert");
    expect(row("front_left")?.querySelector(".warning")?.textContent).toContain("La voiture signale une pression à vérifier");
    expect(row("front_left")?.querySelector(".warning svg")).not.toBeNull();
    expect(row("front_left")?.querySelector(".warning")?.getAttribute("data-level")).toBe("soft");
    expect(row("front_right")?.querySelector(".warning")?.textContent).toContain("très hors plage");
    expect(row("front_right")?.querySelector(".warning")?.getAttribute("data-level")).toBe("hard");
    expect(row("rear_left")?.querySelector(".warning")).toBeNull();
    expect(row("rear_right")?.querySelector(".warning")).toBeNull();
    expect(row("rear_left")?.getAttribute("data-status")).toBe("ok");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("warns when the car measured the pressures long ago, although the server heard from it just now", async () => {
    const old = { last_seen_at: iso(3 * 24 * 60), ...quiet };
    const { root } = await mount("screen-tyres", {
      api: withTyres(even, new Date().toISOString(), { front_left: old, front_right: old, rear_left: old, rear_right: old, recommended_front_bar: 2.9, recommended_rear_bar: 2.9 }),
      vehicle: 1,
    });
    expect(root.querySelector(".stale")?.textContent).toContain("peuvent dater");
  });

  it("still shows everything from an older server that sends no detail at all", async () => {
    const api = fakeApi({
      summary: (id) => {
        const car = summary(id);
        const live = { ...car.live };
        delete live.tyres_detail;
        return Promise.resolve({ ...car, live });
      },
    });
    const { root } = await mount("screen-tyres", { api, vehicle: 1 });
    expect(root.querySelectorAll("ul.wheels > li")).toHaveLength(4);
    expect(root.querySelector(".reco, .seen, .warning")).toBeNull();
    expect(root.querySelector(".topview")).not.toBeNull();
  });

  it("shows the server error", async () => {
    const { root } = await mount("screen-tyres", { api: fakeApi({ summary: () => Promise.reject(new Error("boom")) }), vehicle: 1 });
    expect(root.querySelector("[role=alert]")).not.toBeNull();
  });
});

describe("labels and curve choices stay readable", () => {
  const cssOf = (tag: string) => {
    const ctor = customElements.get(tag) as unknown as { styles?: unknown; elementStyles?: { cssText: string }[] };
    const sheets = ctor.elementStyles ?? [];
    return sheets.map((sheet) => sheet.cssText).join("\n");
  };
  const rule = (css: string, selector: string) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return [...css.matchAll(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`, "g"))].map((m) => m[1] ?? "").join("\n");
  };

  it("keeps each value of the « 30 derniers jours » card on one line, with no wrapping", () => {
    const css = cssOf("screen-overview");
    expect(rule(css, ".tile-card .lines div")).toMatch(/flex-wrap:\s*nowrap/);
    expect(rule(css, ".tile-card .lines dd")).toMatch(/white-space:\s*nowrap/);
  });

  it("wraps the curve choices of a drive or charge instead of scrolling them out of sight", () => {
    for (const tag of ["screen-drive", "screen-charge"]) {
      expect(rule(cssOf(tag), ".curves .segmented"), tag).toMatch(/flex-wrap:\s*wrap/);
    }
  });
});

describe("« 30 derniers jours » card", () => {
  it("shows the distance and consumption values only, with hidden labels and no energy line", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const card = [...root.querySelectorAll<HTMLElement>(".tile-card")].find((c) => c.querySelector(".name")?.textContent.trim() === "30 derniers jours");
    expect(card).toBeDefined();
    const rows = [...(card?.querySelectorAll("dl.lines > div") ?? [])];
    expect(rows).toHaveLength(2);
    const labels = rows.map((row) => row.querySelector("dt"));
    expect(labels.map((dt) => dt?.textContent.trim())).toEqual(["Distance", "Consommation"]);
    for (const dt of labels) expect(dt?.classList.contains("visually-hidden")).toBe(true);
    expect(card?.querySelector("dl.lines svg")).toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });
});

const fake = (live: Record<string, unknown>, top: Record<string, unknown> = {}) => (id: number) =>
  Promise.resolve({ ...summary(id), ...top, live: { ...summary(id).live, ...live } });

describe("top card, as the mockup", () => {
  const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";

  it("stacks header, status, battery, bar, then the footer (no address parked, no odometer)", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: fake({ odometer_km: 59357, inside_temp_c: 14.8, outside_temp_c: 11.5 }, { battery_pct: 77, range_km: 378, limit_pct: 90 }) }),
      vehicle: 1,
    });
    const card = root.querySelector("section.car");
    const order = ["a.where .scene", ".status", ".battery", "ts-battery", ".foot"].map((sel) => {
      const el = card?.querySelector(sel);
      expect(el, sel).not.toBeNull();
      return el as Element;
    });
    for (let i = 1; i < order.length; i++) {
      expect((order[i - 1] as Element).compareDocumentPosition(order[i] as Element) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy();
    }
    expect(card?.querySelector(".caption")).toBeNull();
    expect(card?.querySelector(".odo")).toBeNull();
    expect(text(card?.querySelector(".soc .num"))).toBe("77");
    expect(text(card?.querySelector(".soc .pct"))).toBe("%");
    expect(text(card?.querySelector(".range strong"))).toMatch(/^378\skm$/);
    expect(text(card?.querySelector(".range small"))).toBe("autonomie");
    expect((card?.querySelector("ts-battery") as unknown as { slim: boolean }).slim).toBe(true);
    // Parked: the charge limit marker is only drawn while plugged in.
    expect((card?.querySelector("ts-battery") as unknown as { limit: number | null }).limit).toBeNull();
  });

  it("says the state in green after a connectivity icon, then when it was updated, muted", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const status = root.querySelector(".status");
    expect(status?.classList.contains("online")).toBe(true);
    expect(status?.querySelector(".sig svg")).not.toBeNull();
    expect(text(status?.querySelector("strong"))).toBe("Garée");
    expect(status?.querySelector(".when")).toBeNull();
    expect(text(status?.querySelector(".freshness"))).toBe("· à l'instant");
  });

  it("puts the freshness on the first card status line, without parentheses or italics", async () => {
    const { el, root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    const card = root.querySelector("section.car");
    const fresh = root.querySelector(".status .freshness");
    expect(fresh).not.toBeNull();
    expect(card?.contains(fresh ?? null)).toBe(true);
    expect(root.querySelector("section.car")?.previousElementSibling?.classList.contains("freshness")).toBeFalsy();
    expect(text(root.querySelector(".status .status-line"))).toBe("Garée · à l'instant");
    expect(text(fresh)).toBe("· à l'instant");
    expect(fresh?.getAttribute("aria-live")).toBe("polite");
    expect(root.textContent).not.toMatch(/\(mis à jour/);
    const css = (el.constructor as unknown as { styles: { cssText: string }[] }).styles.map((rule) => rule.cssText).join("\n");
    expect(css).toMatch(/\.status \.freshness\s*\{[^}]*font-style:\s*normal/);
    expect(css).toMatch(/\.status \.freshness\s*\{[^}]*color:\s*var\(--ts-muted\)/);
    expect(css).not.toMatch(/\.freshness\s*\{[^}]*font-style:\s*italic/);
    for (const theme of [themes.light, themes.dark]) {
      expect(contrastRatio(theme.muted, theme.surface)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps a concise English freshness next to the vehicle status", async () => {
    useLocaleForTests("en");
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), status: "asleep" }) }),
      vehicle: 1,
    });
    expect(text(root.querySelector(".status .status-line"))).toBe("Asleep · just now");
    useLocaleForTests("fr");
  });

  it("shows cabin and outside temperatures on two lines, value bold, label muted", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: fake({ inside_temp_c: 14.8, outside_temp_c: 11.5 }) }),
      vehicle: 1,
    });
    const lines = [...root.querySelectorAll(".temps .line")];
    expect(lines.map((line) => text(line))).toEqual(["14,8 °C Int. intérieur", "11,5 °C Ext. extérieur"]);
    expect(lines.map((line) => text(line.querySelector("strong")))).toEqual(["14,8 °C", "11,5 °C"]);
    expect(root.querySelector(".temps svg")).not.toBeNull();
  });

  it("leaves out the outside line when the car did not report it", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi(), vehicle: 1 });
    expect([...root.querySelectorAll(".temps .line")].map((line) => text(line))).toEqual(["19,5 °C Int. intérieur"]);
  });

  it("offers lock, sentry and climate as pressed-state buttons, sentry in orange when on", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: fake({ locked: true, sentry: true, climate_on: false }) }),
      vehicle: 1,
    });
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".foot .quick button")];
    expect(buttons.map((b) => b.className.split(" ")[0])).toEqual(["lock", "sentry", "climate"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual(["true", "true", "false"]);
    expect(buttons.every((b) => b.getAttribute("aria-label") !== null && !b.disabled)).toBe(true);
    expect(buttons.map((b) => b.classList.contains("on"))).toEqual([false, true, false]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("asks before sentry, and sends climate in one tap, through the existing commands", async () => {
    const sent: string[] = [];
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({ command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    root.querySelector<HTMLButtonElement>(".quick button.sentry")?.click();
    await settle(el);
    expect(sent).toEqual([]);
    [...(root.querySelector<HTMLDialogElement>("dialog#confirm")?.querySelectorAll<HTMLButtonElement>(".actions button") ?? [])]
      .find((b) => b.textContent.trim() !== "Annuler")
      ?.click();
    await settle(el);
    expect(sent).toEqual(["sentry_on"]);
  });

  it("keeps the buttons as read-only indicators, with a tooltip, when the user cannot send commands", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ controls: () => Promise.resolve({ ...controls, available: false }) }),
      vehicle: 1,
    });
    const buttons = [...root.querySelectorAll<HTMLButtonElement>(".foot .quick button")];
    expect(buttons).toHaveLength(3);
    for (const button of buttons) {
      expect(button.disabled).toBe(true);
      expect(button.title).not.toBe("");
    }
    expect(buttons[0]?.title).toMatch(/Verrouillées/);
  });

  it("has neither the charge icon nor a refresh button", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: fake({}, { status: "charging" }) }), vehicle: 1 });
    expect(root.querySelector("section.car .refresh")).toBeNull();
    expect(root.querySelector('section.car [aria-label*="Actualiser"], section.car [aria-label*="Rafraîchir"]')).toBeNull();
  });

  it("draws the number of the state in the tone of the state", async () => {
    const offline = await mount("screen-overview", { api: fakeApi({ summary: fake({}, { status: "offline" }) }), vehicle: 1 });
    expect(offline.root.querySelector(".status")?.classList.contains("offline")).toBe(true);
  });
});

describe("climate switch on the car card", () => {
  it("colours the fan from climate_on and toggles the climate", async () => {
    const sent: string[] = [];
    const on = (id: number) => ({ ...summary(id), live: { ...summary(id).live, climate_on: true, outside_temp_c: 12 } });
    const { el, root } = await mount("screen-overview", {
      api: fakeApi({ summary: (id) => Promise.resolve(on(id)), command: (_v, command) => (sent.push(command), Promise.resolve({ woke: false })) }),
      vehicle: 1,
    });
    await settle(el);
    const fan = root.querySelector<HTMLButtonElement>(".quick button.climate");
    expect(fan?.classList.contains("on")).toBe(true);
    expect(fan?.getAttribute("aria-pressed")).toBe("true");
    expect(root.querySelector(".temps")?.textContent).toMatch(/12.*°C.*extérieur/);
    fan?.click();
    await settle(el);
    expect(sent).toEqual(["climate_off"]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("shows the fan muted when the climate is off", async () => {
    const off = (id: number) => ({ ...summary(id), live: { ...summary(id).live, climate_on: false } });
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: (id) => Promise.resolve(off(id)) }), vehicle: 1 });
    const fan = root.querySelector<HTMLButtonElement>(".quick button.climate");
    expect(fan?.classList.contains("on")).toBe(false);
    expect(fan?.getAttribute("aria-pressed")).toBe("false");
  });
});

describe("overview top card: speed and place under « En route »", () => {
  const summaryWith = (status: string, speed?: number) => (id: number) =>
    Promise.resolve({
      ...summary(id),
      status,
      live: { ...summary(id).live, odometer_km: 59405, ...(speed === undefined ? {} : { speed_kmh: speed }) },
    }) as Promise<ReturnType<typeof summary>>;

  it("shows the speed and the place on one small line under the status label, not in a frame under the battery", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: summaryWith("driving", 72) }), vehicle: 1 });
    const card = root.querySelector("section.car");
    const line = card?.querySelector(".status .status-text .driving-line");
    expect(line?.textContent.replace(/\s+/g, " ").trim()).toMatch(/^72\skm\/h · Maison$/);
    // Same style as « Prévue à HH:MM » under « Branchée ».
    expect(line?.classList.contains("planned")).toBe(true);
    expect(card?.querySelector("dl.live")).toBeNull();
  });

  it("shows 0 km/h under « En route » when the car is stopped", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: summaryWith("driving", 0) }), vehicle: 1 });
    const line = root.querySelector(".status .driving-line");
    expect(line?.textContent.replace(/\s+/g, " ").trim()).toMatch(/^0\skm\/h · Maison$/);
  });

  it("shows the speed alone when the place is unknown", async () => {
    const noPlace = (id: number) => summaryWith("driving", 72)(id).then((car) => ({ ...car, place: null }));
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: noPlace }), vehicle: 1 });
    const line = root.querySelector(".status .driving-line");
    expect(line?.textContent.replace(/\s+/g, " ").trim()).toMatch(/^72\skm\/h$/);
  });

  it.each(["parked", "charging", "asleep"])("shows no driving line when %s", async (status) => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: summaryWith(status) }), vehicle: 1 });
    const card = root.querySelector("section.car");
    expect(card?.querySelector(".driving-line")).toBeNull();
    expect(card?.textContent).not.toContain("Maison");
  });

  it("shows only the car image in the header side, with no odometer", async () => {
    const withImage = (id: number) => summaryWith("driving")(id).then((car) => ({ ...car, image_url: "/renders/test-car.svg" }));
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: withImage }), vehicle: 1 });
    const side = root.querySelector("a.where .scene .side");
    const children = [...(side?.children ?? [])].map((child) => child.tagName.toLowerCase());
    expect(children).toEqual(["ts-car-image"]);
    expect(root.querySelector(".odo")).toBeNull();
  });
});

describe("overview top card: charge limit marker and scheduled charge time when plugged in", () => {
  const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const car = (status: string, extra: Record<string, unknown> = {}) => (id: number) =>
    Promise.resolve({ ...summary(id), status, limit_pct: 80, ...extra }) as Promise<ReturnType<typeof summary>>;
  const schedule = { charge: true, charge_minute: 120, departure: false, off_peak: false };
  const limitOf = (card: Element | null | undefined) => (card?.querySelector("ts-battery") as unknown as { limit: number | null }).limit;

  const labelOf = (card: Element | null | undefined) => (card?.querySelector("ts-battery") as unknown as { limitLabel: boolean }).limitLabel;

  it("passes the charge limit and its label to the bar when plugged", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car("plugged") }), vehicle: 1 });
    expect(limitOf(root.querySelector("section.car"))).toBe(80);
    expect(labelOf(root.querySelector("section.car"))).toBe(true);
  });

  it.each(["charging", "parked", "driving", "asleep"])("draws no charge limit marker nor label when %s", async (status) => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car(status) }), vehicle: 1 });
    expect(limitOf(root.querySelector("section.car"))).toBeNull();
    expect(labelOf(root.querySelector("section.car"))).toBe(false);
  });

  it("shows the planned charge time small under « Branchée » when a scheduled charge is set", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car("plugged", { schedule }) }), vehicle: 1 });
    const planned = root.querySelector(".status .planned");
    expect(text(planned)).toBe("Prévue à 02:00");
    const strong = root.querySelector(".status strong");
    expect(strong?.compareDocumentPosition(planned as Node)).toBeTruthy();
  });

  it("shows no planned time when plugged without a scheduled charge, or with a departure schedule only", async () => {
    for (const extra of [{}, { schedule: { ...schedule, charge: false, departure: true, departure_minute: 450 } }]) {
      const { root } = await mount("screen-overview", { api: fakeApi({ summary: car("plugged", extra) }), vehicle: 1 });
      expect(root.querySelector(".status .planned")).toBeNull();
      document.body.replaceChildren();
    }
  });

  it("shows no planned time when parked even if a scheduled charge is set", async () => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car("parked", { schedule }) }), vehicle: 1 });
    expect(root.querySelector(".status .planned")).toBeNull();
  });
});

describe("overview top card: planned charge time while plugged but shown offline or asleep", () => {
  const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const car = (status: string, schedule: Record<string, unknown> | null) => (id: number) =>
    Promise.resolve({ ...summary(id), status, schedule }) as Promise<ReturnType<typeof summary>>;
  // Prod 22:46: status offline, cable plugged, legacy StartAt, app window at 02:00.
  const waiting = { charge: true, charge_minute: 120, departure: false, off_peak: false, plugged_idle: true };

  it.each(["offline", "asleep"])("shows « Prévue à HH:MM » when the car is %s but waiting on its cable", async (status) => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car(status, waiting) }), vehicle: 1 });
    expect(text(root.querySelector(".status .planned"))).toBe("Prévue à 02:00");
    expect(root.querySelectorAll("[style]").length).toBe(0);
  });

  it("shows « Prévue à HH:MM » when plugged and the schedule only carries the cable state", async () => {
    const { root } = await mount("screen-overview", {
      api: fakeApi({ summary: car("plugged", { ...waiting, plugged_idle: true }) }),
      vehicle: 1,
    });
    expect(text(root.querySelector(".status .planned"))).toBe("Prévue à 02:00");
  });

  it.each(["offline", "asleep", "charging", "parked"])("shows no planned time when %s and not waiting on the cable", async (status) => {
    for (const schedule of [{ ...waiting, plugged_idle: false }, { charge: true, charge_minute: 120 }, null]) {
      const { root } = await mount("screen-overview", { api: fakeApi({ summary: car(status, schedule) }), vehicle: 1 });
      expect(root.querySelector(".status .planned"), `${status} ${JSON.stringify(schedule)}`).toBeNull();
      document.body.replaceChildren();
    }
  });
});

describe("overview top card: day and time of the planned charge", () => {
  const text = (el: Element | null | undefined) => el?.textContent.replace(/\s+/g, " ").trim() ?? "";
  const car = (charge_at: string) => (id: number) =>
    Promise.resolve({
      ...summary(id),
      status: "offline",
      schedule: { charge: true, charge_minute: 120, departure: false, off_peak: false, plugged_idle: true, charge_at, charge_zone: "Europe/Paris" },
    }) as Promise<ReturnType<typeof summary>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-11T05:40:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ["2026-12-11T23:00:00+01:00", "Prévue aujourd'hui à 23:00"],
    ["2026-12-12T02:00:00+01:00", "Prévue demain à 02:00"],
    ["2026-12-14T02:00:00+01:00", "Prévue lun. à 02:00"],
  ])("shows the day of %s as « %s », with the full date in title and aria-label", async (charge_at, expected) => {
    const { root } = await mount("screen-overview", { api: fakeApi({ summary: car(charge_at) }), vehicle: 1 });
    const planned = root.querySelector(".status .planned");
    expect(text(planned)).toBe(expected);
    expect(planned?.getAttribute("title")).toMatch(/décembre 2026.*\d\d:\d\d/);
    expect(planned?.getAttribute("aria-label")).toBe(planned?.getAttribute("title"));
    expect(root.querySelectorAll("[style]").length).toBe(0);
  });
});
