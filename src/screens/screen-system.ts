import { html, nothing, type PropertyValues } from "lit";
import type { SystemInfo } from "../api/client.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import "../components/ts-summary-strip.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

const STATUS: Record<string, string> = {
  connected: "connecté",
  disconnected: "déconnecté",
  error: "en erreur",
  pending: "en attente",
};

/** Système: database, Fleet API budget, Tesla accounts and import cursors. */
export class ScreenSystem extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    load: { state: true },
    errors: { state: true },
    confirmation: { state: true },
  };

  declare load: Load<SystemInfo>;
  declare errors: FieldErrors;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.load = { state: "loading" };
    this.errors = {};
    this.confirmation = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("api")) void this.refresh();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && this.confirmation !== null) return;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.system());
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle("Système");
  }

  override render() {
    return this.show(this.load, "Système", (system) => {
      const fleet = system.fleet;
      return html`<div class="stack">
        <h1>Système</h1>
        ${this.statusRegion()}
        <section class="card" aria-labelledby="db">
          <h2 id="db">Base de données</h2>
          ${system.storage_alert ? html`<p class="notice alert" role="alert"><strong>Attention :</strong> ${system.storage_alert}</p>` : nothing}
          <ts-summary-strip .facts=${[
            { label: "Taille", value: system.database_size },
            { label: "Migrations appliquées", value: String(system.migrations) },
            { label: "Lignes dans positions_default", value: String(system.default_rows) },
            { label: "Authentification", value: `${system.auth_mode}, OIDC ${system.oidc_configured ? "configuré" : "absent"}` },
            { label: "Proxys autorisés", value: String(system.proxy_allowlist) },
          ]}></ts-summary-strip>
          ${system.sudo
            ? html`<p><a class="button" href="/system/backup" download>Télécharger une sauvegarde (SQL)</a></p>`
            : html`<p class="muted">La sauvegarde demande un administrateur avec le mode sudo actif (<a href="/app/security">Sécurité</a>).</p>`}
        </section>
        <section class="card" aria-labelledby="fleet">
          <h2 id="fleet">Fleet API</h2>
          ${fleet.pause ? html`<p class="notice alert" role="alert"><strong>En pause :</strong> ${fleet.pause}</p>` : nothing}
          <ts-summary-strip .facts=${[
            { label: "Aujourd'hui", value: `${fleet.today_calls} appels (${fleet.today_cost_usd} USD)` },
            { label: "Ce mois", value: `${fleet.month_calls} appels (${fleet.month_cost_usd} USD)` },
            { label: "Plafond par jour", value: fleet.daily_cap },
            { label: "Plafond par mois", value: fleet.monthly_cap },
          ]}></ts-summary-strip>
          <p class="muted">Estimation : 1 USD pour 500 appels vehicle_data, avant le crédit mensuel de 10 USD. Les réponses 408 comptent.</p>
          ${fleet.blocked_since ? html`<p>Bloqué par Tesla depuis ${fleet.blocked_since}, prochain essai à ${fleet.next_probe ?? "—"}.</p>` : nothing}
          ${system.admin && fleet.billing_paused
            ? html`<button type="button" class="primary" ?disabled=${this.busy} @click=${this.onResume}>Reprendre vehicle_data</button>`
            : nothing}
        </section>
        <section class="card" aria-labelledby="accounts">
          <h2 id="accounts">Comptes Tesla</h2>
          <ul class="plain stack">
            ${system.accounts.map(
              (account) => html`<li class="actions">
                <span>${account.label} : ${STATUS[account.status] ?? account.status}</span>
                ${system.sudo
                  ? html`<button type="button" class="danger" ?disabled=${this.busy}
                      @click=${(event: Event) => {
                        this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                        this.confirmation = {
                          title: "Déconnecter le compte ?",
                          message: `Déconnecter le compte Tesla « ${account.label} » ? Ses jetons sont effacés ; les données des voitures restent.`,
                          confirmLabel: `Déconnecter « ${account.label} »`,
                          danger: true,
                          run: () => this.disconnect(account.id, account.label),
                        };
                      }}>Déconnecter « ${account.label} »</button>`
                  : nothing}
              </li>`,
            )}
          </ul>
          ${system.sudo
            ? html`<form class="edit" id="account-form" novalidate @submit=${this.onAdd}>
                ${field({ id: "label", label: "Libellé du nouveau compte Fleet", value: "", required: true, maxlength: 80, error: this.errors.label })}
                <div class="actions"><button type="submit" ?disabled=${this.busy}>Ajouter un compte Fleet</button></div>
              </form>`
            : system.admin
              ? html`<p class="muted">Ajouter ou déconnecter un compte demande le mode sudo (<a href="/app/security">Sécurité</a>).</p>`
              : nothing}
        </section>
        <section class="card" aria-labelledby="cursors">
          <h2 id="cursors">Curseurs d'import</h2>
          ${system.cursors.length === 0
            ? html`<p class="muted">Aucun import en cours.</p>`
            : html`<ul>${system.cursors.map((item) => html`<li>${item.source} : ${String(item.cursor)}</li>`)}</ul>`}
        </section>
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  private async reload() {
    const load = await this.fetch((api) => api.system());
    if (load.state === "ready") this.load = load;
  }

  private readonly onResume = async () => {
    const failure = await this.perform((api) => api.resumeFleet(), "vehicle_data reprend.");
    if (failure !== null) this.notice = failure;
    else await this.reload();
  };

  private async disconnect(id: number, label: string) {
    const failure = await this.perform((api) => api.disconnectAccount(id), `Le compte « ${label} » est déconnecté.`);
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) this.notice = failure;
    else await this.reload();
  }

  private readonly onAdd = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const label = text(new FormData(form), "label");
    this.errors = label === "" ? { label: "Indiquez un libellé." } : label.length > 80 ? { label: "80 caractères au plus." } : {};
    if (label !== "" && label.length <= 80) {
      const failure = await this.perform((api) => api.addAccount(label), `Compte « ${label} » ajouté.`);
      if (failure === null) {
        form.reset();
        await this.reload();
        return;
      }
      this.errors = { label: failure };
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#account-form");
  };
}

customElements.define("screen-system", ScreenSystem);

declare global {
  interface HTMLElementTagNameMap {
    "screen-system": ScreenSystem;
  }
}
