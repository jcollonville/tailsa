import { afterEach, describe, expect, it } from "vitest";
import { ApiError } from "../api/client.js";
import { creationOptions, bufferToB64url, b64urlToBuffer } from "../lib/passkey.js";
import { a11yProblems, fakeApi, security, settle } from "../test/fixtures.js";
import "./screen-security.js";
import { svgDataUrl } from "./screen-setup.js";

async function mount(api = fakeApi()) {
  const el = document.createElement("screen-security");
  el.api = api;
  document.body.append(el);
  await settle(el);
  const root = el.shadowRoot;
  if (root === null) throw new Error("no shadow root");
  return { el, root };
}

afterEach(() => {
  document.body.replaceChildren();
});

describe("security", () => {
  it("shows every section to an admin, accessibly", async () => {
    const { root } = await mount();
    const headings = [...root.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).toEqual([
      "Mode sudo",
      "Mot de passe",
      "Double authentification",
      "Passkeys",
      "Appareils mémorisés",
      "Sessions ouvertes",
      "Jetons d'API",
      "Utilisateurs et accès",
      "Journal d'audit",
    ]);
    expect(root.textContent).toContain("Firefox sur Linux");
    expect(root.textContent).toContain("(cette session)");
    expect(a11yProblems(root)).toEqual([]);
  });

  it("hides the admin lists from a user", async () => {
    const { root } = await mount(fakeApi({ security: () => Promise.resolve({ ...security, admin: false }) }));
    const headings = [...root.querySelectorAll("h2")].map((h) => h.textContent);
    expect(headings).not.toContain("Jetons d'API");
    expect(headings).not.toContain("Journal d'audit");
  });

  it("activates sudo and shows a wrong password under the field", async () => {
    let sudo = false;
    const api = fakeApi({
      sudo: (password) => (password === "right-password" ? ((sudo = true), Promise.resolve()) : Promise.reject(new ApiError(422, "Mot de passe incorrect."))),
      security: () => Promise.resolve({ ...security, sudo }),
    });
    const { el, root } = await mount(api);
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
  });

  it("shows a new API token once", async () => {
    const { el, root } = await mount(fakeApi({ security: () => Promise.resolve({ ...security, sudo: true }) }));
    (root.querySelector("#token-name") as HTMLInputElement).value = "Grafana";
    root.querySelector<HTMLFormElement>("#token-form")?.requestSubmit();
    await settle(el);
    expect(root.textContent).toContain("tl_secret");
  });

  it("offers TOTP enroll without sudo when it is still off", async () => {
    let reset: boolean | undefined;
    const { el, root } = await mount(
      fakeApi({
        security: () => Promise.resolve({ ...security, totp_enabled: false, sudo: false }),
        startTotp: (value) => {
          reset = value;
          return Promise.resolve({
            secret: "A",
            grouped: "A",
            otpauth_uri: "otpauth://totp/x",
            qr_svg: "<svg/>",
          });
        },
      }),
    );
    expect(root.textContent).toContain("Configurer l'application d'authentification");
    [...root.querySelectorAll("button")].find((b) => b.textContent.includes("Configurer"))?.click();
    await settle(el);
    expect(reset).toBe(false);
  });
});

describe("helpers", () => {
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
