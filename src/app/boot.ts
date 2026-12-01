import { AuthRequiredError, compatibility, type Info, type Me, type Vehicle } from "../api/client.js";
import { API_VERSION } from "../api/version.js";

export interface BootApi {
  info(): Promise<Info>;
  me(): Promise<Me>;
  vehicles(): Promise<Vehicle[]>;
}

export type BootState =
  | { kind: "loading" }
  | { kind: "login" }
  | { kind: "incompatible"; message: string }
  | { kind: "error"; message: string }
  | { kind: "ready"; info: Info; me: Me; vehicles: Vehicle[] };

/** Startup: version check through /api/v1/info, then the signed-in user and the vehicles. */
export async function boot(api: BootApi): Promise<BootState> {
  try {
    const info = await api.info();
    const compat = compatibility(info, API_VERSION);
    if (!compat.ok) return { kind: "incompatible", message: compat.message };
    const [me, vehicles] = await Promise.all([api.me(), api.vehicles()]);
    return { kind: "ready", info, me, vehicles };
  } catch (error) {
    if (error instanceof AuthRequiredError) return { kind: "login" };
    return { kind: "error", message: "Le serveur ne répond pas. Réessayez dans un instant." };
  }
}
