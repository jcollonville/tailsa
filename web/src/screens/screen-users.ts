import { css, html, nothing } from "lit";
import type { Security, User, Vehicle } from "../api/client.js";
import { field, text } from "../components/forms.js";
import { icon } from "../components/icons.js";
import { t } from "../i18n/i18n.js";
import { SecurityScreen, value } from "./screen-security.js";

/**
 * Accounts (admins): every account with its role, state and car access, the actions on it
 * (role, temporary password, two-factor reset, deletion), new accounts, then API tokens,
 * open sessions and the audit log. Changes need an admin; resetting or deleting another
 * account also asks for the admin's password.
 */
export class ScreenUsers extends SecurityScreen {
  static override styles = [
    ...SecurityScreen.styles,
    css`
      h1 {
        margin: 0;
      }
      .count {
        margin: 2px 0 0;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .people {
        display: grid;
        gap: var(--ts-space-2);
      }
      details.fold > summary .avatar {
        flex: none;
        display: grid;
        place-items: center;
        width: 36px;
        height: 36px;
        border-radius: 50%;
        background: var(--ts-nav-active);
        color: var(--ts-nav-ink);
        font-weight: 650;
        text-transform: uppercase;
      }
      details.fold > summary .who {
        flex: 1;
        min-width: 0;
        display: grid;
        gap: 4px;
      }
      details.fold > summary h2 {
        flex: none;
      }
      .badges {
        display: flex;
        flex-wrap: wrap;
        gap: 4px;
      }
      .badge {
        display: inline-flex;
        align-items: center;
        min-height: 22px;
        padding: 0 8px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
        font-size: var(--ts-text-xs);
        font-weight: 550;
        color: var(--ts-muted);
      }
      .badge.admin {
        background: var(--ts-nav-active);
        color: var(--ts-nav-ink);
      }
      .badge.warn {
        background: var(--ts-dc-soft);
        color: var(--ts-text);
      }
      .person {
        display: grid;
        gap: var(--ts-space-4);
      }
      .person h3 {
        margin: 0 0 var(--ts-space-2);
        font-size: var(--ts-text-sm);
        font-weight: 600;
        color: var(--ts-muted);
      }
      .inline {
        display: flex;
        flex-wrap: wrap;
        align-items: flex-end;
        gap: var(--ts-space-2);
      }
      .inline .field {
        flex: 1 1 11rem;
      }
      .cars {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .cars li {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ts-space-3);
        min-height: 52px;
      }
      .cars li + li {
        border-top: 1px solid var(--ts-hairline);
      }
      .cars select {
        flex: none;
        width: auto;
        min-height: 40px;
        font-size: var(--ts-text-sm);
      }
      .danger-zone {
        display: flex;
        flex-wrap: wrap;
        gap: var(--ts-space-2);
        padding-top: var(--ts-space-3);
        border-top: 1px solid var(--ts-hairline);
      }
      .folds {
        display: grid;
        gap: var(--ts-space-2);
      }
    `,
  ];
  static override properties = { ...SecurityScreen.properties, vehicles: { attribute: false } };

  /** Every car (admins see them all), for the access selects. */
  declare vehicles: Vehicle[];

  constructor() {
    super();
    this.vehicles = [];
  }

  protected screenTitle(): string {
    return t("users.title");
  }

  override render() {
    return this.show(this.load, t("users.title"), (sec) => html`<div class="stack">
      <div>
        <h1>${t("users.title")}</h1>
        <p class="count">${t("users.count", sec.users.length)}</p>
      </div>
      ${this.statusRegion()}
      <div class="people">${sec.users.map((user) => this.person(sec, user))}</div>
      ${sec.admin ? this.newUser() : nothing}
      <p class="eyebrow">${t("users.apiAndLogs")}</p>
      <div class="folds">${this.tokenSection(sec)} ${this.sessionSection(sec)} ${this.auditSection(sec)}</div>
      ${this.confirmation_()}
    </div>`);
  }

