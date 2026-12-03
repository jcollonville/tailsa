import { css, html, nothing } from "lit";
import { ApiError } from "../api/client.js";
import { field, focusFirstError, formStyles, text } from "../components/forms.js";
import { Screen, writeError } from "./common.js";

/**
 * Sign-in: user name, password and, when two-factor authentication is on, the authenticator
 * or a recovery code. On success it fires `ts-signed-in` and the shell boots again.
 */
export class ScreenLogin extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .login {
        max-width: 480px;
        margin: 24px auto;
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    error: { state: true },
  };

  declare error: string;

  constructor() {
    super();
    this.error = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.announceTitle("Connexion");
  }

  refresh(): Promise<void> {
    return Promise.resolve();
  }

  override render() {
    return html`<div class="card login">
      <h1>Connexion</h1>
      <form class="edit" id="login-form" novalidate @submit=${this.onSubmit}>
        ${this.error === "" ? nothing : html`<p class="form-alert" role="alert" tabindex="-1">${this.error}</p>`}
        ${field({ id: "username", label: "Nom d'utilisateur", value: "", required: true, maxlength: 128, autocomplete: "username" })}
        <div class="field">
          <label for="password">Mot de passe <span class="muted">(obligatoire)</span></label>
          <input id="password" name="password" type="password" required maxlength="1024" autocomplete="current-password" />
        </div>
        <div class="field">
          <label for="totp">Code de double authentification</label>
          <input id="totp" name="totp" inputmode="numeric" maxlength="64" autocomplete="one-time-code" aria-describedby="totp-hint" />
          <p class="hint muted" id="totp-hint">Code à 6 chiffres de l'application, ou un code de secours. Laissez vide si la double authentification n'est pas encore configurée.</p>
        </div>
        ${field({ id: "remember", label: "Se souvenir de cet appareil", type: "checkbox", value: "false", hint: "Pas besoin de vous reconnecter tant que vous l'utilisez au moins tous les 30 jours (90 jours au plus). Seulement avec la double authentification." })}
        <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Se connecter</button></div>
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
      this.error = "Indiquez le nom d'utilisateur et le mot de passe.";
    } else {
      this.busy = true;
      this.error = "";
      try {
        await this.api.signIn({ username, password, totp: text(data, "totp"), remember: data.get("remember") === "on" });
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
