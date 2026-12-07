import { css, html, nothing } from "lit";
import type { Me, Vehicle } from "../api/client.js";
import { href } from "../app/routes.js";
import { t } from "../i18n/i18n.js";
import { Screen, type RefreshOptions } from "./common.js";

/** Account hub: links to fleet, settings, Tesla connection, and admin screens. */
export class ScreenProfile extends Screen {
  static override styles = [
    ...Screen.styles,
    css`
      .group {
        margin: 0;
        padding: 0;
        list-style: none;
        border-top: 1px solid var(--ts-hairline);
      }
      .group + .label,
      .label + .group {
        margin-top: var(--ts-space-5);
      }
      .label {
        margin: 0 0 var(--ts-space-2);
        font-size: var(--ts-text-sm);
        font-weight: 600;
        color: var(--ts-muted);
        text-transform: uppercase;
        letter-spacing: 0.04em;
      }
      .group li {
        border-bottom: 1px solid var(--ts-hairline);
      }
      .group a,
      .group button {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        width: 100%;
        min-height: 48px;
        padding: 10px 0;
        border: 0;
        background: none;
        color: var(--ts-text);
        font: inherit;
        font-weight: 500;
        text-align: left;
        text-decoration: none;
        cursor: pointer;
      }
      .group a:hover,
      .group button:hover {
        color: var(--ts-accent);
      }
      .group .chevron {
        color: var(--ts-muted);
        font-weight: 400;
      }
      .who {
        margin: 0 0 var(--ts-space-4);
        color: var(--ts-muted);
      }
      .account-line {
        display: block;
        padding: 10px 0;
        min-height: 48px;
        line-height: 28px;
      }
      .sign-out {
        margin-top: var(--ts-space-6);
        color: var(--ts-danger);
      }
      .sign-out:hover {
        color: var(--ts-danger);
      }
    `,
  ];

  static override properties = {
    ...Screen.properties,
    me: { attribute: false },
    vehicles: { attribute: false },
  };

  declare me: Me | null;
  declare vehicles: Vehicle[];

  constructor() {
    super();
    this.me = null;
    this.vehicles = [];
  }

  override connectedCallback() {
    super.connectedCallback();
    this.announceTitle(t("profile.title"));
  }

  async refresh(_options?: RefreshOptions) {
    // Static hub: nothing to reload from the API.
  }

  override render() {
    const me = this.me;
    if (me === null) return nothing;
    const multi = this.vehicles.length > 1;
    const row = (target: string, label: string) =>
      html`<li>
        <a href=${target}><span>${label}</span><span class="chevron" aria-hidden="true">›</span></a>
      </li>`;
    return html`<div class="stack">
      <h1>${t("profile.heading")}</h1>
      <p class="who">${t("profile.signedInAs", me.username)}</p>

      <p class="label">${t("profile.sectionAccount")}</p>
      <ul class="group">
        ${multi ? row(href({ name: "home" }), t("nav.fleet")) : nothing}
        <li>
          <span class="account-line muted">${t("nav.accounts")}: ${me.username}</span>
        </li>
      </ul>

      <p class="label">${t("profile.sectionSettings")}</p>
      <ul class="group">
        ${row(href({ name: "settings" }), t("nav.settings"))}
        ${row(href({ name: "connection", vehicle: null }), t("nav.connection"))}
      </ul>

      ${me.admin
        ? html`<p class="label">${t("profile.sectionAdmin")}</p>
            <ul class="group">
              ${row(href({ name: "system" }), t("nav.system"))}
              ${row(href({ name: "security" }), t("nav.security"))}
            </ul>`
        : nothing}

      <ul class="group">
        <li>
          <button type="button" class="sign-out" @click=${this.onSignOut}>${t("nav.signOut")}</button>
        </li>
      </ul>
    </div>`;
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
