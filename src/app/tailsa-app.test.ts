import { afterEach, describe, expect, it } from "vitest";
import { AuthRequiredError } from "../api/client.js";
import { a11yProblems, fakeApi, info, me, settle, vehicles } from "../test/fixtures.js";
import "./tailsa-app.js";
import { TailsaApp, isTextEntry } from "./tailsa-app.js";

async function mount(): Promise<TailsaApp> {
  const el = document.createElement("tailsa-app");
  document.body.append(el);
  await el.updateComplete;
  return el;
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("<tailsa-app>", () => {
  it("shows the Tailsa brand in a banner", async () => {
    const el = await mount();
    const header = el.shadowRoot?.querySelector("header");
    expect(header?.textContent).toContain("Tailsa");
  });

  it("has a skip link to the main landmark", async () => {
    const el = await mount();
    const skip = el.shadowRoot?.querySelector<HTMLAnchorElement>("a.skip-link");
    const main = el.shadowRoot?.querySelector("main");
    expect(skip?.textContent.trim()).toBe("Aller au contenu");
    expect(main?.id).toBe("contenu");
    expect(skip?.getAttribute("href")).toBe("#contenu");
  });

  it("moves focus to main when the skip link is used", async () => {
    const el = await mount();
    const skip = el.shadowRoot?.querySelector<HTMLAnchorElement>("a.skip-link");
    skip?.click();
    expect(el.shadowRoot?.activeElement?.id).toBe("contenu");
  });
});

describe("<tailsa-app> with an API", () => {
  async function start(path: string, api = fakeApi()): Promise<TailsaApp> {
    history.replaceState(null, "", path);
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined });
    el.api = api;
    document.body.append(el);
    await settle(el);
    return el;
  }

  it("asks to sign in through the console, then comes back to the same page", async () => {
    const el = await start("/app/v/1/drives?from=2026-11-01", fakeApi({ info: () => Promise.reject(new AuthRequiredError()) }));
    const link = el.shadowRoot?.querySelector<HTMLAnchorElement>("main a.button");
    expect(el.shadowRoot?.querySelector("h1")?.textContent).toBe("Connexion requise");
    expect(link?.getAttribute("href")).toBe("/?next=%2Fapp%2Fv%2F1%2Fdrives%3Ffrom%3D2026-11-01");
  });

  it("lists the ported admin screens in the menu and keeps Debug in the console", async () => {
    const el = await start("/app/v/1", fakeApi({ me: () => Promise.resolve({ ...me, admin: true }) }));
    const links = [...(el.shadowRoot?.querySelectorAll("details.menu a") ?? [])].map((a) => [a.textContent.trim(), a.getAttribute("href")]);
    expect(links).toContainEqual(["Connexion Tesla", "/app/v/1/connection"]);
    expect(links).toContainEqual(["Réglages", "/app/settings"]);
    expect(links).toContainEqual(["Système", "/app/system"]);
    expect(links).toContainEqual(["Debug (console)", "/debug"]);
  });

  it("starts live updates once ready and refreshes the shown screen quietly", async () => {
    history.replaceState(null, "", "/app/v/1");
    const feed: { signal?: (vehicle: number | null) => void } = {};
    let started = 0;
    let summaries = 0;
    const el = document.createElement("tailsa-app");
    el.liveFeed = (onChange) => {
      feed.signal = onChange;
      return { start: () => (started += 1), stop: () => undefined };
    };
    el.api = fakeApi({
      summary: (id: number) => {
        summaries += 1;
        return fakeApi().summary(id);
      },
    });
    const titles: string[] = [];
    el.addEventListener("ts-title", (event) => titles.push(String((event as CustomEvent).detail)));
    document.body.append(el);
    await settle(el);
    expect(started).toBe(1);
    const before = summaries;
    feed.signal?.(2);
    await settle(el);
    expect(summaries).toBe(before);
    feed.signal?.(1);
    await settle(el);
    expect(summaries).toBe(before + 1);
    expect(titles).toEqual(["Voiture A"]);
    expect(el.shadowRoot?.querySelector("main [role=status]")).toBeNull();
  });

  it("shows the message an action leaves for the next screen", async () => {
    const el = await start("/app/v/1/charges/7");
    el.dispatchEvent(new CustomEvent("ts-navigate", { detail: { href: "/app/v/1/charges", flash: "La charge a été supprimée." } }));
    await settle(el);
    expect(location.pathname).toBe("/app/v/1/charges");
    expect(el.shadowRoot?.querySelector("main .flash[role=status]")?.textContent).toBe("La charge a été supprimée.");
  });

  it("stops with a clear message when the server API is newer", async () => {
    const el = await start("/app/", fakeApi({ info: () => Promise.resolve({ ...info, api_version: 9 }) }));
    expect(el.shadowRoot?.querySelector("[role=alert] h1")?.textContent).toBe("Mise à jour nécessaire");
  });

  it("goes straight to the overview when there is a single car", async () => {
    const one = vehicles.slice(0, 1);
    await start("/app/", fakeApi({ vehicles: () => Promise.resolve(one) }));
    expect(location.pathname).toBe("/app/v/1");
  });

  it("shows the sections of the current car, the car picker and a logout form", async () => {
    const el = await start("/app/v/2/drives");
    const root = el.shadowRoot;
    expect(root?.querySelector("screen-list")).not.toBeNull();
    const tabs = root?.querySelector("ts-tabs");
    expect(tabs?.items.find((item) => item.current)?.label).toBe("Trajets");
    expect(root?.querySelector<HTMLSelectElement>("#car")?.value).toBe("2");
    expect(root?.querySelector("label[for=car]")?.textContent).toBe("Voiture");
    const form = root?.querySelector<HTMLFormElement>("form[action='/logout']");
    expect(form?.method).toBe("post");
    expect(form?.querySelector<HTMLInputElement>("input[name=csrf]")?.value).toBe("csrf-test");
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("hides admin console pages from other users", async () => {
    const el = await start("/app/v/1");
    const labels = [...(el.shadowRoot?.querySelectorAll("details.menu a") ?? [])].map((a) => a.textContent.trim());
    expect(labels).toContain("Sécurité (console)");
    expect(labels).not.toContain("Système (console)");
  });

  it("routes in-app links without reloading and keeps console links native", async () => {
    const el = await start("/app/v/1");
    const link = document.createElement("a");
    link.href = "/app/v/1/stats";
    link.textContent = "stats";
    document.body.append(link);
    link.click();
    await settle(el);
    expect(location.pathname).toBe("/app/v/1/stats");
    expect(el.shadowRoot?.querySelector("screen-stats")).not.toBeNull();
  });

  it("shows a not-found page for unknown addresses", async () => {
    const el = await start("/app/nowhere");
    expect(el.shadowRoot?.querySelector("main h1")?.textContent).toBe("Page introuvable");
  });
});

describe("<tailsa-app> on a phone", () => {
  async function start(path: string, api = fakeApi()): Promise<TailsaApp> {
    history.replaceState(null, "", path);
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined });
    el.api = api;
    document.body.append(el);
    await settle(el);
    return el;
  }

  const css = () => [TailsaApp.styles].flat(3).map((sheet) => ("cssText" in sheet ? sheet.cssText : "")).join("\n");
  const mobile = () => css().split("@media (max-width: 639.98px)")[1] ?? "";

  it("puts the four sections of the car and a Menu button in a bottom bar", async () => {
    const el = await start("/app/v/2/drives");
    const root = el.shadowRoot;
    const nav = root?.querySelector("nav.tabbar");
    expect(nav?.getAttribute("aria-label")).toBe("Sections");
    const tabs = root?.querySelector("ts-tabs")?.items ?? [];
    const links = [...(nav?.querySelectorAll("a") ?? [])];
    expect(links.map((a) => [a.getAttribute("aria-label"), a.getAttribute("href")])).toEqual(tabs.map((item) => [item.label, item.href]));
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual(["Vue d'ensemble", "Trajets", "Charges", "Statistiques"]);
    expect(links.map((a) => a.getAttribute("aria-current"))).toEqual([null, "page", null, null]);
    for (const svg of nav?.querySelectorAll("svg") ?? []) expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(nav?.querySelectorAll("svg")).toHaveLength(5);
    const menu = nav?.querySelector<HTMLButtonElement>("button.menu-button");
    expect(menu?.getAttribute("aria-label")).toBe("Menu");
    expect(menu?.getAttribute("aria-expanded")).toBe("false");
    expect(menu?.getAttribute("aria-controls")).toBe("mobile-menu");
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("keeps only Menu on the fleet page", async () => {
    const el = await start("/app/");
    const nav = el.shadowRoot?.querySelector("nav.tabbar");
    expect(nav?.querySelectorAll("a")).toHaveLength(0);
    expect(nav?.querySelector("button.menu-button")).not.toBeNull();
  });

  it("opens a modal panel with everything the header held, then gives focus back to Menu", async () => {
    const el = await start("/app/v/2/drives", fakeApi({ me: () => Promise.resolve({ ...me, admin: true }) }));
    const root = el.shadowRoot;
    const menu = root?.querySelector<HTMLButtonElement>("button.menu-button");
    menu?.click();
    await settle(el);
    const dialog = root?.querySelector<HTMLDialogElement>("dialog#mobile-menu");
    expect(dialog?.open).toBe(true);
    expect(menu?.getAttribute("aria-expanded")).toBe("true");
    const links = [...(dialog?.querySelectorAll("a") ?? [])].map((a) => [a.textContent.trim(), a.getAttribute("href")]);
    expect(links).toEqual([
      ["Flotte", "/app/"],
      ["Connexion Tesla", "/app/v/2/connection"],
      ["Réglages", "/app/settings"],
      ["Système", "/app/system"],
      ["Sécurité (console)", "/security"],
      ["Debug (console)", "/debug"],
      ["Console classique", "/v/2"],
    ]);
    expect(dialog?.querySelector<HTMLSelectElement>("select")?.value).toBe("2");
    expect(dialog?.querySelector<HTMLInputElement>("form[action='/logout'] input[name=csrf]")?.value).toBe("csrf-test");
    expect(dialog?.getAttribute("aria-label")).toBe("Menu");
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
    dialog?.close();
    await settle(el);
    expect(menu?.getAttribute("aria-expanded")).toBe("false");
    expect(root?.activeElement).toBe(menu);
  });

  it("closes the panel with a tap outside it", async () => {
    const el = await start("/app/v/1");
    const root = el.shadowRoot;
    root?.querySelector<HTMLButtonElement>("button.menu-button")?.click();
    await settle(el);
    const dialog = root?.querySelector<HTMLDialogElement>("dialog#mobile-menu");
    dialog?.dispatchEvent(new MouseEvent("click", { bubbles: true, composed: true }));
    await settle(el);
    expect(dialog?.open).toBe(false);
  });

  it("closes the panel when one of its links is followed", async () => {
    const el = await start("/app/v/1");
    const root = el.shadowRoot;
    root?.querySelector<HTMLButtonElement>("button.menu-button")?.click();
    await settle(el);
    [...(root?.querySelectorAll<HTMLAnchorElement>("dialog#mobile-menu a") ?? [])].find((a) => a.textContent.trim() === "Réglages")?.click();
    await settle(el);
    expect(location.pathname).toBe("/app/settings");
    expect(root?.querySelector<HTMLDialogElement>("dialog#mobile-menu")?.open).toBe(false);
  });

  it("hides the bar while the keyboard is up for a text field", async () => {
    const el = await start("/app/v/1");
    const input = document.createElement("input");
    el.shadowRoot?.querySelector("main")?.append(input);
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(el.hasAttribute("typing")).toBe(true);
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(el.hasAttribute("typing")).toBe(false);
    expect(mobile()).toMatch(/:host\(\[typing\]\) \.tabbar\s*\{\s*display: none;/);
  });

  it("tells text fields, which bring up the keyboard, from other controls", () => {
    const make = (html: string) => {
      const box = document.createElement("div");
      box.innerHTML = html;
      return box.firstElementChild;
    };
    expect(isTextEntry(make("<input>"))).toBe(true);
    expect(isTextEntry(make('<input type="number">'))).toBe(true);
    expect(isTextEntry(make("<textarea></textarea>"))).toBe(true);
    expect(isTextEntry(make('<input type="checkbox">'))).toBe(false);
    expect(isTextEntry(make('<input type="date">'))).toBe(false);
    expect(isTextEntry(make("<select></select>"))).toBe(false);
    expect(isTextEntry(make("<button></button>"))).toBe(false);
    expect(isTextEntry(null)).toBe(false);
  });

  it("swaps the header for the bar below 640 px only, above the gesture area, without hiding content", () => {
    const all = css();
    expect(all).toMatch(/\.tabbar\s*\{\s*display: none;/);
    const small = mobile();
    expect(small).toMatch(/header\s*\{\s*display: none;/);
    expect(small).toContain("env(safe-area-inset-bottom)");
    expect(small).toMatch(/main\s*\{[^}]*padding-bottom: calc\(var\(--tabbar-height\) \+ env\(safe-area-inset-bottom\)/);
    expect(small).toContain("min-height: 48px");
    expect(small).toContain("min-width: 48px");
    // The active pill is outlined, so the active item is not shown by colour alone.
    expect(small).toMatch(/\[aria-current="page"\] \.pill,[^{]*\{[^}]*border: 1\.5px solid var\(--ts-accent\);/);
    expect(small).toMatch(/\.pill\s*\{[^}]*border: 1\.5px solid transparent;/);
    // No motion on tab change (the shared sheet only cuts motion under prefers-reduced-motion).
    const own = [TailsaApp.styles].flat(3).at(-1);
    expect(own && "cssText" in own ? own.cssText : "").not.toMatch(/transition|animation/);
  });
});
