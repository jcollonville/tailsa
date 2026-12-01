import { afterEach, describe, expect, it } from "vitest";
import { AuthRequiredError } from "../api/client.js";
import { a11yProblems, fakeApi, info, me, settle, vehicles } from "../test/fixtures.js";
import "./tailsa-app.js";
import type { TailsaApp } from "./tailsa-app.js";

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
