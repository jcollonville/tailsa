import { css, html, nothing } from "lit";
import { ApiError } from "../api/client.js";
import { field, focusFirstError, formStyles, text } from "../components/forms.js";
import { t } from "../i18n/i18n.js";
import { Screen, writeError } from "./common.js";

/**
 * Sign-in: user name, password and, when two-factor authentication is required by the
 * server, the authenticator or a recovery code. On success it fires `ts-signed-in` and
 * the shell boots again.
 */
export class ScreenLogin extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .login {
        max-width: 440px;
        margin: clamp(8px, 6vh, 64px) auto 24px;
        padding: var(--ts-space-6) var(--ts-space-5);
        border-radius: var(--ts-radius-lg);
      }
      .login .mark {
        display: block;
        width: 52px;
        height: 52px;
        margin-bottom: var(--ts-space-4);
        border-radius: 16px;
        background:
          linear-gradient(white, white) 50% 64% / 7px 20px no-repeat,
          linear-gradient(white, white) 50% 30% / 22px 7px no-repeat,
          linear-gradient(140deg, var(--ts-accent) 20%, var(--ts-charge) 120%);
        box-shadow: 0 10px 24px color-mix(in srgb, var(--ts-accent) 35%, transparent);
      }
      .login h1 {
        margin: 0 0 var(--ts-space-5);
      }
      .login form.edit {
        max-width: none;
      }
      .login button.primary {
        width: 100%;
        min-height: 50px;
        font-size: var(--ts-text-base);
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    totpRequired: { type: Boolean, attribute: "totp-required" },
    error: { state: true },
  };

  /** From `session.totp_required` (default true when the server omits the flag). */
  declare totpRequired: boolean;
  declare error: string;

  constructor() {
    super();
    this.totpRequired = true;
    this.error = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.announceTitle(t("login.title"));
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  override render() {
    return html`<div class="card login">
      <span class="mark" aria-hidden="true"></span>
      <h1>${t("login.title")}</h1>
      <form class="edit" id="login-form" novalidate @submit=${this.onSubmit}>
        ${this.error === "" ? nothing : html`<p class="form-alert" role="alert" tabindex="-1">${this.error}</p>`}
        ${field({ id: "username", label: t("login.username"), value: "", required: true, maxlength: 128, autocomplete: "username" })}
        <div class="field">
          <label for="password">${t("login.password")} <span class="muted">${t("common.required")}</span></label>
          <input id="password" name="password" type="password" required maxlength="1024" autocomplete="current-password" />
        </div>
        ${this.totpRequired
          ? html`<div class="field">
              <label for="totp">${t("login.totp")}</label>
              <input id="totp" name="totp" inputmode="numeric" maxlength="64" autocomplete="one-time-code" aria-describedby="totp-hint" />
              <p class="hint muted" id="totp-hint">${t("login.totpHint")}</p>
            </div>`
          : nothing}
        ${field({ id: "remember", label: t("login.remember"), type: "checkbox", value: "false", hint: t("login.rememberHint") })}
        <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>${t("login.submit")}</button></div>
      </form>
    </div>`;
  }

  private readonly onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null || this.busy) return;
    const data = new FormData(event.target);
    const password = typeof data.get("password") === "string" ? (data.get("password") as string) : "";
    const username = text(data, "username");
    if (username === "" || password === "") {
      this.error = t("login.missing");
    } else {
      this.busy = true;
      this.error = "";
      try {
        await this.api.signIn({
          username,
          password,
          totp: this.totpRequired ? text(data, "totp") : "",
          remember: data.get("remember") === "on",
        });
        this.dispatchEvent(new CustomEvent("ts-signed-in", { bubbles: true, composed: true }));
        return;
      } catch (error) {
        this.error = error instanceof ApiError && error.status === 422 ? error.message : writeError(error);
        const field = event.target.querySelector<HTMLInputElement>("#password");
        if (field !== null) field.value = "";
      } finally {
        this.busy = false;
      }
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#login-form");
  };
}

customElements.define("screen-login", ScreenLogin);

declare global {
  interface HTMLElementTagNameMap {
    "screen-login": ScreenLogin;
  }
}
