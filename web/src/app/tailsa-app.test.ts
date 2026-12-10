import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, AuthRequiredError } from "../api/client.js";
import { a11yProblems, fakeApi, info, me, session, settle, summary, vehicles } from "../test/fixtures.js";
import { setLocalePreference, useLocaleForTests } from "../i18n/i18n.js";
import "./tailsa-app.js";
import { CONNECTION_ERROR_GRACE_MS, TailsaApp, isTextEntry } from "./tailsa-app.js";
import type { ConnectionStatus } from "./live.js";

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

  it("signs in inside Tailsa, then shows the page that was asked for", async () => {
    const signedOut = { ...session, signed_in: false, username: null };
    let signedIn = false;
    let sent: unknown = null;
    const api = fakeApi({
      session: () => Promise.resolve(signedIn ? session : signedOut),
      info: () => (signedIn ? Promise.resolve(info) : Promise.reject(new AuthRequiredError())),
      signIn: (body) => {
        sent = body;
        signedIn = true;
        return Promise.resolve(session);
      },
    });
    const el = await start("/v/1/drives?from=2026-11-01", api);
    const login = el.shadowRoot?.querySelector("screen-login");
    expect(login).not.toBeNull();
    const root = login?.shadowRoot;
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
    (root?.querySelector("#username") as HTMLInputElement).value = "demo";
    (root?.querySelector("#password") as HTMLInputElement).value = "a-long-password";
    root?.querySelector<HTMLFormElement>("form")?.requestSubmit();
    await settle(el);
    await settle(el);
    expect(sent).toEqual({ username: "demo", password: "a-long-password", totp: "", remember: false });
    expect(el.shadowRoot?.querySelector("screen-list")).not.toBeNull();
    expect(location.pathname + location.search).toBe("/v/1/drives?from=2026-11-01");
  });

  it("shows a refused sign-in without clearing the user name", async () => {
    const signedOut = { ...session, signed_in: false, username: null };
    const api = fakeApi({
      session: () => Promise.resolve(signedOut),
      info: () => Promise.reject(new AuthRequiredError()),
      signIn: () => Promise.reject(new ApiError(422, "Identifiants ou code incorrects.")),
    });
    const el = await start("/", api);
    const root = el.shadowRoot?.querySelector("screen-login")?.shadowRoot;
    (root?.querySelector("#username") as HTMLInputElement).value = "demo";
    (root?.querySelector("#password") as HTMLInputElement).value = "wrong";
    root?.querySelector<HTMLFormElement>("form")?.requestSubmit();
    await settle(el);
    expect(root?.querySelector("[role=alert]")?.textContent).toBe("Identifiants ou code incorrects.");
    expect((root?.querySelector("#username") as HTMLInputElement).value).toBe("demo");
    expect((root?.querySelector("#password") as HTMLInputElement).value).toBe("");
  });

  it("runs the first sign-in: password, authenticator, recovery codes", async () => {
    let current = { ...session, must_change_password: true, totp_enabled: false, needs_setup: true };
    const calls: string[] = [];
    const api = fakeApi({
      session: () => Promise.resolve(current),
      changePassword: () => {
        calls.push("password");
        return Promise.resolve();
      },
      confirmTotp: (code) => {
        calls.push(`totp ${code}`);
        current = session;
        return Promise.resolve({ recovery_codes: ["aaaa-bbbb"] });
      },
    });
    const el = await start("/v/1", api);
    const setup = el.shadowRoot?.querySelector("screen-setup");
    const root = setup?.shadowRoot;
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
    (root?.querySelector("#current") as HTMLInputElement).value = "old-password";
    (root?.querySelector("#password") as HTMLInputElement).value = "correct-horse-1";
    (root?.querySelector("#confirm") as HTMLInputElement).value = "correct-horse-1";
    root?.querySelector<HTMLFormElement>("form")?.requestSubmit();
    await settle(el);
    await settle(el);
    expect(root?.querySelector("img")?.getAttribute("src")).toMatch(/^data:image\/svg\+xml;base64,/);
    (root?.querySelector("#code") as HTMLInputElement).value = "123 456";
    root?.querySelector<HTMLFormElement>("form")?.requestSubmit();
    await settle(el);
    expect(root?.querySelector("ol.codes")?.textContent).toContain("aaaa-bbbb");
    const done = [...(root?.querySelectorAll("button") ?? [])].find((b) => b.textContent.trim() === "Terminer");
    expect(done?.disabled).toBe(true);
    root?.querySelector<HTMLInputElement>("#saved")?.click();
    await settle(el);
    done?.click();
    await settle(el);
    await settle(el);
    expect(calls).toEqual(["password", "totp 123456"]);
    expect(el.shadowRoot?.querySelector("screen-overview")).not.toBeNull();
  });

  it("ends first sign-in after the password when totp is not required", async () => {
    let current = {
      ...session,
      must_change_password: true,
      totp_enabled: false,
      needs_setup: true,
      totp_required: false,
    };
    const api = fakeApi({
      session: () => Promise.resolve(current),
      changePassword: () => {
        current = { ...session, totp_required: false, totp_enabled: false };
        return Promise.resolve();
      },
    });
    const el = await start("/v/1", api);
    const root = el.shadowRoot?.querySelector("screen-setup")?.shadowRoot;
    expect(root?.querySelector("#totp")).toBeNull();
    (root?.querySelector("#current") as HTMLInputElement).value = "old-password";
    (root?.querySelector("#password") as HTMLInputElement).value = "correct-horse-1";
    (root?.querySelector("#confirm") as HTMLInputElement).value = "correct-horse-1";
    root?.querySelector<HTMLFormElement>("form")?.requestSubmit();
    await settle(el);
    await settle(el);
    await settle(el);
    expect(el.shadowRoot?.querySelector("screen-overview")).not.toBeNull();
  });

  it("hides the login TOTP field when the server does not require it", async () => {
    const signedOut = { ...session, signed_in: false, username: null, totp_required: false };
    const api = fakeApi({
      session: () => Promise.resolve(signedOut),
      info: () => Promise.reject(new AuthRequiredError()),
    });
    const el = await start("/", api);
    const root = el.shadowRoot?.querySelector("screen-login")?.shadowRoot;
    expect(root?.querySelector("#totp")).toBeNull();
  });

  it("lists the admin screens in the menu", async () => {
    const el = await start("/v/1", fakeApi({ me: () => Promise.resolve({ ...me, admin: true }) }));
    const links = [...(el.shadowRoot?.querySelectorAll("details.menu a") ?? [])].map((a) => [a.textContent.trim(), a.getAttribute("href")]);
    expect(links).toContainEqual(["Connexion Tesla", "/v/1/connection"]);
    expect(links).toContainEqual(["Réglages", "/settings"]);
    expect(links).toContainEqual(["Système", "/system"]);
    expect(links).toContainEqual(["Comptes", "/users"]);
    expect(links[0]).toEqual(["Mon profil", "/profile"]);
  });

  it("starts live updates once ready and refreshes the shown screen quietly", async () => {
    history.replaceState(null, "", "/v/1");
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

  it("shows a pushed reading on the screen of that car at once, without reading the summary again", async () => {
    history.replaceState(null, "", "/v/1");
    const feed: { message?: (vehicle: number, fields: Record<string, unknown>) => void } = {};
    const el = document.createElement("tailsa-app");
    el.liveFeed = (_onChange, _onStatus, onMessage) => {
      if (onMessage !== undefined) feed.message = onMessage;
      return { start: () => undefined, stop: () => undefined };
    };
    let summaries = 0;
    el.api = fakeApi({
      summary: (id: number) => {
        summaries += 1;
        return fakeApi().summary(id);
      },
    });
    document.body.append(el);
    await settle(el);
    const screen = el.shadowRoot?.querySelector("screen-overview") as (Element & { updateComplete: Promise<boolean> }) | null;
    expect(screen).not.toBeNull();
    const before = summaries;
    expect(screen?.shadowRoot?.textContent).toContain("19,5");
    feed.message?.(2, { inside_temp_c: 30.1 });
    feed.message?.(1, { inside_temp_c: 24.7 });
    await screen?.updateComplete;
    expect(screen?.shadowRoot?.textContent).toContain("24,7");
    expect(screen?.shadowRoot?.textContent).not.toContain("30,1");
    expect(summaries).toBe(before);
  });

  it("shows the message an action leaves for the next screen", async () => {
    const el = await start("/v/1/charges/7");
    el.dispatchEvent(new CustomEvent("ts-navigate", { detail: { href: "/v/1/charges", flash: "La charge a été supprimée." } }));
    await settle(el);
    expect(location.pathname).toBe("/v/1/charges");
    expect(el.shadowRoot?.querySelector("main .flash[role=status]")?.textContent).toBe("La charge a été supprimée.");
  });

  it("stops with a clear message when the server API is newer", async () => {
    const el = await start("/", fakeApi({ info: () => Promise.resolve({ ...info, api_version: 9 }) }));
    expect(el.shadowRoot?.querySelector("[role=alert] h1")?.textContent).toBe("Mise à jour nécessaire");
  });

  it("goes straight to the overview when there is a single car", async () => {
    const one = vehicles.slice(0, 1);
    await start("/", fakeApi({ vehicles: () => Promise.resolve(one) }));
    expect(location.pathname).toBe("/v/1");
  });

  it("shows the sections of the current car, the car picker and a logout form", async () => {
    const el = await start("/v/2/drives");
    const root = el.shadowRoot;
    expect(root?.querySelector("screen-list")).not.toBeNull();
    const tabs = root?.querySelector("ts-tabs");
    expect(tabs?.items.find((item) => item.current)?.label).toBe("Trajets");
    expect(root?.querySelector<HTMLSelectElement>("#car")?.value).toBe("2");
    expect(root?.querySelector("label[for=car]")?.textContent).toBe("Voiture");
    const logout = [...(root?.querySelectorAll("details.menu button") ?? [])].find((b) => b.textContent.trim() === "Se déconnecter");
    expect(logout).toBeDefined();
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("hides admin console pages from other users", async () => {
    const el = await start("/v/1");
    const labels = [...(el.shadowRoot?.querySelectorAll("details.menu a") ?? [])].map((a) => a.textContent.trim());
    expect(labels).toContain("Mon profil");
    expect(labels).not.toContain("Comptes");
    expect(labels).not.toContain("Système");
    expect(labels).not.toContain("Debug (console)");
  });

  it("signs out through the API and shows the sign-in", async () => {
    let out = 0;
    const el = await start("/v/1", fakeApi({ signOut: () => ((out += 1), Promise.resolve()) }));
    const logout = [...(el.shadowRoot?.querySelectorAll<HTMLButtonElement>("details.menu button") ?? [])].find((b) => b.textContent.trim() === "Se déconnecter");
    logout?.click();
    await settle(el);
    expect(out).toBe(1);
    expect(el.shadowRoot?.querySelector("screen-login")).not.toBeNull();
  });

  it("routes in-app links without reloading and keeps console links native", async () => {
    const el = await start("/v/1");
    const link = document.createElement("a");
    link.href = "/v/1/stats";
    link.textContent = "stats";
    document.body.append(link);
    link.click();
    await settle(el);
    expect(location.pathname).toBe("/v/1/stats");
    expect(el.shadowRoot?.querySelector("screen-stats")).not.toBeNull();
  });

  it("shows a not-found page for unknown addresses", async () => {
    const el = await start("/nowhere");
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

  it("leaves navigation to the overview cards: no bottom bar, the account in the top bar", async () => {
    const el = await start("/v/2/drives");
    const root = el.shadowRoot;
    expect(root?.querySelector("nav.tabbar")).toBeNull();
    const account = root?.querySelector(".mobilebar a.avatar");
    expect(account?.getAttribute("href")).toBe("/profile");
    expect(account?.getAttribute("aria-label")).toBe("Compte demo");
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("marks the account current on the fleet page", async () => {
    const el = await start("/");
    expect(el.shadowRoot?.querySelector(".mobilebar a.avatar")?.getAttribute("aria-current")).toBe("page");
  });

  it("opens the location and controls pages of the car", async () => {
    for (const [path, tag] of [["/v/1/location", "screen-location"], ["/v/1/controls", "screen-controls"], ["/v/1/tyres", "screen-tyres"]] as const) {
      const el = await start(path);
      expect(el.shadowRoot?.querySelector(tag)).not.toBeNull();
      el.remove();
    }
  });

  it("opens the tyres page from the overview card and goes back to the overview", async () => {
    const el = await start("/v/1");
    const root = el.shadowRoot;
    const overview = root?.querySelector("screen-overview")?.shadowRoot;
    overview?.querySelector<HTMLAnchorElement>('a.tile-card[href="/v/1/tyres"]')?.click();
    await settle(el);
    expect(location.pathname).toBe("/v/1/tyres");
    expect(root?.querySelector("screen-tyres")).not.toBeNull();
    expect(root?.querySelector("screen-overview")).toBeNull();
    expect(root?.querySelector(".mobilebar a.up")?.getAttribute("href")).toBe("/v/1");
  });

  it("opens the profile hub from the account button", async () => {
    const el = await start("/v/1", fakeApi({ me: () => Promise.resolve({ ...me, admin: true }) }));
    const root = el.shadowRoot;
    root?.querySelector<HTMLAnchorElement>(".mobilebar a.avatar")?.click();
    await settle(el);
    expect(location.pathname).toBe("/profile");
    expect(root?.querySelector("screen-profile")).not.toBeNull();
    const profile = root?.querySelector("screen-profile")?.shadowRoot;
    const links = [...(profile?.querySelectorAll("a") ?? [])].map((a) => [a.textContent.trim(), a.getAttribute("href")]);
    expect(links).toEqual([
      ["Réglages", "/settings"],
      ["Connexion Tesla", "/connection"],
      ["Flotte", "/"],
      ["Comptes", "/users"],
      ["Système", "/system"],
    ]);
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("hides the bar while the keyboard is up for a text field", async () => {
    const el = await start("/v/1");
    const input = document.createElement("input");
    el.shadowRoot?.querySelector("main")?.append(input);
    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(el.hasAttribute("typing")).toBe(true);
    input.dispatchEvent(new FocusEvent("focusout", { bubbles: true, composed: true }));
    await el.updateComplete;
    expect(el.hasAttribute("typing")).toBe(false);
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

  it("swaps the header for the bar below 640 px only, keeping content clear of the gesture area", () => {
    const small = mobile();
    expect(small).toMatch(/header,\s*\.back\s*\{\s*display: none;/);
    expect(small).toMatch(/main\s*\{[^}]*padding-bottom: calc\(env\(safe-area-inset-bottom\)/);
    const own = [TailsaApp.styles].flat(3).at(-1);
    expect(own && "cssText" in own ? own.cssText : "").not.toMatch(/transition|animation/);
  });

  it("names the car and its model in the top bar, with a car switcher when there are several", async () => {
    const el = await start("/v/1/drives");
    const root = el.shadowRoot;
    expect(root?.querySelector(".mobilebar .title")?.textContent.trim()).toBe("Voiture A");
    const overlay = root?.querySelector<HTMLSelectElement>(".mobilebar select.overlay");
    expect(overlay?.getAttribute("aria-label")).toBe("Voiture");
    expect(overlay?.value).toBe("1");
    expect(root?.querySelector(".mobilebar .brand")).toBeNull();
    const small = mobile();
    expect(small).toMatch(/\.mobilebar \.updated\s*\{[^}]*font-size:\s*var\(--ts-text-xs\)/);
    expect(a11yProblems(root as ShadowRoot)).toEqual([]);
  });

  it("takes the model the overview describes", async () => {
    const el = await start("/v/1", fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), trim: "Model 3 Long Range" }) }));
    expect(el.shadowRoot?.querySelector(".mobilebar .updated")?.textContent).toBe("Model 3 Long Range");
  });

  it("names the full model from the overview in the top bar", async () => {
    const el = await start("/v/1", fakeApi({ summary: (id) => Promise.resolve({ ...summary(id), model: "Model Y", trim: "LR" }) }));
    expect(el.shadowRoot?.querySelector(".mobilebar .updated")?.textContent).toBe("Model Y LR");
  });

  it("shows the page title away from a car", async () => {
    const el = await start("/settings");
    expect(el.shadowRoot?.querySelector(".mobilebar .title")?.textContent).toBe("Réglages");
  });
});

describe("<tailsa-app> navigation and back", () => {
  async function start(path: string, api = fakeApi()): Promise<TailsaApp> {
    history.replaceState(null, "", path);
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined });
    el.api = api;
    document.body.append(el);
    await settle(el);
    return el;
  }
  const back = (el: TailsaApp) => el.shadowRoot?.querySelector<HTMLAnchorElement>("main > a.back");

  it("shows no back link on a top page, and one to the parent elsewhere", async () => {
    const el = await start("/");
    expect(back(el)).toBeNull();
    el.go("/v/1/drives/7");
    await settle(el);
    expect(back(el)?.getAttribute("href")).toBe("/v/1/drives");
    expect(back(el)?.textContent.trim()).toBe("Trajets");
    expect(back(el)?.getAttribute("aria-label")).toBe("Retour : Trajets");
  });

  it("opens the parent when the page was reached directly, keeping the list filters seen before", async () => {
    const el = await start("/v/1/drives?source=manual");
    el.go("/v/1/stats");
    await settle(el);
    el.go("/v/1/drives/7");
    await settle(el);
    expect(back(el)?.getAttribute("href")).toBe("/v/1/drives?source=manual");
    back(el)?.click();
    await settle(el);
    expect(location.pathname + location.search).toBe("/v/1/drives?source=manual");
    expect(el.shadowRoot?.querySelector("screen-list")).not.toBeNull();
  });

  it("goes back in history when the previous page is the parent", async () => {
    const el = await start("/v/1/drives");
    el.go("/v/1/drives/7");
    await settle(el);
    const before = history.length;
    let wentBack = false;
    const original = history.back.bind(history);
    history.back = () => {
      wentBack = true;
      original();
    };
    back(el)?.click();
    history.back = original;
    expect(wentBack).toBe(true);
    expect(history.length).toBe(before);
  });

  it("marks the current page in the account menu and closes it with Escape", async () => {
    const el = await start("/settings");
    const menu = el.shadowRoot?.querySelector<HTMLDetailsElement>("details.menu");
    const current = menu?.querySelector('a[aria-current="page"]');
    expect(current?.textContent.trim()).toBe("Réglages");
    if (menu) menu.open = true;
    dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(menu?.open).toBe(false);
  });

  it("switches the whole interface when the language changes", async () => {
    const el = await start("/v/1/drives");
    setLocalePreference("en");
    await settle(el);
    const labels = [...(el.shadowRoot?.querySelectorAll("details.menu a") ?? [])].map((a) => a.textContent.trim());
    expect(labels).toContain("Settings");
    expect(el.shadowRoot?.querySelector("screen-list")?.shadowRoot?.querySelector("h1")?.textContent).toBe("Drives");
    localStorage.clear();
    useLocaleForTests("fr");
  });
});

describe("<tailsa-app> pull-to-refresh reconnect", () => {
  it("re-opens the live connection when a screen asks for it", async () => {
    history.replaceState(null, "", "/v/1");
    const reconnect = vi.fn();
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined, reconnect });
    el.api = fakeApi();
    document.body.append(el);
    await settle(el);
    el.dispatchEvent(new CustomEvent("ts-reconnect", { bubbles: true, composed: true }));
    expect(reconnect).toHaveBeenCalledOnce();
  });
});

describe("<tailsa-app> connection banner", () => {
  const graceMs = CONNECTION_ERROR_GRACE_MS;
  let reportStatus: (status: ConnectionStatus) => void = () => undefined;

  async function startReady(): Promise<TailsaApp> {
    history.replaceState(null, "", "/v/1");
    const el = document.createElement("tailsa-app");
    el.liveFeed = (_onChange, onStatus) => ({
      start() {
        if (onStatus !== undefined) reportStatus = onStatus;
      },
      stop() {
        return undefined;
      },
    });
    el.api = fakeApi();
    document.body.append(el);
    await settle(el);
    return el;
  }

  function banner(el: TailsaApp): string | undefined {
    const node = el.shadowRoot?.querySelector(".link-banner");
    if (node === undefined || node === null) return undefined;
    return node.textContent.replace(/\s+/g, " ").trim();
  }

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not show an error or a restored message when the live channel opens quickly", async () => {
    const el = await startReady();
    reportStatus("reconnecting");
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
    reportStatus("online");
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
  });

  it("does not show an error or a restored message after a brief drop once online", async () => {
    const el = await startReady();
    reportStatus("online");
    await el.updateComplete;
    reportStatus("reconnecting");
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
    reportStatus("online");
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
  });

  it("shows the connection error only after the grace timeout", async () => {
    const el = await startReady();
    vi.useFakeTimers();
    reportStatus("reconnecting");
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
    vi.advanceTimersByTime(graceMs - 1);
    await el.updateComplete;
    expect(banner(el)).toBeUndefined();
    vi.advanceTimersByTime(1);
    await el.updateComplete;
    expect(banner(el)).toContain("Impossible de contacter le serveur");
  });

  it("shows the restored message only after a displayed error", async () => {
    const el = await startReady();
    vi.useFakeTimers();
    reportStatus("reconnecting");
    vi.advanceTimersByTime(graceMs);
    await el.updateComplete;
    expect(banner(el)).toContain("Impossible de contacter le serveur");
    reportStatus("online");
    await el.updateComplete;
    expect(banner(el)).toContain("Connexion rétablie");
  });

  it("does not restart the grace timeout on another reconnecting signal", async () => {
    const el = await startReady();
    vi.useFakeTimers();
    reportStatus("reconnecting");
    vi.advanceTimersByTime(8_000);
    reportStatus("reconnecting");
    vi.advanceTimersByTime(2_000);
    await el.updateComplete;
    expect(banner(el)).toContain("Impossible de contacter le serveur");
  });

  it("cancels a pending grace timeout when the app unmounts", async () => {
    const el = await startReady();
    vi.useFakeTimers();
    reportStatus("reconnecting");
    el.remove();
    vi.advanceTimersByTime(graceMs);
    expect(banner(el)).toBeUndefined();
  });
});


describe("<tailsa-app> and what the screens remember", () => {
  it("forgets it when the session is lost, so the next user never sees it", async () => {
    const { remember, remembered } = await import("../screens/reads.js");
    history.replaceState(null, "", "/v/1");
    const api = fakeApi();
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined });
    el.api = api;
    document.body.append(el);
    await settle(el);
    remember(api, "location:1", { secret: true });
    el.dispatchEvent(new CustomEvent("ts-auth-required", { bubbles: true, composed: true }));
    expect(remembered(api, "location:1")).toBeUndefined();
  });
});
