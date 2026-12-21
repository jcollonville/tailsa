import { css, html, nothing, type PropertyValues } from "lit";
import { ApiError, type CommandName, type Location, type Summary, type WakeStatus } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-battery.js";
import "../components/ts-car-image.js";
import "../components/ts-mini-map.js";
import "../components/ts-overview-map.js";
import { centreShift, markerTarget, type CarBox, type Size } from "../lib/map-offset.js";
import { cssom } from "../lib/cssom.js";
import { remember, remembered } from "./reads.js";
import { intlTag, t } from "../i18n/i18n.js";
import { duration, fmt, number, unit } from "../lib/format.js";
import { plannedChargeLabel } from "../lib/planned-charge.js";
import { patchLocation, patchSummary, type Pushed } from "../lib/live-patch.js";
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
  isPlugged,
  minuteClock,
  noticeText,
  recentCharge,
  recentDrive,
  statusLabel,
  updatedInline,
  updatedText,
} from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";
import { withFreshReads } from "../app/fresh.js";

/** What each state shows in the car card's status line. */
/** How long the answer of a pull-to-refresh stays under the pull. */
const PTR_RESULT_MS = 3_000;

/** What the status region says once the wake is over. */
const WAKE_TEXT: Record<WakeStatus, () => string> = {
  online: () => t("overview.wakeOnline"),
  asleep_timeout: () => t("overview.wakeTimeout"),
  error: () => t("overview.wakeError"),
};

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
    case "charge_stop":
      return t("overview.stopCharge");
    case "open_charge_port":
      return t("overview.unlockPort");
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
      /* The top card: the basemap with the car as a full-width header, then the address, the
         state, the battery and, under a hairline, the cabin and three round buttons. */
      .car {
        display: grid;
        gap: 0;
        padding: 0;
        overflow: hidden;
        border-radius: var(--ts-radius-lg);
      }
      .car .body {
        display: grid;
        gap: var(--ts-space-3);
        padding: var(--ts-space-3) var(--ts-pad) var(--ts-pad);
      }
      /* The basemap fills the header, fading out to the right and to the bottom into the card; the
         car (about 3/5 of the width, bottom-aligned) is drawn over it. One link to the map page. */
      a.where {
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        gap: var(--ts-space-3) 0;
        color: var(--ts-text);
        text-decoration: none;
      }
      a.where .scene {
        position: relative;
        display: grid;
        grid-template-columns: minmax(0, 1fr);
        min-height: 137px;
      }
      a.where .map-layer {
        position: absolute;
        inset: 0;
        z-index: 0;
        overflow: hidden;
        /* Two gradients, one to the right and one to the bottom, kept only where both are opaque. */
        -webkit-mask-image:
          linear-gradient(to right, #000 0%, #000 22%, rgb(0 0 0 / 0.55) 55%, transparent 88%),
          linear-gradient(to bottom, #000 0%, #000 58%, rgb(0 0 0 / 0.55) 80%, transparent 100%);
        -webkit-mask-composite: source-in;
        mask-image:
          linear-gradient(to right, #000 0%, #000 22%, rgb(0 0 0 / 0.55) 55%, transparent 88%),
          linear-gradient(to bottom, #000 0%, #000 58%, rgb(0 0 0 / 0.55) 80%, transparent 100%);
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
        width: 74%;
        height: 137px;
      }
      /* Sized by the height of the scene (16:7 picture), never wider than the 74% column: the
         picture stays whole, on the right and at the bottom. */
      .side ts-car-image {
        width: min(100%, calc(137px * 16 / 7));
      }
      a.where:focus-visible {
        outline-offset: -3px;
      }
      .status {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 0 var(--ts-space-2);
        margin: 0;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .status .status-text {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
      }
      .status .status-line {
        display: inline-flex;
        align-items: baseline;
        gap: 0 var(--ts-space-2);
      }
      /* Planned start of a scheduled charge, small under « Branchée ». */
      .status .planned {
        font-size: var(--ts-text-xs);
        line-height: 1.2;
        color: var(--ts-muted);
      }
      /* More specific than « .status.driving strong », which paints the status label green. */
      .status .driving-line .driving-value {
        font-weight: 700;
        color: var(--ts-text);
      }
      /* Speed 20 % larger than the place on the same line. */
      .status .driving-line .speed-value {
        font-size: calc(var(--ts-text-xs) * 1.2);
      }
      .status .sig {
        display: inline-grid;
      }
      .status .sig svg {
        width: 18px;
        height: 18px;
      }
      .status strong {
        font-weight: 700;
      }
      /* Freshness above the car card: 12px italic, muted on the page background (WCAG AA). */
      .freshness {
        margin: 0;
        font-size: 12px;
        font-style: italic;
        line-height: 1.4;
        color: var(--ts-muted);
      }
      .status.online strong,
      .status.online .sig,
      .status.charging strong,
      .status.charging .sig,
      .status.plugged strong,
      .status.plugged .sig,
      .status.driving strong,
      .status.driving .sig {
        color: var(--ts-success);
      }
      .status.offline strong,
      .status.offline .sig,
      .status.updating strong,
      .status.updating .sig {
        color: var(--ts-warning);
      }
      .status.asleep strong,
      .status.unknown strong {
        color: var(--ts-text);
      }
      /* The level, large, on the left; the range on the right, above the bar. */
      .battery {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--ts-space-3);
      }
      .soc {
        display: flex;
        align-items: baseline;
        gap: 2px;
        margin: 0;
        line-height: 1;
        font-variant-numeric: tabular-nums;
      }
      /* 20 % smaller than clamp(2.75rem, 2.2rem + 3vw, 3.5rem). */
      .soc .num {
        font-size: clamp(2.2rem, 1.76rem + 2.4vw, 2.8rem);
        font-weight: 750;
        letter-spacing: -0.04em;
      }
      .soc .pct {
        font-size: calc(var(--ts-text-lg) * 0.8);
        font-weight: 650;
        color: var(--ts-muted);
      }
      .soc.low .num {
        color: var(--ts-danger);
      }
      .range {
        display: grid;
        justify-items: end;
        margin: 0;
        line-height: 1.25;
        font-variant-numeric: tabular-nums;
      }
      .range strong {
        font-size: var(--ts-text-lg);
        font-weight: 700;
        white-space: nowrap;
      }
      .range small {
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
      }
      /* Stop the charge, or unlock the port: one full-width pill under the bar. */
      button.plug-action {
        width: 100%;
        min-height: 44px;
        border-radius: var(--ts-radius-pill);
        font-weight: 650;
        white-space: nowrap;
      }
      button.plug-action.stop {
        border-color: transparent;
        background: var(--ts-charge-soft);
        color: var(--ts-charge);
      }
      button.plug-action.primary {
        box-shadow: none;
      }
      .foot {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ts-space-3);
        padding-top: var(--ts-space-3);
        border-top: 1px solid var(--ts-hairline);
      }
      .temps {
        display: flex;
        align-items: center;
        gap: var(--ts-space-2);
        min-width: 0;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
        line-height: 1.3;
        font-variant-numeric: tabular-nums;
      }
      .temps > svg {
        flex: none;
        width: 20px;
        height: 20px;
      }
      .temps .line {
        display: block;
        white-space: nowrap;
      }
      .temps .line strong {
        font-weight: 700;
        color: var(--ts-text);
      }
      .quick {
        display: flex;
        flex: none;
        gap: var(--ts-space-2);
      }
      .quick button {
        width: 44px;
        min-width: 44px;
        min-height: 44px;
        padding: 0;
        border-radius: 50%;
        border-color: transparent;
        background: var(--ts-surface-2);
        color: var(--ts-muted);
        transition: background-color 0.2s var(--ts-ease), color 0.2s var(--ts-ease);
      }
      .quick button svg {
        width: 20px;
        height: 20px;
      }
      /* Lock: red when locked, green when unlocked. */
      .quick button.locked {
        background: color-mix(in srgb, var(--ts-danger) 16%, var(--ts-surface));
        color: var(--ts-danger);
      }
      .quick button.unlocked {
        background: color-mix(in srgb, var(--ts-success) 16%, var(--ts-surface));
        color: var(--ts-success);
      }
      /* Active (sentry on, climate running): peach tile, orange icon. */
      .quick button.on {
        background: var(--ts-dc-soft);
        color: var(--ts-dc);
      }
      /* Climate running: blue (sentry on keeps the orange « on » style). */
      .quick button.climate.on {
        background: color-mix(in srgb, var(--ts-climate) 16%, var(--ts-surface));
        color: var(--ts-climate);
      }
      .quick button[aria-busy="true"] {
        opacity: 0.6;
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
      /* Address under the speed, smaller, one line, cut with an ellipsis; the line is reserved. */
      .live dd.addr {
        min-height: 1.35em;
        font-size: var(--ts-text-xs);
        font-weight: 400;
        line-height: 1.35;
        color: var(--ts-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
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
        a.where .scene {
          min-height: 135px;
        }
        .side {
          height: 135px;
        }
        .side ts-car-image {
          width: min(100%, calc(135px * 16 / 7));
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .quick button {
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
    roadName: { state: true },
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
  /** Road under the car, read by the overview map from its tiles; shown when no place is known. */
  declare roadName: string | null;
  /** Top-left corner of the car image inside the map area, measured after layout. */
  declare carBox: CarBox | null;
  /** Size of the map area, measured after layout. */
  declare sceneSize: Size | null;
  private sceneResize: ResizeObserver | null = null;

  private ptrStartY: number | null = null;
  private ptrDelta = 0;
  private ptrBusy = false;
  /** Clears the result of the last pull after a few seconds. */
  private ptrClear: ReturnType<typeof setTimeout> | null = null;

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
    this.roadName = null;
    this.addEventListener("ts-road", (event) => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : null;
      this.roadName = typeof detail === "string" && detail !== "" ? detail : null;
    });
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
    let early: string | null = null;
    if (!quiet) {
      // Back on the page: the last card and position at once, then the reads again behind them.
      this.load = this.seed(`summary:${String(vehicle)}`);
      const api = this.api;
      const known = api === null ? undefined : (remembered(api, `where:${String(vehicle)}`) as Location | null | undefined);
      if (known !== undefined) this.where = known;
      if (this.load.state === "ready") {
        early = updatedText(this.load.data.updated_at);
        this.announceTitle(carName(this.load.data), early);
      }
    }
    const seeded = !quiet && this.load.state === "ready";
    this.beginRead();
    const [read] = await Promise.all([this.fetch((api) => api.summary(vehicle), `summary:${String(vehicle)}`), this.loadWhere(vehicle)]);
    if (vehicle !== this.vehicle) return;
    // What was pushed while the read ran is newer than its answer.
    const load = read.state === "ready" ? { ...read, data: patchSummary(read.data, this.pushedDuringRead) } : read;
    if (!quiet || options.full === true) void this.checkControls(vehicle);
    this.load = this.settle(this.load, load, quiet || seeded);
    if (load.state === "ready") {
      const updated = updatedText(load.data.updated_at);
      if (quiet) this.announceSubtitle(updated);
      else if (seeded) {
        if (updated !== early) this.announceSubtitle(updated);
      } else this.announceTitle(carName(load.data), updated);
      // The bar names the car with the model the server describes (trim included).
      const car = load.data;
      const model = carModelLabel(car);
      this.dispatchEvent(
        new CustomEvent("ts-car", { detail: { id: vehicle, name: carName(car), model }, bubbles: true, composed: true }),
      );
    }
  }

  protected override showPushed(pushed: Pushed): void {
    if (this.load.state === "ready") {
      const data = patchSummary(this.load.data, pushed);
      if (data !== this.load.data) {
        this.load = { state: "ready", data };
        // Kept for the next open too (a burst is one device write).
        if (this.api !== null) remember(this.api, `summary:${String(this.vehicle)}`, data);
      }
    }
    if (this.where !== null) {
      const where = patchLocation(this.where, pushed);
      if (where !== this.where) {
        this.where = where;
        if (this.api !== null) remember(this.api, `where:${String(this.vehicle)}`, where);
      }
    }
  }

  /**
   * Pull-to-refresh: re-open the live connection, wake the car (the server waits for it and asks
   * for a fresh `vehicle_data` read — that read does not call `wake_up` again), then reload the
   * summary, again after the same short delays as a command. No other path on this screen wakes
   * the car. A user who may not wake the car (viewer, no key) just gets the reload.
   */
  private async pullRefresh() {
    if (this.ptrBusy) return;
    this.ptrBusy = true;
    this.pulling = true;
    if (this.ptrClear !== null) clearTimeout(this.ptrClear);
    this.ptrClear = null;
    this.ptrLabel = t("overview.waking");
    this.dispatchEvent(new CustomEvent("ts-reconnect", { bubbles: true, composed: true }));
    const vehicle = this.vehicle;
    // Not connected: the pull only re-opens the connection and reads again; the (billable) wake waits.
    const status: WakeStatus | null = this.offline
      ? null
      : (await this.api?.wake(vehicle).then(
          (answer) => answer.status,
          () => null,
        )) ?? null;
    this.ptrBusy = false;
    this.ptrDelta = 0;
    if (vehicle !== this.vehicle) {
      this.pulling = false;
      this.ptrLabel = "";
      return;
    }
    this.ptrLabel = status === null ? t("overview.refreshing") : WAKE_TEXT[status]();
    if (status === "online") this.readAgainSoon();
    await withFreshReads(() => this.refresh({ quiet: true, full: true }));
    if (status === null) {
      this.pulling = false;
      this.ptrLabel = "";
      return;
    }
    this.ptrClear = setTimeout(() => {
      this.ptrClear = null;
      this.pulling = false;
      this.ptrLabel = "";
    }, PTR_RESULT_MS);
  }

  /** The car is read again quietly a little later, as after a command. */
  private readAgainSoon() {
    for (const timer of this.followUps) clearTimeout(timer);
    this.followUps = this.followUpMs.map((ms) =>
      setTimeout(() => {
        void this.refresh({ quiet: true });
      }, ms),
    );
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
    this.ptrLabel = this.ptrDelta > 56 ? t("overview.releaseToWake") : "";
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
        ${cssom(this.fallbackShift(car))}
        aria-hidden="true"
      ></ts-mini-map>`;
    }
    return html`<ts-overview-map
      .point=${this.pointOf(where)}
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
  private fallbackShift(car: Summary): Record<string, string> {
    if (!car.image_url || this.carBox === null || this.sceneSize === null) return {};
    const shift = centreShift(this.sceneSize, markerTarget(this.sceneSize, this.carBox));
    return { translate: `${shift.x.toFixed(1)}px ${shift.y.toFixed(1)}px` };
  }

  private point: [number, number] | null = null;

  /** The same array while the car has not moved: the map jumps when it gets a new one. */
  private pointOf(where: Location): [number, number] {
    const known = this.point;
    if (known !== null && known[0] === where.longitude && known[1] === where.latitude) return known;
    this.point = [where.longitude, where.latitude];
    return this.point;
  }

  /** Reads the car's position for the basemap. Unknown position (404) keeps the drawn mini-map. */
  private async loadWhere(vehicle: number) {
    const api = this.api;
    if (api === null) return;
    try {
      const where = await api.location(vehicle);
      remember(api, `where:${String(vehicle)}`, where);
      if (vehicle === this.vehicle) this.where = patchLocation(where, this.pushedDuringRead);
    } catch (error) {
      // Unknown position (404) or a failed read: the drawn mini-map is shown. A signed-out
      // session is reported by the summary read.
      if (vehicle === this.vehicle) this.where = null;
      if (error instanceof ApiError && error.status === 404) remember(api, `where:${String(vehicle)}`, null);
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
            <p class="freshness" aria-live="polite">(${updatedInline(car.updated_at)})</p>
            <section class="card car" aria-label=${carName(car)}>
              <a class="where" href=${href({ name: "location", vehicle: v })} aria-label=${t("overview.location")}>
                <span class="scene" aria-hidden="true">
                  <span class="map-layer">${this.basemap(car)}</span>
                  <span class="side">
                    ${car.image_url ? html`<ts-car-image src=${car.image_url} alt=""></ts-car-image>` : nothing}
                  </span>
                </span>
              </a>
              <div class="body">
                <p class=${`status ${car.status === "parked" ? "online" : car.status}`}>
                  <span class="sig" aria-hidden="true">${icon(STATUS_ICON[car.status])}</span>
                  <span class="status-text">
                    <span class="status-line">
                      <strong>${statusLabel(car.status)}</strong>
                    </span>
                    ${this.plannedCharge(car)}
                    ${this.drivingLine(car)}
                  </span>
                </p>
                <div class="battery">
                  <p class=${soc !== null && soc <= 20 ? "soc low" : "soc"}>
                    <span class="visually-hidden">${t("overview.battery")}</span>
                    <span class="num">${soc !== null ? number(soc, 0) : "—"}</span>${soc !== null ? html`<span class="pct">%</span>` : nothing}
                  </p>
                  ${typeof car.range_km === "number"
                    ? html`<p class="range"><strong>${fmt.distance(car.range_km)}</strong><small>${t("overview.rangeCaption")}</small></p>`
                    : nothing}
                </div>
                <ts-battery slim .level=${car.battery_pct ?? null} .limit=${isPlugged(car.status) ? (car.limit_pct ?? null) : null} .limitLabel=${isPlugged(car.status)} .charging=${car.status === "charging"}></ts-battery>
                ${this.plugAction(car)}
                ${this.liveFigures(car)}
                <div class="foot">
                  ${this.temps(car)}
                  ${this.quick(car)}
                </div>
              </div>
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

  /** Cabin and outside temperatures, on two lines: the value in bold, what it is muted. */
  private temps(car: Summary) {
    const live = car.live;
    const lines: [string, string, string][] = [];
    if (typeof live.inside_temp_c === "number") {
      lines.push([fmt.temperature(live.inside_temp_c), t("overview.insideShort"), t("overview.inside")]);
    }
    if (typeof live.outside_temp_c === "number") {
      lines.push([fmt.temperature(live.outside_temp_c), t("overview.outsideShort"), t("overview.outside")]);
    }
    if (lines.length === 0) return html`<span></span>`;
    return html`<div class="temps">
      ${icon("thermometer")}
      <span
        >${lines.map(
          ([value, short, full]) =>
            html`<span class="line" title=${full}
              ><strong>${value}</strong> <span class="temp-label" aria-hidden="true">${short}</span
              > <span class="visually-hidden">${full}</span></span
            >`,
        )}</span
      >
    </div>`;
  }

  /**
   * Lock, sentry and climate: round toggle buttons that send the existing commands (unlock asks
   * first) when the user can control the car, read-only indicators with a tooltip otherwise. A
   * button is only there when the car reports its state. Pressed means locked, sentry on, climate on.
   */
  private quick(car: Summary) {
    const live = car.live;
    const items: { id: string; cls: string; on: boolean; icon: IconName; name: string; state: string; action: CommandName; lockState?: "locked" | "unlocked" }[] = [];
    if (typeof live.locked === "boolean") {
      items.push({
        id: "lock",
        cls: "lock",
        on: live.locked,
        icon: live.locked ? "lock" : "lock-open",
        name: t("overview.lockToggle"),
        state: live.locked ? t("ctl.lock.on") : t("ctl.lock.off"),
        action: live.locked ? "unlock" : "lock",
        lockState: live.locked ? "locked" : "unlocked",
      });
    }
    if (typeof live.sentry === "boolean") {
      items.push({
        id: "sentry",
        cls: "sentry",
        on: live.sentry,
        icon: "eye",
        name: t("ctl.sentry"),
        state: live.sentry ? t("ctl.sentry.on") : t("ctl.sentry.off"),
        action: live.sentry ? "sentry_off" : "sentry_on",
      });
    }
    if (typeof live.climate_on === "boolean") {
      items.push({
        id: "climate",
        cls: "climate",
        on: live.climate_on,
        icon: "fan",
        name: t("ctl.climate"),
        state: live.climate_on ? t("ctl.climate.on") : t("ctl.climate.off"),
        action: live.climate_on ? "climate_off" : "climate_on",
      });
    }
    if (items.length === 0) return nothing;
    return html`<div class="quick">
      ${items.map((item) => {
        // The lock is red when locked and green when unlocked; the other buttons are « on » when active.
        const cls = `${item.cls}${item.on && item.id !== "lock" ? " on" : ""}${item.lockState !== undefined ? ` ${item.lockState}` : ""}`;
        const tip = `${item.name} · ${item.state}`;
        return this.canControl
          ? html`<button type="button" class=${cls} aria-pressed=${item.on ? "true" : "false"} aria-label=${item.name}
              title=${`${tip} — ${commandVerb(item.action)}`} aria-busy=${this.sending === item.id ? "true" : "false"}
              ?disabled=${this.sending !== "" || this.offline} @click=${(event: Event) => { this.requestQuick(event, item.id, item.action); }}>${icon(item.icon)}</button>`
          : html`<button type="button" class=${cls} aria-pressed=${item.on ? "true" : "false"} aria-label=${item.name}
              title=${`${tip} (${t("overview.readOnly")})`} disabled>${icon(item.icon)}</button>`;
      })}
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
    if (api === null || this.sending !== "" || this.offline) return;
    this.sending = id;
    const asleep = this.load.state === "ready" && this.load.data.status === "asleep";
    this.toast = { tone: "pending", text: asleep ? t("controls.toast.waking") : t("controls.toast.sending") };
    try {
      const result = await api.command(this.vehicle, command);
      // The car applies it in a few seconds: read the state again quietly, twice.
      for (const timer of this.followUps) clearTimeout(timer);
      this.readAgainSoon();
      this.toast = { tone: "success", text: result.woke ? `${t("controls.sent", commandVerb(command))} ${t("controls.woke")}` : t("controls.sent", commandVerb(command)) };
    } catch (error) {
      this.toast = { tone: "error", text: error instanceof ApiError && error.status === 422 ? commandErrorText(error.message) : t("controls.error.failed") };
    } finally {
      this.sending = "";
    }
    await this.refresh({ quiet: true });
  }

  /**
   * One full-width action under the battery bar, only while the car is charging or plugged in.
   * Charging stops the charge; plugged in unlocks the port. Same send path as the
   * round buttons (toast, errors, no extra confirmation). A user who cannot command the car gets
   * the same disabled read-only control as those buttons.
   */
  private plugAction(car: Summary) {
    const charging = car.status === "charging";
    if (!charging && car.status !== "plugged") return nothing;
    const label = charging ? t("overview.stopCharge") : t("overview.unlockPort");
    const command: CommandName = charging ? "charge_stop" : "open_charge_port";
    const id = charging ? "charge" : "port";
    const cls = charging ? "plug-action stop" : "plug-action primary";
    const glyph: IconName = charging ? "square" : "lock-open";
    if (!this.canControl) {
      return html`<button type="button" class=${cls} disabled title=${`${label} (${t("overview.readOnly")})`}
        >${icon(glyph)} ${label}</button
      >`;
    }
    return html`<button
      type="button"
      class=${cls}
      aria-busy=${this.sending === id ? "true" : "false"}
      ?disabled=${this.sending !== "" || this.offline}
      @click=${(event: Event) => {
        this.requestQuick(event, id, command);
      }}
      >${icon(glyph)} ${label}</button
    >`;
  }

  /** Planned start of a scheduled charge, small under « Branchée », only while plugged in and waiting. */
  private plannedCharge(car: Summary) {
    const minute = car.schedule?.charge === true ? car.schedule.charge_minute : null;
    // The cable state (`schedule.plugged_idle`), not the displayed status: a plugged car shown
    // « Hors ligne » or « Endormie » still waits for its scheduled charge. An older server does
    // not send the field; then only « Branchée » counts.
    const waiting = car.status === "plugged" || car.schedule?.plugged_idle === true;
    if (!waiting || car.status === "charging" || typeof minute !== "number") return nothing;
    const chargeAt = car.schedule?.charge_at;
    const label = chargeAt
      ? plannedChargeLabel(chargeAt, car.schedule?.charge_zone ?? "Europe/Paris", new Date().toISOString(), intlTag())
      : null;
    // An older server sends no `charge_at`: only the time, as before.
    if (!label) return html`<small class="planned">${t("schedule.plannedAt", minuteClock(minute))}</small>`;
    return html`<small class="planned" title=${label.full} aria-label=${label.full}>${label.text}</small>`;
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
    }
    if (items.length === 0) return nothing;
    return html`<dl class="live">
      ${items.map(
        ([label, value]) => html`<div>
          <dt>${label}</dt>
          <dd>${value}</dd>
        </div>`,
      )}
    </dl>`;
  }

  /**
   * Speed and place, small under « En route », in the same style as « Prévue à HH:MM » under
   * « Branchée ». The server sends 0 km/h once the car is in Park.
   */
  private drivingLine(car: Summary) {
    if (car.status !== "driving") return nothing;
    const speed = typeof car.live.speed_kmh === "number" ? fmt.speed(car.live.speed_kmh) : null;
    const known = car.place?.short.trim() ?? "";
    const place = known !== "" ? known : (this.roadName ?? "");
    const parts = [
      speed !== null ? { text: speed, cls: "driving-value speed-value" } : null,
      place !== "" ? { text: place, cls: "driving-value" } : null,
    ].filter((part): part is { text: string; cls: string } => part !== null);
    if (parts.length === 0) return nothing;
    return html`<small class="planned driving-line"
      >${parts.map(
        (part, i) => html`${i > 0 ? " · " : nothing}<strong class=${part.cls}>${part.text}</strong>`,
      )}</small
    >`;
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
