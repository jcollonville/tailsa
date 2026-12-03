import { html, nothing, type PropertyValues } from "lit";
import type { ChargeDetail } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { decimal, field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import "../components/ts-chart.js";
import "../components/ts-route-map.js";
import "../components/ts-summary-strip.js";
import { clock, duration, fmt, number, ofTheDay, place, unit } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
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
    return t("charge.heading", ofTheDay(charge.start_at, timeZone), clock(charge.start_at, timeZone));
  }

  override render() {
    return this.show(this.load, t("charge.title"), (charge) => {
      const timeZone = localTimeZone();
      const where = place(charge.address, charge.geofence);
      const kind = charge.is_dc === true ? t("charge.dc") : charge.is_dc === false ? t("charge.ac") : "—";
      const facts = [
        { label: t("charge.energyAdded"), value: fmt.energy(charge.energy_added_kwh) },
        { label: t("charge.energyUsed"), value: fmt.energy(charge.energy_used_kwh) },
        { label: t("charge.duration"), value: duration(charge.duration_s) },
        {
          label: t("charge.battery"),
          value:
            typeof charge.start_battery_level === "number" && typeof charge.end_battery_level === "number"
              ? `${number(charge.start_battery_level, 0)} → ${fmt.percent(charge.end_battery_level)}`
              : "—",
        },
        {
          label: t("charge.range"),
          value:
            typeof charge.start_rated_range_km === "number" && typeof charge.end_rated_range_km === "number"
              ? `${number(charge.start_rated_range_km, 0)} → ${unit(charge.end_rated_range_km, 0, "km")}`
              : "—",
        },
        { label: t("charge.maxPower"), value: fmt.power(charge.max_power_kw) },
        { label: t("charge.type"), value: charge.charger_type ?? kind },
        { label: t("charge.cost"), value: fmt.money(charge.cost) },
        { label: t("charge.outside"), value: fmt.temperature(charge.outside_temp_avg_c) },
      ];
      const samples = charge.samples;
      const charts = [
        timeChart(t("charge.power"), samples, [{ label: t("charge.power"), unit: "kW", decimals: 1, pick: (s) => s.charger_power_kw }], timeZone),
        timeChart(t("charge.battery"), samples, [{ label: t("charge.battery"), unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
        timeChart(
          t("charge.voltageCurrent"),
          samples,
          [
            { label: t("charge.voltage"), unit: "V", decimals: 0, pick: (s) => s.charger_voltage },
            { label: t("charge.current"), unit: "A", decimals: 0, pick: (s) => s.charger_current },
          ],
          timeZone,
        ),
      ].filter(hasData);
      const point =
        typeof charge.longitude === "number" && typeof charge.latitude === "number"
          ? ([charge.longitude, charge.latitude] as [number, number])
          : null;
      return html`<div class="stack">
        <h1>${this.heading(charge, timeZone)}</h1>
        ${this.statusRegion()}
        ${charge.note ? html`<p class="notice"><strong>${t("charge.note")}</strong> ${charge.note}</p>` : nothing}
        <p>
          <strong>${where?.name ?? t("charge.unknownPlace")}</strong>${where?.detail ? html` <span class="muted">(${where.detail})</span>` : nothing}<br />
          <span class="muted">${clock(charge.start_at, timeZone)} → ${charge.end_at ? clock(charge.end_at, timeZone) : t("charge.ongoing")}</span>
        </p>
        <section class="card" aria-labelledby="figures"><h2 id="figures">${t("charge.figures")}</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        <ts-route-map .point=${point} label=${t("charge.place")}></ts-route-map>
        ${charts.length > 0
          ? html`<section aria-labelledby="curves"><h2 id="curves">${t("charge.curves")}</h2>
              <div class="grid-2">${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart}></ts-chart></div>`)}</div>
            </section>`
          : html`<p class="muted">${t("charge.noSamples")}</p>`}
        ${charge.end_at ? this.editor(charge, timeZone) : html`<p class="notice">${t("charge.inProgress")}</p>`}
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  private editor(charge: ChargeDetail, timeZone: string) {
    const errors = this.errors;
    const label = t("charge.the", ofTheDay(charge.start_at, timeZone), clock(charge.start_at, timeZone));
    return html`<section class="card" aria-labelledby="edit-title">
        <h2 id="edit-title">${t("charge.edit")}</h2>
        <form class="edit" id="edit-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
          ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
          ${field({ id: "cost", label: t("charge.cost"), unit: "€", type: "number", step: "0.01", min: 0, value: typeof charge.cost === "number" ? String(charge.cost) : "", error: errors.cost, hint: t("charge.costHint") })}
          ${field({ id: "is_dc", label: t("charge.isDc"), type: "checkbox", value: String(charge.is_dc === true), error: errors.is_dc })}
          ${field({ id: "charger_type", label: t("charge.chargerType"), value: charge.charger_type ?? "", error: errors.charger_type, maxlength: 80, hint: t("charge.chargerHint") })}
          ${field({ id: "note", label: t("chargeNew.note"), type: "textarea", value: charge.note ?? "", error: errors.note, maxlength: 2000 })}
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>${t("charge.save")}</button></div>
        </form>
      </section>
      <div class="actions">
        <button type="button" class="danger" ?disabled=${this.busy}
          @click=${(event: Event) => {
            this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
            this.confirmation = {
              title: t("charge.deleteTitle"),
              message: t("charge.deleteMessage", label, charge.energy_added_kwh == null ? t("charge.unknownEnergy") : fmt.energy(charge.energy_added_kwh)),
              confirmLabel: t("charge.delete"),
              danger: true,
              run: () => this.trash(),
            };
          }}>${t("charge.delete")}</button>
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
    if (cost !== null && (Number.isNaN(cost) || cost < 0 || cost > 100_000)) errors.cost = t("charge.costRange");
    if (chargerType.length > 80) errors.charger_type = t("charge.max80");
    if (note.length > 2000) errors.note = t("common.max2000");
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
        t("charge.saved"),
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
    const failure = await this.perform((api) => api.trashCharge(this.vehicle, this.charge), t("charge.deleted"));
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.dispatchEvent(
      new CustomEvent("ts-navigate", {
        detail: { href: href(listRoute("charges", this.vehicle)), flash: t("charge.deletedFlash") },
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
