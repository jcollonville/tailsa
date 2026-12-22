// @vitest-environment node
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";

const source = readFileSync(new URL("../sw/service-worker.js", import.meta.url), "utf8");

type Handler = (event: FakeEvent) => void;
interface FakeEvent {
  request?: Request;
  waitUntil: (work: Promise<unknown>) => void;
  respondWith: (response: Promise<Response> | Response) => void;
}
type Fetch = (input: Request | string) => Promise<Response>;

const pathOf = (input: Request | string) => {
  const url = new URL(typeof input === "string" ? input : input.url, "https://tailsa.test");
  return url.pathname + url.search;
};

/** A tiny CacheStorage: named caches keyed by URL path. */
function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  let network: Fetch = () => Promise.reject(new TypeError("offline"));
  const open = (name: string) => {
    let store = stores.get(name);
    if (store === undefined) {
      store = new Map();
      stores.set(name, store);
    }
    const mine = store;
    return Promise.resolve({
      match: (input: Request | string) => Promise.resolve(mine.get(pathOf(input))?.clone()),
      put: (input: Request | string, response: Response) => {
        mine.set(pathOf(input), response);
        return Promise.resolve();
      },
      addAll: async (inputs: (Request | string)[]) => {
        for (const input of inputs) mine.set(pathOf(input), await network(input));
      },
    });
  };
  return {
    stores,
    setFetch: (impl: Fetch) => {
      network = impl;
    },
    fetch: (input: Request | string) => network(input),
    api: {
      open,
      keys: () => Promise.resolve([...stores.keys()]),
      delete: (name: string) => Promise.resolve(stores.delete(name)),
      match: (input: Request | string) => {
        for (const store of stores.values()) {
          const hit = store.get(pathOf(input));
          if (hit !== undefined) return Promise.resolve(hit.clone());
        }
        return Promise.resolve(undefined);
      },
    },
  };
}

function load(cacheName = "tailsa-1-new", assets: string[] = ["/assets/index-AAA.js", "/assets/index-BBB.css"]) {
  const env = fakeCaches();
  const handlers = new Map<string, Handler>();
  const scope = {
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    location: { origin: "https://tailsa.test" },
    skipWaiting: vi.fn(() => Promise.resolve()),
    clients: { claim: vi.fn(() => Promise.resolve()) },
  };
  const code = source.replace('const CACHE = "__TAILSA_CACHE__";', `const CACHE = "${cacheName}";`).replace("/*__TAILSA_PRECACHE__*/ []", JSON.stringify(assets));
  // In a worker a relative URL resolves against its scope.
  class ScopedRequest extends Request {
    constructor(input: string | Request, init?: RequestInit) {
      super(typeof input === "string" ? new URL(input, "https://tailsa.test").href : input, init);
    }
  }
  runInNewContext(code, { self: scope, caches: env.api, fetch: env.fetch, URL, Request: ScopedRequest, Response });

  function dispatch(type: string, request?: Request) {
    const waits: Promise<unknown>[] = [];
    let answer: Promise<Response> | Response | undefined;
    const event: FakeEvent = {
      ...(request === undefined ? {} : { request }),
      waitUntil: (work) => waits.push(work),
      respondWith: (response) => {
        answer = response;
      },
    };
    handlers.get(type)?.(event);
    return { answer: answer === undefined ? undefined : Promise.resolve(answer), done: () => Promise.all(waits).then(() => undefined) };
  }
  const navigate = (path: string) => {
    const request = new Request(`https://tailsa.test${path}`);
    Object.defineProperty(request, "mode", { value: "navigate" });
    return dispatch("fetch", request);
  };
  return { env, scope, dispatch, navigate };
}

const page = (body: string) => new Response(body, { status: 200, headers: { "content-type": "text/html" } });
const text = async (response: Promise<Response> | undefined) => (await response)?.text();

