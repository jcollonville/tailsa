import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError } from "../api/client.js";
import { listRoute } from "../app/routes.js";
import { a11yProblems, chargeDetail, connection, driveDetail, fakeApi, me, settings, settle, system } from "../test/fixtures.js";
import "./screen-charge-new.js";
import "./screen-charge.js";
import "./screen-connection.js";
import "./screen-drive.js";
import "./screen-list.js";
import "./screen-overview.js";
import "./screen-settings.js";
import "./screen-stats.js";
import "./screen-suspects.js";
import "./screen-system.js";
import { apiQuery } from "./screen-list.js";

async function mount<K extends keyof HTMLElementTagNameMap>(tag: K, props: Partial<HTMLElementTagNameMap[K]>) {
  const el = document.createElement(tag);
  Object.assign(el, props);
  document.body.append(el);
  await settle(el as unknown as Element & { updateComplete: Promise<boolean> });
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

const settleEl = (el: Element) => settle(el as unknown as Element & { updateComplete: Promise<boolean> });

function submit(root: ShadowRoot, selector: string) {
  const form = root.querySelector<HTMLFormElement>(selector);
  if (form === null) throw new Error(`no form ${selector}`);
  form.requestSubmit();
}

function setValue(root: ShadowRoot, selector: string, value: string) {
  const input = root.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>(selector);
  if (input === null) throw new Error(`no field ${selector}`);
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
}

function navigations(el: Element): unknown[] {
  const seen: unknown[] = [];
  el.addEventListener("ts-navigate", (event) => seen.push((event as CustomEvent).detail));
  return seen;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("live refresh in place", () => {
  it("never shows the loading state again and does not re-announce the title", async () => {
    let calls = 0;
    const api = fakeApi({ summary: (id) => (calls += 1, fakeApi().summary(id)) });
    const { el, root } = await mount("screen-overview", { api, vehicle: 1 });
    const titles: string[] = [];
    el.addEventListener("ts-title", (event) => titles.push(String((event as CustomEvent).detail)));
    const card = root.querySelector("ts-vehicle-card");
    const pending = el.refresh({ quiet: true });
    expect(root.textContent).not.toContain("Chargement");
    await pending;
    await settleEl(el);
    expect(calls).toBe(2);
    expect(titles).toEqual([]);
    expect(root.querySelector("ts-vehicle-card")).toBe(card);
  });

  it("keeps the data and announces an error only when its text changes", async () => {
    let fail: string | null = null;
    const api = fakeApi({
      summary: (id) => (fail === null ? fakeApi().summary(id) : Promise.reject(new ApiError(503, fail))),
    });
    const { el, root } = await mount("screen-overview", { api, vehicle: 1 });
    fail = "down";
    await el.refresh({ quiet: true });
    await settleEl(el);
    const alert = root.querySelector("[role=alert]");
    expect(alert?.textContent).toContain("La mise à jour automatique a échoué");
    expect(root.querySelector("ts-vehicle-card")).not.toBeNull();
    const text = alert?.textContent;
    await el.refresh({ quiet: true });
    await settleEl(el);
    expect(root.querySelector("[role=alert]")).toBe(alert);
    expect(root.querySelector("[role=alert]")?.textContent).toBe(text);
    fail = null;
    await el.refresh({ quiet: true });
    await settleEl(el);
    expect(root.querySelector("[role=alert]")).toBeNull();
  });

  it("keeps the same error node when a screen that failed fails the same way", async () => {
    const api = fakeApi({ summary: () => Promise.reject(new ApiError(500, "x")) });
    const { el, root } = await mount("screen-overview", { api, vehicle: 1 });
    const alert = root.querySelector("[role=alert]");
    expect(alert).not.toBeNull();
    await el.refresh({ quiet: true });
    await settleEl(el);
    expect(root.querySelector("[role=alert]")).toBe(alert);
  });

  it("keeps focus inside a list while it refreshes", async () => {
    const { el, root } = await mount("screen-list", { api: fakeApi(), route: listRoute("drives", 1) });
    const sort = root.querySelector<HTMLSelectElement>("#sort");
    sort?.focus();
    await el.refresh({ quiet: true });
    await settleEl(el);
    expect(root.activeElement).toBe(sort);
  });
});

describe("drive list filters", () => {
  it("sends the console filters and the cursor to the API", () => {
    expect(
      apiQuery(listRoute("drives", 1, { source: "manual", minKm: 2, minS: 30, suspect: "open", sort: "distance", before: "12.5", beforeId: 9 })),
    ).toEqual({ source: "manual", min_km: 2, min_s: 30, suspect: "open", sort: "distance", before: "12.5", before_id: 9 });
  });

  it("shows totals, a link to older drives and the suspect drives screen", async () => {
    const { root } = await mount("screen-list", {
      api: fakeApi({
        driveList: () => fakeApi().driveList(1, {}).then((list) => ({ ...list, next: { before: "2026-11-30T08:00:00Z", before_id: 41 } })),
      }),
      route: listRoute("drives", 1),
    });
    expect(root.querySelector("ts-summary-strip")).not.toBeNull();
    expect(root.querySelector("a[rel=next]")?.getAttribute("href")).toBe("/app/v/1/drives?before=2026-11-30T08%3A00%3A00Z&before_id=41");
    expect(root.querySelector('a[href="/app/v/1/drives/suspects"]')).not.toBeNull();
    for (const id of ["source", "min_km", "min_s", "suspect", "sort"]) expect(root.querySelector(`label[for=${id}]`)).not.toBeNull();
    expect(a11yProblems(root)).toEqual([]);
  });

  it("applies sort and filters through the URL", async () => {
    const { el, root } = await mount("screen-list", { api: fakeApi(), route: listRoute("drives", 1) });
    const seen = navigations(el);
    setValue(root, "#sort", "duration");
    setValue(root, "#min_km", "1,5");
    setValue(root, "#source", "teslamate");
    submit(root, "form.toolbar");
    expect(seen).toEqual(["/app/v/1/drives?source=teslamate&min_km=1.5&sort=duration"]);
  });

  it("sorted lists are not grouped by day", async () => {
    const { root } = await mount("screen-list", { api: fakeApi(), route: listRoute("drives", 1, { sort: "distance" }) });
    expect(root.querySelector("#sorted")?.textContent).toContain("Distance");
  });
});

describe("shared map and curves cursor", () => {
  const series = Array.from({ length: 10 }, (_, i) => ({
    recorded_at: new Date(Date.UTC(2026, 10, 30, 13, 30, i * 30)).toISOString(),
    speed_kmh: 80 + i,
    battery_level: 70 - i,
    power_kw: 10,
    elevation_m: 100,
  }));
  const api = fakeApi({ drive: () => Promise.resolve({ ...driveDetail, series }) });

  it("is a labelled range with a spoken value also shown as text", async () => {
    const { root } = await mount("screen-drive", { api, vehicle: 1, drive: 41 });
    const range = root.querySelector<HTMLInputElement>("input#cursor");
    expect(range?.type).toBe("range");
    expect(root.querySelector("label[for=cursor]")?.textContent).toBe("Position dans le trajet");
    expect(range?.getAttribute("aria-valuetext")).toMatch(/^\d{1,2} h \d{2}, 80 km\/h, 70 %, altitude 100 m$/);
    expect(root.querySelector("output.cursor-value")?.textContent).toBe(range?.getAttribute("aria-valuetext"));
  });

  it("moves map and charts together: arrows by one point, PageUp/PageDown by one minute", async () => {
    const { el, root } = await mount("screen-drive", { api, vehicle: 1, drive: 41 });
    const range = root.querySelector<HTMLInputElement>("input#cursor");
    if (range === null) throw new Error("no range");
    range.value = "1";
    range.dispatchEvent(new Event("input"));
    await settleEl(el);
    expect(range.getAttribute("aria-valuetext")).toContain("81 km/h");
    const charts = [...root.querySelectorAll("ts-chart")];
    expect(charts.every((chart) => chart.cursor === 1)).toBe(true);
    expect(root.querySelector("ts-route-map")?.cursor).not.toBeNull();
    const page = new KeyboardEvent("keydown", { key: "PageUp", cancelable: true });
    range.dispatchEvent(page);
    await settleEl(el);
    expect(page.defaultPrevented).toBe(true);
    expect(range.getAttribute("aria-valuetext")).toContain("83 km/h");
    range.dispatchEvent(new KeyboardEvent("keydown", { key: "PageDown", cancelable: true }));
    await settleEl(el);
    expect(range.getAttribute("aria-valuetext")).toContain("81 km/h");
    expect(root.querySelector("output.cursor-value")?.textContent).toContain("81 km/h");
  });
});

describe("forms", () => {
  it("labels every charge field with its unit and links errors under the field", async () => {
    const { el, root } = await mount("screen-charge", { api: fakeApi(), vehicle: 1, charge: 7 });
    expect(root.querySelector("label[for=cost]")?.textContent).toContain("Coût (€)");
    setValue(root, "#cost", "-3");
    submit(root, "#edit-form");
    await settleEl(el);
    const cost = root.querySelector<HTMLInputElement>("#cost");
    expect(cost?.getAttribute("aria-invalid")).toBe("true");
    expect(cost?.getAttribute("aria-describedby")).toContain("cost-error");
    expect(root.querySelector("#cost-error")?.textContent).toContain("Erreur");
    expect(root.activeElement).toBe(cost);
    expect(cost?.value).toBe("-3");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("sends only valid charge edits and shows server refusals at the top of the form", async () => {
    const edits: unknown[] = [];
    const api = fakeApi({
      editCharge: (_v, _c, body) => {
        edits.push(body);
        return Promise.reject(new ApiError(422, "Cette charge ne peut plus être modifiée."));
      },
    });
    const { el, root } = await mount("screen-charge", { api, vehicle: 1, charge: 7 });
    setValue(root, "#cost", "6,5");
    submit(root, "#edit-form");
    await settleEl(el);
    expect(edits).toEqual([{ cost: 6.5, is_dc: false, charger_type: null, note: null }]);
    const alert = root.querySelector(".form-alert");
    expect(alert?.getAttribute("role")).toBe("alert");
    expect(root.activeElement).toBe(alert);
  });

  it("checks a manual charge, focuses the first field in error, then saves it", async () => {
    const created: unknown[] = [];
    const api = fakeApi({ addCharge: (_v, body) => (created.push(body), Promise.resolve({ id: 99 })) });
    const { el, root } = await mount("screen-charge-new", { api, vehicle: 1 });
    expect(root.querySelector("label[for=cost]")?.textContent).toContain("Coût (€)");
    submit(root, "#manual-form");
    await settleEl(el);
    expect(root.activeElement?.id).toBe("start");
    expect(root.querySelector("#end-error")).not.toBeNull();
    setValue(root, "#start", "2026-11-20T20:00");
    setValue(root, "#end", "2026-11-20T19:00");
    submit(root, "#manual-form");
    await settleEl(el);
    expect(root.activeElement?.id).toBe("end");
    expect(root.querySelector("#end-error")?.textContent).toContain("après le début");
    // What was typed survives the error.
    expect(root.querySelector<HTMLInputElement>("#start")?.value).toBe("2026-11-20T20:00");
    expect(root.querySelector<HTMLInputElement>("#end")?.value).toBe("2026-11-20T19:00");
    const seen = navigations(el);
    setValue(root, "#end", "2026-11-20T22:30");
    setValue(root, "#cost", "4,2");
    submit(root, "#manual-form");
    await settleEl(el);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ cost: 4.2, note: null });
    expect(seen).toEqual([{ href: "/app/v/1/charges/99", flash: "La charge a été enregistrée." }]);
  });

  it("edits the drive note and tag without touching anything else", async () => {
    const edits: unknown[] = [];
    const api = fakeApi({ editDrive: (_v, _d, body) => (edits.push(body), Promise.resolve()) });
    const { el, root } = await mount("screen-drive", { api, vehicle: 1, drive: 41 });
    setValue(root, "#tag", "travail");
    setValue(root, "#note", "Réunion");
    submit(root, "#edit-form");
    await settleEl(el);
    expect(edits).toEqual([{ tag: "travail", note: "Réunion" }]);
    expect(root.querySelector("[role=status]")?.textContent).toBe("Note et étiquette enregistrées.");
  });
});

describe("deletions name what they delete", () => {
  it("asks before trashing a charge, naming it", async () => {
    const trashed: number[] = [];
    const api = fakeApi({ trashCharge: (_v, id) => (trashed.push(id), Promise.resolve()) });
    const { el, root } = await mount("screen-charge", { api, vehicle: 1, charge: 7 });
    const seen = navigations(el);
    [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === "Supprimer la charge")?.click();
    await settleEl(el);
    const dialog = root.querySelector<HTMLDialogElement>("dialog#confirm");
    expect(dialog?.open).toBe(true);
    expect(root.querySelector("#confirm-message")?.textContent).toMatch(/Supprimer la charge du .* à .* \(\+?30/);
    expect(trashed).toEqual([]);
    dialog?.querySelector("form")?.requestSubmit();
    await settleEl(el);
    expect(trashed).toEqual([7]);
    expect(seen).toEqual([{ href: "/app/v/1/charges", flash: "La charge a été supprimée." }]);
  });

  it("puts a drive in the trash after a named confirmation and can restore it", async () => {
    const calls: string[] = [];
    const api = fakeApi({
      trashDrive: () => (calls.push("trash"), Promise.resolve()),
      restoreDrive: () => (calls.push("restore"), Promise.resolve()),
    });
    const { el, root } = await mount("screen-drive", { api, vehicle: 1, drive: 41 });
    [...root.querySelectorAll("button")].find((b) => b.textContent.trim() === "Mettre à la corbeille")?.click();
    await settleEl(el);
    expect(root.querySelector("#confirm-message")?.textContent).toMatch(/le trajet d['u].* à .*23,4/);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(root.querySelector("h1")?.textContent).toBe("Trajet dans la corbeille");
    [...root.querySelectorAll("button")].find((b) => b.textContent.startsWith("Restaurer"))?.click();
    await settleEl(el);
    expect(calls).toEqual(["trash", "restore"]);
    expect(root.querySelector("h1")?.textContent).toMatch(/Trajet (d'hier|d'aujourd'hui|du )/);
  });

  it("only offers the purge to an admin with sudo, behind the typed drive number", async () => {
    const purged: number[] = [];
    const api = fakeApi({ purgeDrive: (_v, id) => (purged.push(id), Promise.resolve()) });
    const plain = await mount("screen-drive", { api, vehicle: 1, drive: 41, me });
    expect([...plain.root.querySelectorAll("button")].some((b) => b.textContent.includes("définitivement"))).toBe(false);
    document.body.replaceChildren();
    const { el, root } = await mount("screen-drive", { api, vehicle: 1, drive: 41, me: { ...me, admin: true, sudo: true } });
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("définitivement"))?.click();
    await settleEl(el);
    setValue(root, "#confirm-typed", "4");
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(purged).toEqual([]);
    expect(root.querySelector("#confirm-typed-error")?.textContent).toContain("41");
    setValue(root, "#confirm-typed", "41");
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(purged).toEqual([41]);
  });

  it("merges two suspect drives after naming both", async () => {
    const merged: [number, number][] = [];
    const api = fakeApi({ mergeDrives: (_v, a, b) => (merged.push([a, b]), Promise.resolve()) });
    const { el, root } = await mount("screen-suspects", { api, vehicle: 1 });
    expect(root.querySelector("h1")?.textContent).toBe("Trajets peut-être coupés");
    root.querySelector<HTMLButtonElement>("li button")?.click();
    await settleEl(el);
    expect(root.querySelector("#confirm-message")?.textContent).toMatch(/Fusionner le trajet de .* et celui de .*/);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(merged).toEqual([[40, 41]]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("deletes a car only when its name is typed back", async () => {
    const deleted: string[] = [];
    const api = fakeApi({
      connection: () => Promise.resolve({ ...connection, sudo: true }),
      deleteVehicle: (_id, name) => (deleted.push(name), Promise.resolve()),
    });
    const { el, root } = await mount("screen-connection", { api, vehicle: 1 });
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("Supprimer « Voiture A »"))?.click();
    await settleEl(el);
    expect(root.querySelector("#confirm-title")?.textContent).toBe("Supprimer « Voiture A » ?");
    setValue(root, "#confirm-typed", "Voiture B");
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(deleted).toEqual([]);
    setValue(root, "#confirm-typed", "Voiture A");
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(deleted).toEqual(["Voiture A"]);
  });
});

describe("admin screens", () => {
  it("shows settings read-only to a user", async () => {
    const { root } = await mount("screen-settings", { api: fakeApi({ settings: () => Promise.resolve({ ...settings, editable: [] }) }) });
    expect(root.querySelector("form")).toBeNull();
    expect(root.querySelectorAll("tbody tr")).toHaveLength(2);
  });

  it("lets an admin change a setting with its unit and range checked", async () => {
    const saved: unknown[] = [];
    const api = fakeApi({ saveSetting: (...args) => (saved.push(args), Promise.resolve()) });
    const { el, root } = await mount("screen-settings", { api, vehicles: [] });
    expect(root.querySelector("label[for=value]")?.textContent).toContain("(s)");
    setValue(root, "#value", "5");
    submit(root, "#setting-form");
    await settleEl(el);
    expect(root.querySelector("#value-error")?.textContent).toContain("entre 60 et 86400");
    expect(root.activeElement?.id).toBe("value");
    setValue(root, "#value", "120");
    submit(root, "#setting-form");
    await settleEl(el);
    expect(saved).toEqual([["POLL_PARKED_SECS", "120", null]]);
    expect(root.querySelector("[role=status]")?.textContent).toContain("enregistré");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("shows the system page and hides sudo actions without sudo", async () => {
    const { root } = await mount("screen-system", { api: fakeApi() });
    expect(root.querySelector("h1")?.textContent).toBe("Système");
    expect(root.textContent).toContain("Principal : connecté");
    expect([...root.querySelectorAll("button")].some((b) => b.textContent.includes("Déconnecter"))).toBe(false);
    expect(root.textContent).toContain("mode sudo");
    expect(system.accounts).toHaveLength(1);
  });

  it("names the account in the disconnect confirmation", async () => {
    const api = fakeApi({ system: () => Promise.resolve({ ...system, sudo: true }) });
    const { el, root } = await mount("screen-system", { api });
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("Déconnecter « Principal »"))?.click();
    await settleEl(el);
    expect(root.querySelector("#confirm-message")?.textContent).toContain("« Principal »");
  });

  it("shows the Tesla connection guide with text status marks and the pairing QR code", async () => {
    const { root } = await mount("screen-connection", { api: fakeApi(), vehicle: 1 });
    expect(root.querySelectorAll("ol > li")).toHaveLength(2);
    expect(root.textContent).toContain("✓ Validé");
    expect(root.querySelector("img")?.getAttribute("alt")).toContain("Code QR");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("adds data quality, CSV export and recompute to the statistics", async () => {
    const recompute = vi.fn(() => Promise.resolve({ drives: 3 }));
    const { el, root } = await mount("screen-stats", {
      api: fakeApi({ recomputeVehicle: recompute }),
      route: { name: "stats", vehicle: 1, period: "month", count: 12 },
    });
    expect(root.textContent).toContain("Trajets sans énergie : 2");
    expect(root.querySelector("a[download]")?.getAttribute("href")).toBe("/v/1/stats.csv?period=month&count=12");
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("Recalculer"))?.click();
    await settleEl(el);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    await settleEl(el);
    expect(recompute).toHaveBeenCalledOnce();
    expect(root.querySelector("[role=status]")?.textContent).toBe("3 trajets recalculés.");
  });
});

describe("charge detail", () => {
  it("prefills the edit form from the charge", async () => {
    const api = fakeApi({ charge: () => Promise.resolve({ ...chargeDetail, cost: 6.3, is_dc: true, charger_type: "Superchargeur" }) });
    const { root } = await mount("screen-charge", { api, vehicle: 1, charge: 7 });
    expect(root.querySelector<HTMLInputElement>("#cost")?.value).toBe("6.3");
    expect(root.querySelector<HTMLInputElement>("#is_dc")?.checked).toBe(true);
    expect(root.querySelector<HTMLInputElement>("#charger_type")?.value).toBe("Superchargeur");
  });
});
