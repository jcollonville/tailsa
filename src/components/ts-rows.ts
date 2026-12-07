import { LitElement, css, html, nothing, svg } from "lit";
import { cssom } from "../lib/cssom.js";
import { LocaleController, t } from "../i18n/i18n.js";
import type { Charge, ChargeRow, Drive, DriveRow } from "../api/client.js";
import { chargeKind, type ChargeKind } from "../lib/charge-kind.js";
import { clock, dayLabel, duration, efficiency, fmt, number, place, unit } from "../lib/format.js";
import { shared } from "../theme/shared.js";
import { icon, type IconName } from "./icons.js";

export type { RecentView as Recent } from "../lib/describe.js";
import type { RecentView as Recent } from "../lib/describe.js";

/** Shared by drive and charge rows: a list item inside a grouped list (`.group` of the screen). */
const baseRowStyles = css`
  :host {
    display: block;
  }
  a {
    display: grid;
    grid-template-columns: auto minmax(0, 1fr) auto;
    column-gap: 12px;
    row-gap: 2px;
    align-items: start;
    min-height: 64px;
    padding: 12px var(--ts-space-4);
    color: inherit;
    text-decoration: none;
    transition: background-color 0.15s var(--ts-ease);
  }
  a:hover {
    background: color-mix(in srgb, var(--ts-surface-2) 55%, transparent);
  }
  a:active {
    background: var(--ts-surface-2);
  }
  a:focus-visible {
    outline-offset: -3px;
    border-radius: var(--ts-radius);
  }
  .tile {
    grid-row: 1 / span 3;
    margin-top: 2px;
  }
  .title {
    min-width: 0;
    font-weight: 600;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .figure {
    font-size: var(--ts-text-base);
    font-weight: 650;
    letter-spacing: -0.01em;
    text-align: right;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .when,
  .side {
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
    font-variant-numeric: tabular-nums;
  }
  .side {
    text-align: right;
    white-space: nowrap;
  }
  .live {
    color: var(--ts-charge);
    font-weight: 600;
  }
`;

const rowStyles = css`
  .title .lead {
    color: var(--ts-muted);
    font-weight: 450;
  }
  .stats {
    grid-column: 2 / span 2;
    display: flex;
    flex-wrap: wrap;
    gap: 2px 12px;
    font-size: var(--ts-text-sm);
    font-variant-numeric: tabular-nums;
  }
  .stats-full {
    display: none;
  }
  .label {
    color: var(--ts-muted);
    margin-right: 4px;
  }
  .temp {
    color: var(--ts-muted);
  }
  @media (min-width: 720px) {
    .stats-full {
      display: flex;
    }
    .stats-compact {
      display: none;
    }
  }
`;

/** Charge row: place and energy, times and duration, then the state-of-charge span. */
const chargeRowStyles = css`
  .soc-foot {
    grid-column: 2 / span 2;
    display: flex;
    align-items: flex-end;
    gap: 10px;
    min-width: 0;
    margin-top: 2px;
  }
  .soc-track {
    position: relative;
    flex: 1;
    min-width: 0;
    padding-top: 1rem;
  }
  .soc-marks {
    position: absolute;
    inset: 0 0 auto;
    height: 1rem;
    pointer-events: none;
    font-size: 0.6875rem;
    font-weight: 550;
    font-variant-numeric: tabular-nums;
    color: var(--ts-muted);
  }
  .soc-marks span {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
  }
  .soc-marks span:first-child {
    transform: translateX(-100%);
    padding-right: 3px;
  }
  .soc-marks span:last-child {
    transform: none;
    padding-left: 3px;
  }
  .soc {
    display: block;
    width: 100%;
    height: 6px;
  }
  .soc .track {
    fill: var(--ts-surface-2);
  }
  .soc .span {
    fill: var(--ts-charge);
  }
  [data-tone="dc"] .soc .span {
    fill: var(--ts-dc);
  }
`;

const KIND_ICON: Record<ChargeKind, IconName> = {
  supercharger: "ev-charger",
  dc: "zap",
  ac: "plug",
  unknown: "circle",
};

function labelFor(kind: ChargeKind): string {
  switch (kind) {
    case "supercharger":
      return t("rows.kindSupercharger");
    case "dc":
      return t("rows.kindDc");
    case "ac":
      return t("rows.kindAc");
    case "unknown":
      return t("rows.kindUnknown");
  }
}

function iconFor(kind: ChargeKind): IconName {
  return KIND_ICON[kind];
}

function batterySpan(start: number | null | undefined, end: number | null | undefined): string {
  if (typeof start === "number" && typeof end === "number") return `${number(start, 0)} → ${fmt.percent(end)}`;
  if (typeof start === "number") return fmt.percent(start);
  return "—";
}

