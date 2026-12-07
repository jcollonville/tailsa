import { css, html, nothing } from "lit";
import type { Me, Vehicle } from "../api/client.js";
import { href } from "../app/routes.js";
import { t } from "../i18n/i18n.js";
import { icon, type IconName } from "../components/icons.js";
import { Screen } from "./common.js";

/** Account hub: links to fleet, settings, Tesla connection, and admin screens. */
export class ScreenProfile extends Screen {
  static override styles = [
    ...Screen.styles,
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
        width: 56px;
        height: 56px;
        border-radius: 50%;
        background: linear-gradient(140deg, var(--ts-accent) 10%, var(--ts-charge) 130%);
        color: var(--ts-on-accent);
        font-size: var(--ts-text-xl);
        font-weight: 650;
        text-transform: uppercase;
      }
      .who h1 {
        margin: 0;
      }
      .who p {
        margin: 2px 0 0;
        color: var(--ts-muted);
      }
      .label {
        margin: var(--ts-space-3) 0 calc(-1 * var(--ts-space-2)) var(--ts-space-4);
        font-size: var(--ts-text-xs);
        font-weight: 600;
        color: var(--ts-muted);
        text-transform: uppercase;
        letter-spacing: 0.06em;
      }
      .group .item {
        font-weight: 500;
      }
      .group .tile {
        width: 34px;
        height: 34px;
        border-radius: 10px;
      }
      .group .tile svg {
        width: 18px;
        height: 18px;
      }
      .sign-out {
        width: 100%;
        margin-top: var(--ts-space-3);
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

  refresh(): Promise<void> {
    // Static hub: nothing to reload from the API.
    return Promise.resolve();
  }

  override render() {
    const me = this.me;
    if (me === null) return nothing;
    const multi = this.vehicles.length > 1;
    const row = (target: string, label: string, name: IconName) =>
      html`<li>
        <a class="item" href=${target}><span class="tile" aria-hidden="true">${icon(name)}</span><span class="label-text">${label}</span></a>
      </li>`;
    return html`<div class="stack">
      <div class="who">
        <span class="avatar" aria-hidden="true">${Array.from(me.username)[0] ?? "?"}</span>
        <div>
          <h1>${t("profile.heading")}</h1>
          <p>${t("profile.signedInAs", me.username)}</p>
        </div>
      </div>

      <p class="label">${t("profile.sectionAccount")}</p>
      <ul class="group">
        ${multi ? row(href({ name: "home" }), t("nav.fleet"), "layout-grid") : nothing}
        <li>
          <div class="item"><span class="tile" aria-hidden="true">${icon("circle-user")}</span><span class="label-text muted">${t("nav.accounts")}: ${me.username}</span></div>
        </li>
      </ul>

      <p class="label">${t("profile.sectionSettings")}</p>
      <ul class="group">
        ${row(href({ name: "settings" }), t("nav.settings"), "sliders")}
        ${row(href({ name: "connection", vehicle: null }), t("nav.connection"), "link")}
      </ul>

      ${me.admin
        ? html`<p class="label">${t("profile.sectionAdmin")}</p>
            <ul class="group">
              ${row(href({ name: "system" }), t("nav.system"), "server")}
              ${row(href({ name: "security" }), t("nav.security"), "shield-check")}
            </ul>`
        : nothing}

      <button type="button" class="danger sign-out" @click=${this.onSignOut}>${icon("log-out")}${t("nav.signOut")}</button>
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
