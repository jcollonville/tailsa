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

afterEach(() => {
  document.body.replaceChildren();
});

describe("profile", () => {
  it("shows the user and their own security, folded, with admin links", async () => {
    const { root } = await mount("screen-profile");
    expect(root.querySelector("h1")?.textContent).toBe("demo");
    expect(headings(root)).toEqual(["Mot de passe", "Double authentification", "Passkeys", "Appareils mémorisés", "Mode sudo"]);
    expect(root.querySelectorAll("details.fold")).toHaveLength(4);
    // The raw user agent becomes "browser · system".
    expect(root.textContent).toContain("Firefox · Linux");
    expect(root.textContent).not.toContain("Gecko/20100101");
    const links = [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).toEqual(["/settings", "/connection", "/users", "/system"]);
    expect(a11yProblems(root)).toEqual([]);
  });

  it("hides admin links from a user, and the sudo card once active", async () => {
    const { root } = await mount("screen-profile", fakeApi({ security: () => Promise.resolve({ ...security, admin: false, sudo: true }) }));
    const links = [...root.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(links).not.toContain("/users");
    expect(headings(root)).not.toContain("Mode sudo");
  });

  it("offers TOTP enroll without sudo when it is still off", async () => {
    let reset: boolean | undefined;
    const { el, root } = await mount(
      "screen-profile",
      fakeApi({
        security: () => Promise.resolve({ ...security, totp_enabled: false, sudo: false }),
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
    expect(headings(root)).toEqual(["Mode sudo", "demo (vous)", "invité", "Jetons d'API", "Sessions ouvertes", "Journal d'audit"]);
    const guest = root.querySelectorAll("details.fold")[1];
    expect(guest?.textContent).toContain("Sans double authentification");
    expect(guest?.textContent).toContain("Mot de passe provisoire");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("activates sudo and shows a wrong password under the field", async () => {
    let sudo = false;
    const api = fakeApi({
      sudo: (password) => (password === "right-password" ? ((sudo = true), Promise.resolve()) : Promise.reject(new ApiError(422, "Mot de passe incorrect."))),
      security: () => Promise.resolve({ ...security, sudo }),
    });
    const { el, root } = await mount("screen-users", api);
    const input = root.querySelector<HTMLInputElement>("#sudo-password");
    if (input === null) throw new Error("no sudo field");
    input.value = "wrong";
    root.querySelector<HTMLFormElement>("#sudo-form")?.requestSubmit();
    await settle(el);
    expect(root.querySelector("#sudo-error")?.textContent).toContain("Mot de passe incorrect.");
    (root.querySelector("#sudo-password") as HTMLInputElement).value = "right-password";
    root.querySelector<HTMLFormElement>("#sudo-form")?.requestSubmit();
    await settle(el);
    expect(root.querySelector("#sudo-form")).toBeNull();
    expect(root.querySelector("#token-form")).not.toBeNull();
    expect(root.querySelector("#user-form")).not.toBeNull();
  });

  it("changes a role, the car access, resets a password and deletes an account", async () => {
    const calls: string[] = [];
    const api = fakeApi({
      security: () => Promise.resolve({ ...security, sudo: true }),
      updateUser: (id, body) => (calls.push(`update ${String(id)} ${JSON.stringify(body)}`), Promise.resolve()),
      setAccess: (body) => (calls.push(`access ${JSON.stringify(body)}`), Promise.resolve()),
      deleteUser: (id) => (calls.push(`delete ${String(id)}`), Promise.resolve()),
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
    [...root.querySelectorAll<HTMLButtonElement>("button.danger")].find((b) => b.textContent.includes("Supprimer le compte"))?.click();
    await settle(el);
    root.querySelector<HTMLFormElement>("dialog#confirm form")?.requestSubmit();
    root.querySelector<HTMLButtonElement>("dialog#confirm button.danger")?.click();
    await settle(el);
    expect(calls).toEqual([
      'update 2 {"role":"admin"}',
      'access {"user_id":2,"vehicle_id":2,"role":"owner"}',
      'update 2 {"password":"temporary-pass-1"}',
      "delete 2",
    ]);
  });

  it("shows a new API token once", async () => {
    const { el, root } = await mount("screen-users", fakeApi({ security: () => Promise.resolve({ ...security, sudo: true }) }));
    (root.querySelector("#token-name") as HTMLInputElement).value = "Grafana";
    root.querySelector<HTMLFormElement>("#token-form")?.requestSubmit();
    await settle(el);
    expect(root.textContent).toContain("tl_secret");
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
