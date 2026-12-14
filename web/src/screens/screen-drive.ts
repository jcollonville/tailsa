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
import { t } from "../i18n/i18n.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { cursorText, minuteStep, positionAt } from "./drive-cursor.js";
import { hasData, timeChart } from "./series.js";
import { detailStyles } from "./detail-styles.js";
import { icon } from "../components/icons.js";

const MAX_TEXT = 2000;


/** Origin of the altitudes, shown once in the chart title, beside the elevation change, and in the summary. */
function elevationOriginNote(origin: DriveDetail["elevation"]["origin"] | undefined): string {
  if (origin === "estimated") return t("drive.estimated");
  if (origin === "mixed") return t("drive.mixed");
  return "";
}


/** "+20 m / −10 m", spoken as "climb 20 m, descent 10 m", or "not measured" when the pair is missing. */
function elevationChangeFact(drive: DriveDetail): Fact {
  const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
  const note = elevationOriginNote(drive.elevation.origin);
  // Gain and loss are written together. If either side is missing, the whole pair is unmeasured.
  if (!known(drive.elevation_gain_m) || !known(drive.elevation_loss_m)) {
    const fact: Fact = { label: t("drive.elevationChange"), value: t("drive.notMeasuredM") };
    if (note) fact.detail = note;
    return fact;
  }
  const fact: Fact = {
    label: t("drive.elevationChange"),
    value: `+${unit(drive.elevation_gain_m, 0, "m")} / −${unit(drive.elevation_loss_m, 0, "m")}`,
    spoken: t("drive.elevationSpoken", unit(drive.elevation_gain_m, 0, "m"), unit(drive.elevation_loss_m, 0, "m")),
  };
  if (note) fact.detail = note;
  return fact;
}

/** "avg. 6.5 °C" with "min. 2.5 °C, max. 8.0 °C" underneath, or "not measured" (never 0 °C). */
function temperatureFact(label: string, avg?: number | null, min?: number | null, max?: number | null): Fact {
  const known = (value: number | null | undefined): value is number => typeof value === "number" && Number.isFinite(value);
  if (!known(avg)) return { label, value: t("drive.notMeasured") };
  const fact: Fact = { label, value: t("drive.avg", fmt.temperature(avg)) };
  if (known(min) && known(max)) fact.detail = t("drive.minMax", fmt.temperature(min), fmt.temperature(max));
  return fact;
}