  /** One account, folded: name and badges; open, its role, car access and actions. */
  private person(sec: Security, user: User) {
    const admin = user.role === "admin";
    const access = new Map(sec.access.filter((a) => a.user_id === user.id).map((a) => [a.vehicle_id, a.role]));
    const id = `user-${String(user.id)}`;
    const editable = sec.admin;
    return html`<details class="card fold">
      <summary>
        <span class="avatar" aria-hidden="true">${Array.from(user.username)[0] ?? "?"}</span>
        <span class="who">
          <h2 id=${id}>${user.username}${user.current ? html` <span class="muted">(${t("users.you")})</span>` : nothing}</h2>
          <span class="badges">
            <span class=${admin ? "badge admin" : "badge"}>${admin ? t("sec.adminOption") : t("sec.userOption")}</span>
            ${user.totp_enabled ? nothing : html`<span class="badge warn">${t("users.noTotp")}</span>`}
            ${user.must_change_password ? html`<span class="badge warn">${t("users.mustChange")}</span>` : nothing}
          </span>
        </span>
      </summary>
      <div class="person">
        ${user.current
          ? html`<p class="muted">${t("users.selfNote")}</p>`
          : html`<form class="edit inline" novalidate @submit=${(e: SubmitEvent) => this.onRole(e, user)}>
              ${field({
                id: `${id}-role`,
                label: t("sec.role"),
                type: "select",
                value: user.role,
                options: [
                  { value: "user", label: t("sec.userOption") },
                  { value: "admin", label: t("sec.adminOption") },
                ],
              })}
              <button type="submit" ?disabled=${this.locked || !editable}>${t("users.saveRole")}</button>
            </form>`}

        <div>
          <h3>${t("users.cars")}</h3>
          ${this.vehicles.length === 0
            ? html`<p class="muted">${t("users.noCar")}</p>`
            : html`<ul class="cars">
                ${this.vehicles.map((car) => {
                  const name = car.name ?? t("nav.carN", car.id);
                  const current = access.get(car.id) ?? "";
                  return html`<li>
                    <label for=${`${id}-car-${String(car.id)}`}>${name}</label>
                    <select id=${`${id}-car-${String(car.id)}`} ?disabled=${this.locked || !editable}
                      @change=${(e: Event) => this.onAccess(e, user, car.id)}>
                      <option value="" ?selected=${current === ""}>${t("sec.none")}</option>
                      <option value="viewer" ?selected=${current === "viewer"}>${t("sec.readOption")}</option>
                      <option value="owner" ?selected=${current === "owner"}>${t("sec.ownerOption")}</option>
                    </select>
                  </li>`;
                })}
              </ul>`}
        </div>

        ${user.current
          ? nothing
          : html`<form class="edit inline" id=${`${id}-reset`} novalidate @submit=${(e: SubmitEvent) => this.onReset(e, user)}>
                <div class="field">
                  <label for=${`${id}-password`}>${t("sec.tempPassword")}</label>
                  <input id=${`${id}-password`} name="password" type="password" minlength="12" autocomplete="new-password"
                    aria-describedby=${`${id}-hint`} ?disabled=${!editable} />
                  <p class="hint muted" id=${`${id}-hint`}>${t("users.resetPasswordHint")}</p>
                  ${this.errorText(this.errors[`reset-${String(user.id)}`], `${id}-reset-error`)}
                </div>
                <button type="submit" ?disabled=${this.locked || !editable}>${t("users.resetPassword")}</button>
              </form>
              <div class="danger-zone">
                ${user.totp_enabled
                  ? html`<button type="button" ?disabled=${this.locked || !editable}
                      @click=${(e: Event) => {
                        this.askPassword(
                          e.currentTarget instanceof HTMLElement ? e.currentTarget : null,
                          {
                            title: t("users.resetTotpTitle"),
                            message: t("users.resetTotpMessage", user.username),
                            confirmLabel: t("users.resetTotp"),
                            danger: true,
                          },
                          (api, password) => api.updateUser(user.id, { reset_totp: true, current_password: password }),
                          t("users.totpReset", user.username),
                        );
                      }}>${icon("shield")}${t("users.resetTotp")}</button>`
                  : nothing}
                <button type="button" class="danger" ?disabled=${this.locked || !editable}
                  @click=${(e: Event) => {
                    this.askPassword(
                      e.currentTarget instanceof HTMLElement ? e.currentTarget : null,
                      {
                        title: t("users.deleteTitle"),
                        message: t("users.deleteMessage", user.username),
                        confirmLabel: t("users.delete"),
                        danger: true,
                      },
                      (api, password) => api.deleteUser(user.id, password),
                      t("users.deleted", user.username),
                    );
                  }}>${icon("trash")}${t("users.delete")}</button>
              </div>`}
      </div>
    </details>`;
  }

