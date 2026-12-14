import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import type { Api, Security, TotpSecret } from "../api/client.js";
import { confirmDialog, openDialog, refusePassword, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import { icon, type IconName } from "../components/icons.js";
import { creationOptions, credentialJson, passkeysSupported } from "../lib/passkey.js";
import { intlTag, t } from "../i18n/i18n.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";
import { detailStyles } from "./detail-styles.js";
import { svgDataUrl } from "./screen-setup.js";

const scopes = (): { value: string; label: string }[] => [
  { value: "read", label: t("sec.read") },
  { value: "read:live", label: t("sec.live") },
  { value: "write", label: t("sec.write") },
  { value: "admin", label: t("sec.admin") },
];

/** Short local date and time, e.g. "3 Dec 2026, 14:05". */
export function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(intlTag(), { dateStyle: "medium", timeStyle: "short" }).format(date);
}

export function value(data: FormData, name: string): string {
  const raw = data.get(name);
  return typeof raw === "string" ? raw : "";
}

/**
 * A remembered device's label: the browser and system read from its user agent
 * ("Chrome · Android"), not the raw string.
 */
export function deviceLabel(raw: string): string {
  if (raw.trim() === "") return t("sec.unknownDevice");
  const browser = /Edg\//.test(raw)
    ? "Edge"
    : /Firefox\//.test(raw)
      ? "Firefox"
      : /Chrome\//.test(raw)
        ? "Chrome"
        : /Safari\//.test(raw)
          ? "Safari"
          : null;
  const system = /Android/.test(raw)
    ? "Android"
    : /iPhone|iPad|iOS/.test(raw)
      ? "iOS"
      : /Mac OS X|Macintosh/.test(raw)
        ? "macOS"
        : /Windows/.test(raw)
          ? "Windows"
          : /Linux|X11/.test(raw)
            ? "Linux"
            : null;
  const parts = [browser, system].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : raw.slice(0, 40);
}

/** Styles of the profile and accounts pages: folded sections, compact rows with an action. */
const securityStyles = css`
  img.qr {
    background: #fff;
    padding: 8px;
    border-radius: 8px;
  }
  fieldset {
    border: 1px solid var(--ts-control-border);
    border-radius: var(--ts-radius-sm);
  }
  details.fold > summary .state {
    margin-left: auto;
    font-size: var(--ts-text-sm);
    font-weight: 500;
    color: var(--ts-muted);
  }
  details.fold > summary .state.on {
    color: var(--ts-success);
  }
  ul.lines {
    margin: 0;
    padding: 0;
    list-style: none;
  }
  ul.lines > li {
    display: flex;
    align-items: center;
    gap: var(--ts-space-3);
    min-height: 56px;
    padding: var(--ts-space-2) 0;
  }
  ul.lines > li + li {
    border-top: 1px solid var(--ts-hairline);
  }
  ul.lines .what {
    flex: 1;
    min-width: 0;
  }
  ul.lines .what strong {
    display: block;
    font-weight: 600;
  }
  ul.lines .what small {
    display: block;
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
  }
  ul.lines button {
    flex: none;
    min-height: 36px;
    padding: 0 14px;
  }
  .codes {
    font-variant-numeric: tabular-nums;
  }
`;

/**
 * Shared by the profile (the user's own security) and the accounts page (admins):
 * loads `/api/v1/security` and renders its sections, folded so the page stays short.
 */
export abstract class SecurityScreen extends Screen {
  static override styles = [...Screen.styles, formStyles, detailStyles, securityStyles];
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
  protected opener: HTMLElement | null = null;

