import { html, nothing, type PropertyValues } from "lit";
import type { ChargeDetail } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { decimal, field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import "../components/ts-chart.js";
import "../components/ts-route-map.js";
import "../components/ts-summary-strip.js";
import { clock, dayLabel, duration, fmt, number, place, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { hasData, timeChart } from "./series.js";

/** One charging session: figures, location and power, battery and voltage curves. */
export class ScreenCharge extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    charge: { type: Number },
    load: { state: true },
    errors: { state: true },
    formError: { state: true },
    confirmation: { state: true },
  };

  declare vehicle: number;
  declare charge: number;
  declare load: Load<ChargeDetail>;
  declare errors: FieldErrors;
  declare formError: string;
  declare confirmation: Confirmation | null;

  private editing = false;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.vehicle = 0;
    this.charge = 0;
    this.load = { state: "loading" };
    this.errors = {};
    this.formError = "";
    this.confirmation = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("charge") || changed.has("api")) {
      this.notice = "";
      void this.refresh();
    }
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && (this.editing || (this.load.state === "ready" && this.load.data.end_at))) return;
    const id = this.charge;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.charge(id));
    if (id !== this.charge) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet && load.state === "ready") this.announceTitle(this.heading(load.data, localTimeZone()));
  }

  private heading(charge: ChargeDetail, timeZone: string): string {
    return `Charge du ${dayLabel(charge.start_at, timeZone).toLocaleLowerCase("fr")} à ${clock(charge.start_at, timeZone)}`;
  }

  override render() {
    return this.show(this.load, "Charge", (charge) => {
      const timeZone = localTimeZone();
      const where = place(charge.address, charge.geofence);
      const kind = charge.is_dc === true ? "Rapide (DC)" : charge.is_dc === false ? "Normale (AC)" : "—";
      const facts = [
        { label: "Énergie ajoutée", value: fmt.energy(charge.energy_added_kwh) },
        { label: "Énergie consommée", value: fmt.energy(charge.energy_used_kwh) },
        { label: "Durée", value: duration(charge.duration_s) },
        {
          label: "Batterie",
          value:
            typeof charge.start_battery_level === "number" && typeof charge.end_battery_level === "number"
              ? `${number(charge.start_battery_level, 0)} → ${fmt.percent(charge.end_battery_level)}`
              : "—",
        },
        {
          label: "Autonomie",
          value:
            typeof charge.start_rated_range_km === "number" && typeof charge.end_rated_range_km === "number"
              ? `${number(charge.start_rated_range_km, 0)} → ${unit(charge.end_rated_range_km, 0, "km")}`
              : "—",
        },
        { label: "Puissance max.", value: fmt.power(charge.max_power_kw) },
        { label: "Type", value: charge.charger_type ?? kind },
        { label: "Coût", value: fmt.money(charge.cost) },
        { label: "Température ext.", value: fmt.temperature(charge.outside_temp_avg_c) },
      ];
      const samples = charge.samples;
      const charts = [
        timeChart("Puissance", samples, [{ label: "Puissance", unit: "kW", decimals: 1, pick: (s) => s.charger_power_kw }], timeZone),
        timeChart("Batterie", samples, [{ label: "Batterie", unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
        timeChart(
          "Tension et courant",
          samples,
          [
            { label: "Tension", unit: "V", decimals: 0, pick: (s) => s.charger_voltage },
            { label: "Courant", unit: "A", decimals: 0, pick: (s) => s.charger_current },
          ],
          timeZone,
        ),
      ].filter(hasData);
      const point =
        typeof charge.longitude === "number" && typeof charge.latitude === "number"
          ? ([charge.longitude, charge.latitude] as [number, number])
          : null;
      const v = charge.vehicle_id;
      return html`<div class="stack">
        <p><a class="text-link" href=${href(listRoute("charges", v))}>← Toutes les charges</a></p>
        <h1>${this.heading(charge, timeZone)}</h1>
        ${this.statusRegion()}
        ${charge.note ? html`<p class="notice"><strong>Note :</strong> ${charge.note}</p>` : nothing}
        <p>
          <strong>${where?.name ?? "Lieu inconnu"}</strong>${where?.detail ? html` <span class="muted">(${where.detail})</span>` : nothing}<br />
          <span class="muted">${clock(charge.start_at, timeZone)} → ${charge.end_at ? clock(charge.end_at, timeZone) : "en cours"}</span>
        </p>
        <section class="card" aria-labelledby="figures"><h2 id="figures">Chiffres</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        <ts-route-map .point=${point} label="Lieu de la charge"></ts-route-map>
        ${charts.length > 0
          ? html`<section aria-labelledby="curves"><h2 id="curves">Courbes</h2>
              <div class="grid-2">${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}</div>
            </section>`
          : html`<p class="muted">Pas de mesures détaillées pour cette charge.</p>`}
        ${charge.end_at ? this.editor(charge, timeZone) : html`<p class="notice">Cette charge est en cours : elle pourra être modifiée une fois terminée.</p>`}
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  private editor(charge: ChargeDetail, timeZone: string) {
    const errors = this.errors;
    const label = this.heading(charge, timeZone).replace(/^Charge/, "la charge");
    return html`<section class="card" aria-labelledby="edit-title">
        <h2 id="edit-title">Modifier la charge</h2>
        <form class="edit" id="edit-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
          ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
          ${field({ id: "cost", label: "Coût", unit: "€", type: "number", step: "0.01", min: 0, value: typeof charge.cost === "number" ? String(charge.cost) : "", error: errors.cost, hint: "Laisser vide si inconnu." })}
          ${field({ id: "is_dc", label: "Charge rapide (DC)", type: "checkbox", value: String(charge.is_dc === true), error: errors.is_dc })}
          ${field({ id: "charger_type", label: "Type de borne", value: charge.charger_type ?? "", error: errors.charger_type, maxlength: 80, hint: "Par exemple : Superchargeur, Wallbox, prise." })}
          ${field({ id: "note", label: "Note", type: "textarea", value: charge.note ?? "", error: errors.note, maxlength: 2000 })}
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Enregistrer</button></div>
        </form>
      </section>
      <div class="actions">
        <button type="button" class="danger" ?disabled=${this.busy}
          @click=${(event: Event) => {
            this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
            this.confirmation = {
              title: "Supprimer la charge ?",
              message: `Supprimer ${label} (${charge.energy_added_kwh == null ? "énergie inconnue" : fmt.energy(charge.energy_added_kwh)}) ? Elle disparaît des listes et des statistiques.`,
              confirmLabel: "Supprimer la charge",
              danger: true,
              run: () => this.trash(),
            };
          }}>Supprimer la charge</button>
      </div>`;
  }

  private readonly onTyping = () => {
    this.editing = true;
  };

  private readonly onSave = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = new FormData(event.target);
    const cost = decimal(text(form, "cost"));
    const chargerType = text(form, "charger_type");
    const note = text(form, "note");
    const errors: FieldErrors = {};
    if (cost !== null && (Number.isNaN(cost) || cost < 0 || cost > 100_000)) errors.cost = "Indiquez un montant entre 0 et 100 000 €, par exemple 6,30.";
    if (chargerType.length > 80) errors.charger_type = "80 caractères au plus.";
    if (note.length > 2000) errors.note = "2000 caractères au plus.";
    this.errors = errors;
    this.formError = "";
    if (Object.keys(errors).length === 0) {
      const failure = await this.perform(
        (api) =>
          api.editCharge(this.vehicle, this.charge, {
            cost,
            is_dc: form.get("is_dc") === "on",
            charger_type: chargerType === "" ? null : chargerType,
            note: note === "" ? null : note,
          }),
        "Charge enregistrée.",
      );
      if (failure === null) {
        this.editing = false;
        const load = await this.fetch((api) => api.charge(this.charge));
        if (load.state === "ready") this.load = load;
        return;
      }
      this.formError = failure;
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#edit-form");
  };

  private async trash() {
    const failure = await this.perform((api) => api.trashCharge(this.vehicle, this.charge), "Charge supprimée.");
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.dispatchEvent(
      new CustomEvent("ts-navigate", {
        detail: { href: href(listRoute("charges", this.vehicle)), flash: "La charge a été supprimée." },
        bubbles: true,
        composed: true,
      }),
    );
  }
}

customElements.define("screen-charge", ScreenCharge);

declare global {
  interface HTMLElementTagNameMap {
    "screen-charge": ScreenCharge;
  }
}
