import { describe, expect, it } from "vitest";
import { ApiError, AuthRequiredError, compatibility, createApi } from "./client.js";

type Call = { url: string; init: RequestInit | undefined; request: Request };

function fakeFetch(responses: Record<string, [number, unknown]>) {
  const calls: Call[] = [];
  const impl = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(String(input), init);
    const url = new URL(request.url);
    calls.push({ url: url.pathname + url.search, init, request });
    const [status, body] = responses[url.pathname] ?? [404, { error: "not found" }];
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
