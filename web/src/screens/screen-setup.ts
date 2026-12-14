import { css, html, nothing, type PropertyValues } from "lit";
import { ApiError, totpRequired, type Session, type TotpSecret } from "../api/client.js";
import { focusFirstError, formStyles, text } from "../components/forms.js";
import { loader } from "../components/loader.js";
import { t } from "../i18n/i18n.js";
import { Screen, writeError } from "./common.js";

type Step =
  | { kind: "password" }
  | { kind: "totp"; secret: TotpSecret | null }
  | { kind: "recovery"; codes: string[] }
  | { kind: "done" };

/** `data:` URL for the QR SVG drawn by the server, shown through `<img>` (no inline markup). */
export function svgDataUrl(svg: string): string {
  const bytes = new TextEncoder().encode(svg);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `data:image/svg+xml;base64,${btoa(binary)}`;
}

function firstStep(session: Session): Step {
  if (session.must_change_password) return { kind: "password" };
  if (totpRequired(session)) return { kind: "totp", secret: null };
  return { kind: "done" };
}

/**
 * First sign-in: a new password when required, then (when the server requires TOTP) an
 * authenticator and recovery codes. Fires `ts-signed-in` when done, and the shell boots again.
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
      this.step = firstStep(this.session);
    }
  }

  override updated(changed: PropertyValues<this>) {
    if (changed.has("step") && this.step.kind === "done") {
      this.onDone();
      return;
    }
    if (changed.has("step") && this.step.kind === "totp" && this.step.secret === null) void this.loadSecret(false);
    if (changed.has("step") && this.step.kind !== "done") this.announceTitle(this.stepTitle());
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  private stepTitle(): string {
    switch (this.step.kind) {
      case "password":
        return t("setup.passwordTitle");
      case "totp":
        return t("setup.totpTitle");
      case "recovery":
        return t("setup.recoveryTitle");
      case "done":
        return t("setup.title");
    }
  }

  private wantsTotp(): boolean {
    return totpRequired(this.session);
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
    if (this.step.kind === "done") return loader(t("common.loading"));
    const withTotp = this.wantsTotp();
    const index = withTotp
      ? { password: 1, totp: 2, recovery: 3, done: 0 }[this.step.kind]
      : 1;
    const steps = withTotp
      ? [t("setup.stepPassword"), t("setup.stepApp"), t("setup.stepCodes")]
      : [t("setup.stepPassword")];
    return html`<div class="card setup">
      <h1>${t("setup.title")}</h1>
      <ol class="steps" aria-label=${t("setup.steps")}>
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
          <p>${t("setup.choose")}</p>
          <div class="field">
            <label for="current">${t("setup.current")}</label>
            <input id="current" name="current" type="password" required autocomplete="current-password" />
          </div>
          <div class="field">
            <label for="password">${t("setup.new")}</label>
            <input id="password" name="password" type="password" required minlength="12" autocomplete="new-password" />
          </div>
          <div class="field">
            <label for="confirm">${t("setup.confirm")}</label>
            <input id="confirm" name="confirm" type="password" required minlength="12" autocomplete="new-password" />
          </div>
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.locked}>${t("setup.continue")}</button></div>
        </form>`;
      case "totp":
        if (step.secret === null) return html`<p role="status">${t("setup.preparing")}</p>`;
        return html`<form class="edit" id="totp-form" novalidate @submit=${this.onConfirm}>
          <p>${t("setup.scan")}</p>
          <img class="qr" src=${svgDataUrl(step.secret.qr_svg)} alt=${t("setup.qr")} width="220" height="220" />
          <p>${t("setup.key")} <span class="secret">${step.secret.grouped}</span></p>
          <div class="field">
            <label for="code">${t("setup.code")}</label>
            <input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required />
          </div>
          <div class="actions">
            <button type="submit" class="primary" ?disabled=${this.locked}>${t("setup.verify")}</button>
            <button type="button" ?disabled=${this.locked} @click=${() => void this.loadSecret(true)}>${t("setup.newQr")}</button>
          </div>
        </form>`;
      case "recovery":
        return html`<div class="edit">
          <p><strong>${t("setup.noteNow")}</strong> ${t("setup.noteText")}</p>
          <ol class="codes">${step.codes.map((code) => html`<li>${code}</li>`)}</ol>
          <div class="field check">
            <input id="saved" type="checkbox" .checked=${this.saved} @change=${(e: Event) => {
              this.saved = (e.target as HTMLInputElement).checked;
            }} />
            <label for="saved">${t("setup.saved")}</label>
          </div>
          <div class="actions">
            <button type="button" class="primary" ?disabled=${!this.saved} @click=${this.onDone}>${t("setup.done")}</button>
          </div>
        </div>`;
      case "done":
        return nothing;
    }
  }

  private readonly onPassword = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null || this.busy) return;
    const data = new FormData(event.target);
    const value = (name: string) => (typeof data.get(name) === "string" ? (data.get(name) as string) : "");
    const password = value("password");
    if (password.length < 12) this.error = t("setup.tooShort");
    else if (password !== value("confirm")) this.error = t("setup.mismatch");
    else {
      const failure = await this.perform((api) => api.changePassword(value("current"), password, value("confirm")), "");
      if (failure === null) {
        this.error = "";
        this.step = this.wantsTotp() ? { kind: "totp", secret: null } : { kind: "done" };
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
      this.error = t("setup.codeRequired");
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
