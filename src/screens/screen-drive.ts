import { html, nothing, type PropertyValues } from "lit";
import type { DriveDetail, Me } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, fromLocalInput, localInput, text, type FieldErrors } from "../components/forms.js";
import "../components/ts-chart.js";
import "../components/ts-route-map.js";
import type { LngLat } from "../components/ts-route-map.js";
import "../components/ts-summary-strip.js";
import type { Fact } from "../components/ts-summary-strip.js";
import { clock, duration, efficiency, fmt, number, ofTheDay, place, unit } from "../lib/format.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { cursorText, minuteStep, positionAt } from "./drive-cursor.js";
import { hasData, timeChart } from "./series.js";

const MAX_TEXT = 2000;

const NOT_MEASURED = "non mesurée";

/** Origin of the altitudes, shown once in the chart title, beside the dénivelé, and in the summary. */
function elevationOriginNote(origin: DriveDetail["elevation"]["origin"] | undefined): string {
  if (origin === "estimated") return "estimée d'après le relief";
  if (origin === "mixed") return "en partie estimée d'après le relief";
  return "";
}


/** « +20 m / −10 m », spoken as « montée 20 m, descente 10 m », or « non mesuré » when the pair is missing. */
function elevationChangeFact(drive: DriveDetail): Fact {
  const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
  const note = elevationOriginNote(drive.elevation.origin);
  // Gain and loss are written together. If either side is missing, the whole pair is unmeasured.
  if (!known(drive.elevation_gain_m) || !known(drive.elevation_loss_m)) {
    const fact: Fact = { label: "Dénivelé", value: "non mesuré" };
    if (note) fact.detail = note;
    return fact;
  }
  const fact: Fact = {
    label: "Dénivelé",
    value: `+${unit(drive.elevation_gain_m, 0, "m")} / −${unit(drive.elevation_loss_m, 0, "m")}`,
    spoken: `montée ${unit(drive.elevation_gain_m, 0, "m")}, descente ${unit(drive.elevation_loss_m, 0, "m")}`,
  };
  if (note) fact.detail = note;
  return fact;
}

/** « moy. 6,5 °C » with « min. 2,5 °C, max. 8,0 °C » underneath, or « non mesurée » (never 0 °C). */
function temperatureFact(label: string, avg?: number | null, min?: number | null, max?: number | null): Fact {
  const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
  if (!known(avg)) return { label, value: NOT_MEASURED };
  const fact: Fact = { label, value: `moy. ${fmt.temperature(avg)}` };
  if (known(min) && known(max)) fact.detail = `min. ${fmt.temperature(min)}, max. ${fmt.temperature(max)}`;
  return fact;
}

