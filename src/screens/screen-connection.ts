import { html, nothing, type PropertyValues } from "lit";
import type { Api, Connection, GuideStep } from "../api/client.js";
import { href } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Status words always come with a shape (✓, !, ✕, ·): never colour alone. */
const TONE_MARK: Record<string, string> = { ok: "✓", warn: "!", bad: "✕", muted: "·" };

/** Connexion Tesla: the console's setup guide, its actions and the destructive ones behind a named confirmation. */
export class ScreenConnection extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { attribute: false },
    load: { state: true },
    confirmation: { state: true },
  };

  declare vehicle: number | null;
  declare load: Load<Connection>;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.vehicle = null;
    this.load = { state: "loading" };
    this.confirmation = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && this.confirmation !== null) return;
    const vehicle = this.vehicle;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.connection(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle("Connexion Tesla");
  }

  override render() {
    return this.show(this.load, "Connexion Tesla", (connection) => html`<div class="stack">
      <h1>Connexion Tesla</h1>
      ${this.statusRegion()}
      <p><strong>Avancement :</strong> ${connection.progress}</p>
      ${connection.shared_ok && connection.shared_names.length > 0
        ? html`<p class="muted">Ce compte Tesla sert aussi pour : ${connection.shared_names.join(", ")}.</p>`
        : nothing}
      <ol class="plain stack">${connection.steps.map((step) => this.step(step))}</ol>
      <p class="muted">Aucun secret n'est affiché : ni jeton, ni clé privée.</p>
      ${connection.show_disconnect ? this.disconnect(connection) : nothing}
      ${connection.sudo && connection.deletions.length > 0 ? this.deletions(connection) : nothing}
      ${confirmDialog(this, this.busy)}
    </div>`);
  }

  private step(step: GuideStep) {
    const id = `step-${String(step.index)}`;
    return html`<li class="card" aria-labelledby=${id}>
      <h2 id=${id}>${String(step.index + 1)}. ${step.title}${step.optional ? " (facultatif)" : ""}</h2>
      <p><strong>${TONE_MARK[step.tone] ?? "·"} ${step.label}</strong></p>
      ${step.detail ? html`<p>${step.detail}</p>` : nothing}
      ${step.help ? html`<p class="muted">${step.help}</p>` : nothing}
      ${step.cars.length > 0
        ? html`<ul>
            ${step.cars.map(
              (car) => html`<li>
                <strong>${car.name}</strong>${car.key ? ` — clé ${car.key}` : ""}${car.config ? ` — configuration ${car.config}` : ""}${car.stream ? ` — ${car.stream}` : ""}${car.health ? ` — ${TONE_MARK[car.health_tone] ?? "·"} ${car.health}` : ""}
              </li>`,
            )}
          </ul>`
        : nothing}
      <div class="actions">
        ${this.action(step)}
        ${step.show_refresh
          ? html`<button type="button" ?disabled=${this.busy} @click=${() => this.run((api) => api.refreshFleet(), "Jetons Fleet rafraîchis.")}>Rafraîchir</button>`
          : nothing}
      </div>
      ${step.manual
        ? html`<p class="muted">${step.manual.text}${step.manual.copies.map((copy) => html`<br />${copy.label} <code>${copy.value}</code>`)}</p>`
        : nothing}
    </li>`;
  }

  private action(step: GuideStep) {
    switch (step.action) {
      case "register_partner":
        return html`<button type="button" ?disabled=${this.busy} @click=${() => this.run((api) => api.registerPartner(), "Domaine enregistré chez Tesla.")}>Enregistrer le domaine</button>`;
      case "connect":
        return html`<a class="button primary" href="/auth/login">Connecter le compte Tesla</a>`;
      case "resend_telemetry":
        return html`<button type="button" ?disabled=${this.busy} @click=${() => this.run((api) => api.resendTelemetry(), "Configuration de télémétrie renvoyée.")}>Renvoyer la configuration</button>`;
      case "pair":
        return step.pair_url
          ? html`<div class="stack">
              <a href=${step.pair_url} rel="noreferrer noopener" target="_blank">Ajouter la clé virtuelle (ouvrir sur le téléphone)</a>
              ${step.pair_qr ? html`<img src=${step.pair_qr} width="180" height="180" alt="Code QR du lien d'ajout de la clé virtuelle" />` : nothing}
            </div>`
          : nothing;
      default:
        return nothing;
    }
  }

  private disconnect(connection: Connection) {
    return html`<section class="card" aria-labelledby="disconnect">
      <h2 id="disconnect">Déconnecter le compte Tesla</h2>
      <p>Efface les jetons Fleet stockés ici, retire la configuration de télémétrie si Tesla l'accepte et arrête l'interrogation. Les voitures, trajets, charges, positions et réglages sont conservés.</p>
      ${connection.revoke_url
        ? html`<p><a href=${connection.revoke_url} rel="noreferrer noopener" target="_blank">Ouvrir la page Tesla pour retirer l'application</a></p>`
        : nothing}
      <button type="button" class="danger" ?disabled=${this.busy}
        @click=${(event: Event) => {
          this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
          this.confirmation = {
            title: "Déconnecter le compte Tesla ?",
            message: "Déconnecter le compte Tesla de ce serveur ? Les jetons Fleet sont effacés ; les données des voitures restent.",
            confirmLabel: "Déconnecter le compte Tesla",
            danger: true,
            run: async () => {
              await this.run((api) => api.disconnectFleet("disconnect"), "Le compte Tesla est déconnecté.");
              this.closeDialog();
            },
          };
        }}>Déconnecter le compte Tesla</button>
    </section>`;
  }

  private deletions(connection: Connection) {
    return html`<section class="card" aria-labelledby="delete-cars">
      <h2 id="delete-cars">Supprimer les données d'une voiture</h2>
      <p>Supprime la voiture et toutes ses données (trajets, charges, positions). Action définitive.</p>
      <ul class="plain stack">
        ${connection.deletions.map(
          (car) => html`<li>
            <button type="button" class="danger" ?disabled=${this.busy}
              @click=${(event: Event) => {
                this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                this.confirmation = {
                  title: `Supprimer « ${car.name} » ?`,
                  message: `Supprimer définitivement la voiture « ${car.name} » et toutes ses données ? Les autres voitures ne sont pas touchées.`,
                  confirmLabel: `Supprimer « ${car.name} »`,
                  danger: true,
                  typed: { label: `Tapez le nom de la voiture (${car.name}) pour confirmer`, expected: car.name },
                  run: async () => {
                    const failure = await this.perform((api) => api.deleteVehicle(car.id, car.name), `« ${car.name} » a été supprimée.`);
                    this.closeDialog();
                    if (failure !== null) {
                      this.notice = failure;
                      return;
                    }
                    this.dispatchEvent(
                      new CustomEvent("ts-navigate", {
                        detail: { href: href({ name: "home" }), flash: `La voiture « ${car.name} » a été supprimée.`, reload: true },
                        bubbles: true,
                        composed: true,
                      }),
                    );
                  },
                };
              }}>Supprimer « ${car.name} »</button>
          </li>`,
        )}
      </ul>
    </section>`;
  }

  private closeDialog() {
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
  }

  private async run(work: (api: Api) => Promise<void>, success: string) {
    const failure = await this.perform(work, success);
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    const vehicle = this.vehicle;
    const load = await this.fetch((api) => api.connection(vehicle));
    if (load.state === "ready" && vehicle === this.vehicle) this.load = load;
  }
}

customElements.define("screen-connection", ScreenConnection);

declare global {
  interface HTMLElementTagNameMap {
    "screen-connection": ScreenConnection;
  }
}
