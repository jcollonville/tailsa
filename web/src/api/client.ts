import createClient, { type Middleware } from "openapi-fetch";
import type { components, paths } from "./schema.js";
import { t } from "../i18n/i18n.js";
import { API_VERSION } from "./version.js";
import { freshReads } from "../app/fresh.js";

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
export type RecentDrive = Schemas["RecentDriveJson"];
export type RecentCharge = Schemas["RecentChargeJson"];
export type Month = Schemas["MonthJson"];
export type Schedule = Schemas["Schedule"];
export type Notice = Schemas["NoticeJson"];
export type DriveTotals = Schemas["DriveTotalsJson"];
export type ChargeTotals = Schemas["ChargeTotalsJson"];
export type WheelOption = Schemas["WheelOptionJson"];
export type CarLine = Schemas["CarLineJson"];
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
export type Location = Schemas["LocationJson"];
export type Controls = Schemas["ControlsJson"];
export type CommandName = Schemas["CommandName"];
export type WakeStatus = Schemas["WakeStatus"];
export type UserChange = Schemas["UserChangeJson"];
export type User = Schemas["UserJson"];
export type Needs = Schemas["Needs"];
export type SetupForm = Schemas["SetupForm"];
export type VehicleListQuery = NonNullable<paths["/api/v1/vehicles/{id}/drives"]["get"]["parameters"]["query"]>;

type ListQuery = NonNullable<paths["/api/v1/drives"]["get"]["parameters"]["query"]>;

/**
 * Whether the UI must treat TOTP as required. Older servers omit `totp_required`;
 * missing means required (production behaviour).
 */
export function totpRequired(session: { totp_required?: boolean } | null | undefined): boolean {
  return session?.totp_required !== false;
}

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

/**
 * Server refusals (422, and 429 for too many wrong passwords) are short English sentences;
 * show them in the user's language.
 */
const REFUSALS: [RegExp, (match: RegExpExecArray) => string][] = [
  [/^an open drive cannot be edited$/, () => t("refusal.openDrive")],
  [/^drive cannot be edited$/, () => t("refusal.driveEdit")],
  [/^drive cannot be split$/, () => t("refusal.driveSplit")],
  [/^split time must be inside the drive$/, () => t("refusal.splitInside")],
  [/^choose two drives$/, () => t("refusal.twoDrives")],
  [/^drives are not consecutive$/, () => t("refusal.notConsecutive")],
  [/^only closed drives can be merged$/, () => t("refusal.closedOnly")],
  [/^drive can no longer be restored$/, () => t("refusal.noRestore")],
  [/^drive cannot be deleted$/, () => t("refusal.driveDelete")],
  [/^drive could not be recomputed$/, () => t("refusal.driveRecompute")],
  [/^drive was not found$/, () => t("refusal.driveGone")],
  [/^charge end must be after the start$/, () => t("refusal.chargeEnd")],
  [/^charge cannot be edited$/, () => t("refusal.chargeEdit")],
  [/^charge cannot be deleted$/, () => t("refusal.chargeDelete")],
  [/^this setting cannot be changed here$/, () => t("refusal.settingHere")],
  [/^invalid credentials or code$/, () => t("refusal.credentials")],
  [/^too many attempts$/, () => t("refusal.tooMany")],
  [/^passwords do not match$/, () => t("refusal.mismatch")],
  [/^password must have at least 12 characters$/, () => t("refusal.short")],
  [/^password is too long$/, () => t("refusal.long")],
  [/^current password is incorrect$/, () => t("refusal.current")],
  [/^change the password first$/, () => t("refusal.changeFirst")],
  [/^two-factor authentication is already on; confirm your password to replace it$/, () => t("refusal.totpOn")],
  [/^confirm your password$/, () => t("refusal.confirmPassword")],
  [/^incorrect code$/, () => t("refusal.code")],
  [/^the secret has expired$/, () => t("refusal.secretExpired")],
  [/^incorrect password$/, () => t("refusal.password")],
  [/^token name is required \(80 characters at most\)$/, () => t("refusal.tokenName")],
  [/^unknown scope$/, () => t("refusal.scope")],
  [/^user name is required \(64 characters at most\)$/, () => t("refusal.userName")],
  [/^an administrator must register the domain$/, () => t("refusal.adminDomain")],
  [/^domain registration was refused$/, () => t("refusal.domainRefused")],
  [/^telemetry is not enabled$/, () => t("refusal.telemetryOff")],
  [/^the Fleet budget is paused$/, () => t("refusal.budgetPaused")],
  [/^the telemetry certificate is not loaded$/, () => t("refusal.certificate")],
  [/^the Fleet client could not be opened$/, () => t("refusal.fleetClient")],
  [/^the configuration was not sent$/, () => t("refusal.configNotSent")],
  [/^confirm the disconnection$/, () => t("refusal.confirmDisconnect")],
  [/^not all tokens were erased$/, () => t("refusal.tokensLeft")],
  [/^the name does not match$/, () => t("refusal.nameMismatch")],
  [/^deletion failed$/, () => t("refusal.deleteFailed")],
  [/^Fleet refresh was refused$/, () => t("refusal.refreshRefused")],
  [/^resume failed$/, () => t("refusal.resumeFailed")],
  [/^label required$/, () => t("refusal.labelRequired")],
  [/^label too long$/, () => t("refusal.labelLong")],
  [/^\S+ must be true or false$/, () => t("refusal.bool")],
  [/^\S+ must be an integer$/, () => t("refusal.integer")],
  [/^\S+ must be between (\d+) and (\d+)$/, (m) => t("refusal.between", m[1] ?? "", m[2] ?? "")],
  [/^\S+ must be a number$/, () => t("refusal.number")],
  [/^NOMINATIM_URL must be https$/, () => t("refusal.https")],
  [/^NOMINATIM_URL is invalid$/, () => t("refusal.url")],
  [/^wrong setup code; it is shown in the server logs on the setup required line$/, () => t("refusal.setupCode")],
  [/^too many attempts; restart the container for a new code$/, () => t("refusal.setupTooMany")],
  [/^invalid domain name: enter the name only, for example tesla\.example\.com$/, () => t("refusal.setupDomain")],
  [/^choose the region of the Tesla account$/, () => t("refusal.setupRegion")],
  [/^the Tesla application ID and secret are required$/, () => t("refusal.setupTeslaApp")],
  [/^user name: 2 to 64 letters, digits, dots, hyphens or underscores$/, () => t("refusal.setupUsername")],
  [/^password must have at least 12 characters$/, () => t("refusal.short")],
  [/^passwords do not match$/, () => t("refusal.mismatch")],
  [/^could not save: see the server logs$/, () => t("refusal.setupSave")],
  [/^could not create the account: see the server logs$/, () => t("refusal.setupAccount")],
];