/** One drive: figures, route map and curves with a shared keyboard cursor, and the console's edits. */
export class ScreenDrive extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    drive: { type: Number },
    me: { attribute: false },
    load: { state: true },
    cursor: { state: true },
    errors: { state: true },
    formError: { state: true },
    confirmation: { state: true },
    trashed: { state: true },
  };

  declare vehicle: number;
  declare drive: number;
  declare me: Me | null;
  declare load: Load<DriveDetail>;
  /** Index of the shared cursor in `series`. */
  declare cursor: number;
  declare errors: FieldErrors;
  declare formError: string;
  declare confirmation: Confirmation | null;
  /** Set after "Mettre à la corbeille": the drive is gone from lists until restored. */
  declare trashed: string | null;

  private editing = false;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.vehicle = 0;
    this.drive = 0;
    this.me = null;
    this.load = { state: "loading" };
    this.cursor = 0;
    this.errors = {};
    this.formError = "";
    this.confirmation = null;
    this.trashed = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("drive") || changed.has("api")) {
      this.cursor = 0;
      this.trashed = null;
      this.notice = "";
      void this.refresh();
    }
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    // A finished drive does not change by itself; never disturb a form being typed in.
    if (quiet && (this.editing || (this.load.state === "ready" && this.load.data.end_at))) return;
    const id = this.drive;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.drive(id, 600));
    if (id !== this.drive) return;
    this.load = this.settle(this.load, load, quiet);
    if (load.state === "ready") this.cursor = Math.min(this.cursor, Math.max(0, load.data.series.length - 1));
    if (!quiet && load.state === "ready") this.announceTitle(this.heading(load.data, localTimeZone()));
  }

  private heading(drive: DriveDetail, timeZone: string): string {
    return `Trajet ${ofTheDay(drive.start_at, timeZone)} à ${clock(drive.start_at, timeZone)}`;
  }

  override render() {
    if (this.trashed !== null) return this.trashedView(this.trashed);
    return this.show(this.load, "Trajet", (drive) => {
      const timeZone = localTimeZone();
      const from = place(drive.start_address, drive.start_geofence);
      const to = place(drive.end_address, drive.end_geofence);
      const wh = efficiency(drive.energy_used_kwh, drive.distance_km);
      const rangeUsed =
        typeof drive.start_rated_range_km === "number" && typeof drive.end_rated_range_km === "number"
          ? drive.start_rated_range_km - drive.end_rated_range_km
          : null;
      const originNote = elevationOriginNote(drive.elevation.origin);
      const facts = [
        { label: "Distance", value: fmt.distance(drive.distance_km) },
        { label: "Durée", value: duration(drive.duration_s) },
        { label: "Énergie", value: fmt.energy(drive.energy_used_kwh) },
        { label: "Consommation", value: wh === null ? "—" : fmt.whPerKm(wh) },
        { label: "Vitesse moyenne", value: fmt.speed(drive.avg_speed_kmh) },
        { label: "Vitesse max.", value: fmt.speed(drive.max_speed_kmh) },
        {
          label: "Batterie",
          value:
            typeof drive.start_battery_level === "number" && typeof drive.end_battery_level === "number"
              ? `${number(drive.start_battery_level, 0)} → ${fmt.percent(drive.end_battery_level)}`
              : "—",
        },
        { label: "Autonomie utilisée", value: fmt.distance(rangeUsed) },
        elevationChangeFact(drive),
        {
          label: "Altitude",
          value:
            typeof drive.elevation.min_m === "number" && typeof drive.elevation.max_m === "number"
              ? `min. ${unit(drive.elevation.min_m, 0, "m")}, max. ${unit(drive.elevation.max_m, 0, "m")}`
              : NOT_MEASURED,
        },
        { label: "Puissance max.", value: fmt.power(drive.max_power_kw) },
        temperatureFact("Température extérieure", drive.outside_temp_avg_c, drive.temperatures.outside_min_c, drive.temperatures.outside_max_c),
        temperatureFact("Température habitacle", drive.inside_temp_avg_c, drive.temperatures.inside_min_c, drive.temperatures.inside_max_c),
      ];
      const route: LngLat[] = drive.route.map((point) => [point.longitude, point.latitude]);
      const charts = [
        timeChart("Vitesse", drive.series, [{ label: "Vitesse", unit: "km/h", decimals: 0, pick: (s) => s.speed_kmh }], timeZone),
        timeChart(
          originNote
            ? `Altitude (${originNote})`
            : "Altitude",
          drive.series,
          [{ label: "Altitude", unit: "m", decimals: 0, missing: NOT_MEASURED, pick: (s) => s.elevation_m }],
          timeZone,
          { kind: "area", ...(originNote ? { note: originNote } : {}) },
        ),
        timeChart("Puissance", drive.series, [{ label: "Puissance", unit: "kW", decimals: 0, pick: (s) => s.power_kw }], timeZone),
        timeChart("Batterie", drive.series, [{ label: "Batterie", unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
      ].filter(hasData);
      // Separate chart (no second axis): outside solid (series 0), cabin dashed (series 1).
      const temperatures = timeChart(
        "Température",
        drive.series,
        [
          { label: "Extérieur", unit: "°C", decimals: 1, missing: "non mesurée", pick: (s) => s.outside_temp_c },
          { label: "Habitacle", unit: "°C", decimals: 1, missing: "non mesurée", pick: (s) => s.inside_temp_c },
        ],
        timeZone,
      );
      const measured = hasData(temperatures);
      if (measured) charts.push(temperatures);
      const hasAltitude = drive.series.some((sample) => typeof sample.elevation_m === "number" && Number.isFinite(sample.elevation_m));
      const sample = drive.series[this.cursor];
      const cursorPoint = sample ? positionAt(drive.route, sample.recorded_at) : null;
      return html`<div class="stack">
        <p><a class="text-link" href=${href(listRoute("drives", drive.vehicle_id))}>← Tous les trajets</a></p>
        <h1>${this.heading(drive, timeZone)}</h1>
        ${this.statusRegion()}
        <p>
          <strong>De</strong> ${from?.name ?? "lieu inconnu"}${from?.detail ? html` <span class="muted">(${from.detail})</span>` : nothing}<br />
          <strong>À</strong> ${drive.end_at ? (to?.name ?? "lieu inconnu") : "en route"}${to?.detail && drive.end_at ? html` <span class="muted">(${to.detail})</span>` : nothing}<br />
          <span class="muted">${clock(drive.start_at, timeZone)} → ${drive.end_at ? clock(drive.end_at, timeZone) : "en cours"}</span>
        </p>
        ${drive.note || drive.tag
          ? html`<p class="notice">${drive.tag ? html`<strong>Étiquette :</strong> ${drive.tag}<br />` : nothing}${drive.note ? html`<strong>Note :</strong> ${drive.note}` : nothing}</p>`
          : nothing}
        <section class="card" aria-labelledby="figures"><h2 id="figures">Chiffres</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        ${drive.series.length > 1 ? this.cursorControl(drive, timeZone, measured, hasAltitude) : nothing}
        <ts-route-map .route=${route} .cursor=${cursorPoint} label="Carte du trajet"></ts-route-map>
        ${charts.length > 0
          ? html`<section aria-labelledby="curves"><h2 id="curves">Courbes</h2>
              <div class="grid-2">${charts.map((chart) => html`<div class="card"><ts-chart .data=${chart} .cursor=${this.cursor}></ts-chart></div>`)}</div>
            </section>`
          : html`<p class="muted">Pas de mesures détaillées pour ce trajet.</p>`}
        ${charts.length > 0 && !measured ? html`<p class="muted" id="no-temps">Température : non mesurée sur ce trajet.</p>` : nothing}
        ${drive.end_at ? this.editing_(drive, timeZone) : html`<p class="notice">Ce trajet est en cours : il pourra être modifié une fois terminé.</p>`}
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  /** Shared cursor: a native range input; the value is also printed next to it. */
  private cursorControl(drive: DriveDetail, timeZone: string, temperatures: boolean, altitude: boolean) {
    const sample = drive.series[this.cursor];
    const valueText = cursorText(sample, timeZone, temperatures, altitude);
    return html`<section class="card" aria-labelledby="cursor-title">
      <h2 id="cursor-title">Curseur carte et courbes</h2>
      <div class="field">
        <label for="cursor">Position dans le trajet</label>
        <input id="cursor" type="range" min="0" max=${String(drive.series.length - 1)} step="1"
          .value=${String(this.cursor)} aria-valuetext=${valueText} aria-describedby="cursor-help"
          @input=${this.onCursor} @keydown=${this.onCursorKey} />
        <output for="cursor" class="cursor-value">${valueText}</output>
        <p id="cursor-help" class="hint muted">Flèches : point suivant ou précédent. Page précédente / Page suivante : une minute.</p>
      </div>
    </section>`;
  }

  private readonly onCursor = (event: Event) => {
    if (event.target instanceof HTMLInputElement) this.cursor = Number(event.target.value);
  };

  private readonly onCursorKey = (event: KeyboardEvent) => {
    if (event.key !== "PageUp" && event.key !== "PageDown") return;
    if (this.load.state !== "ready") return;
    event.preventDefault();
    this.cursor = minuteStep(this.load.data.series, this.cursor, event.key === "PageUp" ? 1 : -1);
  };

  private editing_(drive: DriveDetail, timeZone: string) {
    const errors = this.errors;
    const admin = this.me?.admin === true && this.me.sudo;
    const label = this.heading(drive, timeZone).replace(/^Trajet/, "le trajet");
    const sample = drive.series[this.cursor];
    return html`<section class="card" aria-labelledby="edit-title">
        <h2 id="edit-title">Note et étiquette</h2>
        <form class="edit" id="edit-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
          ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
          ${field({ id: "tag", label: "Étiquette", value: drive.tag ?? "", error: errors.tag, maxlength: 80, hint: "Par exemple : travail, vacances." })}
          ${field({ id: "note", label: "Note", type: "textarea", value: drive.note ?? "", error: errors.note, maxlength: MAX_TEXT })}
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Enregistrer</button></div>
        </form>
      </section>
      <section class="card" aria-labelledby="tools-title">
        <h2 id="tools-title">Outils</h2>
        <div class="stack">
          <div class="actions">
            <button type="button" ?disabled=${this.busy} @click=${this.onRecompute}>Recalculer ce trajet</button>
          </div>
          <form class="edit" id="split-form" novalidate @submit=${this.onSplit} aria-labelledby="split-title">
            <h3 id="split-title">Découper le trajet</h3>
            ${field({
              id: "split-at",
              label: "Heure de découpe",
              type: "datetime-local",
              value: localInput(sample?.recorded_at ?? null),
              error: errors["split-at"],
              hint: "Prérempli avec la position du curseur. Le trajet est coupé en deux à cette heure.",
            })}
            <div class="actions"><button type="submit" ?disabled=${this.busy}>Découper</button></div>
          </form>
          <div class="actions">
            <button type="button" class="danger" ?disabled=${this.busy}
              @click=${(event: Event) => {
                this.ask(event, {
                  title: "Mettre à la corbeille ?",
                  message: `Mettre à la corbeille ${label} (${fmt.distance(drive.distance_km)}) ? Il pourra être restauré.`,
                  confirmLabel: "Mettre à la corbeille",
                  danger: true,
                  run: () => this.trash(drive, label),
                });
              }}>Mettre à la corbeille</button>
            ${admin
              ? html`<button type="button" class="danger" ?disabled=${this.busy}
                  @click=${(event: Event) => {
                    this.ask(event, {
                      title: "Supprimer définitivement ?",
                      message: `Supprimer définitivement ${label} (n° ${String(drive.id)}) ? Les positions sont gardées sans trajet. Cette action ne peut pas être annulée.`,
                      confirmLabel: "Supprimer définitivement",
                      danger: true,
                      typed: { label: `Tapez le numéro du trajet (${String(drive.id)}) pour confirmer`, expected: String(drive.id) },
                      run: () => this.purge(drive),
                    });
                  }}>Supprimer définitivement</button>`
              : nothing}
          </div>
        </div>
      </section>`;
  }

  private ask(event: Event, confirmation: Confirmation) {
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = confirmation;
  }

  private closeDialog() {
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
  }

  private readonly onTyping = () => {
    this.editing = true;
  };

  private readonly onSave = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = new FormData(event.target);
    const tag = text(form, "tag");
    const note = text(form, "note");
    const errors: FieldErrors = {};
    if (tag.length > 80) errors.tag = "80 caractères au plus.";
    if (note.length > MAX_TEXT) errors.note = `${String(MAX_TEXT)} caractères au plus.`;
    this.errors = errors;
    this.formError = "";
    if (Object.keys(errors).length > 0) {
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#edit-form");
      return;
    }
    const failure = await this.perform((api) => api.editDrive(this.vehicle, this.drive, { tag, note }), "Note et étiquette enregistrées.");
    if (failure !== null) {
      this.formError = failure;
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#edit-form");
      return;
    }
    this.editing = false;
    await this.reloadInPlace();
  };

  private readonly onRecompute = async () => {
    const failure = await this.perform((api) => api.recomputeDrive(this.vehicle, this.drive), "Trajet recalculé.");
    if (failure !== null) this.notice = failure;
    else await this.reloadInPlace();
  };

  private readonly onSplit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.load.state !== "ready") return;
    const drive = this.load.data;
    const at = fromLocalInput(text(new FormData(event.target), "split-at"));
    const errors: FieldErrors = {};
    if (at === null) errors["split-at"] = "Indiquez une date et une heure.";
    else if (drive.end_at && (at <= new Date(drive.start_at).toISOString() || at >= new Date(drive.end_at).toISOString())) {
      errors["split-at"] = "L'heure doit être strictement entre le début et la fin du trajet.";
    }
    this.errors = errors;
    if (at === null || Object.keys(errors).length > 0) {
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#split-form");
      return;
    }
    const failure = await this.perform((api) => api.splitDrive(this.vehicle, this.drive, at), "Trajet découpé en deux.");
    if (failure !== null) {
      this.errors = { "split-at": failure };
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#split-form");
      return;
    }
    await this.reloadInPlace();
  };

  private async trash(drive: DriveDetail, label: string) {
    const failure = await this.perform((api) => api.trashDrive(this.vehicle, drive.id), `${label[0]?.toUpperCase() ?? ""}${label.slice(1)} est dans la corbeille.`);
    this.closeDialog();
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.trashed = label;
    await this.updateComplete;
    this.shadowRoot?.querySelector<HTMLElement>("h1")?.focus();
  }

  private async purge(drive: DriveDetail) {
    const failure = await this.perform((api) => api.purgeDrive(this.vehicle, drive.id, "detach"), "Trajet supprimé définitivement.");
    this.closeDialog();
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.dispatchEvent(
      new CustomEvent("ts-navigate", {
        detail: { href: href(listRoute("drives", this.vehicle)), flash: "Le trajet a été supprimé définitivement." },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private trashedView(label: string) {
    return html`<div class="stack">
      <h1 tabindex="-1">Trajet dans la corbeille</h1>
      ${this.statusRegion()}
      <p>${label[0]?.toUpperCase()}${label.slice(1)} n'apparaît plus dans les listes ni les statistiques.</p>
      <div class="actions">
        <button type="button" class="primary" ?disabled=${this.busy} @click=${this.onRestore}>Restaurer ${label}</button>
        <a class="button" href=${href(listRoute("drives", this.vehicle))}>Tous les trajets</a>
      </div>
    </div>`;
  }

  private readonly onRestore = async () => {
    const failure = await this.perform((api) => api.restoreDrive(this.vehicle, this.drive), "Trajet restauré.");
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.trashed = null;
    await this.reloadInPlace();
  };

  /** After an action: new data without the loading state, focus stays where it was. */
  private async reloadInPlace() {
    const id = this.drive;
    const load = await this.fetch((api) => api.drive(id, 600));
    if (id === this.drive && load.state === "ready") this.load = load;
  }
}

customElements.define("screen-drive", ScreenDrive);

declare global {
  interface HTMLElementTagNameMap {
    "screen-drive": ScreenDrive;
  }
}
