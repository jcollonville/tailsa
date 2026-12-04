import { LitElement, css, html, nothing, svg } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import type { Charge, ChargeRow, Drive, DriveRow } from "../api/client.js";
import { chargeKind, type ChargeKind } from "../lib/charge-kind.js";
import { clock, dayLabel, duration, efficiency, fmt, number, place, unit } from "../lib/format.js";
import { shared } from "../theme/shared.js";
import { icon, type IconName } from "./icons.js";

export type { RecentView as Recent } from "../lib/describe.js";
import type { RecentView as Recent } from "../lib/describe.js";

const rowStyles = css`
  :host {
    display: block;
  }
  a {
    display: grid;
    grid-template-columns: 4.5rem minmax(0, 1fr) auto;
    grid-template-areas:
      "times route figures"
      "times stats stats";
    gap: 4px 12px;
    min-height: 44px;
    padding: 12px;
    border-radius: var(--ts-radius);
    color: inherit;
    text-decoration: none;
    background: var(--ts-surface);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
  }
  a:hover {
    border-color: var(--ts-control-border);
    box-shadow: var(--ts-shadow-2);
  }
  .times {
    grid-area: times;
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
  }
  .route {
    grid-area: route;
    display: flex;
    flex-direction: column;
    min-width: 0;
  }
  .route span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .route .lead {
    color: var(--ts-muted);
  }
  .figures {
    grid-area: figures;
    text-align: right;
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
  }
  .figure {
    font-weight: 600;
  }
  .stats {
    grid-area: stats;
    display: flex;
    flex-wrap: wrap;
    gap: 4px 16px;
    font-size: var(--ts-text-sm);
  }
  .stats-compact {
    display: none;
  }
  .label {
    color: var(--ts-muted);
    margin-right: 4px;
  }
  .chip {
    display: inline-block;
    padding: 0 6px;
    border-radius: 6px;
    border: 1px solid currentColor;
    font-size: 0.75rem;
    font-weight: 700;
  }
  @media (max-width: 480px) {
    a {
      grid-template-columns: minmax(0, 1fr) auto;
      grid-template-areas:
        "times figures"
        "route route"
        "stats stats";
    }
    .times {
      flex-direction: row;
      gap: 8px;
    }
    .stats-full {
      display: none;
    }
    .stats-compact {
      display: flex;
      align-items: center;
      gap: 8px;
    }
  }
`;

/** Charge list card: times + place | energy + duration, full-width SoC bar at the bottom. */
const chargeRowStyles = css`
  :host {
    display: block;
  }
  a {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    grid-template-areas:
      "meta figures"
      "soc soc";
    gap: 10px 12px;
    min-height: 44px;
    padding: 12px 12px 10px;
    border-radius: var(--ts-radius);
    color: inherit;
    text-decoration: none;
    background: var(--ts-surface);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
  }
  a:hover {
    border-color: var(--ts-control-border);
    box-shadow: var(--ts-shadow-2);
  }
  .meta {
    grid-area: meta;
    display: flex;
    flex-direction: column;
    gap: 2px;
    min-width: 0;
  }
  .when {
    font-variant-numeric: tabular-nums;
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
  }
  .place {
    font-weight: 500;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .figures {
    grid-area: figures;
    text-align: right;
    display: flex;
    flex-direction: column;
    font-variant-numeric: tabular-nums;
  }
  .figure {
    font-weight: 600;
  }
  .soc-foot {
    grid-area: soc;
    display: flex;
    align-items: flex-end;
    gap: 8px;
    min-width: 0;
  }
  .kind {
    display: inline-flex;
    align-items: center;
    flex: 0 0 auto;
    padding-bottom: 1px;
    color: var(--ts-text);
  }
  .kind svg {
    width: 1.125rem;
    height: 1.125rem;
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
    font-variant-numeric: tabular-nums;
    color: var(--ts-muted);
  }
  .soc-marks span {
    position: absolute;
    top: 0;
    transform: translateX(-50%);
  }
  .soc {
    display: block;
    width: 100%;
    height: 6px;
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

function times(startAt: string, endAt: string | null | undefined, timeZone: string) {
  return html`<span class="times">
    <time datetime=${startAt}>${clock(startAt, timeZone)}</time>
    <span class="muted">${endAt ? clock(endAt, timeZone) : "en cours"}</span>
  </span>`;
}

/** One drive in a day list. The whole row is a single link. */
export class TsDriveRow extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [shared, rowStyles];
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
    return html`<a href=${this.href}>
      ${times(drive.start_at, drive.end_at, this.timeZone)}
      <span class="route"><span class="start"><span class="lead">${t("drive.from")} </span>${from}</span><span class="end"><span class="lead">${t("drive.to")} </span>${to}</span></span>
      <span class="figures">
        <span class="figure">${fmt.distance(drive.distance_km)}</span>
        <span class="muted">${duration(drive.duration_s)}</span>
      </span>
      <span class="stats stats-full">
        <span><span class="label">${t("rows.energy")}</span>${fmt.energy(drive.energy_used_kwh)}</span>
        <span><span class="label">${t("rows.consumption")}</span>${wh === null ? "—" : unit(wh, 0, "Wh/km")}</span>
        <span><span class="label">${t("rows.outside")}</span><span class="temp muted">${outsideTemp(drive.outside_temp_avg_c)}</span></span>
        <span><span class="label">${t("rows.battery")}</span>${batterySpan(drive.start_battery_level, drive.end_battery_level)}</span>
      </span>
      <span class="stats stats-compact">
        <span>${batterySpan(drive.start_battery_level, drive.end_battery_level)}${wh === null ? nothing : html` (${unit(wh, 0, "Wh/km")})`}</span>
      </span>
    </a>`;
  }
}

/** One charging session in a day list. */
export class TsChargeRow extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [shared, chargeRowStyles];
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
    return html`<a href=${this.href}>
      <span class="meta">
        <span class="when"
          ><time datetime=${charge.start_at}>${clock(charge.start_at, this.timeZone)}</time>
          → ${charge.end_at ? html`<time datetime=${charge.end_at}>${endLabel}</time>` : endLabel}</span
        >
        <span class="place">${where}</span>
      </span>
      <span class="figures">
        <span class="figure">${figure}</span>
        <span class="muted">${duration(charge.duration_s)}</span>
      </span>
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
    <rect x="0" y="0" width="100" height="6" rx="3" fill="var(--ts-surface-2)"></rect>
    <rect x=${low.toFixed(1)} y="0" width=${Math.max(1.5, high - low).toFixed(1)} height="6" rx="3" fill="var(--ts-accent)"></rect>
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
          <span style="left: ${Math.max(0, Math.min(100, start)).toFixed(1)}%">${number(start, 0)}</span>
          <span style="left: ${Math.max(0, Math.min(100, end)).toFixed(1)}%">${number(end, 0)}</span>
        </div>`
      : nothing;
  return html`<span class="soc-foot">
    <span class="kind" data-kind=${kind} aria-label=${labelFor(kind)}>${icon(iconFor(kind))}</span>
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
