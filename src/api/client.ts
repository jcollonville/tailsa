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
export type DriveRow = Schemas["DriveListRow"];
export type ChargeRow = Schemas["ChargeListRow"];
export type DriveList = Schemas["DriveListJson"];
export type ChargeList = Schemas["ChargeListJson"];
export type ListCursor = Schemas["ListCursorJson"];
export type Fact = Schemas["FactJson"];
export type SplitCandidate = Schemas["SplitCandidateJson"];
export type Quality = Schemas["QualityJson"];
export type Wheels = Schemas["WheelsJson"];
export type Settings = Schemas["SettingsJson"];
export type EditableSetting = Schemas["EditableSettingJson"];
export type SystemInfo = Schemas["SystemJson"];
export type Connection = Schemas["ConnectionJson"];
export type GuideStep = Schemas["GuideStepJson"];
export type DriveEdit = Schemas["DriveEditJson"];
export type ChargeEdit = Schemas["ChargeEditJson"];
export type ManualCharge = Schemas["ManualChargeJson"];
export type Session = Schemas["SessionJson"];
export type SignIn = Schemas["SignInJson"];
export type Security = Schemas["SecurityJson"];
export type TotpSecret = Schemas["TotpSecretJson"];
export type NewToken = Schemas["NewTokenJson"];
export type NewUser = Schemas["NewUserJson"];
export type AccessChange = Schemas["AccessChangeJson"];
export type VehicleListQuery = NonNullable<paths["/api/v1/vehicles/{id}/drives"]["get"]["parameters"]["query"]>;

type ListQuery = NonNullable<paths["/api/v1/drives"]["get"]["parameters"]["query"]>;

/** No signed-in session, and no remembered device to renew it: send the user to the console login. */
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

/** Server refusals (422) are short English sentences; show them in French. */
const REFUSALS: [RegExp, string][] = [
  [/^an open drive cannot be edited$/, "Un trajet en cours ne peut pas être modifié."],
  [/^drive cannot be edited$/, "Ce trajet ne peut plus être modifié."],
  [/^drive cannot be split$/, "Ce trajet ne peut pas être découpé."],
  [/^split time must be inside the drive$/, "L'heure de découpe doit être comprise entre le début et la fin du trajet."],
  [/^choose two drives$/, "Choisissez deux trajets différents."],
  [/^drives are not consecutive$/, "Ces deux trajets ne se suivent pas : rien n'a été fusionné."],
  [/^only closed drives can be merged$/, "Seuls des trajets terminés peuvent être fusionnés."],
  [/^drive can no longer be restored$/, "Ce trajet ne peut plus être restauré."],
  [/^drive cannot be deleted$/, "Ce trajet ne peut pas être supprimé."],
  [/^drive could not be recomputed$/, "Ce trajet n'a pas pu être recalculé."],
  [/^drive was not found$/, "Ce trajet n'existe plus."],
  [/^charge end must be after the start$/, "La fin de la charge doit être après son début."],
  [/^charge cannot be edited$/, "Cette charge ne peut plus être modifiée."],
  [/^charge cannot be deleted$/, "Cette charge ne peut pas être supprimée."],
  [/^this setting cannot be changed here$/, "Ce réglage ne se modifie pas ici."],
  [/^\S+ must be true or false$/, "Indiquez true ou false."],
  [/^\S+ must be an integer$/, "Indiquez un nombre entier."],
  [/^\S+ must be between (\d+) and (\d+)$/, "Indiquez une valeur entre $1 et $2."],
  [/^\S+ must be a number$/, "Indiquez un nombre."],
  [/^NOMINATIM_URL must be https$/, "L'adresse doit commencer par https://."],
  [/^NOMINATIM_URL is invalid$/, "Cette adresse n'est pas valide."],
];

/** French text for a refused write; French server messages pass through unchanged. */
export function refusalMessage(text: string): string {
  for (const [pattern, french] of REFUSALS) {
    if (pattern.test(text)) return text.replace(pattern, french);
  }
  return /^[\p{Lu}][^]*[.!]$/u.test(text) && /[àâçéèêëîïôûùüÿœ]|\b(le|la|les|un|une|des|du)\b/i.test(text)
    ? text
    : "Le serveur a refusé cette modification.";
}

export interface ApiOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** Trades the remembered-device cookie (HttpOnly, never visible here) for a new session. */
const REFRESH_PATH = "/api/v1/auth/refresh";

/**
 * Wraps `fetch`: a 401 triggers one refresh shared by every request refused
 * meanwhile, then replays the request once. A second 401, or a failed refresh,
 * is returned as is (the caller then shows the login). The refresh itself is
 * never retried, so there is no loop.
 */
