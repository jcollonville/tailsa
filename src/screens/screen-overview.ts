import { css, html, nothing, type PropertyValues } from "lit";
import { ApiError, type CommandName, type Location, type Summary } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-battery.js";
import "../components/ts-car-image.js";
import "../components/ts-mini-map.js";
import "../components/ts-overview-map.js";
import { centreShift, markerTarget, type CarBox, type Size } from "../lib/map-offset.js";
import { t } from "../i18n/i18n.js";
import { duration, fmt, number, unit } from "../lib/format.js";
import { tyreSummary } from "../lib/tyres.js";
import { commandErrorText } from "../lib/controls.js";
import { commandConfirmation } from "../lib/critical-commands.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import { icon, type IconName } from "../components/icons.js";
import "../components/toast.js";
import type { Toast } from "../components/toast.js";
import {
  carModelLabel,
  carName,
  noticeText,
  recentCharge,
  recentDrive,
  statusLabel,
  updatedText,
} from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";

/** What each state shows in the car card's status line. */
const STATUS_ICON: Record<Summary["status"], IconName> = {
  driving: "route",
  charging: "zap",
  plugged: "plug",
  parked: "wifi",
  asleep: "moon",
  offline: "wifi-off",
  updating: "download",
  unknown: "wifi-off",
};

/** Verb of a quick command, for its button and its confirmation. */
function commandVerb(command: CommandName): string {
  switch (command) {
    case "lock":
      return t("ctl.lock.doOn");
    case "unlock":
      return t("ctl.lock.doOff");
    case "sentry_on":
      return `${t("ctl.sentry")} · ${t("ctl.sentry.doOn")}`;
    case "climate_on":
      return `${t("ctl.climate")} · ${t("ctl.climate.doOn")}`;
    case "climate_off":
      return `${t("ctl.climate")} · ${t("ctl.climate.doOff")}`;
    default:
      return `${t("ctl.sentry")} · ${t("ctl.sentry.doOff")}`;
  }
}

/**
 * Vehicle overview, as the mobile mockup: the car card (where it is, the car, its state with
 * the doors and sentry, the battery), then VIN and cabin temperature, then cards that open the
 * controls, charges, trips and statistics, with tyres and software. Desktop adds a line of
 * detail to each card.
 */
