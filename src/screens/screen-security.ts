import { css, html, nothing, type PropertyValues } from "lit";
import type { Security, TotpSecret } from "../api/client.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import { creationOptions, credentialJson, passkeysSupported } from "../lib/passkey.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";
import { svgDataUrl } from "./screen-setup.js";

const SCOPES: { value: string; label: string }[] = [
  { value: "read", label: "Lecture" },
  { value: "read:live", label: "Temps réel" },
  { value: "write", label: "Écriture" },
  { value: "admin", label: "Administration" },
];

/** Short local date and time, e.g. « 3 déc. 2026, 14:05 ». */
function formatDateTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat("fr-FR", { dateStyle: "medium", timeStyle: "short" }).format(date);
}

function value(data: FormData, name: string): string {
  const raw = data.get(name);
  return typeof raw === "string" ? raw : "";
}

/** Sécurité: sudo, password, authenticator, passkeys, devices; for admins sessions, API tokens, users and access. */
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
    if (!quiet) this.announceTitle("Sécurité");
  }

  private async reload() {
    const load = await this.fetch((api) => api.security());
    if (load.state === "ready") this.load = load;
  }

  override render() {
    return this.show(this.load, "Sécurité", (sec) => html`<div class="stack">
      <h1>Sécurité</h1>
      ${this.statusRegion()}
      ${this.sudoSection(sec)} ${this.passwordSection()} ${this.totpSection(sec)} ${this.passkeySection()}
      ${this.deviceSection(sec)}
      ${sec.admin ? html`${this.sessionSection(sec)} ${this.tokenSection(sec)} ${this.userSection(sec)} ${this.auditSection(sec)}` : nothing}
      ${confirmDialog(this, this.busy)}
    </div>`);
  }

  private sudoSection(sec: Security) {
    return html`<section class="card" aria-labelledby="sudo">
      <h2 id="sudo">Mode sudo</h2>
      ${sec.sudo
        ? html`<p>Actif : les actions sensibles (jetons, comptes, sauvegarde, suppression) sont permises pendant quelques minutes.</p>`
        : html`<p class="muted">Les actions sensibles demandent de confirmer votre mot de passe.</p>
            <form class="edit" id="sudo-form" novalidate @submit=${this.onSudo}>
              <div class="field">
                <label for="sudo-password">Mot de passe</label>
                <input id="sudo-password" name="password" type="password" required autocomplete="current-password"
                  aria-describedby=${this.errors.sudo ? "sudo-error" : nothing} aria-invalid=${this.errors.sudo ? "true" : "false"} />
                ${this.errors.sudo ? html`<p class="field-error" id="sudo-error">Erreur : ${this.errors.sudo}</p>` : nothing}
              </div>
              <div class="actions"><button type="submit" ?disabled=${this.busy}>Activer le mode sudo</button></div>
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
      <h2 id="pw">Mot de passe</h2>
      <form class="edit" id="password-form" novalidate @submit=${this.onPassword}>
        ${input("current", "Mot de passe actuel", "current-password")}
        ${input("password", "Nouveau mot de passe (12 caractères au moins)", "new-password")}
        ${input("confirm", "Confirmation", "new-password")}
        <p class="hint muted">Les autres sessions et appareils mémorisés sont déconnectés.</p>
        <div class="actions"><button type="submit" ?disabled=${this.busy}>Changer le mot de passe</button></div>
      </form>
    </section>`;
  }

  private totpSection(sec: Security) {
    let body;
    if (this.recovery !== null) {
      body = html`<p><strong>Nouveaux codes de secours, à noter maintenant :</strong> les anciens ne marchent plus.</p>
        <ol class="codes">${this.recovery.map((code) => html`<li><code>${code}</code></li>`)}</ol>
        <button type="button" @click=${() => (this.recovery = null)}>J'ai noté les codes</button>`;
    } else if (this.totp !== null) {
      body = html`<form class="edit" id="totp-form" novalidate @submit=${this.onTotpConfirm}>
        <p>Scannez ce code avec la nouvelle application, puis saisissez le code qu'elle affiche. L'ancienne cesse de fonctionner après la vérification.</p>
        <img class="qr" src=${svgDataUrl(this.totp.qr_svg)} alt="Code QR de la double authentification" width="200" height="200" />
        <p>Clé : <code>${this.totp.grouped}</code></p>
        ${field({ id: "code", label: "Code affiché", value: "", required: true, maxlength: 8, autocomplete: "one-time-code", error: this.errors.code })}
        <div class="actions">
          <button type="submit" class="primary" ?disabled=${this.busy}>Vérifier</button>
          <button type="button" ?disabled=${this.busy} @click=${() => (this.totp = null)}>Annuler</button>
        </div>
      </form>`;
    } else {
      body = html`<p>${sec.totp_enabled ? "Active." : "Inactive."}</p>
        ${sec.sudo
          ? html`<button type="button" ?disabled=${this.busy} @click=${this.onTotpStart}>Changer d'application d'authentification</button>`
          : html`<p class="muted">Changer d'application demande le mode sudo.</p>`}`;
    }
    return html`<section class="card" aria-labelledby="totp">
      <h2 id="totp">Double authentification</h2>
      ${body}
    </section>`;
  }

  private passkeySection() {
    const supported = passkeysSupported();
    return html`<section class="card" aria-labelledby="pk">
      <h2 id="pk">Passkeys</h2>
      <p class="muted">Une passkey (empreinte, visage, clé de sécurité) peut servir de second facteur.</p>
      ${supported
        ? html`<button type="button" ?disabled=${this.busy} @click=${this.onPasskey}>Ajouter une passkey</button>`
        : html`<p>Ce navigateur ne gère pas les passkeys.</p>`}
    </section>`;
  }

  private deviceSection(sec: Security) {
    return html`<section class="card" aria-labelledby="devices">
      <h2 id="devices">Appareils mémorisés</h2>
      ${sec.devices.length === 0
        ? html`<p class="muted">Aucun appareil mémorisé.</p>`
        : html`<ul class="plain stack">
            ${sec.devices.map(
              (d) => html`<li class="actions">
                <span>${d.label} — dernière utilisation ${formatDateTime(d.last_used)}, expire le ${formatDateTime(d.expires)}</span>
                <button type="button" class="danger" ?disabled=${this.busy}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: "Oublier cet appareil ?",
                      message: `« ${d.label} » devra se reconnecter avec le mot de passe et le code.`,
                      confirmLabel: `Oublier « ${d.label} »`,
                      danger: true,
                      run: () => this.act((api) => api.revokeDevice(d.family_id), "Appareil oublié."),
                    });
                  }}>Oublier « ${d.label} »</button>
              </li>`,
            )}
          </ul>`}
    </section>`;
  }

  private sessionSection(sec: Security) {
    return html`<section class="card" aria-labelledby="sessions">
      <h2 id="sessions">Sessions ouvertes</h2>
      <div class="table-wrap"><table>
        <caption class="visually-hidden">Sessions ouvertes</caption>
        <thead><tr><th scope="col">Utilisateur</th><th scope="col">Dernière activité</th><th scope="col"><span class="visually-hidden">Action</span></th></tr></thead>
        <tbody>
          ${sec.sessions.map(
            (s) => html`<tr>
              <td>${s.username}${s.current ? " (cette session)" : ""}</td>
              <td>${formatDateTime(s.last_seen)}</td>
              <td>${s.current
                ? nothing
                : html`<button type="button" class="danger" ?disabled=${this.busy}
                    @click=${(e: Event) => {
                      this.ask(e, {
                        title: "Fermer la session ?",
                        message: `La session de ${s.username} sera déconnectée.`,
                        confirmLabel: "Fermer la session",
                        danger: true,
                        run: () => this.act((api) => api.revokeSession(s.id), "Session fermée."),
                      });
                    }}>Fermer</button>`}</td>
            </tr>`,
          )}
        </tbody>
      </table></div>
    </section>`;
  }

  private tokenSection(sec: Security) {
    return html`<section class="card" aria-labelledby="tokens">
      <h2 id="tokens">Jetons d'API</h2>
      ${this.newToken !== null
        ? html`<p class="notice" role="status">Nouveau jeton, affiché une seule fois : <code>${this.newToken}</code></p>`
        : nothing}
      <ul class="plain stack">
        ${sec.tokens.map(
          (t) => html`<li class="actions">
            <span>${t.name} (${t.scopes.join(", ")})${t.active ? "" : " — révoqué"}${t.expires_at ? `, expire le ${formatDateTime(t.expires_at)}` : ""}</span>
            ${t.active && sec.sudo
              ? html`<button type="button" class="danger" ?disabled=${this.busy}
                  @click=${(e: Event) => {
                    this.ask(e, {
                      title: "Révoquer le jeton ?",
                      message: `Ce qui utilise « ${t.name} » perdra l'accès.`,
                      confirmLabel: `Révoquer « ${t.name} »`,
                      danger: true,
                      run: () => this.act((api) => api.revokeToken(t.id), "Jeton révoqué."),
                    });
                  }}>Révoquer « ${t.name} »</button>`
              : nothing}
          </li>`,
        )}
      </ul>
      ${sec.sudo
        ? html`<form class="edit" id="token-form" novalidate @submit=${this.onToken}>
            ${field({ id: "token-name", label: "Nom du nouveau jeton", value: "", required: true, maxlength: 80, error: this.errors.token })}
            <fieldset>
              <legend>Portées</legend>
              ${SCOPES.map(
                (scope) => html`<div class="field check">
                  <input type="checkbox" id=${`scope-${scope.value}`} name="scope" value=${scope.value} ?checked=${scope.value.startsWith("read")} />
                  <label for=${`scope-${scope.value}`}>${scope.label} (${scope.value})</label>
                </div>`,
              )}
            </fieldset>
            ${field({ id: "token-days", label: "Expire après", unit: "jours", type: "number", value: "", hint: "Vide : jamais." })}
            <div class="actions"><button type="submit" ?disabled=${this.busy}>Créer le jeton</button></div>
          </form>`
        : html`<p class="muted">Créer ou révoquer un jeton demande le mode sudo.</p>`}
    </section>`;
  }

  private userSection(sec: Security) {
    return html`<section class="card" aria-labelledby="users">
      <h2 id="users">Utilisateurs et accès</h2>
      <ul>${sec.users.map((u) => html`<li>${u.username} (${u.role === "admin" ? "administrateur" : "utilisateur"})</li>`)}</ul>
      ${sec.access.length > 0
        ? html`<h3>Accès aux voitures</h3>
            <ul>${sec.access.map((a) => html`<li>${a.username} : ${a.vehicle} (${a.role === "owner" ? "propriétaire" : "lecture"})</li>`)}</ul>`
        : nothing}
      ${sec.sudo
        ? html`<form class="edit" id="user-form" novalidate @submit=${this.onUser}>
              <h3>Nouvel utilisateur</h3>
              ${field({ id: "new-username", label: "Nom d'utilisateur", value: "", required: true, maxlength: 64, error: this.errors.user })}
              <div class="field">
                <label for="new-password">Mot de passe provisoire (12 caractères au moins)</label>
                <input id="new-password" name="new-password" type="password" required minlength="12" autocomplete="new-password" />
              </div>
              ${field({ id: "new-role", label: "Rôle", type: "select", value: "user", options: [{ value: "user", label: "Utilisateur" }, { value: "admin", label: "Administrateur" }] })}
              <div class="actions"><button type="submit" ?disabled=${this.busy}>Créer l'utilisateur</button></div>
            </form>
            <form class="edit" id="access-form" novalidate @submit=${this.onAccess}>
              <h3>Donner ou retirer l'accès à une voiture</h3>
              ${field({ id: "access-user", label: "Utilisateur", type: "select", value: "", options: sec.users.map((u) => ({ value: String(u.id), label: u.username })) })}
              ${field({ id: "access-vehicle", label: "Numéro de la voiture", type: "number", value: "", required: true, error: this.errors.access })}
              ${field({ id: "access-role", label: "Accès", type: "select", value: "viewer", options: [{ value: "viewer", label: "Lecture" }, { value: "owner", label: "Propriétaire" }, { value: "", label: "Aucun (retirer)" }] })}
              <div class="actions"><button type="submit" ?disabled=${this.busy}>Enregistrer l'accès</button></div>
            </form>`
        : html`<p class="muted">Créer un utilisateur ou changer un accès demande le mode sudo.</p>`}
    </section>`;
  }

  private auditSection(sec: Security) {
    return html`<section class="card" aria-labelledby="audit">
      <h2 id="audit">Journal d'audit</h2>
      <div class="table-wrap"><table>
        <caption class="visually-hidden">40 derniers événements</caption>
        <thead><tr><th scope="col">Date</th><th scope="col">Action</th><th scope="col">Résultat</th></tr></thead>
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
    const failure = password === "" ? "Indiquez votre mot de passe." : await this.perform((api) => api.sudo(password), "Mode sudo actif.");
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
    if (current === "") this.errors = { current: "Indiquez le mot de passe actuel." };
    else if (password.length < 12) this.errors = { password: "12 caractères au moins." };
    else if (password !== confirm) this.errors = { confirm: "Les mots de passe ne correspondent pas." };
    else {
      const failure = await this.perform((api) => api.changePassword(current, password, confirm), "Mot de passe changé.");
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
      this.totp = await api.startTotp(true);
      this.errors = {};
    } catch (error) {
      this.notice = error instanceof Error ? error.message : "Le serveur a refusé.";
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
        }, "Nouvelle application enregistrée.")
      : "Saisissez le code à 6 chiffres.";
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
    this.notice = "Préparation…";
    try {
      const options = creationOptions(await api.passkeyStart());
      const cred = await navigator.credentials.create({ publicKey: options });
      if (!(cred instanceof PublicKeyCredential)) throw new Error("cancelled");
      await api.passkeyFinish(credentialJson(cred));
      this.notice = "Passkey enregistrée.";
    } catch {
      this.notice = "Enregistrement impossible. Vérifiez le navigateur et réessayez.";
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
    if (name === "") this.errors = { token: "Indiquez un nom." };
    else if (days !== "" && !/^\d{1,4}$/.test(days)) this.errors = { token: "Durée en jours invalide." };
    else {
      let token = "";
      const failure = await this.perform(async (api) => {
        token = (await api.createToken({ name, scopes, vehicle_ids: [], expires_days: days === "" ? null : Number(days) })).token;
      }, "Jeton créé : copiez-le maintenant, il ne sera plus affiché.");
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
    if (username === "") this.errors = { user: "Indiquez un nom." };
    else if (password.length < 12) this.errors = { user: "Le mot de passe provisoire doit faire 12 caractères au moins." };
    else {
      const failure = await this.perform((api) => api.createUser({ username, password, role }), `Utilisateur « ${username} » créé.`);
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
    if (!Number.isInteger(vehicle) || vehicle <= 0) this.errors = { access: "Indiquez le numéro de la voiture." };
    else {
      const failure = await this.perform(
        (api) => api.setAccess({ user_id: user, vehicle_id: vehicle, role: role === "" ? null : role }),
        "Accès enregistré.",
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