function withRefresh(
  fetchImpl: typeof fetch,
  baseUrl: string,
  csrf: { get(): string | undefined; set(value: string): void },
): (request: Request) => Promise<Response> {
  let pending: Promise<boolean> | undefined;
  const refresh = (): Promise<boolean> => {
    pending ??= (async () => {
      try {
        const response = await fetchImpl(
          new Request(`${baseUrl}${REFRESH_PATH}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "x-tailsa-refresh": "1" },
          }),
        );
        if (!response.ok) return false;
        const body: unknown = await response.json().catch(() => undefined);
        if (typeof body === "object" && body !== null && "csrf" in body && typeof body.csrf === "string") {
          csrf.set(body.csrf);
        }
        return true;
      } catch {
        return false;
      }
    })().finally(() => {
      pending = undefined;
    });
    return pending;
  };
  return async (request: Request) => {
    const replay = request.clone();
    const response = await fetchImpl(request);
    if (response.status !== 401 || new URL(request.url, "http://local").pathname === REFRESH_PATH) return response;
    if (!(await refresh())) return response;
    const token = csrf.get();
    if (!SAFE.has(replay.method) && token !== undefined) replay.headers.set("x-csrf-token", token);
    return fetchImpl(replay);
  };
}

function refused(error: unknown): never {
  if (error instanceof ApiError && error.status === 422) throw new ApiError(422, refusalMessage(error.message));
  throw error;
}

/**
 * Same-origin JSON API client. The browser session cookie authenticates; no token is stored.
 * An expired session is renewed once through the remembered-device cookie, if any.
 */
export function createApi(options: ApiOptions = {}) {
  let csrf: string | undefined;
  const csrfMiddleware: Middleware = {
    onRequest({ request }) {
      if (!SAFE.has(request.method) && csrf !== undefined) request.headers.set("x-csrf-token", csrf);
      return request;
    },
  };
  const baseUrl = options.baseUrl ?? "";
  const fetchImpl = withRefresh(options.fetch ?? globalThis.fetch.bind(globalThis), baseUrl, {
    get: () => csrf,
    set: (value) => {
      csrf = value;
    },
  });
  const client = createClient<paths>({
    baseUrl,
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

  /** For writes that answer 204 or 201: only the status matters. */
  async function done(promise: Promise<{ error?: unknown; response: Response }>): Promise<void> {
    const { error, response } = await promise;
    if (response.status === 401) throw new AuthRequiredError();
    if (!response.ok) {
      const text =
        typeof error === "object" && error !== null && "error" in error ? String(error.error) : response.statusText;
      throw new ApiError(response.status, response.status === 422 ? refusalMessage(text) : text);
    }
  }

  const id = (value: number) => ({ params: { path: { id: value } } });
  const ofDrive = (vehicle: number, drive: number) => ({ params: { path: { id: vehicle, drive } } });
  const ofCharge = (vehicle: number, charge: number) => ({ params: { path: { id: vehicle, charge } } });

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

    /** Who is signed in (never 401) and the CSRF token, which it keeps for later writes. */
    session: async () => {
      const session = await unwrap(client.GET("/api/v1/session"));
      csrf = session.csrf;
      return session;
    },
    /** Signs in. A wrong password or code is a 422-like ApiError(401) with a French message. */
    signIn: async (body: SignIn) => {
      const { data, error, response } = await client.POST("/api/v1/session", { body });
      if (data !== undefined) {
        csrf = data.csrf;
        return data;
      }
      const message = (error as { error?: string } | undefined)?.error ?? response.statusText;
      if (response.status === 401 || response.status === 429) throw new ApiError(422, message);
      throw new ApiError(response.status, message);
    },
    signOut: () => done(client.POST("/api/v1/session/logout")),
    security: () => unwrap(client.GET("/api/v1/security")),
    changePassword: (current: string, password: string, confirm: string) =>
      done(client.POST("/api/v1/security/password", { body: { current, password, confirm } })),
    startTotp: (reset = false) => unwrap(client.POST("/api/v1/security/totp", { body: { reset } })).catch(refused),
    confirmTotp: (code: string) =>
      unwrap(client.POST("/api/v1/security/totp/confirm", { body: { code } })).catch(refused),
    sudo: (password: string) => done(client.POST("/api/v1/security/sudo", { body: { password } })),
    passkeyStart: () => unwrap(client.POST("/api/v1/security/passkeys/start")).catch(refused) as Promise<unknown>,
    passkeyFinish: (credential: unknown) =>
      done(client.POST("/api/v1/security/passkeys/finish", { body: credential as Record<string, never> })),
    revokeDevice: (family: string) =>
      done(client.POST("/api/v1/security/devices/{family}/revoke", { params: { path: { family } } })),
    revokeSession: (session: string) =>
      done(client.POST("/api/v1/security/sessions/{id}/revoke", { params: { path: { id: session } } })),
    createToken: (body: NewToken) => unwrap(client.POST("/api/v1/security/tokens", { body })).catch(refused),
    revokeToken: (token: number) => done(client.POST("/api/v1/security/tokens/{id}/revoke", id(token))),
    createUser: (body: NewUser) => done(client.POST("/api/v1/security/users", { body })),
    setAccess: (body: AccessChange) => done(client.POST("/api/v1/security/access", { body })),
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

    driveList: (vehicle: number, query: VehicleListQuery) =>
      unwrap(client.GET("/api/v1/vehicles/{id}/drives", { params: { path: { id: vehicle }, query } })),
    chargeList: (vehicle: number, query: VehicleListQuery) =>
      unwrap(client.GET("/api/v1/vehicles/{id}/charges", { params: { path: { id: vehicle }, query } })),
    splitCandidates: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/drives/split-candidates", id(vehicle))),
    quality: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/stats/quality", id(vehicle))),

    editDrive: (vehicle: number, drive: number, body: DriveEdit) =>
      done(client.PATCH("/api/v1/vehicles/{id}/drives/{drive}", { ...ofDrive(vehicle, drive), body })),
    recomputeDrive: (vehicle: number, drive: number) =>
      done(client.POST("/api/v1/vehicles/{id}/drives/{drive}/recompute", ofDrive(vehicle, drive))),
    splitDrive: (vehicle: number, drive: number, at: string) =>
      unwrap(
        client.POST("/api/v1/vehicles/{id}/drives/{drive}/split", { ...ofDrive(vehicle, drive), body: { at } }),
      ).catch(refused) as Promise<Schemas["CreatedJson"]>,
    mergeDrives: (vehicle: number, drive: number, other: number) =>
      done(client.POST("/api/v1/vehicles/{id}/drives/{drive}/merge", { ...ofDrive(vehicle, drive), body: { other } })),
    trashDrive: (vehicle: number, drive: number) =>
      done(client.POST("/api/v1/vehicles/{id}/drives/{drive}/trash", ofDrive(vehicle, drive))),
    restoreDrive: (vehicle: number, drive: number) =>
      done(client.POST("/api/v1/vehicles/{id}/drives/{drive}/restore", ofDrive(vehicle, drive))),
    purgeDrive: (vehicle: number, drive: number, positions: "detach" | "delete") =>
      done(
        client.POST("/api/v1/vehicles/{id}/drives/{drive}/purge", {
          ...ofDrive(vehicle, drive),
          body: { confirm_id: drive, positions },
        }),
      ),
    addCharge: (vehicle: number, body: ManualCharge) =>
      unwrap(client.POST("/api/v1/vehicles/{id}/charges", { ...id(vehicle), body })).catch(refused),
    editCharge: (vehicle: number, charge: number, body: ChargeEdit) =>
      done(client.PATCH("/api/v1/vehicles/{id}/charges/{charge}", { ...ofCharge(vehicle, charge), body })),
    trashCharge: (vehicle: number, charge: number) =>
      done(client.POST("/api/v1/vehicles/{id}/charges/{charge}/trash", ofCharge(vehicle, charge))),
    recomputeVehicle: (vehicle: number) =>
      unwrap(client.POST("/api/v1/vehicles/{id}/recompute", id(vehicle))).catch(refused),

    wheels: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/wheels", id(vehicle))),
    /** `null` goes back to Automatique. Answers with the preference as stored. */
    saveWheel: (vehicle: number, wheel: string | null) =>
      unwrap(client.PUT("/api/v1/vehicles/{id}/wheels", { ...id(vehicle), body: { wheel } })).catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 400) {
          throw new ApiError(422, "Ces jantes ne sont pas proposées pour cette voiture.");
        }
        throw error;
      }),
    settings: () => unwrap(client.GET("/api/v1/settings")),
    saveSetting: (key: string, value: string, vehicle: number | null) =>
      done(
        client.PUT("/api/v1/settings/{key}", {
          params: { path: { key } },
          body: vehicle === null ? { value } : { value, vehicle_id: vehicle },
        }),
      ),
    system: () => unwrap(client.GET("/api/v1/system")),
    resumeFleet: () => done(client.POST("/api/v1/system/fleet/resume")),
    addAccount: (label: string) => done(client.POST("/api/v1/accounts", { body: { label } })),
    disconnectAccount: (account: number) => done(client.POST("/api/v1/accounts/{id}/disconnect", id(account))),
    connection: (vehicle: number | null) =>
      unwrap(client.GET("/api/v1/connection", { params: { query: vehicle === null ? {} : { vehicle_id: vehicle } } })),
    registerPartner: () => done(client.POST("/api/v1/connection/partner")),
    resendTelemetry: () => done(client.POST("/api/v1/connection/telemetry")),
    refreshFleet: () => done(client.POST("/api/v1/connection/refresh")),
    disconnectFleet: (confirm: string) => done(client.POST("/api/v1/connection/disconnect", { body: { confirm } })),
    deleteVehicle: (vehicle: number, confirm: string) =>
      done(client.POST("/api/v1/vehicles/{id}/delete", { ...id(vehicle), body: { confirm } })),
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