/** Text for a refused write. Sentences the server already wrote in French pass through unchanged. */
export function refusalMessage(text: string): string {
  for (const [pattern, message] of REFUSALS) {
    const match = pattern.exec(text);
    if (match !== null) return message(match);
  }
  return /^[\p{Lu}][^]*[.!]$/u.test(text) && /[àâçéèêëîïôûùüÿœ]|\b(le|la|les|un|une|des|du)\b/i.test(text)
    ? text
    : t("refusal.generic");
}

export interface ApiOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

const SAFE = new Set(["GET", "HEAD", "OPTIONS"]);

/** A gateway answering for a server that does not: the server is not reachable. */
const UNREACHABLE = new Set([502, 503, 504]);

/** Whether an HTTP status is a gateway saying the server behind it does not answer. */
export function isGatewayError(status: number): boolean {
  return UNREACHABLE.has(status);
}

export type ReachabilityListener = (ok: boolean) => void;

/**
 * Tells listeners after every request whether the server could be reached: an answer (any
 * status but a gateway error) is yes, a failed request is no. A request the caller aborted says
 * nothing.
 */
function withReachability(
  fetchImpl: (request: Request) => Promise<Response>,
  listeners: ReadonlySet<ReachabilityListener>,
): (request: Request) => Promise<Response> {
  const tell = (ok: boolean) => {
    for (const listener of listeners) listener(ok);
  };
  return async (request) => {
    try {
      const response = await fetchImpl(request);
      tell(!UNREACHABLE.has(response.status));
      return response;
    } catch (error) {
      if (!request.signal.aborted) tell(false);
      throw error;
    }
  };
}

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

/** A 422 refusal, or a 429 lockout shown like one, in the user's language; other statuses as is. */
function refusal(status: number, text: string): ApiError {
  if (status === 422 || status === 429) return new ApiError(422, refusalMessage(text));
  return new ApiError(status, text);
}