describe("service worker install", () => {
  it("precaches the shell, the manifest, the icons and the entry files of the build, bypassing the HTTP cache", async () => {
    const { env, dispatch } = load();
    const requested: string[] = [];
    const policies = new Set<string>();
    env.setFetch((input) => {
      requested.push(pathOf(input));
      if (input instanceof Request) policies.add(input.cache);
      return Promise.resolve(new Response("x"));
    });
    await dispatch("install").done();
    expect(requested).toEqual(expect.arrayContaining(["/", "/manifest.webmanifest", "/icons/icon-192.png", "/assets/index-AAA.js", "/assets/index-BBB.css"]));
    expect([...policies]).toEqual(["reload"]);
    expect([...(env.stores.get("tailsa-1-new")?.keys() ?? [])]).toContain("/assets/index-AAA.js");
  });
});

describe("service worker navigation", () => {
  it("opens the cached shell at once, without waiting for a slow network", async () => {
    const { env, navigate } = load();
    await (await env.api.open("tailsa-1-new")).put("/", page("cached shell"));
    env.setFetch(() => new Promise<Response>(() => undefined));
    expect(await text(navigate("/v/1").answer)).toBe("cached shell");
  });

  it("refreshes the cached shell in the background for the next open", async () => {
    const { env, navigate } = load();
    const cache = await env.api.open("tailsa-1-new");
    await cache.put("/", page("old shell"));
    env.setFetch(() => Promise.resolve(page("new shell")));
    const nav = navigate("/");
    expect(await text(nav.answer)).toBe("old shell");
    await nav.done();
    expect(await (await cache.match("/"))?.text()).toBe("new shell");
  });

  it("keeps the cached shell when the background refresh fails or returns an error page", async () => {
    const { env, navigate } = load();
    const cache = await env.api.open("tailsa-1-new");
    await cache.put("/", page("old shell"));
    env.setFetch(() => Promise.reject(new TypeError("offline")));
    await navigate("/").done();
    env.setFetch(() => Promise.resolve(new Response("down", { status: 502 })));
    await navigate("/").done();
    expect(await (await cache.match("/"))?.text()).toBe("old shell");
  });

  it("goes to the network on a first visit, and fails cleanly when that is offline too", async () => {
    const online = load();
    online.env.setFetch(() => Promise.resolve(page("from network")));
    expect(await text(online.navigate("/").answer)).toBe("from network");
    const offline = load();
    offline.env.setFetch(() => Promise.reject(new TypeError("offline")));
    expect((await offline.navigate("/").answer)?.type).toBe("error");
  });

  it("leaves version.json to the network so a new build can be detected", () => {
    const { dispatch } = load();
    expect(dispatch("fetch", new Request("https://tailsa.test/version.json")).answer).toBeUndefined();
  });

  it("leaves server routes alone: API, auth, tiles, exports", () => {
    const { dispatch } = load();
    for (const path of ["/api/v1/me", "/auth/callback", "/tiles/1/2/3.pbf", "/v/1/car.png", "/system/backup", "/.well-known/x"]) {
      const request = new Request(`https://tailsa.test${path}`);
      Object.defineProperty(request, "mode", { value: "navigate" });
      expect(dispatch("fetch", request).answer, path).toBeUndefined();
    }
  });
});

describe("service worker assets and updates", () => {
  it("serves hashed assets from the cache first", async () => {
    const { env, dispatch } = load();
    await (await env.api.open("tailsa-1-new")).put("/assets/index-AAA.js", new Response("cached js"));
    env.setFetch(() => Promise.reject(new TypeError("offline")));
    expect(await text(dispatch("fetch", new Request("https://tailsa.test/assets/index-AAA.js")).answer)).toBe("cached js");
  });

  it("deletes the caches of older releases and no others", async () => {
    const { env, scope, dispatch } = load("tailsa-1-new");
    await env.api.open("tailsa-1-old");
    await env.api.open("tailsa-1-new");
    await env.api.open("somebody-else");
    await dispatch("activate").done();
    expect([...env.stores.keys()].sort()).toEqual(["somebody-else", "tailsa-1-new"]);
    expect(scope.clients.claim).toHaveBeenCalled();
  });
});

