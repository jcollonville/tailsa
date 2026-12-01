import { describe, expect, it } from "vitest";
import { ApiError, AuthRequiredError, compatibility, createApi, refusalMessage } from "./client.js";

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

  it("keeps the 403 status so screens can say what is missing", async () => {
    const { impl } = fakeFetch({ "/api/v1/vehicles/1/delete": [403, { error: "sudo required" }] });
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
    expect(compatibility({ api_version: 1, server_version: "0.1.0", server_revision: "abc", web: null }, 1)).toEqual({
      ok: true,
    });
  });

  it("explains a mismatch in French", () => {
    const result = compatibility({ api_version: 2, server_version: "0.3.0", server_revision: "abc", web: null }, 1);
    expect(result.ok).toBe(false);
    expect(result.ok ? "" : result.message).toContain("version 2");
  });
});
