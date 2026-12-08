import {
  AuthRequiredError,
  compatibility,
  minorWarning,
  totpRequired,
  type Info,
  type Me,
  type Needs,
  type Session,
  type Vehicle,
} from "../api/client.js";
import { t } from "../i18n/i18n.js";
import { API_MINOR, API_VERSION } from "../api/version.js";

export interface BootApi {
  setup(): Promise<Needs | null>;
  session(): Promise<Session>;
  info(): Promise<Info>;
  me(): Promise<Me>;
  vehicles(): Promise<Vehicle[]>;
}

export type BootState =
  | { kind: "loading" }
  | { kind: "install"; needs: Needs }
  | { kind: "login"; totp_required: boolean }
  | { kind: "setup"; session: Session }
  | { kind: "incompatible"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; info: Info; me: Me; vehicles: Vehicle[]; warning?: string };

/**
 * Startup: first-run install when the setup API says so, then who is signed in
 * (`/api/v1/session` answers without a session), then the version check through
 * `/api/v1/info`, then the user and the vehicles. Without a session, `info()` is
 * still tried once: a remembered device renews the session there (see `createApi`).
 * A logger on the right major but older than `requiredMinor` only adds a `warning`.
 */
export async function boot(api: BootApi, requiredMinor: number = API_MINOR): Promise<BootState> {
  try {
    try {
      const needs = await api.setup();
      if (needs !== null && (needs.tesla || needs.admin)) {
        return { kind: "install", needs };
      }
    } catch {
      // Setup route missing or unreachable: fall through to the normal session flow.
    }
    let session = await api.session();
    if (!session.signed_in) {
      try {
        await api.info();
        session = await api.session();
      } catch (error) {
        // No remembered device: keep totp_required from the anonymous session.
        if (error instanceof AuthRequiredError) return { kind: "login", totp_required: totpRequired(session) };
        throw error;
      }
      if (!session.signed_in) return { kind: "login", totp_required: totpRequired(session) };
    }
    if (session.needs_setup) return { kind: "setup", session };
    const info = await api.info();
    const compat = compatibility(info, API_VERSION);
    if (!compat.ok) return { kind: "incompatible", message: compat.message };
    const [me, vehicles] = await Promise.all([api.me(), api.vehicles()]);
    const warning = minorWarning(info, requiredMinor);
    return { kind: "ready", info, me, vehicles, ...(warning === null ? {} : { warning }) };
  } catch (error) {
    if (error instanceof AuthRequiredError) return { kind: "login", totp_required: true };
    return { kind: "error", message: t("common.errOffline") };
  }
}
