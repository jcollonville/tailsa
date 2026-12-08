/* eslint-disable @typescript-eslint/no-deprecated -- the server still sends the deprecated `sudo` fields (always false) for one release. */
import { describe, expect, it } from "vitest";
import {
  AuthRequiredError,
  type Info,
  type Me,
  type Needs,
  type Session,
  type Vehicle,
} from "../api/client.js";
import { boot, type BootApi } from "./boot.js";

const info: Info = { api_version: 2, server_version: "0.1.0", server_revision: "abc" };
const me: Me = { username: "jean", admin: true, sudo: false, last_vehicle: 2, csrf: "t" };
const vehicles = [{ id: 2, vin: "V", car_render: false }] as Vehicle[];
const signedIn: Session = {
  signed_in: true,
  csrf: "t",
  username: "jean",
  admin: true,
  sudo: false,
  must_change_password: false,
  totp_enabled: true,
  totp_required: true,
  needs_setup: false,
};
const signedOut: Session = { ...signedIn, signed_in: false, username: null, admin: false, totp_enabled: false };
const installNeeds: Needs = { tesla: true, admin: true, domain: "tesla.example.com" };

function api(overrides: Partial<BootApi> = {}): BootApi {
  return {
    setup: () => Promise.resolve(null),
    session: () => Promise.resolve(signedIn),
    info: () => Promise.resolve(info),
    me: () => Promise.resolve(me),
    vehicles: () => Promise.resolve(vehicles),
    ...overrides,
  };
}

describe("boot", () => {
  it("is ready with the user and vehicles when everything answers", async () => {
    expect(await boot(api())).toEqual({ kind: "ready", info, me, vehicles });
  });

  it("asks to sign in when there is no session and no remembered device", async () => {
    const state = await boot(
      api({ session: () => Promise.resolve(signedOut), info: () => Promise.reject(new AuthRequiredError()) }),
    );
    expect(state).toEqual({ kind: "login", totp_required: true });
  });

  it("passes totp_required false to the login screen from the anonymous session", async () => {
    const open = { ...signedOut, totp_required: false };
    const state = await boot(
      api({ session: () => Promise.resolve(open), info: () => Promise.reject(new AuthRequiredError()) }),
    );
    expect(state).toEqual({ kind: "login", totp_required: false });
  });

  it("goes on when a remembered device renewed the session", async () => {
    const answers = [signedOut, signedIn];
    const state = await boot(api({ session: () => Promise.resolve(answers.shift() ?? signedIn) }));
    expect(state.kind).toBe("ready");
  });

  it("sends a session that still needs setup to the first sign-in", async () => {
    const pending = { ...signedIn, must_change_password: true, needs_setup: true };
    const state = await boot(api({ session: () => Promise.resolve(pending) }));
    expect(state).toEqual({ kind: "setup", session: pending });
  });

  it("stops on an API major version mismatch", async () => {
    const state = await boot(api({ info: () => Promise.resolve({ ...info, api_version: 3 }) }));
    expect(state.kind).toBe("incompatible");
  });

  it("reports other failures without details", async () => {
    const state = await boot(api({ vehicles: () => Promise.reject(new Error("boom")) }));
    expect(state).toEqual({ kind: "error", message: "Le serveur ne répond pas. Réessayez dans un instant." });
  });

  it("opens the install wizard when the setup API still needs answers", async () => {
    const state = await boot(api({ setup: () => Promise.resolve(installNeeds) }));
    expect(state).toEqual({ kind: "install", needs: installNeeds });
  });

  it("skips install when setup reports nothing left to ask", async () => {
    const state = await boot(
      api({ setup: () => Promise.resolve({ tesla: false, admin: false }) }),
    );
    expect(state.kind).toBe("ready");
  });
});
