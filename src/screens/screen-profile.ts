import { css, html, nothing } from "lit";
import type { Me, Vehicle } from "../api/client.js";
import { href } from "../app/routes.js";
import { icon, type IconName } from "../components/icons.js";
import { t } from "../i18n/i18n.js";
import { SecurityScreen } from "./screen-security.js";

/**
 * The user's profile: who is signed in, their own security (password, two-factor, passkeys,
 * remembered devices), links to settings and, for admins, to accounts and system.
 */
export class ScreenProfile extends SecurityScreen {
  static override styles = [
    ...SecurityScreen.styles,
    css`
      .who {
        display: flex;
        align-items: center;
        gap: var(--ts-space-4);
      }
      .who .avatar {
        flex: none;
        display: grid;
        place-items: center;
        width: 52px;
        height: 52px;
        border-radius: 50%;
        background: linear-gradient(140deg, var(--ts-accent) 10%, var(--ts-charge) 130%);
        color: var(--ts-on-accent);
        font-size: var(--ts-text-lg);
        font-weight: 650;
        text-transform: uppercase;
      }
      .who h1 {
        margin: 0;
        font-size: var(--ts-text-xl);
      }
      .who p {
        margin: 2px 0 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .label {
        margin: var(--ts-space-2) 0 calc(-1 * var(--ts-space-2)) var(--ts-space-4);
        font-size: var(--ts-text-xs);
        font-weight: 600;
        color: var(--ts-muted);
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .group .item {
        font-weight: 500;
      }
      .group .tile,
      details.fold .tile {
        width: 32px;
        height: 32px;
        border-radius: 10px;
      }
      .group .tile svg,
      details.fold .tile svg {
        width: 17px;
        height: 17px;
      }
      .folds {
        display: grid;
        gap: var(--ts-space-2);
      }
      .sign-out {
        width: 100%;
      }
    `,
  ];
  static override properties = { ...SecurityScreen.properties, me: { attribute: false }, vehicles: { attribute: false } };

  declare me: Me | null;
  declare vehicles: Vehicle[];

  constructor() {
    super();
    this.me = null;
    this.vehicles = [];
  }

  protected screenTitle(): string {
    return t("profile.title");
  }

  override render() {
    return this.show(this.load, t("profile.title"), (sec) => {
      const admin = sec.admin;
      const row = (target: string, label: string, name: IconName) =>
        html`<li>
          <a class="item" href=${target}><span class="tile" aria-hidden="true">${icon(name)}</span><span class="label-text">${label}</span></a>
        </li>`;
      return html`<div class="stack">
        <div class="who">
          <span class="avatar" aria-hidden="true">${Array.from(sec.username)[0] ?? "?"}</span>
          <div>
            <h1>${sec.username}</h1>
            <p>${admin ? t("sec.adminOption") : t("sec.userOption")}</p>
          </div>
        </div>
        ${this.statusRegion()}

        <ul class="group">
          ${row(href({ name: "settings" }), t("nav.settings"), "sliders")}
          ${row(href({ name: "connection", vehicle: null }), t("nav.connection"), "link")}
          ${this.vehicles.length > 1 ? row(href({ name: "home" }), t("nav.fleet"), "layout-grid") : nothing}
        </ul>

        <p class="label">${t("profile.security")}</p>
        <div class="folds">
          ${this.passwordSection()} ${this.totpSection(sec)} ${this.passkeySection()} ${this.deviceSection(sec)}
        </div>

        ${admin
          ? html`<p class="label">${t("profile.sectionAdmin")}</p>
              <ul class="group">
                ${row(href({ name: "users" }), t("nav.users"), "users")}
                ${row(href({ name: "system" }), t("nav.system"), "server")}
              </ul>`
          : nothing}
        ${sec.totp_enabled && !sec.sudo ? this.sudoSection(sec) : nothing}

        <button type="button" class="danger sign-out" @click=${this.onSignOut}>${icon("log-out")}${t("nav.signOut")}</button>
        ${this.confirmation_()}
      </div>`;
    });
  }

  private readonly onSignOut = () => {
    this.dispatchEvent(new CustomEvent("ts-sign-out", { bubbles: true, composed: true }));
  };
}

customElements.define("screen-profile", ScreenProfile);

declare global {
  interface HTMLElementTagNameMap {
    "screen-profile": ScreenProfile;
  }
}