  private newUser() {
    return this.fold(
      "new-user",
      "user-plus",
      t("users.add"),
      html`<form class="edit" id="user-form" novalidate @submit=${this.onUser}>
        ${field({ id: "new-username", label: t("sec.username"), value: "", required: true, maxlength: 64, error: this.errors.user })}
        <div class="field">
          <label for="new-password">${t("sec.tempPassword")}</label>
          <input id="new-password" name="new-password" type="password" required minlength="12" autocomplete="new-password" />
        </div>
        ${field({
          id: "new-role",
          label: t("sec.role"),
          type: "select",
          value: "user",
          options: [
            { value: "user", label: t("sec.userOption") },
            { value: "admin", label: t("sec.adminOption") },
          ],
        })}
        <div class="actions"><button type="submit" class="primary" ?disabled=${this.locked}>${t("sec.createUser")}</button></div>
      </form>`,
    );
  }

  private async onRole(event: SubmitEvent, user: User) {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const role = text(new FormData(event.target), `user-${String(user.id)}-role`);
    if (role === user.role) return;
    await this.act((api) => api.updateUser(user.id, { role }), t("users.roleSaved", user.username));
  }

  private async onAccess(event: Event, user: User, vehicle: number) {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const role = event.target.value;
    await this.act(
      (api) => api.setAccess({ user_id: user.id, vehicle_id: vehicle, role: role === "" ? null : role }),
      t("sec.accessSaved"),
    );
  }

  private async onReset(event: SubmitEvent, user: User) {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const password = value(new FormData(form), "password");
    const key = `reset-${String(user.id)}`;
    if (password.length < 12) {
      this.errors = { [key]: t("sec.tempShort") };
      await this.afterForm(`#user-${String(user.id)}-reset`);
      return;
    }
    this.errors = {};
    this.askPassword(
      event.submitter instanceof HTMLElement ? event.submitter : null,
      {
        title: t("users.resetPasswordTitle", user.username),
        message: t("users.resetPasswordMessage"),
        confirmLabel: t("users.resetPassword"),
        danger: true,
      },
      (api, current) => api.updateUser(user.id, { password, current_password: current }),
      t("users.passwordReset", user.username),
      async () => {
        form.reset();
        await this.reload();
      },
    );
  }

  private readonly onUser = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const data = new FormData(form);
    const username = text(data, "new-username");
    const password = value(data, "new-password");
    const role = text(data, "new-role");
    if (username === "") this.errors = { user: t("sec.enterName") };
    else if (password.length < 12) this.errors = { user: t("sec.tempShort") };
    else {
      const failure = await this.perform((api) => api.createUser({ username, password, role }), t("sec.userCreated", username));
      this.errors = failure === null ? {} : { user: failure };
      if (failure === null) {
        form.reset();
        await this.reload();
        return;
      }
    }
    await this.afterForm("#user-form");
  };
}

customElements.define("screen-users", ScreenUsers);

declare global {
  interface HTMLElementTagNameMap {
    "screen-users": ScreenUsers;
  }
}