/** One drive: figures, route map and curves with a shared keyboard cursor, and the console's edits. */
export class ScreenDrive extends Screen {
  static override styles = [...Screen.styles, formStyles, detailStyles];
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
    chart: { state: true },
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
  /** Set after "Move to trash": the drive is gone from lists until restored. */
  declare trashed: string | null;
  /** Curve shown in the curves card (index in the drawn charts). */
  declare chart: number;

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
    this.chart = 0;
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
    // A full refresh reads a finished drive again too; a form being typed in is still left alone.
    if (quiet && (this.editing || (options.full !== true && this.load.state === "ready" && this.load.data.end_at))) return;
    const id = this.drive;
    if (!quiet) this.load = this.seed(`drive:${String(id)}`);
    const seeded = this.load.state === "ready";
    if (!quiet && this.load.state === "ready") this.announceTitle(this.heading(this.load.data, localTimeZone()));
    const load = await this.fetch((api) => api.drive(id, 600), `drive:${String(id)}`);
    if (id !== this.drive) return;
    this.load = this.settle(this.load, load, quiet || seeded);
    if (load.state === "ready") this.cursor = Math.min(this.cursor, Math.max(0, load.data.series.length - 1));
    if (!quiet && !seeded && load.state === "ready") this.announceTitle(this.heading(load.data, localTimeZone()));
  }

  private heading(drive: DriveDetail, timeZone: string): string {
    return t("drive.heading", ofTheDay(drive.start_at, timeZone), clock(drive.start_at, timeZone));
  }

  override render() {
    if (this.trashed !== null) return this.trashedView(this.trashed);
    return this.show(this.load, t("drive.title"), (drive) => {
      const timeZone = localTimeZone();
      const from = place(drive.start_address, drive.start_geofence);
      const to = place(drive.end_address, drive.end_geofence);
      const wh = efficiency(drive.energy_used_kwh, drive.distance_km);
      const rangeUsed =
        typeof drive.start_rated_range_km === "number" && typeof drive.end_rated_range_km === "number"
          ? drive.start_rated_range_km - drive.end_rated_range_km
          : null;
      const originNote = elevationOriginNote(drive.elevation.origin);
      const key: Fact[] = [
        { label: t("drive.distance"), value: fmt.distance(drive.distance_km) },
        { label: t("drive.duration"), value: duration(drive.duration_s) },
        { label: t("drive.consumption"), value: wh === null ? "—" : fmt.whPerKm(wh) },
      ];
      const facts = [
        { label: t("drive.energy"), value: fmt.energy(drive.energy_used_kwh) },
        { label: t("drive.avgSpeed"), value: fmt.speed(drive.avg_speed_kmh) },
        { label: t("drive.maxSpeed"), value: fmt.speed(drive.max_speed_kmh) },
        {
          label: t("drive.battery"),
          value:
            typeof drive.start_battery_level === "number" && typeof drive.end_battery_level === "number"
              ? `${number(drive.start_battery_level, 0)} → ${fmt.percent(drive.end_battery_level)}`
              : "—",
        },
        { label: t("drive.rangeUsed"), value: fmt.distance(rangeUsed) },
        elevationChangeFact(drive),
        {
          label: t("drive.altitude"),
          value:
            typeof drive.elevation.min_m === "number" && typeof drive.elevation.max_m === "number"
              ? t("drive.minMax", unit(drive.elevation.min_m, 0, "m"), unit(drive.elevation.max_m, 0, "m"))
              : t("drive.notMeasured"),
        },
        { label: t("drive.maxPower"), value: fmt.power(drive.max_power_kw) },
        temperatureFact(t("drive.outsideTemp"), drive.outside_temp_avg_c, drive.temperatures.outside_min_c, drive.temperatures.outside_max_c),
        temperatureFact(t("drive.cabinTemp"), drive.inside_temp_avg_c, drive.temperatures.inside_min_c, drive.temperatures.inside_max_c),
      ];
      const route: LngLat[] = drive.route.map((point) => [point.longitude, point.latitude]);
      const drawn = [
        timeChart(t("drive.speed"), drive.series, [{ label: t("drive.speed"), unit: "km/h", decimals: 0, pick: (s) => s.speed_kmh }], timeZone),
        timeChart(
          originNote
            ? t("drive.altitudeNote", originNote)
            : t("drive.altitude"),
          drive.series,
          [{ label: t("drive.altitude"), unit: "m", decimals: 0, missing: t("drive.notMeasured"), pick: (s) => s.elevation_m }],
          timeZone,
          { kind: "area", ...(originNote ? { note: originNote } : {}) },
        ),
        timeChart(t("drive.power"), drive.series, [{ label: t("drive.power"), unit: "kW", decimals: 0, pick: (s) => s.power_kw }], timeZone),
        timeChart(t("drive.battery"), drive.series, [{ label: t("drive.battery"), unit: "%", decimals: 0, pick: (s) => s.battery_level }], timeZone),
      ];
      const shortNames = [t("drive.speed"), t("drive.altitude"), t("drive.power"), t("drive.battery")];
      const tabs = drawn.map((data, index) => ({ data, name: shortNames[index] ?? data.title })).filter((tab) => hasData(tab.data));
      // Separate chart (no second axis): outside solid (series 0), cabin dashed (series 1).
      const temperatures = timeChart(
        t("drive.temperature"),
        drive.series,
        [
          { label: t("drive.outside"), unit: "°C", decimals: 1, missing: t("drive.notMeasured"), pick: (s) => s.outside_temp_c },
          { label: t("drive.cabin"), unit: "°C", decimals: 1, missing: t("drive.notMeasured"), pick: (s) => s.inside_temp_c },
        ],
        timeZone,
      );
      const measured = hasData(temperatures);
      if (measured) tabs.push({ data: temperatures, name: t("drive.temperature") });
      const charts = tabs.map((tab) => tab.data);
      const shown = Math.min(this.chart, Math.max(0, tabs.length - 1));
      const hasAltitude = drive.series.some((sample) => typeof sample.elevation_m === "number" && Number.isFinite(sample.elevation_m));
      const sample = drive.series[this.cursor];
      const cursorPoint = sample ? positionAt(drive.route, sample.recorded_at) : null;
      return html`<div class="stack">
        <ts-route-map class="hero-map" .route=${route} .cursor=${cursorPoint} label=${t("drive.map")}></ts-route-map>
        <div class="title">
          <h1>${this.heading(drive, timeZone)}</h1>
          ${this.statusRegion()}
          <ol class="stops">
            <li>
              <span class="time">${clock(drive.start_at, timeZone)}</span>
              <span class="where"><span class="visually-hidden">${t("drive.from")} </span><strong>${from?.name ?? t("drive.unknownPlace")}</strong
                >${from?.detail ? html`<span class="detail">${from.detail}</span>` : nothing}</span
              >
            </li>
            <li>
              <span class="time">${drive.end_at ? clock(drive.end_at, timeZone) : "…"}</span>
              <span class="where"><span class="visually-hidden">${t("drive.to")} </span><strong
                  >${drive.end_at ? (to?.name ?? t("drive.unknownPlace")) : t("drive.onTheWay")}</strong
                >${to?.detail && drive.end_at ? html`<span class="detail">${to.detail}</span>` : nothing}</span
              >
            </li>
          </ol>
        </div>
        <dl class="key">${key.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>
        ${drive.note || drive.tag
          ? html`<p class="notice">${drive.tag ? html`<strong>${t("drive.tagLabel")}</strong> ${drive.tag}<br />` : nothing}${drive.note ? html`<strong>${t("drive.noteLabel")}</strong> ${drive.note}` : nothing}</p>`
          : nothing}
        <section class="card" aria-labelledby="figures"><h2 id="figures">${t("drive.figures")}</h2><ts-summary-strip .facts=${facts}></ts-summary-strip></section>
        ${charts.length > 0
          ? html`<section class="card curves" aria-labelledby="curves">
              <h2 id="curves">${t("drive.curves")}</h2>
              ${tabs.length > 1
                ? html`<div class="segmented" role="group" aria-label=${t("drive.curves")}>
                    ${tabs.map(
                      (tab, index) => html`<button type="button" aria-pressed=${index === shown ? "true" : "false"}
                        @click=${() => {
                          this.chart = index;
                        }}>${tab.name}</button>`,
                    )}
                  </div>`
                : nothing}
              ${charts.map((chart, index) => html`<ts-chart ?hidden=${index !== shown} .data=${chart} .cursor=${this.cursor}></ts-chart>`)}
              ${drive.series.length > 1 ? this.cursorControl(drive, timeZone, measured, hasAltitude) : nothing}
            </section>`
          : html`<p class="muted">${t("drive.noSamples")}</p>`}
        ${charts.length > 0 && !measured ? html`<p class="muted" id="no-temps">${t("drive.noTemps")}</p>` : nothing}
        ${drive.end_at ? this.editing_(drive, timeZone) : html`<p class="notice">${t("drive.inProgress")}</p>`}
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  /** Shared cursor: a native range input; the value is also printed next to it. */
  private cursorControl(drive: DriveDetail, timeZone: string, temperatures: boolean, altitude: boolean) {
    const sample = drive.series[this.cursor];
    const valueText = cursorText(sample, timeZone, temperatures, altitude);
    return html`<div class="cursor" role="group" aria-labelledby="cursor-title">
      <h3 id="cursor-title" class="visually-hidden">${t("drive.cursorTitle")}</h3>
      <div class="field">
        <label for="cursor">${t("drive.cursorLabel")}</label>
        <input id="cursor" type="range" min="0" max=${String(drive.series.length - 1)} step="1"
          .value=${String(this.cursor)} aria-valuetext=${valueText} aria-describedby="cursor-help"
          @input=${this.onCursor} @keydown=${this.onCursorKey} />
        <output for="cursor" class="cursor-value">${valueText}</output>
        <p id="cursor-help" class="hint muted">${t("drive.cursorHelp")}</p>
      </div>
    </div>`;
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
    const admin = this.me?.admin === true;
    const label = t("drive.the", ofTheDay(drive.start_at, timeZone), clock(drive.start_at, timeZone));
    const sample = drive.series[this.cursor];
    return html`<details class="card fold">
        <summary><span class="tile" aria-hidden="true">${icon("pencil")}</span><h2 id="edit-title">${t("drive.editTitle")}</h2></summary>
        <form class="edit" id="edit-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
          ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
          ${field({ id: "tag", label: t("drive.tag"), value: drive.tag ?? "", error: errors.tag, maxlength: 80, hint: t("drive.tagHint") })}
          ${field({ id: "note", label: t("drive.note"), type: "textarea", value: drive.note ?? "", error: errors.note, maxlength: MAX_TEXT })}
          <div class="actions"><button type="submit" class="primary" ?disabled=${this.locked}>${t("drive.save")}</button></div>
        </form>
      </details>
      <details class="card fold">
        <summary><span class="tile" aria-hidden="true">${icon("sliders")}</span><h2 id="tools-title">${t("drive.tools")}</h2></summary>
        <div class="stack">
          <div class="actions">
            <button type="button" ?disabled=${this.locked} @click=${this.onRecompute}>${t("drive.recompute")}</button>
          </div>
          <form class="edit" id="split-form" novalidate @submit=${this.onSplit} aria-labelledby="split-title">
            <h3 id="split-title">${t("drive.splitTitle")}</h3>
            ${field({
              id: "split-at",
              label: t("drive.splitAt"),
              type: "datetime-local",
              value: localInput(sample?.recorded_at ?? null),
              error: errors["split-at"],
              hint: t("drive.splitHint"),
            })}
            <div class="actions"><button type="submit" ?disabled=${this.locked}>${t("drive.split")}</button></div>
          </form>
          <div class="actions">
            <button type="button" class="danger" ?disabled=${this.locked}
              @click=${(event: Event) => {
                this.ask(event, {
                  title: t("drive.trashTitle"),
                  message: t("drive.trashMessage", label, fmt.distance(drive.distance_km)),
                  confirmLabel: t("drive.trash"),
                  danger: true,
                  run: () => this.trash(drive, label),
                });
              }}>${t("drive.trash")}</button>
            ${admin
              ? html`<button type="button" class="danger" ?disabled=${this.locked}
                  @click=${(event: Event) => {
                    this.ask(event, {
                      title: t("drive.purgeTitle"),
                      message: t("drive.purgeMessage", label, drive.id),
                      confirmLabel: t("drive.purge"),
                      danger: true,
                      typed: { label: t("drive.purgeTyped", drive.id), expected: String(drive.id) },
                      run: () => this.purge(drive),
                    });
                  }}>${t("drive.purge")}</button>`
              : nothing}
          </div>
        </div>
      </details>`;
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
    if (tag.length > 80) errors.tag = t("drive.max80");
    if (note.length > MAX_TEXT) errors.note = t("drive.maxText", MAX_TEXT);
    this.errors = errors;
    this.formError = "";
    if (Object.keys(errors).length > 0) {
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#edit-form");
      return;
    }
    const failure = await this.perform((api) => api.editDrive(this.vehicle, this.drive, { tag, note }), t("drive.saved"));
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
    const failure = await this.perform((api) => api.recomputeDrive(this.vehicle, this.drive), t("drive.recomputed"));
    if (failure !== null) this.notice = failure;
    else await this.reloadInPlace();
  };

  private readonly onSplit = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.load.state !== "ready") return;
    const drive = this.load.data;
    const at = fromLocalInput(text(new FormData(event.target), "split-at"));
    const errors: FieldErrors = {};
    if (at === null) errors["split-at"] = t("drive.splitRequired");
    else if (drive.end_at && (at <= new Date(drive.start_at).toISOString() || at >= new Date(drive.end_at).toISOString())) {
      errors["split-at"] = t("drive.splitRange");
    }
    this.errors = errors;
    if (at === null || Object.keys(errors).length > 0) {
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#split-form");
      return;
    }
    const failure = await this.perform((api) => api.splitDrive(this.vehicle, this.drive, at), t("drive.splitDone"));
    if (failure !== null) {
      this.errors = { "split-at": failure };
      await this.updateComplete;
      focusFirstError(this.shadowRoot, "#split-form");
      return;
    }
    await this.reloadInPlace();
  };

  private async trash(drive: DriveDetail, label: string) {
    const failure = await this.perform((api) => api.trashDrive(this.vehicle, drive.id), t("drive.trashed", label));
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
    const failure = await this.perform((api) => api.purgeDrive(this.vehicle, drive.id, "detach"), t("drive.purged"));
    this.closeDialog();
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    this.dispatchEvent(
      new CustomEvent("ts-navigate", {
        detail: { href: href(listRoute("drives", this.vehicle)), flash: t("drive.purgedFlash") },
        bubbles: true,
        composed: true,
      }),
    );
  }

  private trashedView(label: string) {
    return html`<div class="stack">
      <h1 tabindex="-1">${t("drive.trashedTitle")}</h1>
      ${this.statusRegion()}
      <p>${t("drive.trashedText", label)}</p>
      <div class="actions">
        <button type="button" class="primary" ?disabled=${this.locked} @click=${this.onRestore}>${t("drive.restore", label)}</button>
        <a class="button" href=${href(listRoute("drives", this.vehicle))}>${t("drive.all")}</a>
      </div>
    </div>`;
  }

  private readonly onRestore = async () => {
    const failure = await this.perform((api) => api.restoreDrive(this.vehicle, this.drive), t("drive.restored"));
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