/** The file name of an attachment, from its `Content-Disposition` header. */
function attachmentName(response: Response, fallback: string): string {
  const header = response.headers.get("content-disposition") ?? "";
  const name = /filename="([^"/\\]+)"/.exec(header)?.[1];
  return name ?? fallback;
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
  const reachable = new Set<ReachabilityListener>();
  const baseFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  // While a full refresh runs, every read goes to the network and not to the HTTP cache.
  // The cache mode goes in the init: it overrides the Request's own, and openapi-fetch passes
  // its own init as the second argument.
  const networkReads: typeof fetch = (input, init) =>
    freshReads() ? baseFetch(input, { ...init, cache: "no-store" }) : baseFetch(input, init);
  const fetchImpl = withReachability(
    withRefresh(networkReads, baseUrl, {
      get: () => csrf,
      set: (value) => {
        csrf = value;
      },
    }),
    reachable,
  );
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
      throw refusal(response.status, message);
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
      throw refusal(response.status, text);
    }
  }

  const id = (value: number) => ({ params: { path: { id: value } } });
  const ofDrive = (vehicle: number, drive: number) => ({ params: { path: { id: vehicle, drive } } });
  const ofCharge = (vehicle: number, charge: number) => ({ params: { path: { id: vehicle, charge } } });

  return {
    /** Whether the last request reached the server (the shell's connection state listens). */
    reachability: {
      subscribe(listener: ReachabilityListener): () => void {
        reachable.add(listener);
        return () => {
          reachable.delete(listener);
        };
      },
    },
    /** Lower-level access for routes added later (mutations go through the CSRF middleware). */
    raw: {
      client,
      fetch: (request: Request) => {
        if (!SAFE.has(request.method) && csrf !== undefined) request.headers.set("x-csrf-token", csrf);
        return fetchImpl(request);
      },
    },
    info: () => unwrap(client.GET("/api/v1/info")),

    /**
     * First-run wizard status. `null` when the logger is past setup (route missing).
     * Only present while the process waits for Tesla settings and/or the first admin.
     */
    setup: async (): Promise<Needs | null> => {
      const { data, response } = await client.GET("/api/v1/setup");
      if (response.status === 404) return null;
      if (data !== undefined) return data;
      throw new ApiError(response.status, response.statusText || "setup unavailable");
    },
    /** Saves wizard answers; the logger then restarts with the normal API. */
    completeSetup: (body: SetupForm) => done(client.POST("/api/v1/setup", { body })).catch(refused),
    /**
     * Polls `/healthz` until the install process has handed over to the normal logger.
     * During setup the body is `setup`; afterwards it is `ok`.
     */
    waitUntilReady: async (options?: { signal?: AbortSignal; timeoutMs?: number }) => {
      const timeoutMs = options?.timeoutMs ?? 60_000;
      const started = Date.now();
      while (Date.now() - started < timeoutMs) {
        if (options?.signal?.aborted) throw new ApiError(0, t("common.errOffline"));
        try {
          const response = await fetchImpl(new Request(`${baseUrl}/healthz`, { credentials: "same-origin" }));
          const text = (await response.text()).trim();
          if (response.ok && text !== "setup") return;
        } catch {
          // Restart gap: keep polling.
        }
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      throw new ApiError(0, t("install.restartTimeout"));
    },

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
      if (response.status === 401 || response.status === 429) throw new ApiError(422, refusalMessage(message));
      throw new ApiError(response.status, message);
    },
    signOut: () => done(client.POST("/api/v1/session/logout")),
    security: () => unwrap(client.GET("/api/v1/security")),
    changePassword: (current: string, password: string, confirm: string) =>
      done(client.POST("/api/v1/security/password", { body: { current, password, confirm } })),
    /** Starts enrolling an authenticator; replacing an active one (`reset`) needs the password. */
    startTotp: (reset = false, currentPassword?: string) =>
      unwrap(
        client.POST("/api/v1/security/totp", {
          body: currentPassword === undefined ? { reset } : { reset, current_password: currentPassword },
        }),
      ).catch(refused),
    confirmTotp: (code: string) =>
      unwrap(client.POST("/api/v1/security/totp/confirm", { body: { code } })).catch(refused),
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
    updateUser: (user: number, body: UserChange) => done(client.POST("/api/v1/security/users/{id}", { ...id(user), body })),
    deleteUser: (user: number, currentPassword: string) =>
      done(client.POST("/api/v1/security/users/{id}/delete", { ...id(user), body: { current_password: currentPassword } })),
    /** SQL dump of the whole database, after the admin's password. */
    backup: async (currentPassword: string): Promise<{ blob: Blob; filename: string }> => {
      const { data, error, response } = await client.POST("/api/v1/system/backup", {
        body: { current_password: currentPassword },
        parseAs: "blob",
      });
      if (response.status === 401) throw new AuthRequiredError();
      if (!response.ok || data === undefined) throw refusal(response.status, error?.error ?? response.statusText);
      return { blob: data, filename: attachmentName(response, "tailsa.sql") };
    },
    me: async () => {
      const me = await unwrap(client.GET("/api/v1/me"));
      csrf = me.csrf;
      return me;
    },
    vehicles: () => unwrap(client.GET("/api/v1/vehicles")),
    summary: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/summary", id(vehicle))),
    state: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/state", id(vehicle))),
    location: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/location", id(vehicle))),
    controls: (vehicle: number) => unwrap(client.GET("/api/v1/vehicles/{id}/controls", id(vehicle))),
    /** Pull-to-refresh: wakes the car and waits for it (up to about 35 s), then asks for a fresh read. */
    wake: (vehicle: number) => unwrap(client.POST("/api/v1/vehicles/{id}/wake", id(vehicle))),
    command: (vehicle: number, command: CommandName, value?: number) =>
      unwrap(client.POST("/api/v1/vehicles/{id}/commands", { ...id(vehicle), body: { command, value: value ?? null } })),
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
          throw new ApiError(422, t("refusal.wheel"));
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
    message: t("boot.incompatible", info.server_version, info.api_version, expected),
  };
}

/**
 * Non-blocking notice: the logger predates the additive API revision this build needs, so
 * some features may be missing. A logger older than `api_minor` counts as minor 0.
 */
export function minorWarning(info: Pick<Info, "server_version"> & { api_minor?: number }, required: number): string | null {
  const minor = info.api_minor ?? 0;
  return minor < required ? t("boot.serverOlder", info.server_version, `${API_VERSION}.${minor}`, `${API_VERSION}.${required}`) : null;
}
