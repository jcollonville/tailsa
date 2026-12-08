import { css, html, nothing } from "lit";
import { ApiError, type Needs, type SetupForm } from "../api/client.js";
import { field, focusFirstError, formStyles, text } from "../components/forms.js";
import { t } from "../i18n/i18n.js";
import { Screen, writeError } from "./common.js";

/**
 * First-run server setup: Tesla application settings and/or the first admin account.
 * Protected by the one-time setup code from the server logs. On success it waits for
 * the logger to leave install mode, then fires `ts-signed-in` so the shell boots to login.
 */
export class ScreenInstall extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .install {
        max-width: 560px;
        margin: 24px auto;
      }
      fieldset {
        border: 1px solid var(--ts-hairline);
        border-radius: var(--ts-radius-sm);
        margin: 0 0 var(--ts-space-4);
        padding: var(--ts-space-3) var(--ts-space-4);
      }
      legend {
        font-weight: 600;
        padding: 0 var(--ts-space-1);
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    needs: { attribute: false },
    error: { state: true },
    waiting: { state: true },
  };

  declare needs: Needs | null;
  declare error: string;
  declare waiting: boolean;

  constructor() {
    super();
    this.needs = null;
    this.error = "";
    this.waiting = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    this.announceTitle(t("install.title"));
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  override render() {
    const needs = this.needs;
    if (needs === null) return nothing;
    const domain = needs.domain;
    const domainLocked = domain !== undefined && domain !== null && domain !== "";
    return html`<div class="card install">
      <h1>${t("install.title")}</h1>
      <p class="muted">${t("install.intro")}</p>
      <form class="edit" id="install-form" novalidate @submit=${this.onSubmit}>
        ${this.error === "" ? nothing : html`<p class="form-alert" role="alert" tabindex="-1">${this.error}</p>`}
        ${this.waiting
          ? html`<p class="muted" role="status">${t("install.restarting")}</p>`
          : html`
              <fieldset>
                <legend>${t("install.codeLegend")}</legend>
                <p class="hint muted">${t("install.codeHint")}</p>
                ${field({
                  id: "code",
                  label: t("install.code"),
                  value: "",
                  required: true,
                  autocomplete: "off",
                })}
              </fieldset>
              ${needs.tesla
                ? html`<fieldset>
                    <legend>${t("install.teslaLegend")}</legend>
                    <p class="hint muted">
                      ${t("install.teslaHint")}
                      <a href="https://developer.tesla.com" rel="noreferrer">developer.tesla.com</a>.
                      ${t("install.redirectHint", domainLocked ? domain : t("install.yourDomain"))}
                    </p>
                    ${domainLocked
                      ? html`<p>${t("install.domainFixed")} <strong>${domain}</strong></p>`
                      : field({
                          id: "domain",
                          label: t("install.domain"),
                          value: "",
                          required: true,
                          autocomplete: "off",
                          hint: t("install.domainHint"),
                        })}
                    ${field({
                      id: "region",
                      label: t("install.region"),
                      type: "select",
                      value: "eu",
                      required: true,
                      options: [
                        { value: "eu", label: t("install.regionEu") },
                        { value: "na", label: t("install.regionNa") },
                        { value: "cn", label: t("install.regionCn") },
                      ],
                    })}
                    ${field({
                      id: "client_id",
                      label: t("install.clientId"),
                      value: "",
                      required: true,
                      autocomplete: "off",
                    })}
                    <div class="field">
                      <label for="client_secret"
                        >${t("install.clientSecret")} <span class="muted">${t("common.required")}</span></label
                      >
                      <input
                        id="client_secret"
                        name="client_secret"
                        type="password"
                        required
                        maxlength="500"
                        autocomplete="off"
                      />
                      <p class="hint muted">${t("install.secretHint")}</p>
                    </div>
                  </fieldset>`
                : nothing}
              ${needs.admin
                ? html`<fieldset>
                    <legend>${t("install.adminLegend")}</legend>
                    ${field({
                      id: "username",
                      label: t("install.username"),
                      value: "admin",
                      required: true,
                      maxlength: 64,
                      autocomplete: "username",
                    })}
                    <div class="field">
                      <label for="password"
                        >${t("install.password")} <span class="muted">${t("common.required")}</span></label
                      >
                      <input
                        id="password"
                        name="password"
                        type="password"
                        required
                        minlength="12"
                        maxlength="1024"
                        autocomplete="new-password"
                      />
                    </div>
                    <div class="field">
                      <label for="password_again"
                        >${t("install.passwordAgain")} <span class="muted">${t("common.required")}</span></label
                      >
                      <input
                        id="password_again"
                        name="password_again"
                        type="password"
                        required
                        minlength="12"
                        maxlength="1024"
                        autocomplete="new-password"
                      />
                      <p class="hint muted">${t("install.totpLater")}</p>
                    </div>
                  </fieldset>`
                : nothing}
              <div class="actions">
                <button type="submit" class="primary" ?disabled=${this.busy}>${t("install.submit")}</button>
              </div>
            `}
      </form>
    </div>`;
  }

  private readonly onSubmit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null || this.busy || this.waiting) return;
    const needs = this.needs;
    if (needs === null) return;
    const data = new FormData(event.target);
    const code = text(data, "code");
    if (code === "") {
      this.error = t("install.codeMissing");
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#install-form");
      return;
    }
    if (needs.admin) {
      const password = typeof data.get("password") === "string" ? (data.get("password") as string) : "";
      const again = typeof data.get("password_again") === "string" ? (data.get("password_again") as string) : "";
      if (password.length < 12) {
        this.error = t("install.tooShort");
        await this.updateComplete;
        focusFirstError(this.shadowRoot, "#install-form");
        return;
      }
      if (password !== again) {
        this.error = t("install.mismatch");
        await this.updateComplete;
        focusFirstError(this.shadowRoot, "#install-form");
        return;
      }
    }
    const body: SetupForm = {
      code,
      domain: needs.tesla ? text(data, "domain") : "",
      region: needs.tesla ? text(data, "region") || "eu" : "",
      client_id: needs.tesla ? text(data, "client_id") : "",
      client_secret: needs.tesla
        ? typeof data.get("client_secret") === "string"
          ? (data.get("client_secret") as string)
          : ""
        : "",
      username: needs.admin ? text(data, "username") : "",
      password: needs.admin
        ? typeof data.get("password") === "string"
          ? (data.get("password") as string)
          : ""
        : "",
      password_again: needs.admin
        ? typeof data.get("password_again") === "string"
          ? (data.get("password_again") as string)
          : ""
        : "",
    };
    this.busy = true;
    this.error = "";
    try {
      await this.api.completeSetup(body);
      this.waiting = true;
      await this.api.waitUntilReady();
      this.dispatchEvent(new CustomEvent("ts-signed-in", { bubbles: true, composed: true }));
    } catch (error) {
      this.waiting = false;
      this.error =
        error instanceof ApiError && (error.status === 422 || error.status === 429)
          ? error.message
          : writeError(error);
    } finally {
      this.busy = false;
    }
    if (this.error !== "") {
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#install-form");
    }
  };
}

customElements.define("screen-install", ScreenInstall);

declare global {
  interface HTMLElementTagNameMap {
    "screen-install": ScreenInstall;
  }
}
