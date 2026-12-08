import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/client.js";
import { creationOptions, bufferToB64url, b64urlToBuffer } from "../lib/passkey.js";
import { a11yProblems, fakeApi, security, settle, vehicles } from "../test/fixtures.js";
import "./screen-profile.js";
import "./screen-users.js";
import { deviceLabel } from "./screen-security.js";
import { svgDataUrl } from "./screen-setup.js";

async function mount(tag: "screen-profile" | "screen-users", api = fakeApi()) {
  const el = document.createElement(tag);
  el.api = api;
  if (tag === "screen-users") el.vehicles = vehicles;
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

const headings = (root: ShadowRoot) => [...root.querySelectorAll("h2")].map((h) => h.textContent.trim());

/** Types `password` into the confirmation dialog and submits it. */
async function confirmWith(el: Parameters<typeof settle>[0], root: ShadowRoot, password: string) {
  const input = root.querySelector<HTMLInputElement>("dialog#confirm #confirm-password");
  if (input === null) throw new Error("no password field in the confirmation");
  input.value = password;
  root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
  await settle(el);
}

const button = (root: ShadowRoot, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent.includes(label));

afterEach(() => {
  document.body.replaceChildren();
});

describe("profile", () => {
  it("shows the user and their own security, folded, with admin links", async () => {
    const { root } = await mount("screen-profile");
    expect(root.querySelector("h1")?.textContent).toBe("demo");
    expect(headings(root)).toEqual(["Mot de passe", "Double authentification", "Passkeys", "Appareils mémorisés"]);
    expect(root.querySelectorAll("details.fold")).toHaveLength(4);
    // The raw user agent becomes "browser · system".
    expect(root.textContent).toContain("Firefox · Linux");
    expect(root.textContent).not.toContain("Gecko/20100101");
    const links = [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/settings", "/connection", "/users", "/system"]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("hides admin links from a user and has no sudo card", async () => {
    const { root } = await mount("screen-profile", fakeApi({ security: () => Promise.resolve({ ...security, admin: false }) }));
    const links = [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).not.toContain("/users");
    expect(root.querySelector("#sudo-form")).toBeNull();
    expect(root.textContent).not.toMatch(/sudo/i);
  });

  it("replaces the authenticator only after the password, keeping the dialog open on a wrong one", async () => {
    const calls: [boolean, string | undefined][] = [];
    const { el, root } = await mount(
      "screen-profile",
      fakeApi({
        security: () => Promise.resolve({ ...security, admin: false }),
        startTotp: (reset, password) => {
          calls.push([reset ?? false, password]);
          return password === "right-password"
            ? Promise.resolve({ secret: "A", grouped: "A", otpauth_uri: "otpauth://totp/x", qr_svg: "<svg/>" })
            : Promise.reject(new ApiError(422, "Mot de passe incorrect."));
        },
      }),
    );
    button(root, "Changer d'application")?.click();
    await settle(el);
    expect(root.querySelector("#confirm-password")?.getAttribute("autocomplete")).toBe("current-password");
    await confirmWith(el, root, "");
    expect(calls).toEqual([]);
    expect(root.querySelector("#confirm-password-error")?.textContent).toContain("mot de passe");
    await confirmWith(el, root, "wrong");
    expect(root.querySelector("dialog#confirm")).not.toBeNull();
    expect(root.querySelector("#confirm-password-error")?.textContent).toContain("Mot de passe incorrect.");
    expect(root.querySelector("#confirm-password")?.getAttribute("aria-invalid")).toBe("true");
    await confirmWith(el, root, "right-password");
    expect(calls).toEqual([
      [true, "wrong"],
      [true, "right-password"],
    ]);
    expect(root.querySelector("dialog#confirm")).toBeNull();
    expect(root.querySelector("#totp-form")).not.toBeNull();
  });

  it("offers TOTP enroll without a password when it is still off", async () => {
    let reset: boolean | undefined;
    const { el, root } = await mount(
      "screen-profile",
      fakeApi({
        security: () => Promise.resolve({ ...security, totp_enabled: false }),
        startTotp: (value) => {
          reset = value;
          return Promise.resolve({ secret: "A", grouped: "A", otpauth_uri: "otpauth://totp/x", qr_svg: "<svg/>" });
        },
      }),
    );
    expect(root.textContent).toContain("Configurer l'application d'authentification");
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("Configurer"))?.click();
    await settle(el);
    expect(reset).toBe(false);
    expect(root.querySelector("dialog#confirm")).toBeNull();
  });

  it("names the forget button by its device for screen readers, with a short visible label", async () => {
    const { root } = await mount("screen-profile");
    const forget = [...root.querySelectorAll("button.danger")].find((b) => b.textContent.trim() === "Oublier");
    expect(forget?.getAttribute("aria-label")).toBe("Oublier « Firefox · Linux »");
  });
});

describe("accounts", () => {
  it("lists every account with its state, then tokens, sessions and log", async () => {
    const { root } = await mount("screen-users");
    expect(root.querySelector("h1")?.textContent).toBe("Comptes");
    expect(headings(root)).toEqual(["demo (vous)", "invité", "Nouveau compte", "Jetons d'API", "Sessions ouvertes", "Journal d'audit"]);
    const guest = root.querySelectorAll("details.fold")[1];
    expect(guest?.textContent).toContain("Sans double authentification");
    expect(guest?.textContent).toContain("Mot de passe provisoire");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("lets an admin change accounts and tokens without any sudo step", async () => {
    const { root } = await mount("screen-users");
    expect(root.querySelector("#sudo-form")).toBeNull();
    expect(root.querySelector("#token-form")).not.toBeNull();
    expect(root.querySelector("#user-form")).not.toBeNull();
    expect(root.querySelector<HTMLSelectElement>("#user-2-role")?.closest("form")?.querySelector("button")?.disabled).toBe(false);
    expect(root.textContent).not.toMatch(/sudo/i);
  });

  it("keeps the account changes locked for a non-admin", async () => {
    const { root } = await mount("screen-users", fakeApi({ security: () => Promise.resolve({ ...security, admin: false }) }));
    expect(root.querySelector("#token-form")).toBeNull();
    expect(root.querySelector("#user-form")).toBeNull();
    expect(root.querySelector<HTMLButtonElement>("#user-2-reset button")?.disabled).toBe(true);
  });

  it("changes a role, the car access, resets a password and deletes an account", async () => {
    const calls: string[] = [];
    const api = fakeApi({
      security: () =>
        Promise.resolve({ ...security, users: security.users.map((u) => (u.id === 2 ? { ...u, totp_enabled: true } : u)) }),
      updateUser: (id, body) => (calls.push(`update ${String(id)} ${JSON.stringify(body)}`), Promise.resolve()),
      setAccess: (body) => (calls.push(`access ${JSON.stringify(body)}`), Promise.resolve()),
      deleteUser: (id, password) => (calls.push(`delete ${String(id)} ${password}`), Promise.resolve()),
    });
    const { el, root } = await mount("screen-users", api);
    // No role, reset or delete on your own account.
    expect(root.querySelector("#user-1-role")).toBeNull();
    const role = root.querySelector<HTMLSelectElement>("#user-2-role");
    if (role === null) throw new Error("no role select");
    role.value = "admin";
    role.closest("form")?.requestSubmit();
    await settle(el);
    const car = root.querySelector<HTMLSelectElement>("#user-2-car-2");
    if (car === null) throw new Error("no car select");
    expect(root.querySelector<HTMLSelectElement>("#user-2-car-1")?.value).toBe("viewer");
    car.value = "owner";
    car.dispatchEvent(new Event("change"));
    await settle(el);
    (root.querySelector("#user-2-password") as HTMLInputElement).value = "short";
    root.querySelector<HTMLFormElement>("#user-2-reset")?.requestSubmit();
    await settle(el);
    expect(root.querySelector("#user-2-reset-error")?.textContent).toContain("12 caractères");
    (root.querySelector("#user-2-password") as HTMLInputElement).value = "temporary-pass-1";
    root.querySelector<HTMLFormElement>("#user-2-reset")?.requestSubmit();
    await settle(el);
    // Resetting someone else's password asks for the admin's own password first.
    expect(root.querySelector("#confirm-title")?.textContent).toContain("invité");
    await confirmWith(el, root, "admin-password");
    button(root, "Réinitialiser la double authentification")?.click();
    await settle(el);
    await confirmWith(el, root, "admin-password");
    [...root.querySelectorAll<HTMLButtonElement>("button.danger")].find((b) => b.textContent.includes("Supprimer le compte"))?.click();
    await settle(el);
    await confirmWith(el, root, "admin-password");
    expect(calls).toEqual([
      'update 2 {"role":"admin"}',
      'access {"user_id":2,"vehicle_id":2,"role":"owner"}',
      'update 2 {"password":"temporary-pass-1","current_password":"admin-password"}',
      'update 2 {"reset_totp":true,"current_password":"admin-password"}',
      "delete 2 admin-password",
    ]);
    expect(root.querySelector("dialog#confirm")).toBeNull();
  });

  it("shows a new API token once", async () => {
    const { el, root } = await mount("screen-users");
    (root.querySelector("#token-name") as HTMLInputElement).value = "Grafana";
    root.querySelector<HTMLFormElement>("#token-form")?.requestSubmit();
    await settle(el);
    expect(root.querySelector("dialog#confirm")).toBeNull();
    expect(root.textContent).toContain("tl_secret");
  });

  it("asks for the password before creating a token with the admin scope", async () => {
    const bodies: unknown[] = [];
    const { el, root } = await mount(
      "screen-users",
      fakeApi({ createToken: (body) => (bodies.push(body), Promise.resolve({ token: "tl_admin" })) }),
    );
    (root.querySelector("#token-name") as HTMLInputElement).value = "Automate";
    (root.querySelector("#scope-admin") as HTMLInputElement).checked = true;
    root.querySelector<HTMLFormElement>("#token-form")?.requestSubmit();
    await settle(el);
    expect(bodies).toEqual([]);
    await confirmWith(el, root, "admin-password");
    expect(bodies).toEqual([
      { name: "Automate", scopes: ["read", "read:live", "admin"], vehicle_ids: [], expires_days: null, current_password: "admin-password" },
    ]);
    expect(root.textContent).toContain("tl_admin");
  });
});

describe("helpers", () => {
  it("reads browser and system from a user agent", () => {
    expect(deviceLabel("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Mobile Safari/537.36")).toBe(
      "Chrome · Android",
    );
    expect(deviceLabel("Mozilla/5.0 (Android 14; Mobile; rv:160.0) Gecko/160.0 Firefox/160.0")).toBe("Firefox · Android");
    expect(deviceLabel("")).toBe("Appareil inconnu");
  });

  it("round-trips base64url and revives WebAuthn options", () => {
    const bytes = new Uint8Array([0, 250, 255, 1]).buffer;
    expect(new Uint8Array(b64urlToBuffer(bufferToB64url(bytes)))).toEqual(new Uint8Array(bytes));
    const options = creationOptions({
      publicKey: { challenge: "AQID", user: { id: "BAU", name: "demo", displayName: "demo" }, rp: { name: "x" } },
    });
    expect(new Uint8Array(options.challenge as ArrayBuffer)).toEqual(new Uint8Array([1, 2, 3]));
    expect(options.excludeCredentials).toEqual([]);
  });

  it("turns the server QR SVG into a data URL", () => {
    expect(svgDataUrl("<svg/>")).toBe("data:image/svg+xml;base64,PHN2Zy8+");
  });
});