/** Mean outside temperature, whole degrees and no colour: “4 °C” or “not measured”. */
function outsideTemp(celsius: number | null | undefined): string {
  return typeof celsius === "number" && Number.isFinite(celsius) ? unit(celsius, 0, "°C") : t("rows.notMeasured");
}

/** One drive in a day list. The whole row is a single link. */
export class TsDriveRow extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [shared, baseRowStyles, rowStyles];
  static override properties = { drive: { attribute: false }, href: {}, timeZone: { attribute: "time-zone" } };

  declare drive: Drive | DriveRow | null;
  declare href: string;
  declare timeZone: string;

  constructor() {
    super();
    this.drive = null;
    this.href = "";
    this.timeZone = "Europe/Paris";
  }

  override render() {
    const drive = this.drive;
    if (drive === null) return nothing;
    const from = place(drive.start_address, drive.start_geofence)?.name ?? t("rows.unknownPlace");
    const to = drive.end_at ? (place(drive.end_address, drive.end_geofence)?.name ?? t("rows.unknownPlace")) : t("rows.onTheWay");
    const wh = efficiency(drive.energy_used_kwh, drive.distance_km);
    const end = drive.end_at ? clock(drive.end_at, this.timeZone) : t("rows.onTheWay");
    return html`<a href=${this.href}>
      <span class="tile drive" aria-hidden="true">${icon("route")}</span>
      <span class="title route"
        ><span class="start">${from}</span><span class="lead"> → </span><span class="end">${to}</span></span
      >
      <span class="figure">${fmt.distance(drive.distance_km)}</span>
      <span class="when"><time datetime=${drive.start_at}>${clock(drive.start_at, this.timeZone)}</time> – ${end}</span>
      <span class="side">${duration(drive.duration_s)}</span>
      <span class="stats stats-full">
        <span><span class="label">${t("rows.energy")}</span>${fmt.energy(drive.energy_used_kwh)}</span>
        <span><span class="label">${t("rows.consumption")}</span>${wh === null ? "—" : unit(wh, 0, "Wh/km")}</span>
        <span><span class="label">${t("rows.outside")}</span><span class="temp muted">${outsideTemp(drive.outside_temp_avg_c)}</span></span>
        <span><span class="label">${t("rows.battery")}</span>${batterySpan(drive.start_battery_level, drive.end_battery_level)}</span>
      </span>
      <span class="stats stats-compact muted">
        <span>${batterySpan(drive.start_battery_level, drive.end_battery_level)}${wh === null ? nothing : html` (${unit(wh, 0, "Wh/km")})`}</span>
        ${typeof drive.outside_temp_avg_c === "number" ? html`<span class="temp">${outsideTemp(drive.outside_temp_avg_c)}</span>` : nothing}
      </span>
    </a>`;
  }
}

/** One charging session in a day list. */
export class TsChargeRow extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [shared, baseRowStyles, chargeRowStyles];
  static override properties = { charge: { attribute: false }, href: {}, timeZone: { attribute: "time-zone" } };

  declare charge: Charge | ChargeRow | null;
  declare href: string;
  declare timeZone: string;

  constructor() {
    super();
    this.charge = null;
    this.href = "";
    this.timeZone = "Europe/Paris";
  }

  override render() {
    const charge = this.charge;
    if (charge === null) return nothing;
    const where = place(charge.address, charge.geofence)?.name ?? t("rows.unknownPlace");
    const added = charge.energy_added_kwh;
    const figure = typeof added === "number" ? `+${fmt.energy(added)}` : charge.end_at ? "—" : t("rows.inProgress");
    const kind = chargeKind(charge);
    const endLabel = charge.end_at ? clock(charge.end_at, this.timeZone) : t("rows.inProgress");
    const tone = kind === "dc" || kind === "supercharger" ? "dc" : "charge";
    return html`<a href=${this.href}>
      <span class=${`tile ${tone}`} aria-hidden="true">${icon(iconFor(kind))}</span>
      <span class="title place">${where}</span>
      <span class=${charge.end_at ? "figure" : "figure live"}>${figure}</span>
      <span class="when"
        ><time datetime=${charge.start_at}>${clock(charge.start_at, this.timeZone)}</time> – ${charge.end_at
          ? html`<time datetime=${charge.end_at}>${endLabel}</time>`
          : html`<span class="live">${endLabel}</span>`}</span
      >
      <span class="side">${duration(charge.duration_s)}</span>
      ${chargeSocFoot(kind, charge.start_battery_level, charge.end_battery_level)}
    </a>`;
  }
}