const png = (body: string) => new Response(body, { status: 200, headers: { "content-type": "image/png" } });
const carUrl = (id = 1, query = "?v=abc") => `https://tailsa.test/api/v1/vehicles/${String(id)}/car.png${query}`;

describe("service worker car images", () => {
  it("keeps the car image the app displayed, in its own cache", async () => {
    const { env, dispatch } = load();
    env.setFetch(() => Promise.resolve(png("car-v1")));
    const first = dispatch("fetch", new Request(carUrl()));
    expect(await text(first.answer)).toBe("car-v1");
    await first.done();
    expect([...(env.stores.get("tailsa-car-images")?.keys() ?? [])]).toEqual(["/api/v1/vehicles/1/car.png?v=abc"]);
  });

  it("shows the cached car image when the device is offline or the server is down", async () => {
    const { env, dispatch } = load();
    env.setFetch(() => Promise.resolve(png("car-v1")));
    const warm = dispatch("fetch", new Request(carUrl()));
    await warm.answer;
    await warm.done();
    env.setFetch(() => Promise.reject(new TypeError("offline")));
    expect(await text(dispatch("fetch", new Request(carUrl())).answer)).toBe("car-v1");
    env.setFetch(() => Promise.resolve(new Response("bad gateway", { status: 502 })));
    const down = dispatch("fetch", new Request(carUrl()));
    expect(await text(down.answer)).toBe("car-v1");
    await down.done();
    expect(await (await (await env.api.open("tailsa-car-images")).match(carUrl()))?.text()).toBe("car-v1");
  });

  it("serves the cached image at once and refreshes it behind for the next time", async () => {
    const { env, dispatch } = load();
    env.setFetch(() => Promise.resolve(png("car-v1")));
    const warm = dispatch("fetch", new Request(carUrl()));
    await warm.answer;
    await warm.done();
    env.setFetch(() => Promise.resolve(png("car-v2")));
    const again = dispatch("fetch", new Request(carUrl()));
    expect(await text(again.answer)).toBe("car-v1");
    await again.done();
    expect(await (await (await env.api.open("tailsa-car-images")).match(carUrl()))?.text()).toBe("car-v2");
  });

  it("does not keep an error answer, and fails cleanly when nothing was cached", async () => {
    const { env, dispatch } = load();
    env.setFetch(() => Promise.resolve(new Response("nope", { status: 404, headers: { "content-type": "application/json" } })));
    expect((await dispatch("fetch", new Request(carUrl())).answer)?.status).toBe(404);
    expect(env.stores.get("tailsa-car-images")?.size ?? 0).toBe(0);
    env.setFetch(() => Promise.reject(new TypeError("offline")));
    expect((await dispatch("fetch", new Request(carUrl())).answer)?.type).toBe("error");
  });

  it("keeps each car and each wheel preview apart, and still leaves the other API routes and tiles alone", async () => {
    const { env, dispatch } = load();
    env.setFetch((input) => Promise.resolve(png(`img ${pathOf(input)}${typeof input === "string" ? "" : new URL(input.url).search}`)));
    await dispatch("fetch", new Request(carUrl(1))).answer;
    await dispatch("fetch", new Request(carUrl(2))).answer;
    await dispatch("fetch", new Request(carUrl(1, "?wheel=w2"))).answer;
    expect(env.stores.get("tailsa-car-images")?.size).toBe(3);
    for (const path of ["/api/v1/vehicles/1/summary", "/tiles/p/styles/positron", "/v/1/export.png"]) {
      expect(dispatch("fetch", new Request(`https://tailsa.test${path}`)).answer, path).toBeUndefined();
    }
  });

  it("keeps the car images across a release, and lets the page delete them", async () => {
    const { env, dispatch } = load("tailsa-1-new");
    await env.api.open("tailsa-car-images");
    await env.api.open("tailsa-1-new");
    await env.api.open("tailsa-1-old");
    await dispatch("activate").done();
    expect([...env.stores.keys()].sort()).toEqual(["tailsa-1-new", "tailsa-car-images"]);
  });
});
