import { css, html, nothing, type PropertyValues } from "lit";
import type { Security, TotpSecret } from "../api/client.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import { creationOptions, credentialJson, passkeysSupported } from "../lib/passkey.js";
import { intlTag, t } from "../i18n/i18n.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";
import { svgDataUrl } from "./screen-setup.js";

const scopes = (): { value: string; label: string }[] => [
  { value: "read", label: t("sec.read") },
  { value: "read:live", label: t("sec.live") },
  { value: "write", label: t("sec.write") },
  { value: "admin", label: t("sec.admin") },
];

/** Short local date and time, e.g. "3 Dec 2026, 14:05". */
function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(intlTag(), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function value(data: FormData, name: string): string {
  const raw = data.get(name);
  return typeof raw === "string" ? raw : "";
}

/** Security: sudo, password, authenticator, passkeys, devices; for admins sessions, API tokens, users and access. */
export class ScreenSecurity extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      img.qr {
        background: #fff;
        padding: 8px;
        border-radius: 8px;
      }
      fieldset {
        border: 1px solid var(--ts-control-border);
        border-radius: 8px;
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    load: { state: true },
    errors: { state: true },
    confirmation: { state: true },
    totp: { state: true },
    recovery: { state: true },
    newToken: { state: true },
  };

  declare load: Load<Security>;
  declare errors: FieldErrors;
  declare confirmation: Confirmation | null;
  /** A replacement authenticator being set up. */
  declare totp: TotpSecret | null;
  /** Recovery codes of a just-replaced authenticator, shown once. */
  declare recovery: string[] | null;
  /** A just-created API token, shown once. */
  declare newToken: string | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.load = { state: "loading" };
    this.errors = {};
    this.confirmation = null;
    this.totp = null;
    this.recovery = null;
    this.newToken = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("api")) void this.refresh();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && (this.confirmation !== null || this.totp !== null)) return;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.security());
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(t("sec.title"));
  }

  private async reload() {
    const load = await this.fetch((api) => api.security());
    if (load.state === "ready") this.load = load;
  }

  override render() {
    return this.show(this.load, t("sec.title"), (sec) => html`<div class="stack">
      <h1>${t("sec.title")}</h1>
      ${this.statusRegion()}
      ${this.sudoSection(sec)} ${this.passwordSection()} ${this.totpSection(sec)} ${this.passkeySection()}
      ${this.deviceSection(sec)}
      ${sec.admin ? html`${this.sessionSection(sec)} ${this.tokenSection(sec)} ${this.userSection(sec)} ${this.auditSection(sec)}` : nothing}
      ${confirmDialog(this, this.busy)}
    </div>`);
  }

  private sudoSection(sec: Security) {
    return html`<section class="card" aria-labelledby="sudo">
      <h2 id="sudo">${t("sec.sudo")}</h2>
      ${sec.sudo
        ? html`<p>${t("sec.sudoOn")}</p>`
        : html`<p class="muted">${t("sec.sudoOff")}</p>
            <form class="edit" id="sudo-form" novalidate @submit=${this.onSudo}>
              <div class="field">
                <label for="sudo-password">${t("sec.password")}</label>
                <input id="sudo-password" name="password" type="password" required autocomplete="current-password"
                  aria-describedby=${this.errors.sudo ? "sudo-error" : nothing} aria-invalid=${this.errors.sudo ? "true" : "false"} />
                ${this.errors.sudo ? html`<p class="field-error" id="sudo-error">Erreur : ${this.errors.sudo}</p>` : nothing}
              </div>
              <div class="actions"><button type="submit" ?disabled=${this.busy}>${t("sec.sudoButton")}</button></div>
            </form>`}
    </section>`;
  }

  private passwordSection() {
    const err = (id: string) => this.errors[id];
    const input = (id: string, label: string, auto: string) => html`<div class="field">
      <label for=${id}>${label}</label>
      <input id=${id} name=${id} type="password" required autocomplete=${auto}
        aria-invalid=${err(id) ? "true" : "false"} aria-describedby=${err(id) ? `${id}-error` : nothing} />
      ${err(id) ? html`<p class="field-error" id=${`${id}-error`}>Erreur : ${err(id)}</p>` : nothing}
    </div>`;
    return html`<section class="card" aria-labelledby="pw">
      <h2 id="pw">${t("sec.password")}</h2>
      <form class="edit" id="password-form" novalidate @submit=${this.onPassword}>
        ${input("current", t("sec.current"), "current-password")}
        ${input("password", t("sec.new"), "new-password")}
        ${input("confirm", t("sec.confirm"), "new-password")}
        <p class="hint muted">${t("sec.othersOut")}</p>
        <div class="actions"><button type="submit" ?disabled=${this.busy}>${t("sec.change")}</button></div>
      </form>
    </section>`;
  }

  private totpSection(sec: Security) {
    let body;
    if (this.recovery !== null) {
      body = html`<p><strong>${t("sec.newCodes")}</strong> ${t("sec.oldCodes")}</p>
        <ol class="codes">${this.recovery.map((code) => html`<li><code>${code}</code></li>`)}</ol>
        <button type="button" @click=${() => (this.recovery = null)}>${t("sec.codesNoted")}</button>`;
    } else if (this.totp !== null) {
      body = html`<form class="edit" id="totp-form" novalidate @submit=${this.onTotpConfirm}>
        <p>${t("sec.scanNew")}</p>
        <img class="qr" src=${svgDataUrl(this.totp.qr_svg)} alt=${t("setup.qr")} width="200" height="200" />
        <p>${t("setup.key")} <code>${this.totp.grouped}</code></p>
        ${field({ id: "code", label: t("sec.codeShown"), value: "", required: true, maxlength: 8, autocomplete: "one-time-code", error: this.errors.code })}
        <div class="actions">
          <button type="submit" class="primary" ?disabled=${this.busy}>${t("setup.verify")}</button>
          <button type="button" ?disabled=${this.busy} @click=${() => (this.totp = null)}>${t("common.cancel")}</button>
        </div>
      </form>`;
    } else if (!sec.totp_enabled) {
      body = html`<p>${t("sec.totpOff")}</p>
        <button type="button" ?disabled=${this.busy} @click=${this.onTotpStart}>${t("sec.enableTotp")}</button>`;
    } else {
      body = html`<p>${t("sec.totpOn")}</p>
        ${sec.sudo
          ? html`<button type="button" ?disabled=${this.busy} @click=${this.onTotpStart}>${t("sec.changeApp")}</button>`
          : html`<p class="muted">${t("sec.changeAppSudo")}</p>`}`;
    }
    return html`<section class="card" aria-labelledby="totp">
      <h2 id="totp">${t("sec.totp")}</h2>
      ${body}
    </section>`;
  }

  private passkeySection() {
    const supported = passkeysSupported();
    return html`<section class="card" aria-labelledby="pk">
      <h2 id="pk">${t("sec.passkeys")}</h2>
      <p class="muted">${t("sec.passkeysText")}</p>
      ${supported
        ? html`<button type="button" ?disabled=${this.busy} @click=${this.onPasskey}>${t("sec.addPasskey")}</button>`
        : html`<p>${t("sec.noPasskey")}</p>`}
    </section>`;
  }

  private deviceSection(sec: Security) {
    return html`<section class="card" aria-labelledby="devices">
      <h2 id="devices">${t("sec.devices")}</h2>
      ${sec.devices.length === 0
        ? html`<p class="muted">${t("sec.noDevice")}</p>`
        : html`<ul class="plain stack">
            ${sec.devices.map(
              (d) => html`<li class="actions">
                <span>${t("sec.deviceLine", d.label, formatDateTime(d.last_used), formatDateTime(d.expires))}</span>
                <button type="button" class="danger" ?disabled=${this.busy}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: t("sec.forgetTitle"),
                      message: t("sec.forgetMessage", d.label),
                      confirmLabel: t("sec.forget", d.label),
                      danger: true,
                      run: () => this.act((api) => api.revokeDevice(d.family_id), t("sec.forgotten")),
                    });
                  }}>${t("sec.forget", d.label)}</button>
              </li>`,
            )}
          </ul>`}
    </section>`;
  }

  private sessionSection(sec: Security) {
    return html`<section class="card" aria-labelledby="sessions">
      <h2 id="sessions">${t("sec.sessions")}</h2>
      <div class="table-wrap"><table>
        <caption class="visually-hidden">${t("sec.sessions")}</caption>
        <thead><tr><th scope="col">${t("sec.user")}</th><th scope="col">${t("sec.lastSeen")}</th><th scope="col"><span class="visually-hidden">${t("sec.action")}</span></th></tr></thead>
        <tbody>
          ${sec.sessions.map(
            (s) => html`<tr>
              <td>${s.username}${s.current ? t("sec.thisSession") : ""}</td>
              <td>${formatDateTime(s.last_seen)}</td>
              <td>${s.current
                ? nothing
                : html`<button type="button" class="danger" ?disabled=${this.busy}
                    @click=${(e: Event) => {
                      this.ask(e, {
                        title: t("sec.closeTitle"),
                        message: t("sec.closeMessage", s.username),
                        confirmLabel: t("sec.closeSession"),
                        danger: true,
                        run: () => this.act((api) => api.revokeSession(s.id), t("sec.closed")),
                      });
                    }}>${t("sec.close")}</button>`}</td>
            </tr>`,
          )}
        </tbody>
      </table></div>
    </section>`;
  }

  private tokenSection(sec: Security) {
    return html`<section class="card" aria-labelledby="tokens">
      <h2 id="tokens">${t("sec.tokens")}</h2>
      ${this.newToken !== null
        ? html`<p class="notice" role="status">${t("sec.newToken")} <code>${this.newToken}</code></p>`
        : nothing}
      <ul class="plain stack">
        ${sec.tokens.map(
          (tok) => html`<li class="actions">
            <span>${tok.name} (${tok.scopes.join(", ")})${tok.active ? "" : t("sec.revoked")}${tok.expires_at ? t("sec.expires", formatDateTime(tok.expires_at)) : ""}</span>
            ${tok.active && sec.sudo
              ? html`<button type="button" class="danger" ?disabled=${this.busy}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: t("sec.revokeTitle"),
                      message: t("sec.revokeMessage", tok.name),
                      confirmLabel: t("sec.revoke", tok.name),
                      danger: true,
                      run: () => this.act((api) => api.revokeToken(tok.id), t("sec.tokenRevoked")),
                    });
                  }}>${t("sec.revoke", tok.name)}</button>`
              : nothing}
          </li>`,
        )}
      </ul>
      ${sec.sudo
        ? html`<form class="edit" id="token-form" novalidate @submit=${this.onToken}>
            ${field({ id: "token-name", label: t("sec.tokenName"), value: "", required: true, maxlength: 80, error: this.errors.token })}
            <fieldset>
              <legend>${t("sec.scopes")}</legend>
              ${scopes().map(
                (scope) => html`<div class="field check">
                  <input type="checkbox" id=${`scope-${scope.value}`} name="scope" value=${scope.value} ?checked=${scope.value.startsWith("read")} />
                  <label for=${`scope-${scope.value}`}>${scope.label} (${scope.value})</label>
                </div>`,
              )}
            </fieldset>
            ${field({ id: "token-days", label: t("sec.expiresAfter"), unit: t("sec.days"), type: "number", value: "", hint: t("sec.never") })}
            <div class="actions"><button type="submit" ?disabled=${this.busy}>${t("sec.createToken")}</button></div>
          </form>`
        : html`<p class="muted">${t("sec.tokenSudo")}</p>`}
    </section>`;
  }

  private userSection(sec: Security) {
    return html`<section class="card" aria-labelledby="users">
      <h2 id="users">${t("sec.users")}</h2>
      <ul>${sec.users.map((u) => html`<li>${u.username} (${u.role === "admin" ? t("sec.roleAdmin") : t("sec.roleUser")})</li>`)}</ul>
      ${sec.access.length > 0
        ? html`<h3>${t("sec.carAccess")}</h3>
            <ul>${sec.access.map((a) => html`<li>${a.username} : ${a.vehicle} (${a.role === "owner" ? t("sec.owner") : t("sec.viewer")})</li>`)}</ul>`
        : nothing}
      ${sec.sudo
        ? html`<form class="edit" id="user-form" novalidate @submit=${this.onUser}>
              <h3>${t("sec.newUser")}</h3>
              ${field({ id: "new-username", label: t("sec.username"), value: "", required: true, maxlength: 64, error: this.errors.user })}
              <div class="field">
                <label for="new-password">${t("sec.tempPassword")}</label>
                <input id="new-password" name="new-password" type="password" required minlength="12" autocomplete="new-password" />
              </div>
              ${field({ id: "new-role", label: t("sec.role"), type: "select", value: "user", options: [{ value: "user", label: t("sec.userOption") }, { value: "admin", label: t("sec.adminOption") }] })}
              <div class="actions"><button type="submit" ?disabled=${this.busy}>${t("sec.createUser")}</button></div>
            </form>
            <form class="edit" id="access-form" novalidate @submit=${this.onAccess}>
              <h3>${t("sec.grant")}</h3>
              ${field({ id: "access-user", label: t("sec.user"), type: "select", value: "", options: sec.users.map((u) => ({ value: String(u.id), label: u.username })) })}
              ${field({ id: "access-vehicle", label: t("sec.carNumber"), type: "number", value: "", required: true, error: this.errors.access })}
              ${field({ id: "access-role", label: t("sec.access"), type: "select", value: "viewer", options: [{ value: "viewer", label: t("sec.readOption") }, { value: "owner", label: t("sec.ownerOption") }, { value: "", label: t("sec.none") }] })}
              <div class="actions"><button type="submit" ?disabled=${this.busy}>${t("sec.saveAccess")}</button></div>
            </form>`
        : html`<p class="muted">${t("sec.userSudo")}</p>`}
    </section>`;
  }

  private auditSection(sec: Security) {
    return html`<section class="card" aria-labelledby="audit">
      <h2 id="audit">${t("sec.audit")}</h2>
      <div class="table-wrap"><table>
        <caption class="visually-hidden">${t("sec.last40")}</caption>
        <thead><tr><th scope="col">${t("sec.date")}</th><th scope="col">${t("sec.action")}</th><th scope="col">${t("sec.outcome")}</th></tr></thead>
        <tbody>${sec.audit.map((a) => html`<tr><td>${formatDateTime(a.at)}</td><td>${a.action}</td><td>${a.outcome}</td></tr>`)}</tbody>
      </table></div>
    </section>`;
  }

  private ask(event: Event, confirmation: Confirmation) {
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = confirmation;
  }

  private async act(work: Parameters<Screen["perform"]>[0], success: string) {
    const failure = await this.perform(work, success);
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) this.notice = failure;
    else await this.reload();
  }

  private async afterForm(scope: string) {
    await this.updateComplete;
    focusFirstError(this.shadowRoot, scope);
  }

  private readonly onSudo = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const password = value(new FormData(event.target), "password");
    const failure = password === "" ? t("sec.enterPassword") : await this.perform((api) => api.sudo(password), t("sec.sudoActive"));
    this.errors = failure === null ? {} : { sudo: failure };
    if (failure === null) await this.reload();
    else await this.afterForm("#sudo-form");
  };

  private readonly onPassword = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const data = new FormData(form);
    const [current, password, confirm] = [value(data, "current"), value(data, "password"), value(data, "confirm")];
    if (current === "") this.errors = { current: t("sec.enterCurrent") };
    else if (password.length < 12) this.errors = { password: t("sec.min12") };
    else if (password !== confirm) this.errors = { confirm: t("sec.mismatch") };
    else {
      const failure = await this.perform((api) => api.changePassword(current, password, confirm), t("sec.changed"));
      this.errors = failure === null ? {} : { current: failure };
      if (failure === null) {
        form.reset();
        return;
      }
    }
    await this.afterForm("#password-form");
  };

  private readonly onTotpStart = async () => {
    const api = this.api;
    if (api === null) return;
    this.busy = true;
    try {
      // First enroll needs no sudo; replacing an existing secret does (`reset: true`).
      const reset = this.load.state === "ready" && this.load.data.totp_enabled;
      this.totp = await api.startTotp(reset);
      this.errors = {};
    } catch (error) {
      this.notice = error instanceof Error ? error.message : t("sec.refused");
    } finally {
      this.busy = false;
    }
  };

  private readonly onTotpConfirm = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.api === null) return;
    const code = text(new FormData(event.target), "code").replace(/\s/g, "");
    const result: { codes: string[] } = { codes: [] };
    const failure = /^\d{6,8}$/.test(code)
      ? await this.perform(async (api) => {
          result.codes = (await api.confirmTotp(code)).recovery_codes;
        }, t("sec.appSaved"))
      : t("sec.code6");
    if (failure === null) {
      this.totp = null;
      this.recovery = result.codes;
      this.errors = {};
      await this.reload();
      return;
    }
    this.errors = { code: failure };
    await this.afterForm("#totp-form");
  };

  private readonly onPasskey = async () => {
    const api = this.api;
    if (api === null || this.busy) return;
    this.busy = true;
    this.notice = t("sec.preparing");
    try {
      const options = creationOptions(await api.passkeyStart());
      const cred = await navigator.credentials.create({ publicKey: options });
      if (!(cred instanceof PublicKeyCredential)) throw new Error("cancelled");
      await api.passkeyFinish(credentialJson(cred));
      this.notice = t("sec.passkeySaved");
    } catch {
      this.notice = t("sec.passkeyFailed");
    } finally {
      this.busy = false;
    }
  };

  private readonly onToken = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const data = new FormData(form);
    const name = text(data, "token-name");
    const days = text(data, "token-days");
    const scopes = data.getAll("scope").filter((s): s is string => typeof s === "string");
    if (name === "") this.errors = { token: t("sec.enterName") };
    else if (days !== "" && !/^\d{1,4}$/.test(days)) this.errors = { token: t("sec.badDays") };
    else {
      let token = "";
      const failure = await this.perform(async (api) => {
        token = (await api.createToken({ name, scopes, vehicle_ids: [], expires_days: days === "" ? null : Number(days) })).token;
      }, t("sec.tokenCreated"));
      this.errors = failure === null ? {} : { token: failure };
      if (failure === null) {
        this.newToken = token;
        form.reset();
        await this.reload();
        return;
      }
    }
    await this.afterForm("#token-form");
  };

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

  private readonly onAccess = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const data = new FormData(event.target);
    const user = Number(text(data, "access-user"));
    const vehicle = Number(text(data, "access-vehicle"));
    const role = text(data, "access-role");
    if (!Number.isInteger(vehicle) || vehicle <= 0) this.errors = { access: t("sec.enterCar") };
    else {
      const failure = await this.perform(
        (api) => api.setAccess({ user_id: user, vehicle_id: vehicle, role: role === "" ? null : role }),
        t("sec.accessSaved"),
      );
      this.errors = failure === null ? {} : { access: failure };
      if (failure === null) {
        await this.reload();
        return;
      }
    }
    await this.afterForm("#access-form");
  };
}

customElements.define("screen-security", ScreenSecurity);

declare global {
  interface HTMLElementTagNameMap {
    "screen-security": ScreenSecurity;
  }
}
