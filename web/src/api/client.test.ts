import { describe, expect, it } from "vitest";
import { infoOf } from "../test/fixtures.js";
import { ApiError, AuthRequiredError, compatibility, createApi, minorWarning, refusalMessage, totpRequired } from "./client.js";

describe("totpRequired", () => {
  it("defaults to required when the flag is absent", () => {
    expect(totpRequired({})).toBe(true);
    expect(totpRequired({ totp_required: true })).toBe(true);
    expect(totpRequired({ totp_required: false })).toBe(false);
    expect(totpRequired(null)).toBe(true);
  });
});

type Call = { url: string; init: RequestInit | undefined; request: Request };

function fakeFetch(responses: Record<string, [number, unknown]>) {
  const calls: Call[] = [];
  const impl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    calls.push({ url: url.pathname + url.search, init, request });
    const [status, body] = responses[url.pathname] ?? [404, { error: "not found" }];
    if (status === 204) return Promise.resolve(new Response(null, { status }));
    return Promise.resolve(
      new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }),
    );
  };
  return { impl, calls };
}

const base = "http://tailsa.test";

describe("createApi", () => {
  it("reads with the same-origin session cookie", async () => {
    const { impl, calls } = fakeFetch({ "/api/v1/vehicles": [200, [{ id: 1, vin: "X", car_render: false }]] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const vehicles = await api.vehicles();
    expect(vehicles.map((v) => v.id)).toEqual([1]);
    expect(calls[0]?.request.credentials).toBe("same-origin");
  });

  it("raises AuthRequiredError on 401", async () => {
    const { impl } = fakeFetch({ "/api/v1/me": [401, { error: "unauthorized" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    await expect(api.me()).rejects.toBeInstanceOf(AuthRequiredError);
  });

  it("raises ApiError with the status otherwise", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/9/summary": [404, { error: "not found" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const error = await api.summary(9).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(404);
  });

  it("passes list filters as query parameters", async () => {
    const { impl, calls } = fakeFetch({ "/api/v1/drives": [200, { data: [], page: 2, per_page: 20, total: 0 }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.drives({ vehicle_id: 3, page: 2, per_page: 20 });
    expect(calls[0]?.url).toBe("/api/v1/drives?vehicle_id=3&page=2&per_page=20");
  });

  it("sends the CSRF token from /me on state-changing requests", async () => {
    const { impl, calls } = fakeFetch({
      "/api/v1/me": [200, { username: "jean", admin: true, sudo: false, last_vehicle: null, csrf: "tok" }],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.me();
    await api.raw.fetch(new Request(`${base}/api/v1/anything`, { method: "POST" })).catch(() => undefined);
    const post = calls.find((call) => call.request.method === "POST");
    expect(post?.request.headers.get("x-csrf-token")).toBe("tok");
    const get = calls.find((call) => call.request.method === "GET");
    expect(get?.request.headers.get("x-csrf-token")).toBeNull();
  });
});

describe("writes", () => {
  const me = { username: "jean", admin: true, sudo: true, last_vehicle: null, csrf: "tok" };

  it("sends a charge edit as JSON with the CSRF token and accepts 204", async () => {
    const { impl, calls } = fakeFetch({ "/api/v1/me": [200, me], "/api/v1/vehicles/1/charges/7": [204, null] });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.me();
    await api.editCharge(1, 7, { cost: 6.3, note: null });
    const patch = calls.find((call) => call.request.method === "PATCH");
    expect(patch?.request.headers.get("x-csrf-token")).toBe("tok");
    expect(await patch?.request.json()).toEqual({ cost: 6.3, note: null });
  });

  it("turns a 422 refusal into French", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/1/charges": [422, { error: "charge end must be after the start" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const error = await api
      .addCharge(1, { start: "2026-11-20T20:00:00Z", end: "2026-11-20T19:00:00Z", cost: null, note: null })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).message).toBe("La fin de la charge doit être après son début.");
  });

  it("returns the id of a created charge", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/1/charges": [201, { id: 99 }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    expect(await api.addCharge(1, { start: "2026-11-20T20:00:00Z", end: "2026-11-20T21:00:00Z", cost: 4.2, note: null })).toEqual({ id: 99 });
  });

  it("saves a wheel as JSON with the CSRF token, null meaning Automatique", async () => {
    const stored = { selected: "WY20P", auto_label: "Automatique", auto_wheel: "WY19B", options: [], can_edit: true };
    const { impl, calls } = fakeFetch({ "/api/v1/me": [200, me], "/api/v1/vehicles/1/wheels": [200, stored] });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.me();
    expect(await api.saveWheel(1, "WY20P")).toEqual(stored);
    await api.saveWheel(1, null);
    const puts = calls.filter((call) => call.request.method === "PUT");
    expect(puts[0]?.request.headers.get("x-csrf-token")).toBe("tok");
    expect(await puts[0]?.request.json()).toEqual({ wheel: "WY20P" });
    expect(await puts[1]?.request.json()).toEqual({ wheel: null });
  });

  it("tells in French that a wheel is not offered for the car", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/1/wheels": [400, { error: "unknown wheel for this vehicle" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const error = await api.saveWheel(1, "W38B").catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(422);
    expect((error as ApiError).message).toBe("Ces jantes ne sont pas proposées pour cette voiture.");
  });

  it("sends the admin's password with the sensitive account actions", async () => {
    const { impl, calls } = fakeFetch({
      "/api/v1/security/users/2/delete": [204, null],
      "/api/v1/security/totp": [200, { secret: "A", grouped: "A", otpauth_uri: "otpauth://totp/x", qr_svg: "<svg/>" }],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.deleteUser(2, "admin-password");
    await api.startTotp(true, "admin-password");
    await api.startTotp();
    const bodies = await Promise.all(calls.map((call) => call.request.text()));
    expect(bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      { current_password: "admin-password" },
      { reset: true, current_password: "admin-password" },
      { reset: false },
    ]);
    expect("sudo" in api).toBe(false);
  });

  it("downloads the backup with a POST carrying the password", async () => {
    const calls: Request[] = [];
    const impl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(String(input), init);
      calls.push(request);
      return Promise.resolve(
        new Response("-- dump", {
          status: 200,
          headers: { "content-type": "application/sql", "content-disposition": 'attachment; filename="tailsa.sql"' },
        }),
      );
    };
    const api = createApi({ fetch: impl, baseUrl: base });
    const file = await api.backup("admin-password");
    expect(calls[0]?.method).toBe("POST");
    expect(new URL(calls[0]?.url ?? "").pathname).toBe("/api/v1/system/backup");
    expect(JSON.parse(await (calls[0] as Request).text())).toEqual({ current_password: "admin-password" });
    expect(file.filename).toBe("tailsa.sql");
    expect(await file.blob.text()).toBe("-- dump");
  });

  it("turns a wrong or missing confirmation password into a readable refusal", async () => {
    const { impl } = fakeFetch({
      "/api/v1/system/backup": [422, { error: "incorrect password" }],
      "/api/v1/security/users/2/delete": [422, { error: "confirm your password" }],
      "/api/v1/security/users/3/delete": [429, { error: "too many attempts" }],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    const wrong = (await api.backup("x").catch((e: unknown) => e)) as ApiError;
    expect([wrong.status, wrong.message]).toEqual([422, "Mot de passe incorrect."]);
    const missing = (await api.deleteUser(2, "").catch((e: unknown) => e)) as ApiError;
    expect([missing.status, missing.message]).toEqual([422, "Confirmez votre mot de passe."]);
    const locked = (await api.deleteUser(3, "x").catch((e: unknown) => e)) as ApiError;
    expect([locked.status, locked.message]).toEqual([422, "Trop d'essais : réessayez dans quelques minutes."]);
    expect(refusalMessage("two-factor authentication is already on; confirm your password to replace it")).toBe(
      "La double authentification est déjà active : confirmez votre mot de passe pour la remplacer.",
    );
  });

  it("keeps the 403 status so screens can say what is missing", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/1/delete": [403, { error: "administrator required" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const error = await api.deleteVehicle(1, "Voiture A").catch((e: unknown) => e);
    expect((error as ApiError).status).toBe(403);
  });
});

describe("refusalMessage", () => {
  it("translates known refusals, keeps French ones and hides unknown English", () => {
    expect(refusalMessage("POLL_PARKED_SECS must be between 60 and 86400")).toBe("Indiquez une valeur entre 60 et 86400.");
    expect(refusalMessage("Ce trajet est déjà dans la corbeille.")).toBe("Ce trajet est déjà dans la corbeille.");
    expect(refusalMessage("some internal detail")).toBe("Le serveur a refusé cette modification.");
  });
});

describe("compatibility", () => {
  it("accepts the same API major version", () => {
    expect(compatibility(infoOf({ api_version: 1 }), 1)).toEqual({
      ok: true,
    });
  });

  it("explains a mismatch in French", () => {
    const result = compatibility(infoOf({ server_version: "0.3.0" }), 1);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("version 2");
  });
});

type Reply = [number, unknown];

/** Each path answers its replies in order; the last one repeats. */
function scriptedFetch(script: Record<string, Reply[]>) {
  const calls: Call[] = [];
  const seen: Record<string, number> = {};
  const impl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    calls.push({ url: url.pathname + url.search, init, request });
    const replies = script[url.pathname] ?? [[404, { error: "not found" }]];
    const index = Math.min(seen[url.pathname] ?? 0, replies.length - 1);
    seen[url.pathname] = (seen[url.pathname] ?? 0) + 1;
    const [status, body] = replies[index] ?? [404, { error: "not found" }];
    await Promise.resolve();
    if (status === 204) return new Response(null, { status });
    return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  };
  const count = (path: string) => calls.filter((call) => call.url.split("?")[0] === path).length;
  return { impl, calls, count };
}

const REFRESH = "/api/v1/auth/refresh";
const vehicle = { id: 1, vin: "X", car_render: false };

describe("remembered device", () => {
  it("refreshes the session once on 401 and replays the request", async () => {
    const { impl, calls, count } = scriptedFetch({
      "/api/v1/vehicles": [[401, { error: "unauthorized" }], [200, [vehicle]]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    expect((await api.vehicles()).map((v) => v.id)).toEqual([1]);
    expect(count(REFRESH)).toBe(1);
    expect(count("/api/v1/vehicles")).toBe(2);
    const refresh = calls.find((call) => call.url === REFRESH)?.request;
    expect(refresh?.method).toBe("POST");
    expect(refresh?.headers.get("x-tailsa-refresh")).toBe("1");
    expect(refresh?.credentials).toBe("same-origin");
  });

  it("goes to the login when the device is not remembered", async () => {
    const { impl, count } = scriptedFetch({
      "/api/v1/me": [[401, { error: "unauthorized" }]],
      [REFRESH]: [[401, { error: "unauthorized" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await expect(api.me()).rejects.toBeInstanceOf(AuthRequiredError);
    expect(count(REFRESH)).toBe(1);
    expect(count("/api/v1/me")).toBe(1);
  });

  it("does not loop when the replayed request is still refused", async () => {
    const { impl, count } = scriptedFetch({
      "/api/v1/vehicles": [[401, { error: "unauthorized" }]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await expect(api.vehicles()).rejects.toBeInstanceOf(AuthRequiredError);
    expect(count(REFRESH)).toBe(1);
    expect(count("/api/v1/vehicles")).toBe(2);
  });

  it("shares one refresh between requests refused together", async () => {
    const { impl, count } = scriptedFetch({
      "/api/v1/vehicles": [[401, { error: "unauthorized" }], [401, { error: "unauthorized" }], [200, [vehicle]]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    const [first, second] = await Promise.all([api.vehicles(), api.vehicles()]);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(1);
    expect(count(REFRESH)).toBe(1);
  });

  it("replays a write with its body and the new CSRF token", async () => {
    const { impl, calls } = scriptedFetch({
      "/api/v1/me": [[200, { username: "jean", admin: true, sudo: false, last_vehicle: null, csrf: "old" }]],
      "/api/v1/vehicles/1/charges/7": [[401, { error: "unauthorized" }], [204, null]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.me();
    await api.editCharge(1, 7, { cost: 6.3, note: null });
    const patches = calls.filter((call) => call.request.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[0]?.request.headers.get("x-csrf-token")).toBe("old");
    expect(patches[1]?.request.headers.get("x-csrf-token")).toBe("fresh");
    expect(await patches[1]?.request.json()).toEqual({ cost: 6.3, note: null });
  });

  it("also refreshes for raw requests", async () => {
    const { impl, count } = scriptedFetch({
      "/api/v1/anything": [[401, { error: "unauthorized" }], [200, {}]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    const response = await api.raw.fetch(new Request(`${base}/api/v1/anything`));
    expect(response.status).toBe(200);
    expect(count(REFRESH)).toBe(1);
  });

  it("tries again on a later expiry", async () => {
    const { impl, count } = scriptedFetch({
      "/api/v1/vehicles": [[401, { error: "unauthorized" }], [200, [vehicle]], [401, { error: "unauthorized" }], [200, [vehicle]]],
      [REFRESH]: [[200, { csrf: "fresh" }]],
    });
    const api = createApi({ fetch: impl, baseUrl: base });
    await api.vehicles();
    await api.vehicles();
    expect(count(REFRESH)).toBe(2);
  });
});

describe("minorWarning", () => {
  it("is silent when the logger has the minor Tailsa needs or more", () => {
    expect(minorWarning({ server_version: "0.3.0", api_minor: 2 }, 2)).toBeNull();
    expect(minorWarning({ server_version: "0.3.0", api_minor: 5 }, 2)).toBeNull();
  });

  it("warns when the logger is older than the minor Tailsa needs", () => {
    expect(minorWarning({ server_version: "0.3.0", api_minor: 1 }, 2)).toContain("0.3.0");
  });

  it("reads a logger that predates api_minor as minor 0", () => {
    expect(minorWarning({ server_version: "0.2.0" }, 0)).toBeNull();
    expect(minorWarning({ server_version: "0.2.0" }, 1)).not.toBeNull();
  });
});

describe("reachability", () => {
  function track(api: ReturnType<typeof createApi>) {
    const seen: boolean[] = [];
    const off = api.reachability.subscribe((ok) => seen.push(ok));
    return { seen, off };
  }

  it("is reachable whenever the server answers, even with an error status", async () => {
    const { impl } = fakeFetch({ "/api/v1/info": [200, infoOf()], "/api/v1/me": [401, { error: "unauthorized" }], "/api/v1/vehicles": [500, { error: "x" }] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const { seen } = track(api);
    await api.info();
    await api.me().catch(() => undefined);
    await api.vehicles().catch(() => undefined);
    expect(seen).toEqual([true, true, true]);
  });

  it("is unreachable on a gateway error (the proxy is up, the server is not)", async () => {
    for (const status of [502, 503, 504]) {
      const { impl } = fakeFetch({ "/api/v1/info": [status, { error: "bad gateway" }] });
      const api = createApi({ fetch: impl, baseUrl: base });
      const { seen } = track(api);
      await api.info().catch(() => undefined);
      expect(seen).toEqual([false]);
    }
  });

  it("is unreachable when the request cannot be made", async () => {
    const api = createApi({ fetch: () => Promise.reject(new TypeError("Failed to fetch")), baseUrl: base });
    const { seen } = track(api);
    await expect(api.info()).rejects.toThrow();
    expect(seen).toEqual([false]);
  });

  it("does not count a request the caller aborted", async () => {
    const controller = new AbortController();
    const api = createApi({
      fetch: () => {
        controller.abort();
        return Promise.reject(new DOMException("aborted", "AbortError"));
      },
      baseUrl: base,
    });
    const { seen } = track(api);
    await api.raw.fetch(new Request(base + "/api/v1/info", { signal: controller.signal })).catch(() => undefined);
    expect(seen).toEqual([]);
  });

  it("stops notifying once unsubscribed", async () => {
    const { impl } = fakeFetch({ "/api/v1/info": [200, infoOf()] });
    const api = createApi({ fetch: impl, baseUrl: base });
    const { seen, off } = track(api);
    off();
    await api.info();
    expect(seen).toEqual([]);
  });
});
