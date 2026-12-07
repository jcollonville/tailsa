import { css, html, nothing, type PropertyValues } from "lit";
import type { Summary } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-battery.js";
import "../components/ts-car-image.js";
import "../components/ts-mini-map.js";
import "../components/ts-summary-strip.js";
import { t } from "../i18n/i18n.js";
import { fmt } from "../lib/format.js";
import {
  carFacts,
  carName,
  monthFacts,
  noticeText,
  recentCharge,
  recentDrive,
  statusLabel,
  updatedText,
} from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";

/** Vehicle overview: essential metrics over a map watermark, expandable details. */
export class ScreenOverview extends Screen {
  static override styles = [
    ...Screen.styles,
    css`
      .hero {
        position: relative;
        min-height: 220px;
        border-radius: var(--ts-radius);
        overflow: hidden;
        isolation: isolate;
      }
      .hero-map {
        position: absolute;
        inset: 0;
        opacity: 0.28;
        pointer-events: none;
        z-index: 0;
      }
      .hero-map ts-mini-map {
        height: 100%;
      }
      .hero-front {
        position: relative;
        z-index: 1;
        display: grid;
        gap: var(--ts-space-2);
        padding: var(--ts-space-4);
        background: linear-gradient(
          180deg,
          color-mix(in srgb, var(--ts-bg) 55%, transparent) 0%,
          color-mix(in srgb, var(--ts-bg) 78%, transparent) 100%
        );
        min-height: 220px;
      }
      .hero-top {
        display: flex;
        justify-content: space-between;
        align-items: flex-start;
        gap: 12px;
      }
      .status {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        font-size: var(--ts-text-sm);
        font-weight: 500;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--ts-muted);
      }
      .status.driving .dot,
      .status.charging .dot,
      .status.plugged .dot {
        background: var(--ts-accent);
      }
      .status.charging .dot,
      .status.plugged .dot {
        background: var(--ts-success);
      }
      .status.offline .dot,
      .status.updating .dot {
        background: var(--ts-warning);
      }
      .hero-charge {
        position: relative;
      }
      .hero-car {
        display: none;
      }
      .hero-updated {
        margin: 0;
      }
      @media (max-width: 639.98px) {
        .hero-updated {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip: rect(0, 0, 0, 0);
          white-space: nowrap;
          border: 0;
        }
        .hero-car {
          display: block;
          position: absolute;
          right: max(0px, calc(env(safe-area-inset-right) - var(--ts-space-4)));
          bottom: 100%;
          width: min(46%, 11.5rem);
          pointer-events: none;
          z-index: 2;
        }
      }
      .soc {
        margin: 0;
        font-size: clamp(2.5rem, 10vw, 3.5rem);
        font-weight: 500;
        letter-spacing: -0.03em;
        line-height: 1;
      }
      .metrics {
        display: flex;
        flex-wrap: wrap;
        gap: 8px 20px;
        margin: 0;
        font-size: var(--ts-text-sm);
      }
      .metrics span {
        color: var(--ts-muted);
      }
      .metrics strong {
        font-weight: 500;
        color: var(--ts-text);
      }
      .place {
        margin: 0;
        font-size: var(--ts-text-sm);
      }
      .rows {
        display: grid;
        gap: 0;
        border-top: 1px solid var(--ts-hairline);
      }
      .row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 8px 16px;
        align-items: baseline;
        min-height: 48px;
        padding: 10px 0;
        border-bottom: 1px solid var(--ts-hairline);
        color: inherit;
        text-decoration: none;
      }
      .row:hover {
        color: var(--ts-accent);
      }
      .row .eyebrow {
        margin: 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .row .primary {
        margin: 0;
        font-weight: 500;
      }
      .row .meta {
        margin: 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
        text-align: right;
      }
      details.more {
        border-top: 1px solid var(--ts-hairline);
        padding: var(--ts-space-2) 0;
      }
      details.more summary {
        list-style: none;
        cursor: pointer;
        min-height: 44px;
        display: flex;
        align-items: center;
        font-weight: 500;
      }
      details.more summary::-webkit-details-marker {
        display: none;
      }
      details.more summary::after {
        content: "›";
        margin-left: auto;
        color: var(--ts-muted);
        transform: rotate(90deg);
      }
      details.more[open] summary::after {
        transform: rotate(-90deg);
      }
      details.more dl {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
        gap: 8px 16px;
        margin: 8px 0 0;
      }
      details.more dt {
        font-size: 0.8125rem;
        color: var(--ts-muted);
      }
      details.more dd {
        margin: 0;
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
        margin-bottom: var(--ts-space-2);
      }
    `,
  ];

  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    load: { state: true },
    pulling: { state: true },
    ptrLabel: { state: true },
  };

  declare vehicle: number;
  declare load: Load<Summary>;
  declare pulling: boolean;
  declare ptrLabel: string;

  private ptrStartY: number | null = null;
  private ptrDelta = 0;
  private ptrBusy = false;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
    this.pulling = false;
    this.ptrLabel = "";
  }

  override connectedCallback() {
    super.connectedCallback();
    this.addEventListener("touchstart", this.onTouchStart, { passive: true });
    this.addEventListener("touchmove", this.onTouchMove, { passive: false });
    this.addEventListener("touchend", this.onTouchEnd);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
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
    const load = await this.fetch((api) => api.summary(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    if (load.state === "ready") {
      const updated = updatedText(load.data.updated_at);
      if (quiet) this.announceSubtitle(updated);
      else this.announceTitle(carName(load.data), updated);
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

  override render() {
    return this.show(this.load, t("overview.title"), (car) => {
      const v = this.vehicle;
      const live = car.live;
      const temp =
        typeof live.outside_temp_c === "number"
          ? fmt.temperature(live.outside_temp_c)
          : typeof live.inside_temp_c === "number"
            ? fmt.temperature(live.inside_temp_c)
            : null;
      const km =
        typeof car.range_km === "number"
          ? fmt.distance(car.range_km)
          : typeof live.odometer_km === "number"
            ? fmt.distance(live.odometer_km)
            : null;
      const odo = typeof live.odometer_km === "number" ? fmt.distance(live.odometer_km) : null;
      const facts = carFacts(car);
      const lastDrive = car.last_drive ?? null;
      const lastCharge = car.last_charge ?? null;
      const drive = lastDrive !== null ? recentDrive(lastDrive, localTimeZone()) : null;
      const charge = lastCharge !== null ? recentCharge(lastCharge, localTimeZone()) : null;
      return html`<div class="stack">
        <h1 class="visually-hidden">${t("overview.heading", carName(car))}</h1>
        <div class=${this.pulling || this.ptrBusy ? "ptr active" : "ptr"} role="status">${this.ptrLabel}</div>
        ${car.telemetry_notice ? this.telemetryNotice(car.telemetry_notice) : nothing}
        ${car.last_error ? html`<p class="notice alert" role="alert"><strong>${t("common.errorLabel")}</strong> ${car.last_error}</p>` : nothing}

        <section class="hero" aria-label=${carName(car)}>
          <div class="hero-map" aria-hidden="true">
            <ts-mini-map .model=${car.mini_map} place=""></ts-mini-map>
          </div>
          <div class="hero-front">
            <div class="hero-top">
              <p class=${`status ${car.status}`}><span class="dot" aria-hidden="true"></span>${statusLabel(car.status)}</p>
              <p class="hero-updated muted">${updatedText(car.updated_at)}</p>
            </div>
            <p class="soc">${typeof car.battery_pct === "number" ? `${String(Math.round(car.battery_pct))} %` : "—"}</p>
            <div class="hero-charge">
              ${car.image_url
                ? html`<ts-car-image class="hero-car" src=${car.image_url} alt="" aria-hidden="true"></ts-car-image>`
                : nothing}
              <ts-battery .level=${car.battery_pct ?? null} .limit=${car.limit_pct ?? null} .charging=${car.status === "charging"}></ts-battery>
            </div>
            <p class="metrics">
              ${km ? html`<span>${t("card.range")} <strong>${km}</strong></span>` : nothing}
              ${odo && typeof car.range_km === "number" ? html`<span>${t("live.odometer")} <strong>${odo}</strong></span>` : nothing}
              ${temp ? html`<span>${t("live.outside")} <strong>${temp}</strong></span>` : nothing}
            </p>
            ${car.place
              ? html`<p class="place"><strong>${car.place.name}</strong>${car.place.detail ? html` · <span class="muted">${car.place.detail}</span>` : nothing}</p>`
              : html`<p class="place muted">${t("overview.unknownPosition")}</p>`}
          </div>
        </section>

        <div class="rows">
          ${lastDrive !== null && drive !== null
            ? html`<a class="row" href=${href({ name: "drive", vehicle: v, id: lastDrive.id })}>
                <div>
                  <p class="eyebrow">${t("overview.lastDrive")}</p>
                  <p class="primary">${drive.from ?? "—"} → ${drive.to}</p>
                </div>
                <p class="meta">${drive.primary}<br />${drive.secondary}</p>
              </a>`
            : html`<div class="row">
                <div>
                  <p class="eyebrow">${t("overview.lastDrive")}</p>
                  <p class="primary muted">${t("overview.noDrive")}</p>
                </div>
                <a class="meta" href=${href(listRoute("drives", v))}>${t("overview.allDrives")}</a>
              </div>`}
          ${lastCharge !== null && charge !== null
            ? html`<a class="row" href=${href({ name: "charge", vehicle: v, id: lastCharge.id })}>
                <div>
                  <p class="eyebrow">${t("overview.lastCharge")}</p>
                  <p class="primary">${charge.to}</p>
                </div>
                <p class="meta">${charge.primary}<br />${charge.secondary}</p>
              </a>`
            : html`<div class="row">
                <div>
                  <p class="eyebrow">${t("overview.lastCharge")}</p>
                  <p class="primary muted">${t("overview.noCharge")}</p>
                </div>
                <a class="meta" href=${href(listRoute("charges", v))}>${t("overview.allCharges")}</a>
              </div>`}
        </div>

        ${facts.length > 0
          ? html`<details class="more">
              <summary>${t("overview.moreFacts")}</summary>
              <dl>${facts.map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}</dl>
            </details>`
          : nothing}

        <details class="more">
          <summary>${t("overview.moreMonth")}</summary>
          <ts-summary-strip .facts=${monthFacts(car.month)}></ts-summary-strip>
        </details>
      </div>`;
    });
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
