import { css, html, nothing, type PropertyValues } from "lit";
import { ApiError, type Session, type TotpSecret } from "../api/client.js";
import { focusFirstError, formStyles, text } from "../components/forms.js";
import { Screen, writeError } from "./common.js";

type Step =
  | { kind: "password" }
  | { kind: "totp"; secret: TotpSecret | null }
  | { kind: "recovery"; codes: string[] };

/** `data:` URL for the QR SVG drawn by the server, shown through `<img>` (no inline markup). */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

/**
 * First sign-in, as in the console: a new password when required, then an authenticator
 * (QR code or secret, confirmed with one code), then the recovery codes, shown once.
 * Fires `ts-signed-in` when done, and the shell boots again.
 */
export class ScreenSetup extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .setup {
        max-width: 560px;
        margin: 24px auto;
      }
      .qr {
        background: #fff;
        padding: 12px;
        border-radius: 8px;
        width: 220px;
        height: 220px;
      }
      .secret {
        font-family: ui-monospace, monospace;
        font-size: 1.125rem;
        letter-spacing: 0.05em;
        word-break: break-all;
      }
      ol.codes {
        font-family: ui-monospace, monospace;
        columns: 2;
      }
      ol.steps {
        display: flex;
        gap: 8px 16px;
        flex-wrap: wrap;
        padding: 0;
        list-style: none;
        margin: 0 0 12px;
      }
      ol.steps [aria-current="step"] {
        font-weight: 700;
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    session: { attribute: false },
    step: { state: true },
    error: { state: true },
    saved: { state: true },
  };

  declare session: Session | null;
  declare step: Step;
  declare error: string;
  declare saved: boolean;

  constructor() {
    super();
    this.session = null;
    this.step = { kind: "password" };
    this.error = "";
    this.saved = false;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("session") && this.session !== null) {
      this.step = this.session.must_change_password ? { kind: "password" } : { kind: "totp", secret: null };
    }
  }

  override updated(changed: PropertyValues<this>) {
    if (changed.has("step") && this.step.kind === "totp" && this.step.secret === null) void this.loadSecret(false);
    if (changed.has("step")) this.announceTitle(this.stepTitle());
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  private stepTitle(): string {
    switch (this.step.kind) {
      case "password":
        return "Première connexion : nouveau mot de passe";
      case "totp":
        return "Première connexion : double authentification";
      case "recovery":
        return "Première connexion : codes de secours";
    }
  }

  private async loadSecret(reset: boolean) {
    const api = this.api;
    if (api === null) return;
    try {
      const secret = await api.startTotp(reset);
      this.step = { kind: "totp", secret };
    } catch (error) {
      this.error = writeError(error);
    }
  }

  override render() {
    const index = { password: 1, totp: 2, recovery: 3 }[this.step.kind];
    const steps = ["Mot de passe", "Application d'authentification", "Codes de secours"];
    return html`<div class="card setup">
      <h1>Première connexion</h1>
      <ol class="steps" aria-label="Étapes">
        ${steps.map(
          (label, i) => html`<li aria-current=${i + 1 === index ? "step" : "false"}>${String(i + 1)}. ${label}</li>`,
        )}
      </ol>
      ${this.error === "" ? nothing : html`<p class="form-alert" role="alert" tabindex="-1">${this.error}</p>`}
      ${this.body()}
    </div>`;
  }

  private body() {
    const step = this.step;
    switch (step.kind) {
      case "password":
        return html`<form class="edit" id="password-form" novalidate @submit=${this.onPassword}>
          <p>Choisissez votre mot de passe : 12 caractères au moins.</p>
          <div class="field">
            <label for="current">Mot de passe actuel</label>
            <input id="current" name="current" type="password" required autocomplete="current-password" />
          </div>
          <div class="field">
            <label for="password">Nouveau mot de passe</label>
            <input id="password" name="password" type="password" required minlength="12" autocomplete="new-password" />
          </div>
          <div class="field">
            <label for="confirm">Confirmation</label>
            <input id="confirm" name="confirm" type="password" required minlength="12" autocomplete="new-password" />
          </div>
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Continuer</button></div>
        </form>`;
      case "totp":
        if (step.secret === null) return html`<p role="status">Préparation du code…</p>`;
        return html`<form class="edit" id="totp-form" novalidate @submit=${this.onConfirm}>
          <p>Scannez ce code avec une application d'authentification (Aegis, Google Authenticator, 1Password…), ou saisissez la clé.</p>
          <img class="qr" src=${svgDataUrl(step.secret.qr_svg)} alt="Code QR de la double authentification" width="220" height="220" />
          <p>Clé : <span class="secret">${step.secret.grouped}</span></p>
          <div class="field">
            <label for="code">Code affiché par l'application</label>
            <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required />
          </div>
          <div class="actions">
            <button type="submit" class="primary" ?disabled=${this.busy}>Vérifier</button>
            <button type="button" ?disabled=${this.busy} @click=${() => void this.loadSecret(true)}>Nouveau code QR</button>
          </div>
        </form>`;
      case "recovery":
        return html`<div class="edit">
          <p><strong>Notez ces codes maintenant :</strong> ils ne seront plus affichés. Chacun remplace une fois le code de l'application si vous perdez votre téléphone.</p>
          <ol class="codes">${step.codes.map((code) => html`<li>${code}</li>`)}</ol>
          <div class="field check">
            <input id="saved" type="checkbox" .checked=${this.saved} @change=${(e: Event) => {
              this.saved = (e.target as HTMLInputElement).checked;
            }} />
            <label for="saved">J'ai sauvegardé ces codes</label>
          </div>
          <div class="actions">
            <button type="button" class="primary" ?disabled=${!this.saved} @click=${this.onDone}>Terminer</button>
          </div>
        </div>`;
    }
  }

  private readonly onPassword = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null || this.busy) return;
    const data = new FormData(event.target);
    const value = (name: string) => (typeof data.get(name) === "string" ? (data.get(name) as string) : "");
    const password = value("password");
    if (password.length < 12) this.error = "Le mot de passe doit contenir au moins 12 caractères.";
    else if (password !== value("confirm")) this.error = "Les mots de passe ne correspondent pas.";
    else {
      const failure = await this.perform((api) => api.changePassword(value("current"), password, value("confirm")), "");
      if (failure === null) {
        this.error = "";
        this.step = { kind: "totp", secret: null };
        return;
      }
      this.error = failure;
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "");
  };

  private readonly onConfirm = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null || this.busy) return;
    const code = text(new FormData(event.target), "code").replace(/\s/g, "");
    if (!/^\d{6,8}$/.test(code)) {
      this.error = "Saisissez le code à 6 chiffres affiché par l'application.";
    } else {
      this.busy = true;
      try {
        const result = await this.api.confirmTotp(code);
        this.error = "";
        this.step = { kind: "recovery", codes: result.recovery_codes };
        return;
      } catch (error) {
        this.error = error instanceof ApiError && error.status === 422 ? error.message : writeError(error);
      } finally {
        this.busy = false;
      }
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "");
  };

  private readonly onDone = () => {
    this.dispatchEvent(new CustomEvent("ts-signed-in", { bubbles: true, composed: true }));
  };
}

customElements.define("screen-setup", ScreenSetup);

declare global {
  interface HTMLElementTagNameMap {
    "screen-setup": ScreenSetup;
  }
}
