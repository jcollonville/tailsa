import { afterEach, describe, expect, it, vi } from "vitest";
import { a11yProblems, fakeApi, settle } from "../test/fixtures.js";
import "./tailsa-app.js";
import type { TailsaApp } from "./tailsa-app.js";

// Tailsa needs logger API minor 3; the fixtures' logger predates `api_minor`.
vi.mock("../api/version.js", () => ({ API_VERSION: 2, API_MINOR: 3 }));

afterEach(() => {
  document.body.replaceChildren();
});

describe("<tailsa-app> with a logger older than the API minor it needs", () => {
  async function start(): Promise<TailsaApp> {
    history.replaceState(null, "", "/");
    const el = document.createElement("tailsa-app");
    el.liveFeed = () => ({ start: () => undefined, stop: () => undefined });
    el.api = fakeApi();
    document.body.append(el);
    await settle(el);
    return el;
  }

  it("keeps the app usable and says why some features may be missing", async () => {
    const el = await start();
    const banner = el.shadowRoot?.querySelector(".compat-banner");
    expect(banner?.getAttribute("role")).toBe("status");
    expect(banner?.textContent).toContain("0.1.0");
    expect(el.shadowRoot?.querySelector("main screen-overview, main screen-fleet")).not.toBeNull();
  });

  it("has no accessibility problem", async () => {
    const el = await start();
    expect(a11yProblems(el.shadowRoot ?? el)).toEqual([]);
  });
});
