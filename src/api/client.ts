import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema.js";

export type Schemas = components["schemas"];
export type Info = Schemas["InfoJson"];
export type Me = Schemas["MeJson"];
export type Vehicle = Schemas["VehicleJson"];
export type Summary = Schemas["SummaryJson"];
export type Drive = Schemas["DriveJson"];
export type DriveDetail = Schemas["DriveDetail"];
export type Charge = Schemas["ChargeJson"];
export type ChargeDetail = Schemas["ChargeDetail"];
export type SeriesResponse = Schemas["SeriesResponse"];
export type Bucket = Schemas["Bucket"];
export type TempBin = Schemas["TempBin"];
export type Stats = Schemas["StatsJson"];
export type Period = "week" | "month" | "year";

type ListQuery = NonNullable<paths["/api/v1/drives"]["get"]["parameters"]["query"]>;

/** No signed-in session (or setup unfinished): send the user to the console login. */
export class AuthRequiredError extends Error {
  constructor() {
    super("Connexion requise");
    this.name = "AuthRequiredError";
  }
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

export interface ApiOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Same-origin JSON API client. The browser session cookie authenticates; no token is stored. */
export function createApi(options: ApiOptions = {}) {
  let csrf: string | undefined;
  const csrfMiddleware: Middleware = {
    onRequest({ request }) {
      if (!SAFE.has(request.method) && csrf !== undefined) request.headers.set("x-csrf-token", csrf);
      return request;
    },
  };
  const fetchImpl = options.fetch ?? globalThis.fetch.bind(globalThis);
  const client = createClient<paths>({
    baseUrl: options.baseUrl ?? "",
    credentials: "same-origin",
    fetch: fetchImpl,
  });
  client.use(csrfMiddleware);

  async function unwrap<T>(promise: Promise<{ data?: T; error?: unknown; response: Response }>): Promise<T> {
    const { data, error, response } = await promise;
    if (response.status === 401) throw new AuthRequiredError();
    if (error !== undefined || data === undefined) {
      const message =
        typeof error === "object" && error !== null && "error" in error ? String(error.error) : response.statusText;
      throw new ApiError(response.status, message);
    }
    return data;
  }

  const id = (value: number) => ({ params: { path: { id: value } } });

  return {
    /** Lower-level access for routes added later (mutations go through the CSRF middleware). */
    raw: {
      client,
      fetch: (request: Request) => {
        if (!SAFE.has(request.method) && csrf !== undefined) request.headers.set("x-csrf-token", csrf);
        return fetchImpl(request);
      },
    },
    info: () => unwrap(client.GET("/api/v1/info")),
    me: async () => {
      const me = await unwrap(client.GET("/api/v1/me"));
      csrf = me.csrf;
      return me;
    },
    vehicles: () => unwrap(client.GET("/api/v1/vehicles")),
    summary: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/summary", id(vehicle))),
    state: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/state", id(vehicle))),
    drives: (query: ListQuery) => unwrap(client.GET("/api/v1/drives", { params: { query } })),
    drive: (drive: number, maxPoints = 600) =>
      unwrap(client.GET("/api/v1/drives/{id}", { params: { path: { id: drive }, query: { max_points: maxPoints } } })),
    charges: (query: ListQuery) => unwrap(client.GET("/api/v1/charges", { params: { query } })),
    charge: (charge: number) => unwrap(client.GET("/api/v1/charges/{id}", id(charge))),
    series: (vehicle: number, period: Period, count: number) =>
      unwrap(
        client.GET("/api/v1/vehicles/{id}/stats/series", {
          params: { path: { id: vehicle }, query: { period, count } },
        }),
      ),
    temperatureBins: (vehicle: number, period: Period, count: number) =>
      unwrap(
        client.GET("/api/v1/vehicles/{id}/stats/consumption_by_temp", {
          params: { path: { id: vehicle }, query: { period, count } },
        }),
      ),
    stats: (query: { vehicle_id: number; from?: string; to?: string }) =>
      unwrap(client.GET("/api/v1/stats", { params: { query } })),
  };
}

export type Api = ReturnType<typeof createApi>;

export type Compatibility = { ok: true } | { ok: false; message: string };

/** Startup check: the server must speak the API major version this build was compiled for. */
export function compatibility(info: Info, expected: number): Compatibility {
  if (info.api_version === expected) return { ok: true };
  return {
    ok: false,
    message: `Le serveur (${info.server_version}) parle la version ${info.api_version} de l'API, Tailsa attend la version ${expected}. Rechargez la page ; si le message reste, l'image du serveur et celle de Tailsa ne correspondent pas.`,
  };
}