export class ScreenOverview extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .car {
        display: grid;
        gap: var(--ts-space-3);
        padding: var(--ts-pad);
        border-radius: var(--ts-radius-lg);
      }
      /* The basemap fills the area behind the car, fading out to the right into the card; the car
         (3/4 of the width, bottom-aligned) is drawn over it. The place is on the whole width below.
         One link to the map page. */
      a.where {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--ts-space-2) 0;
        color: var(--ts-text);
        text-decoration: none;
      }
      a.where .scene {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        min-height: 128px;
      }
      a.where .map-layer {
        position: absolute;
        inset: 0;
        z-index: 0;
        overflow: hidden;
        /* Two gradients, one to the right and one to the bottom, kept only where both are opaque. */
        -webkit-mask-image:
          linear-gradient(to right, #000 0%, #000 22%, rgb(0 0 0 / 0.55) 55%, transparent 88%),
          linear-gradient(to bottom, #000 0%, #000 45%, rgb(0 0 0 / 0.55) 70%, transparent 95%);
        -webkit-mask-composite: source-in;
        mask-image:
          linear-gradient(to right, #000 0%, #000 22%, rgb(0 0 0 / 0.55) 55%, transparent 88%),
          linear-gradient(to bottom, #000 0%, #000 45%, rgb(0 0 0 / 0.55) 70%, transparent 95%);
        mask-composite: intersect;
      }
      a.where .map-layer > * {
        height: 100%;
        --mini-map-height: 100%;
        --mini-map-radius: 0;
      }
      .side {
        position: relative;
        z-index: 1;
        grid-column: 1;
        grid-row: 1;
        display: grid;
        align-content: end;
        justify-items: end;
        justify-self: end;
        width: 75%;
        min-height: 128px;
      }
      .side ts-car-image {
        width: 100%;
      }
      a.where .label {
        font-size: var(--ts-text-sm);
        font-weight: 600;
        line-height: 1.3;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      a.where:focus-visible {
        outline-offset: 4px;
      }
      .side .refresh {
        position: absolute;
        top: -6px;
        right: -6px;
        color: var(--ts-muted);
      }
      .side .refresh svg {
        width: 20px;
        height: 20px;
      }
      .side .refresh[aria-busy="true"] svg {
        animation: spin 1s linear infinite;
      }
      @keyframes spin {
        to {
          transform: rotate(360deg);
        }
      }
      .caption {
        display: flex;
        align-items: baseline;
        justify-content: space-between;
        gap: var(--ts-space-3);
      }
      .caption .label {
        min-width: 0;
      }
      .odo {
        display: block;
        flex: none;
        margin: 0;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
        font-variant-numeric: tabular-nums;
      }
      .status {
        display: flex;
        align-items: center;
        gap: var(--ts-space-3);
        padding: 10px 10px 10px 14px;
        border-radius: var(--ts-radius);
        background: var(--ts-surface-2);
      }
      .status .sig {
        display: inline-grid;
        color: var(--ts-muted);
      }
      .status .sig svg {
        width: 22px;
        height: 22px;
      }
      .status .text {
        flex: 1;
        min-width: 0;
      }
      .status strong {
        display: block;
        font-weight: 650;
      }
      .status small {
        display: block;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .status.online,
      .status.charging,
      .status.plugged,
      .status.driving {
        background: var(--ts-charge-soft);
      }
      .status.online .sig,
      .status.charging .sig,
      .status.plugged .sig,
      .status.driving .sig {
        color: var(--ts-charge);
      }
      .status.offline,
      .status.updating {
        background: var(--ts-dc-soft);
      }
      .status.offline .sig,
      .status.updating .sig {
        color: var(--ts-dc);
      }
      .quick {
        display: flex;
        gap: 6px;
      }
      .quick button {
        width: 40px;
        min-width: 40px;
        min-height: 40px;
        padding: 0;
        border-radius: 50%;
        background: var(--ts-surface);
        color: var(--ts-muted);
      }
      .quick button svg {
        width: 19px;
        height: 19px;
      }
      .quick button.alert {
        background: color-mix(in srgb, var(--ts-danger) 16%, var(--ts-surface));
        color: var(--ts-danger);
      }
      .quick button.on {
        background: color-mix(in srgb, var(--ts-dc) 18%, var(--ts-surface));
        color: var(--ts-dc);
      }
      .quick button[aria-busy="true"] {
        opacity: 0.6;
      }
      /* Cabin and climate on the left, battery on the right, above the bar. */
      .battery {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--ts-space-3);
        margin-top: var(--ts-space-1);
      }
      .climate {
        display: flex;
        align-items: center;
        gap: var(--ts-space-2);
        min-width: 0;
      }
      .climate button {
        width: 40px;
        min-width: 40px;
        min-height: 40px;
        padding: 0;
        border-radius: 50%;
        background: var(--ts-surface-2);
        color: var(--ts-muted);
        transition: background-color 0.2s var(--ts-ease), color 0.2s var(--ts-ease);
      }
      .climate button svg {
        width: 20px;
        height: 20px;
      }
      .climate button.on {
        background: var(--ts-drive-soft);
        color: var(--ts-drive);
      }
      .climate button[aria-busy="true"] {
        opacity: 0.6;
      }
      .climate strong {
        display: block;
        font-weight: 600;
        line-height: 1.15;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }
      .climate small {
        display: block;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
        white-space: nowrap;
      }
      .climate small.on {
        color: var(--ts-drive);
      }
      .soc {
        display: grid;
        justify-items: end;
        margin: 0;
      }
      .soc strong {
        font-size: clamp(1.75rem, 1.4rem + 2vw, 2.5rem);
        font-weight: 650;
        letter-spacing: -0.04em;
        line-height: 1;
        color: var(--ts-charge);
        font-variant-numeric: tabular-nums;
      }
      .soc strong.low {
        color: var(--ts-danger);
      }
      .soc small {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
        font-variant-numeric: tabular-nums;
      }
      .live {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(5.5rem, 1fr));
        gap: var(--ts-space-2);
        margin: 0;
      }
      .live div {
        padding: 8px 10px;
        border-radius: var(--ts-radius-sm);
        background: var(--ts-surface-2);
      }
      .live dt {
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
      }
      .live dd {
        margin: 0;
        font-weight: 600;
        font-variant-numeric: tabular-nums;
      }
      p.vin {
        margin: var(--ts-space-2) 0 0;
        text-align: center;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
        font-variant-numeric: tabular-nums;
        overflow-wrap: anywhere;
      }
      .tiles {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--ts-gap);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .layout {
        display: grid;
        gap: var(--ts-gap);
      }
      .tiles > li {
        display: flex;
        min-width: 0;
      }
      .tile-card {
        position: relative;
        flex: 1;
        min-width: 0;
        display: grid;
        align-content: start;
        gap: 2px;
        min-height: 112px;
        padding: var(--ts-pad);
        border-radius: var(--ts-radius);
        background: var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        box-shadow: var(--ts-shadow-1);
        color: var(--ts-text);
        text-decoration: none;
        transition: transform 0.15s var(--ts-ease);
      }
      a.tile-card:active {
        transform: scale(0.98);
      }
      a.tile-card:hover {
        border-color: color-mix(in srgb, var(--ts-text) 18%, transparent);
      }
      a.tile-card > svg,
      .tile-card > .ico svg {
        width: 22px;
        height: 22px;
      }
      .tile-card .ico {
        display: inline-grid;
        margin-bottom: var(--ts-space-2);
        color: var(--ts-muted);
      }
      .tile-card .ico.drive {
        color: var(--ts-drive);
      }
      .tile-card .ico.charge {
        color: var(--ts-charge);
      }
      .tile-card .ico.dc {
        color: var(--ts-dc);
      }
      .tile-card .name {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .tile-card .value {
        font-size: var(--ts-text-lg);
        font-weight: 650;
        letter-spacing: -0.01em;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .tile-card .sub {
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
        font-variant-numeric: tabular-nums;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .tile-card .sub.warn {
        color: var(--ts-dc);
      }
      .tile-card .lines {
        display: grid;
        gap: 1px;
        margin: 2px 0 0;
        font-size: var(--ts-text-sm);
        font-variant-numeric: tabular-nums;
      }
      /* Values only, one line each, left-aligned under the card name. */
      .tile-card .lines div {
        display: flex;
        flex-wrap: nowrap;
        align-items: baseline;
        min-width: 0;
      }
      .tile-card .lines dd {
        display: inline-flex;
        align-items: baseline;
        gap: 4px;
        margin: 0;
        white-space: nowrap;
        font-weight: 600;
      }
      .tile-card .lines .added-icon {
        display: inline-flex;
        align-self: center;
        color: var(--ts-charge);
      }
      .tile-card .lines .added-icon svg {
        width: 0.95em;
        height: 0.95em;
      }
      .tile-card .badge {
        position: absolute;
        top: 14px;
        right: 14px;
        width: 9px;
        height: 9px;
        border-radius: 50%;
        background: var(--ts-danger);
      }
      .tile-card .more {
        display: none;
      }
      .ptr {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 8px;
        min-height: 0;
        overflow: hidden;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
        transition: min-height 0.15s ease;
      }
      .ptr.active {
        min-height: 40px;
      }
      /* Desktop: the car card beside the cards, with more at a glance. */
      @media (min-width: 900px) {
        .layout {
          display: grid;
          grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr);
          gap: var(--ts-space-5);
          align-items: start;
        }
        .tiles {
          grid-template-columns: repeat(3, minmax(0, 1fr));
        }
        .tile-card {
          min-height: 168px;
        }
        .tile-card .more {
          display: block;
          margin-top: auto;
          padding-top: var(--ts-space-2);
          font-size: var(--ts-text-xs);
          color: var(--ts-muted);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        a.where .scene,
        .side {
          min-height: 168px;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .climate button {
          transition: none;
        }
      }
    `,
  ];

  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    load: { state: true },
    pulling: { state: true },
    ptrLabel: { state: true },
    canControl: { state: true },
    sending: { state: true },
    confirmation: { state: true },
    toast: { state: true },
    where: { state: true },
    mapFailed: { state: true },
    carBox: { state: true },
    sceneSize: { state: true },
  };

  declare vehicle: number;
  declare load: Load<Summary>;
  declare pulling: boolean;
  declare ptrLabel: string;
  /** The user may send commands to this car (owner or admin, key and Tesla sign-in present). */
  declare canControl: boolean;
  /** Quick control on its way (`lock`, `sentry`). */
  declare sending: string;
  /** Confirmation of a critical quick command (unlock) waiting for the user. */
  declare confirmation: Confirmation | null;
  /** Button that opened the confirmation, to give it the focus back. */
  private opener: HTMLElement | null = null;
  /** Small floating message about the last quick command (pending, sent or failed). */
  declare toast: Toast | null;
  /** Last known position of the car, for the basemap; null when unknown (404) or not read yet. */
  declare where: Location | null;
  /** The basemap could not load (tiles off or unreachable): the drawn mini-map is shown instead. */
  declare mapFailed: boolean;
  /** Top-left corner of the car image inside the map area, measured after layout. */
  declare carBox: CarBox | null;
  /** Size of the map area, measured after layout. */
  declare sceneSize: Size | null;
  private sceneResize: ResizeObserver | null = null;

  private ptrStartY: number | null = null;
  private ptrDelta = 0;
  private ptrBusy = false;

  /** Quiet re-reads after a quick command, in ms. */
  followUpMs: readonly number[] = [2_000, 12_000];
  private followUps: ReturnType<typeof setTimeout>[] = [];

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
    this.pulling = false;
    this.ptrLabel = "";
    this.canControl = false;
    this.sending = "";
    this.confirmation = null;
    this.toast = null;
    this.where = null;
    this.mapFailed = false;
    this.carBox = null;
    this.sceneSize = null;
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
    this.measureCar();
    const scene = this.shadowRoot?.querySelector(".scene") ?? null;
    if (scene !== null && typeof ResizeObserver === "function" && this.sceneResize === null) {
      this.sceneResize = new ResizeObserver(() => {
        this.measureCar();
      });
      this.sceneResize.observe(scene);
    }
  }

  override connectedCallback() {
    super.connectedCallback();
    this.addEventListener("touchstart", this.onTouchStart, { passive: true });
    this.addEventListener("touchmove", this.onTouchMove, { passive: false });
    this.addEventListener("touchend", this.onTouchEnd);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    for (const timer of this.followUps) clearTimeout(timer);
    this.followUps = [];
    this.sceneResize?.disconnect();
    this.sceneResize = null;
    this.removeEventListener("touchstart", this.onTouchStart);
    this.removeEventListener("touchmove", this.onTouchMove);
    this.removeEventListener("touchend", this.onTouchEnd);
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const vehicle = this.vehicle;
    const [load] = await Promise.all([this.fetch((api) => api.summary(vehicle)), this.loadWhere(vehicle)]);
    if (vehicle !== this.vehicle) return;
    if (!quiet) void this.checkControls(vehicle);
    this.load = this.settle(this.load, load, quiet);
    if (load.state === "ready") {
      const updated = updatedText(load.data.updated_at);
      if (quiet) this.announceSubtitle(updated);
      else this.announceTitle(carName(load.data), updated);
      // The bar names the car with the model the server describes (trim included).
      const car = load.data;
      const model = carModelLabel(car);
      this.dispatchEvent(
        new CustomEvent("ts-car", { detail: { id: vehicle, name: carName(car), model }, bubbles: true, composed: true }),
      );
    }
  }

  /** Pull-to-refresh: ask for live state, then reload the summary. */
  private async pullRefresh() {
    if (this.ptrBusy) return;
    this.ptrBusy = true;
    this.pulling = true;
    const asleep = this.load.state === "ready" && this.load.data.status === "asleep";
    this.ptrLabel = asleep ? t("overview.askingVehicle") : t("overview.refreshing");
    const vehicle = this.vehicle;
    try {
      await this.api?.state(vehicle);
    } catch {
      // State may wake/poll the car; summary still runs either way.
    }
    if (vehicle !== this.vehicle) {
      this.ptrBusy = false;
      this.pulling = false;
      return;
    }
    await this.refresh();
    this.ptrBusy = false;
    this.pulling = false;
    this.ptrLabel = "";
    this.ptrDelta = 0;
  }

  private readonly onTouchStart = (event: TouchEvent) => {
    if (this.ptrBusy || event.touches.length !== 1) return;
    const scrollParent = document.scrollingElement;
    if ((scrollParent?.scrollTop ?? window.scrollY) > 0) {
      this.ptrStartY = null;
      return;
    }
    this.ptrStartY = event.touches[0]?.clientY ?? null;
    this.ptrDelta = 0;
  };

  private readonly onTouchMove = (event: TouchEvent) => {
    if (this.ptrStartY === null || this.ptrBusy) return;
    const y = event.touches[0]?.clientY;
    if (y === undefined) return;
    const delta = y - this.ptrStartY;
    if (delta <= 0) {
      this.ptrDelta = 0;
      this.pulling = false;
      return;
    }
    if (delta > 12) event.preventDefault();
    this.ptrDelta = Math.min(delta, 120);
    this.pulling = this.ptrDelta > 40;
    this.ptrLabel = this.pulling ? t("overview.refreshing") : "";
  };

  private readonly onTouchEnd = () => {
    if (this.ptrStartY === null) return;
    const should = this.ptrDelta > 56;
    this.ptrStartY = null;
    this.ptrDelta = 0;
    if (should) void this.pullRefresh();
    else {
      this.pulling = false;
      this.ptrLabel = "";
    }
  };

  /** Whether the quick lock and sentry buttons can send commands. */
  private async checkControls(vehicle: number) {
    try {
      const controls = await this.api?.controls(vehicle);
      if (vehicle === this.vehicle) this.canControl = controls?.available === true;
    } catch {
      this.canControl = false;
    }
  }

  /**
   * The trips' basemap behind the car when the car's position is known and the tiles load;
   * otherwise the mini-map drawn by the server (no tiles, no coordinates).
   */
  private basemap(car: Summary) {
    const where = this.where;
    if (where === null || this.mapFailed) {
      return html`<ts-mini-map
        .model=${car.mini_map}
        place=${car.place?.name ?? ""}
        style=${this.fallbackShift(car)}
        aria-hidden="true"
      ></ts-mini-map>`;
    }
    return html`<ts-overview-map
      .point=${[where.longitude, where.latitude] satisfies [number, number]}
      .heading=${where.heading_deg ?? null}
      .car=${car.image_url ? this.carBox : null}
      @ts-map-failed=${() => {
        this.mapFailed = true;
      }}
    ></ts-overview-map>`;
  }

  /**
   * The drawn mini-map is centred on the car; when the car image covers that centre, shift the
   * drawing to the same target point as the basemap marker.
   */
  private fallbackShift(car: Summary): string {
    if (!car.image_url || this.carBox === null || this.sceneSize === null) return "";
    const shift = centreShift(this.sceneSize, markerTarget(this.sceneSize, this.carBox));
    return `translate: ${shift.x.toFixed(1)}px ${shift.y.toFixed(1)}px`;
  }

  /** Reads the car's position for the basemap. Unknown position (404) keeps the drawn mini-map. */
  private async loadWhere(vehicle: number) {
    const api = this.api;
    if (api === null) return;
    try {
      const where = await api.location(vehicle);
      if (vehicle === this.vehicle) this.where = where;
    } catch {
      // Unknown position (404) or a failed read: the drawn mini-map is shown. A signed-out
      // session is reported by the summary read.
      if (vehicle === this.vehicle) this.where = null;
    }
  }

  /** Measures where the car image starts over the map, so the position marker is kept out of it. */
  private measureCar() {
    const root = this.shadowRoot;
    const scene = root?.querySelector(".scene");
    const image = root?.querySelector(".side ts-car-image");
    if (!scene || !image) {
      if (this.carBox !== null) this.carBox = null;
      return;
    }
    const box = scene.getBoundingClientRect();
    const car = image.getBoundingClientRect();
    const next = { left: Math.round(car.left - box.left), top: Math.round(car.top - box.top) };
    if (this.carBox === null || this.carBox.left !== next.left || this.carBox.top !== next.top) this.carBox = next;
    const size = { width: Math.round(box.width), height: Math.round(box.height) };
    if (this.sceneSize === null || this.sceneSize.width !== size.width || this.sceneSize.height !== size.height) this.sceneSize = size;
  }

  override render() {
    return this.show(this.load, t("overview.title"), (car) => {
      const v = this.vehicle;
      const live = car.live;
      const tz = localTimeZone();
      const model = carModelLabel(car);
      const soc = typeof car.battery_pct === "number" ? Math.round(car.battery_pct) : null;
      return html`<div class="stack">
        <div class=${this.pulling || this.ptrBusy ? "ptr active" : "ptr"} role="status">${this.ptrLabel}</div>
        <h1 class="visually-hidden">${carName(car)}${model !== "" ? ` · ${model}` : ""}</h1>
        ${car.telemetry_notice ? this.telemetryNotice(car.telemetry_notice) : nothing}
        ${car.last_error ? html`<p class="notice alert" role="alert"><strong>${t("common.errorLabel")}</strong> ${car.last_error}</p>` : nothing}
        ${this.statusRegion()}
        <div class="layout">
          <div class="stack">
            <section class="card car" aria-label=${carName(car)}>
              <a class="where" href=${href({ name: "location", vehicle: v })}
                aria-label=${[t("overview.location"), car.place?.short ?? t("overview.unknownPosition"), typeof live.odometer_km === "number" ? fmt.distance(live.odometer_km) : ""].filter((part) => part !== "").join(" · ")}>
                <span class="scene" aria-hidden="true">
                  <span class="map-layer">${this.basemap(car)}</span>
                  <span class="side">
                    ${car.image_url ? html`<ts-car-image src=${car.image_url} alt=""></ts-car-image>` : nothing}
                  </span>
                </span>
                <span class="caption" aria-hidden="true">
                  <span class="label">${car.place?.short ?? t("overview.unknownPosition")}</span>
                  ${typeof live.odometer_km === "number" ? html`<span class="odo">${fmt.distance(live.odometer_km)}</span>` : nothing}
                </span>
              </a>
              <div class=${`status ${car.status === "parked" ? "online" : car.status}`}>
                <span class="sig" aria-hidden="true">${icon(STATUS_ICON[car.status])}</span>
                <span class="text"><strong>${statusLabel(car.status)}</strong><small>${updatedText(car.updated_at)}</small></span>
                ${this.quick(car)}
              </div>
              <div class="battery">
                ${this.climate(car)}
                <p class="soc">
                  <span class="visually-hidden">${t("overview.battery")}</span>
                  <strong class=${soc !== null && soc <= 20 ? "low" : ""}>${soc !== null ? fmt.percent(soc) : "—"}</strong>
                  ${typeof car.range_km === "number" ? html`<small>${fmt.distance(car.range_km)}</small>` : nothing}
                </p>
              </div>
              <ts-battery .level=${car.battery_pct ?? null} .limit=${car.limit_pct ?? null} .charging=${car.status === "charging"}></ts-battery>
              ${this.liveFigures(car)}
            </section>
          </div>
          ${this.tiles(car, tz)}
        </div>
        ${car.vin ? html`<p class="vin">${t("overview.vin")} : ${car.vin}</p>` : nothing}
        ${confirmDialog(this, this.sending !== "")}
        <ts-toast .toast=${this.toast} @ts-toast-dismiss=${this.onToastDismiss}></ts-toast>
      </div>`;
    });
  }

  /** The cards under the car: controls, charges, trips, the last 30 days, tyres and software. */
  private tiles(car: Summary, tz: string) {
    const v = this.vehicle;
    const live = car.live;
    const lastDrive = car.last_drive ?? null;
    const lastCharge = car.last_charge ?? null;
    const drive = lastDrive !== null ? recentDrive(lastDrive, tz) : null;
    const charge = lastCharge !== null ? recentCharge(lastCharge, tz) : null;
    const period = car.last_30_days;
    const tyres = live.tyres_bar ?? null;
    const { lowest: low, ok: tyresOk } = tyreSummary(tyres, live.tyres_detail ?? null);
    const bar = (value: number | null | undefined) => (typeof value === "number" ? number(value, 1) : "—");
    const locked = typeof live.locked === "boolean" ? (live.locked ? t("ctl.lock.on") : t("ctl.lock.off")) : t("controls.unknownState");
    return html`<ul class="tiles">
      <li>
        <a class="tile-card" href=${href({ name: "controls", vehicle: v })}>
          <span class="ico" aria-hidden="true">${icon("sliders")}</span>
          <span class="name">${t("overview.controls")}</span>
          <span class="value">${locked}</span>
          <span class="sub">${live.climate_on === true ? t("overview.climateOn") : t("overview.climateOff")}</span>
          <span class="more">${t("ctl.sentry")} · ${live.sentry === true ? t("ctl.sentry.on") : t("ctl.sentry.off")}</span>
        </a>
      </li>
      <li>
        <a class="tile-card" href=${href(listRoute("charges", v))}>
          <span class="ico charge" aria-hidden="true">${icon("plug")}</span>
          <span class="name">${t("nav.charges")}</span>
          <span class="value">${number(car.totals.charges, 0)}</span>
          <span class="sub">${t("overview.chargesTotal", fmt.energy(car.totals.energy_added_kwh))}</span>
          ${charge ? html`<span class="more">${t("overview.lastTrip", `${charge.primary} · ${charge.to}`)}</span>` : nothing}
        </a>
      </li>
      <li>
        <a class="tile-card" href=${href(listRoute("drives", v))}>
          <span class="ico drive" aria-hidden="true">${icon("route")}</span>
          <span class="name">${t("nav.drives")}</span>
          <span class="value">${number(car.totals.drives, 0)}</span>
          <span class="sub">${t("overview.tripsTotal", fmt.distance(car.totals.distance_km))}</span>
          ${drive ? html`<span class="more">${t("overview.lastTrip", `${drive.from ?? "—"} → ${drive.to} · ${drive.primary}`)}</span>` : nothing}
        </a>
      </li>
      <li>
        <a class="tile-card" href=${href({ name: "stats", vehicle: v, period: "month", count: 12 })}>
          <span class="ico" aria-hidden="true">${icon("chart-column")}</span>
          <span class="name">${t("overview.last30")}</span>
          <!-- Values only: the labels stay for screen readers. -->
          <dl class="lines">
            <div><dt class="visually-hidden">${t("stats.distance")}</dt><dd>${fmt.distance(period.distance_km)}</dd></div>
            <div><dt class="visually-hidden">${t("stats.consumption")}</dt><dd>${fmt.whPerKm(period.wh_per_km)}</dd></div>
          </dl>
          ${typeof period.cost === "number" ? html`<span class="more">${t("stats.cost")} · ${fmt.money(period.cost)}</span>` : nothing}
        </a>
      </li>
      <li>
        <a class="tile-card" href=${href({ name: "tyres", vehicle: v })}>
          <span class="ico" aria-hidden="true">${icon("tyre")}</span>
          <span class="name">${t("overview.tyres")}</span>
          <span class="value">${low !== null ? `${number(low, 1)} bar` : "—"}</span>
          <span class=${low !== null && !tyresOk ? "sub warn" : "sub"}>${low === null ? "" : tyresOk ? t("overview.tyresOk") : t("overview.tyresCheck")}</span>
          ${tyres
            ? html`<span class="more">${bar(tyres.front_left)} · ${bar(tyres.front_right)} / ${bar(tyres.rear_left)} · ${bar(tyres.rear_right)}</span>`
            : nothing}
        </a>
      </li>
      <li>
        <div class="tile-card">
          ${live.update_available ? html`<span class="badge" aria-hidden="true"></span>` : nothing}
          <span class="ico" aria-hidden="true">${icon(live.update_available ? "download" : "cpu")}</span>
          <span class="name">${t("overview.software")}</span>
          <span class="value">${live.software_version?.split(" ")[0] ?? "—"}</span>
          <span class=${live.update_available ? "sub warn" : "sub"}>${live.update_available ? t("overview.updateAvailable") : t("overview.upToDate")}</span>
        </div>
      </li>
    </ul>`;
  }

  /** Doors and sentry next to the state: buttons when the user can send commands, indicators otherwise. */
  /**
   * Cabin and outside temperatures with the climate switch. The fan's colour follows
   * `climate_on` as the car reports it (telemetry), refreshed by the live feed.
   */
  private climate(car: Summary) {
    const live = car.live;
    const on = live.climate_on === true;
    const known = typeof live.climate_on === "boolean";
    const inside = typeof live.inside_temp_c === "number" ? fmt.temperature(live.inside_temp_c) : null;
    const outside = typeof live.outside_temp_c === "number" ? fmt.temperature(live.outside_temp_c) : null;
    if (!known && inside === null && outside === null) return html`<span></span>`;
    const temps = [inside ?? "—", outside].filter((part): part is string => part !== null).join(" / ");
    const state = on ? t("overview.climateOn") : t("overview.climateOff");
    const action: CommandName = on ? "climate_off" : "climate_on";
    const label = t("overview.climateToggle", on ? t("ctl.climate.doOff") : t("ctl.climate.doOn"));
    return html`<div class="climate">
      ${this.canControl && known
        ? html`<button type="button" class=${on ? "on" : ""} aria-pressed=${on ? "true" : "false"} aria-label=${label}
            aria-busy=${this.sending === "climate" ? "true" : "false"} ?disabled=${this.sending !== ""}
            @click=${(event: Event) => { this.requestQuick(event, "climate", action); }}>${icon("fan")}</button>`
        : html`<button type="button" class=${on ? "on" : ""} aria-label=${`${t("ctl.climate")} · ${state}`} disabled>${icon("fan")}</button>`}
      <span>
        <strong><span aria-hidden="true">${temps}</span><span class="visually-hidden">${outside !== null ? t("overview.temps", inside ?? "—", outside) : temps}</span></strong>
        <small class=${on ? "on" : ""}>${state}</small>
      </span>
    </div>`;
  }

  private quick(car: Summary) {
    const live = car.live;
    const items: { id: string; on: boolean; icon: IconName; label: string; action: CommandName; tone: string }[] = [];
    if (typeof live.locked === "boolean") {
      items.push({
        id: "lock",
        on: live.locked,
        icon: live.locked ? "lock" : "lock-open",
        label: live.locked ? t("ctl.lock.on") : t("ctl.lock.off"),
        action: live.locked ? "unlock" : "lock",
        tone: live.locked ? "" : "alert",
      });
    }
    if (typeof live.sentry === "boolean") {
      items.push({
        id: "sentry",
        on: live.sentry,
        icon: "eye",
        label: `${t("ctl.sentry")} · ${live.sentry ? t("ctl.sentry.on") : t("ctl.sentry.off")}`,
        action: live.sentry ? "sentry_off" : "sentry_on",
        tone: live.sentry ? "on" : "",
      });
    }
    if (items.length === 0) return nothing;
    return html`<div class="quick">
      ${items.map((item) =>
        this.canControl
          ? html`<button type="button" class=${item.tone} aria-label=${`${item.label} — ${commandVerb(item.action)}`} aria-busy=${this.sending === item.id ? "true" : "false"}
              ?disabled=${this.sending !== ""} @click=${(event: Event) => { this.requestQuick(event, item.id, item.action); }}>${icon(item.icon)}</button>`
          : html`<button type="button" class=${item.tone} aria-label=${item.label} disabled>${icon(item.icon)}</button>`,
      )}
    </div>`;
  }

  /** Asks for a confirmation before a critical quick command (unlock); sends the others at once. */
  private requestQuick(event: Event, id: string, command: CommandName) {
    const confirmation = commandConfirmation(command, async () => {
      this.closeConfirmation();
      await this.quickSend(id, command);
    });
    if (confirmation === null) {
      void this.quickSend(id, command);
      return;
    }
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = confirmation;
  }

  private readonly onToastDismiss = () => {
    this.toast = null;
  };

  private closeConfirmation() {
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
  }

  private async quickSend(id: string, command: CommandName) {
    const api = this.api;
    if (api === null || this.sending !== "") return;
    this.sending = id;
    const asleep = this.load.state === "ready" && this.load.data.status === "asleep";
    this.toast = { tone: "pending", text: asleep ? t("controls.toast.waking") : t("controls.toast.sending") };
    try {
      const result = await api.command(this.vehicle, command);
      // The car applies it in a few seconds: read the state again quietly, twice.
      for (const timer of this.followUps) clearTimeout(timer);
      this.followUps = this.followUpMs.map((ms) =>
        setTimeout(() => {
          void this.refresh({ quiet: true });
        }, ms),
      );
      this.toast = { tone: "success", text: result.woke ? `${t("controls.sent", commandVerb(command))} ${t("controls.woke")}` : t("controls.sent", commandVerb(command)) };
    } catch (error) {
      this.toast = { tone: "error", text: error instanceof ApiError && error.status === 422 ? commandErrorText(error.message) : t("controls.error.failed") };
    } finally {
      this.sending = "";
    }
    await this.refresh({ quiet: true });
  }

  private liveFigures(car: Summary) {
    const live = car.live;
    const items: [string, string][] = [];
    if (car.status === "charging") {
      if (typeof live.charger_power_kw === "number") items.push([t("overview.power"), unit(live.charger_power_kw, 1, "kW")]);
      if (typeof live.charge_energy_added_kwh === "number") items.push([t("overview.added"), `+${fmt.energy(live.charge_energy_added_kwh)}`]);
      if (typeof live.time_to_full_s === "number" && typeof car.limit_pct === "number") {
        items.push([t("overview.toLimit", fmt.percent(car.limit_pct)), duration(live.time_to_full_s)]);
      }
    } else if (car.status === "driving" && typeof live.speed_kmh === "number") {
      items.push([t("overview.speed"), fmt.speed(live.speed_kmh)]);
    }
    if (items.length === 0) return nothing;
    return html`<dl class="live">${items.map(([label, value]) => html`<div><dt>${label}</dt><dd>${value}</dd></div>`)}</dl>`;
  }

  private telemetryNotice(notice: NonNullable<Summary["telemetry_notice"]>) {
    return html`<p class=${notice.alert ? "notice alert" : "notice"} role=${notice.alert ? "alert" : "status"}>
      ${notice.alert ? html`<strong>${t("common.warningLabel")}</strong> ` : nothing}${noticeText(notice)}
    </p>`;
  }
}

customElements.define("screen-overview", ScreenOverview);

declare global {
  interface HTMLElementTagNameMap {
    "screen-overview": ScreenOverview;
  }
}