/** "Latest drive" / "Latest charge" card on the overview. */
export class TsRecentCard extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      .head {
        display: flex;
        justify-content: space-between;
        align-items: center;
        gap: 8px;
      }
      h2 {
        margin: 0;
        font-size: 1.125rem;
      }
      .head a {
        min-height: 44px;
        display: inline-flex;
        align-items: center;
      }
      .item {
        display: block;
        margin-top: 8px;
        padding: 12px;
        min-height: 44px;
        border-radius: 12px;
        background: var(--ts-surface-2);
        color: inherit;
        text-decoration: none;
      }
      p {
        margin: 0;
      }
      .route {
        font-weight: 600;
        margin: 4px 0;
      }
      .metrics {
        display: flex;
        gap: 12px;
        flex-wrap: wrap;
      }
    `,
  ];

  static override properties = {
    recent: { attribute: false },
    heading: {},
    empty: {},
    href: {},
    listHref: { attribute: "list-href" },
    listLabel: { attribute: "list-label" },
  };

  declare recent: Recent | null;
  declare heading: string;
  declare empty: string;
  declare href: string;
  declare listHref: string;
  declare listLabel: string;

  constructor() {
    super();
    this.recent = null;
    this.heading = "";
    this.empty = "";
    this.href = "";
    this.listHref = "";
    this.listLabel = "";
  }

  override render() {
    const recent = this.recent;
    return html`<div class="card">
      <div class="head">
        <h2>${this.heading}</h2>
        ${this.listHref ? html`<a href=${this.listHref}>${this.listLabel}</a>` : nothing}
      </div>
      ${recent === null
        ? html`<p class="muted">${this.empty}</p>`
        : html`<a class="item" href=${this.href}>
            <p class="muted">${recent.when}${recent.open ? ` · ${t("charge.ongoing")}` : ""}</p>
            <p class="route">${recent.from ? html`${recent.from} → ` : nothing}${recent.to}</p>
            <p class="metrics"><span>${recent.primary}</span><span class="muted">${recent.secondary}</span></p>
          </a>`}
    </div>`;
  }
}

/** Heading text for a list day group: "Aujourd'hui", "Hier", "Lundi 3 novembre"… */
export function dayHeading(iso: string, timeZone: string, nowIso?: string): string {
  return dayLabel(iso, timeZone, nowIso);
}

/** Small decorative state-of-charge bar (start → end). */
export function socBar(start: number | null | undefined, end: number | null | undefined) {
  if (typeof start !== "number" || typeof end !== "number") return nothing;
  const low = Math.max(0, Math.min(100, Math.min(start, end)));
  const high = Math.max(start, end);
  return svg`<svg class="soc" viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true" width="100%" height="6">
    <rect class="track" x="0" y="0" width="100" height="6" rx="3" fill="var(--ts-surface-2)"></rect>
    <rect class="span" x=${low.toFixed(1)} y="0" width=${Math.max(1.5, high - low).toFixed(1)} height="6" rx="3" fill="var(--ts-accent)"></rect>
  </svg>`;
}

/** Full-width SoC footer: charge-type icon + track with % marks above the filled span. */
function chargeSocFoot(
  kind: ChargeKind,
  start: number | null | undefined,
  end: number | null | undefined,
) {
  const bar = socBar(start, end);
  const marks =
    typeof start === "number" && typeof end === "number"
      ? html`<div class="soc-marks" aria-hidden="true">
          <span ${cssom({ left: `${Math.max(0, Math.min(100, Math.min(start, end))).toFixed(1)}%` })}>${number(Math.min(start, end), 0)}</span>
          <span ${cssom({ left: `${Math.max(0, Math.min(100, Math.max(start, end))).toFixed(1)}%` })}>${fmt.percent(Math.max(start, end))}</span>
        </div>`
      : nothing;
  return html`<span class="soc-foot" data-tone=${kind === "dc" || kind === "supercharger" ? "dc" : "charge"}>
    <span class="kind visually-hidden" data-kind=${kind}>${labelFor(kind)}</span>
    <span class="soc-track">${marks}${bar === nothing ? html`<span class="soc"></span>` : bar}</span>
  </span>`;
}

customElements.define("ts-drive-row", TsDriveRow);
customElements.define("ts-charge-row", TsChargeRow);
customElements.define("ts-recent-card", TsRecentCard);

declare global {
  interface HTMLElementTagNameMap {
    "ts-drive-row": TsDriveRow;
    "ts-charge-row": TsChargeRow;
    "ts-recent-card": TsRecentCard;
  }
}