  /** Page title, announced after loading. */
  protected abstract screenTitle(): string;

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
    if (!quiet) this.announceTitle(this.screenTitle());
  }

  protected async reload() {
    const load = await this.fetch((api) => api.security());
    if (load.state === "ready") this.load = load;
  }

  /** A folded section: icon tile, heading, optional state on the right. */
  protected fold(id: string, name: IconName, title: string, body: TemplateResult, state?: { text: string; on?: boolean }) {
    return html`<details class="card fold" id=${`fold-${id}`}>
      <summary>
        <span class="tile" aria-hidden="true">${icon(name)}</span>
        <h2 id=${id}>${title}</h2>
        ${state ? html`<span class=${state.on === true ? "state on" : "state"}>${state.text}</span>` : nothing}
      </summary>
      ${body}
    </details>`;
  }

  protected errorText(message: string | undefined, id: string) {
    return message ? html`<p class="field-error" id=${id}>${t("common.errorLabel")} ${message}</p>` : nothing;
  }

  protected passwordSection() {
    const err = (id: string) => this.errors[id];
    const input = (id: string, label: string, auto: string) => html`<div class="field">
      <label for=${id}>${label}</label>
      <input id=${id} name=${id} type="password" required autocomplete=${auto}
        aria-invalid=${err(id) ? "true" : "false"} aria-describedby=${err(id) ? `${id}-error` : nothing} />
      ${this.errorText(err(id), `${id}-error`)}
    </div>`;
    return this.fold(
      "pw",
      "lock",
      t("sec.password"),
      html`<form class="edit" id="password-form" novalidate @submit=${this.onPassword}>
        ${input("current", t("sec.current"), "current-password")}
        ${input("password", t("sec.new"), "new-password")}
        ${input("confirm", t("sec.confirm"), "new-password")}
        <p class="hint muted">${t("sec.othersOut")}</p>
        <div class="actions"><button type="submit" ?disabled=${this.locked}>${t("sec.change")}</button></div>
      </form>`,
    );
  }

  protected totpSection(sec: Security) {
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
          <button type="submit" class="primary" ?disabled=${this.locked}>${t("setup.verify")}</button>
          <button type="button" ?disabled=${this.locked} @click=${() => (this.totp = null)}>${t("common.cancel")}</button>
        </div>
      </form>`;
    } else if (!sec.totp_enabled) {
      body = html`<p class="muted">${t("sec.totpOff")}</p>
        <button type="button" ?disabled=${this.locked} @click=${this.onTotpStart}>${t("sec.enableTotp")}</button>`;
    } else {
      body = html`<button type="button" ?disabled=${this.locked} @click=${this.onTotpChange}>${t("sec.changeApp")}</button>`;
    }
    const fold = this.fold("totp", "shield-check", t("sec.totp"), body, {
      text: sec.totp_enabled ? t("profile.totpOn") : t("profile.totpOff"),
      on: sec.totp_enabled,
    });
    return fold;
  }

  protected passkeySection() {
    return this.fold(
      "pk",
      "key",
      t("sec.passkeys"),
      html`<p class="muted">${t("sec.passkeysText")}</p>
        ${passkeysSupported()
          ? html`<button type="button" ?disabled=${this.locked} @click=${this.onPasskey}>${t("sec.addPasskey")}</button>`
          : html`<p>${t("sec.noPasskey")}</p>`}`,
    );
  }

  protected deviceSection(sec: Security) {
    return this.fold(
      "devices",
      "server",
      t("sec.devices"),
      sec.devices.length === 0
        ? html`<p class="muted">${t("sec.noDevice")}</p>`
        : html`<ul class="lines">
            ${sec.devices.map((d) => {
              const label = deviceLabel(d.label);
              return html`<li>
                <span class="what"
                  ><strong>${label}</strong><small>${t("sec.lastUsed", formatDateTime(d.last_used), formatDateTime(d.expires))}</small></span
                >
                <button type="button" class="danger" aria-label=${t("sec.forget", label)} ?disabled=${this.locked}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: t("sec.forgetTitle"),
                      message: t("sec.forgetMessage", label),
                      confirmLabel: t("sec.forgetShort"),
                      danger: true,
                      run: () => this.act((api) => api.revokeDevice(d.family_id), t("sec.forgotten")),
                    });
                  }}>${t("sec.forgetShort")}</button>
              </li>`;
            })}
          </ul>`,
      { text: t("profile.devicesCount", sec.devices.length) },
    );
  }

  protected sessionSection(sec: Security) {
    return this.fold(
      "sessions",
      "activity",
      t("sec.sessions"),
      html`<ul class="lines">
        ${sec.sessions.map(
          (s) => html`<li>
            <span class="what"><strong>${s.username}${s.current ? t("sec.thisSession") : ""}</strong><small>${t("sec.lastSeen")} ${formatDateTime(s.last_seen)}</small></span>
            ${s.current
              ? nothing
              : html`<button type="button" class="danger" aria-label=${t("sec.closeMessage", s.username)} ?disabled=${this.locked}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: t("sec.closeTitle"),
                      message: t("sec.closeMessage", s.username),
                      confirmLabel: t("sec.closeSession"),
                      danger: true,
                      run: () => this.act((api) => api.revokeSession(s.id), t("sec.closed")),
                    });
                  }}>${t("sec.close")}</button>`}
          </li>`,
        )}
      </ul>`,
      { text: String(sec.sessions.length) },
    );
  }

  protected tokenSection(sec: Security) {
    return this.fold(
      "tokens",
      "link",
      t("sec.tokens"),
      html`${this.newToken !== null ? html`<p class="notice" role="status">${t("sec.newToken")} <code>${this.newToken}</code></p>` : nothing}
        <ul class="lines">
          ${sec.tokens.map(
            (tok) => html`<li>
              <span class="what"
                ><strong>${tok.name}</strong><small
                  >${tok.scopes.join(", ")}${tok.active ? "" : t("sec.revoked")}${tok.expires_at ? t("sec.expires", formatDateTime(tok.expires_at)) : ""}</small
                ></span
              >
              ${tok.active && sec.admin
                ? html`<button type="button" class="danger" aria-label=${t("sec.revoke", tok.name)} ?disabled=${this.locked}
                    @click=${(e: Event) => {
                      this.ask(e, {
                        title: t("sec.revokeTitle"),
                        message: t("sec.revokeMessage", tok.name),
                        confirmLabel: t("sec.revokeShort"),
                        danger: true,
                        run: () => this.act((api) => api.revokeToken(tok.id), t("sec.tokenRevoked")),
                      });
                    }}>${t("sec.revokeShort")}</button>`
                : nothing}
            </li>`,
          )}
        </ul>
        ${sec.admin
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
              <div class="actions"><button type="submit" ?disabled=${this.locked}>${t("sec.createToken")}</button></div>
            </form>`
          : nothing}`,
      { text: String(sec.tokens.filter((tok) => tok.active).length) },
    );
  }

  protected auditSection(sec: Security) {
    return this.fold(
      "audit",
      "calendar",
      t("sec.audit"),
      html`<div class="table-wrap"><table>
        <caption class="visually-hidden">${t("sec.last40")}</caption>
        <thead><tr><th scope="col">${t("sec.date")}</th><th scope="col">${t("sec.action")}</th><th scope="col">${t("sec.outcome")}</th></tr></thead>
        <tbody>${sec.audit.map((a) => html`<tr><td>${formatDateTime(a.at)}</td><td>${a.action}</td><td>${a.outcome}</td></tr>`)}</tbody>
      </table></div>`,
    );
  }

  protected confirmation_() {
    return confirmDialog(this, this.busy);
  }

  protected ask(event: Event, confirmation: Confirmation) {
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = confirmation;
  }

  /**
   * Asks for the user's own password before `work`, for the actions the server guards that way.
   * A wrong password keeps the dialog open with the refusal under the field.
   */
  protected askPassword(
    opener: HTMLElement | null,
    confirmation: Omit<Confirmation, "password" | "error" | "run">,
    work: (api: Api, password: string) => Promise<unknown>,
    success: string,
    after: () => Promise<void> = () => this.reload(),
  ) {
    this.opener = opener;
    this.confirmation = {
      ...confirmation,
      password: true,
      run: async (password) => {
        const failure = await this.perform((api) => work(api, password), success);
        if (failure !== null) {
          await refusePassword(this, failure);
          return;
        }
        this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
        this.confirmation = null;
        await after();
      },
    };
  }

  protected async act(work: Parameters<Screen["perform"]>[0], success: string) {
    const failure = await this.perform(work, success);
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) this.notice = failure;
    else await this.reload();
  }

  protected async afterForm(scope: string) {
    await this.updateComplete;
    focusFirstError(this.shadowRoot, scope);
  }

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

  /** First enroll: no password needed. */
  private readonly onTotpStart = async () => {
    const api = this.api;
    if (api === null) return;
    this.busy = true;
    try {
      this.totp = await api.startTotp(false);
      this.errors = {};
    } catch (error) {
      this.notice = error instanceof Error ? error.message : t("sec.refused");
    } finally {
      this.busy = false;
    }
  };

  /** Replacing an active authenticator needs the password again. */
  private readonly onTotpChange = (event: Event) => {
    let secret: TotpSecret | null = null;
    this.askPassword(
      event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
      { title: t("sec.changeAppTitle"), message: t("sec.changeAppMessage"), confirmLabel: t("sec.changeApp") },
      async (api, password) => {
        secret = await api.startTotp(true, password);
      },
      "",
      () => {
        this.totp = secret;
        this.errors = {};
        return Promise.resolve();
      },
    );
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
    const picked = data.getAll("scope").filter((s): s is string => typeof s === "string");
    if (name === "") this.errors = { token: t("sec.enterName") };
    else if (days !== "" && !/^\d{1,4}$/.test(days)) this.errors = { token: t("sec.badDays") };
    else {
      let token = "";
      const body = { name, scopes: picked, vehicle_ids: [], expires_days: days === "" ? null : Number(days) };
      if (picked.includes("admin")) {
        // An admin-scope token can do everything the admin can: the server wants the password.
        this.errors = {};
        this.askPassword(
          event.submitter instanceof HTMLElement ? event.submitter : null,
          { title: t("sec.adminTokenTitle"), message: t("sec.adminTokenMessage", name), confirmLabel: t("sec.createToken") },
          async (api, password) => {
            token = (await api.createToken({ ...body, current_password: password })).token;
          },
          t("sec.tokenCreated"),
          async () => {
            this.newToken = token;
            form.reset();
            await this.reload();
          },
        );
        return;
      }
      const failure = await this.perform(async (api) => {
        token = (await api.createToken(body)).token;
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
}
