import { css, html, nothing, type PropertyValues } from "lit";
import type { Summary } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-battery.js";
import "../components/ts-car-image.js";
import "../components/ts-mini-map.js";
import { t } from "../i18n/i18n.js";
import { duration, fmt, unit } from "../lib/format.js";
import { icon, type IconName } from "../components/icons.js";
import {
  carFacts,
  carModelLabel,
  carName,
  monthFacts,
  noticeText,
  recentCharge,
  recentDrive,
  scheduleText,
  statusLabel,
  updatedText,
} from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";

/**
 * Vehicle overview, by priority: state and battery (with what is happening now), quick state
 * chips, where the car is, then recent activity, the month and the vehicle facts.
 */
export class ScreenOverview extends Screen {
  static override styles = [
    ...Screen.styles,
    css`
      .head {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--ts-space-3);
      }
      .head h1 {
        margin: 0;
      }
      .head .model {
        margin: 2px 0 0;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .status {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-height: 32px;
        margin: 0 0 4px;
        padding: 0 12px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
        font-size: var(--ts-text-sm);
        font-weight: 600;
      }
      .dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--ts-muted);
      }
      .status.driving {
        background: var(--ts-drive-soft);
      }
      .status.driving .dot {
        background: var(--ts-drive);
      }
      .status.charging,
      .status.plugged {
        background: var(--ts-charge-soft);
      }
      .status.charging .dot,
      .status.plugged .dot {
        background: var(--ts-charge);
      }
      .status.charging .dot,
      .status.driving .dot {
        animation: beat 1.6s ease-in-out infinite;
      }
      .status.offline,
      .status.updating {
        background: var(--ts-dc-soft);
      }
      .status.offline .dot,
      .status.updating .dot {
        background: var(--ts-dc);
      }
      @keyframes beat {
        50% {
          box-shadow: 0 0 0 5px color-mix(in srgb, currentColor 0%, transparent);
          opacity: 0.45;
        }
      }
      .hero {
        position: relative;
        overflow: hidden;
        isolation: isolate;
        padding: var(--ts-space-5) var(--ts-space-4) var(--ts-space-4);
        border-radius: var(--ts-radius-lg);
        background:
          radial-gradient(120% 70% at 85% 0%, color-mix(in srgb, var(--ts-accent) 16%, transparent), transparent 70%),
          var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        box-shadow: var(--ts-shadow-1);
      }
      .hero.charging,
      .hero.plugged {
        background:
          radial-gradient(120% 70% at 85% 0%, color-mix(in srgb, var(--ts-charge) 20%, transparent), transparent 70%),
          var(--ts-surface);
      }
      .hero-car {
        display: block;
        width: min(100%, 26rem);
        margin: calc(-1 * var(--ts-space-3)) auto var(--ts-space-2);
        pointer-events: none;
      }
      .hero-updated {
        margin: 0;
        font-size: var(--ts-text-xs);
        color: var(--ts-muted);
      }
      .reading {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        gap: var(--ts-space-3);
        margin-bottom: var(--ts-space-3);
      }
      .soc {
        margin: 0;
        font-size: var(--ts-text-hero);
        font-weight: 600;
        letter-spacing: -0.05em;
        line-height: 0.9;
        font-variant-numeric: tabular-nums;
      }
      .soc .unit {
        font-size: 0.4em;
        letter-spacing: 0;
        margin-left: 0.08em;
      }
      .range {
        margin: 0 0 4px;
        text-align: right;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .range strong {
        display: block;
        font-size: var(--ts-text-xl);
        font-weight: 600;
        letter-spacing: -0.02em;
        color: var(--ts-text);
        font-variant-numeric: tabular-nums;
      }
      .hero-charge {
        position: relative;
      }
      .live {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(5.5rem, 1fr));
        gap: var(--ts-space-2);
        margin: var(--ts-space-4) 0 0;
      }
      .live div {
        padding: 10px 12px;
        border-radius: var(--ts-radius-sm);
        background: var(--ts-bg);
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
      .hero-top {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ts-space-2);
        margin-bottom: var(--ts-space-2);
      }
      .hero-top .status {
        margin: 0;
      }
      ul.state {
        display: flex;
        align-items: center;
        gap: 2px;
        margin: 0;
        padding: 0;
        list-style: none;
      }
      ul.state li {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        min-width: 32px;
        min-height: 32px;
        justify-content: center;
        padding: 0 6px;
        border-radius: var(--ts-radius-pill);
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
        font-weight: 550;
        font-variant-numeric: tabular-nums;
      }
      ul.state svg {
        width: 18px;
        height: 18px;
      }
      ul.state li.on {
        color: var(--ts-charge);
      }
      ul.state li.warn {
        color: var(--ts-dc);
      }
      ul.state li.off svg {
        opacity: 0.55;
      }
      .where {
        display: grid;
        gap: 0;
        padding: 0;
        overflow: hidden;
      }
      .where ts-mini-map {
        --mini-map-height: 132px;
        --mini-map-radius: 0;
      }
      .where .place {
        display: flex;
        align-items: center;
        gap: var(--ts-space-3);
        margin: 0;
        padding: var(--ts-space-3) var(--ts-space-4);
      }
      .where .place > span {
        min-width: 0;
      }
      .where .place strong {
        display: block;
      }
      .where .place .detail {
        display: block;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .recent .item {
        min-height: 68px;
      }
      .recent .label {
        display: grid;
        gap: 1px;
      }
      .recent .what {
        font-weight: 600;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .recent .when {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .recent .value {
        display: grid;
        gap: 1px;
        color: var(--ts-text);
        font-weight: 600;
      }
      .recent .value small {
        font-size: var(--ts-text-xs);
        font-weight: 400;
        color: var(--ts-muted);
        white-space: nowrap;
      }
      .recent .empty .label {
        color: var(--ts-muted);
      }
      .facts .item {
        min-height: 48px;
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
      .layout {
        display: grid;
        gap: var(--ts-space-5);
      }
      @media (min-width: 900px) {
        .layout {
          display: grid;
          grid-template-columns: minmax(0, 1.25fr) minmax(0, 1fr);
          gap: var(--ts-space-5);
          align-items: start;
        }
        .layout > .stack {
          align-content: start;
        }
        .chips {
          flex-wrap: wrap;
          margin: 0;
          padding: 0;
          overflow: visible;
        }
      }
      @media (prefers-reduced-motion: reduce) {
        .status .dot {
          animation: none;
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

  override render() {
    return this.show(this.load, t("overview.title"), (car) => {
      const v = this.vehicle;
      const tz = localTimeZone();
      const lastDrive = car.last_drive ?? null;
      const lastCharge = car.last_charge ?? null;
      const drive = lastDrive !== null ? recentDrive(lastDrive, tz) : null;
      const charge = lastCharge !== null ? recentCharge(lastCharge, tz) : null;
      const shown = new Set([t("live.doors"), t("live.inside"), t("live.outside"), t("live.sentry")]);
      const facts = carFacts(car).filter((fact) => !shown.has(fact.label));
      const model = car.trim ?? car.model ?? "";
      const soc = typeof car.battery_pct === "number" ? String(Math.round(car.battery_pct)) : "—";
      return html`<div class="stack">
        <div class=${this.pulling || this.ptrBusy ? "ptr active" : "ptr"} role="status">${this.ptrLabel}</div>
        <h1 class="visually-hidden">${carName(car)}${model !== "" ? ` · ${model}` : ""}</h1>
        ${car.telemetry_notice ? this.telemetryNotice(car.telemetry_notice) : nothing}
        ${car.last_error ? html`<p class="notice alert" role="alert"><strong>${t("common.errorLabel")}</strong> ${car.last_error}</p>` : nothing}

        <div class="layout">
          <div class="stack">
            <section class=${`hero ${car.status}`} aria-label=${carName(car)}>
              <div class="hero-top">
                <p class=${`status ${car.status}`}><span class="dot" aria-hidden="true"></span>${statusLabel(car.status)}</p>
                ${this.stateIcons(car)}
              </div>
              ${car.image_url
                ? html`<ts-car-image class="hero-car" src=${car.image_url} alt="" aria-hidden="true"></ts-car-image>`
                : nothing}
              <div class="reading">
                <p class="soc">${soc}${soc !== "—" ? html`<span class="unit">%</span>` : nothing}</p>
                ${typeof car.range_km === "number"
                  ? html`<p class="range"><strong>${fmt.distance(car.range_km)}</strong>${t("overview.range")}</p>`
                  : nothing}
              </div>
              <div class="hero-charge">
                <ts-battery .level=${car.battery_pct ?? null} .limit=${car.limit_pct ?? null} .charging=${car.status === "charging"}></ts-battery>
              </div>
              ${this.liveFigures(car)}
              <p class="hero-updated">${[scheduleText(car.schedule), updatedText(car.updated_at)].filter((part) => part !== null && part !== "").join(" · ")}</p>
            </section>
            <section class="card where" aria-label=${t("overview.position")}>
              <ts-mini-map .model=${car.mini_map} place=${car.place?.name ?? ""}></ts-mini-map>
              <p class="place">
                <span class="tile" aria-hidden="true">${icon("map-pin")}</span>
                ${car.place
                  ? html`<span><strong>${car.place.name}</strong>${car.place.detail ? html`<span class="detail">${car.place.detail}</span>` : nothing}</span>`
                  : html`<span class="muted">${t("overview.unknownPosition")}</span>`}
              </p>
            </section>
          </div>

          <div class="stack">
            <div class="section-head"><h2>${t("overview.recent")}</h2></div>
            <ul class="group recent">
              <li>
                ${lastDrive !== null && drive !== null
                  ? html`<a class="item row" href=${href({ name: "drive", vehicle: v, id: lastDrive.id })}>
                      <span class="tile drive" aria-hidden="true">${icon("route")}</span>
                      <span class="label">
                        <span class="what">${drive.from ?? "—"} → ${drive.to}</span>
                        <span class="when">${drive.when}</span>
                      </span>
                      <span class="value">${drive.primary}<small>${drive.secondary}</small></span>
                    </a>`
                  : html`<a class="item empty" href=${href(listRoute("drives", v))}>
                      <span class="tile drive" aria-hidden="true">${icon("route")}</span>
                      <span class="label">${t("overview.noDrive")}</span>
                    </a>`}
              </li>
              <li>
                ${lastCharge !== null && charge !== null
                  ? html`<a class="item row" href=${href({ name: "charge", vehicle: v, id: lastCharge.id })}>
                      <span class=${lastCharge.is_dc === true ? "tile dc" : "tile charge"} aria-hidden="true"
                        >${icon(lastCharge.is_dc === true ? "zap" : "plug")}</span
                      >
                      <span class="label">
                        <span class="what">${charge.to}</span>
                        <span class="when">${charge.when}</span>
                      </span>
                      <span class="value">${charge.primary}<small>${charge.secondary}</small></span>
                    </a>`
                  : html`<a class="item empty" href=${href(listRoute("charges", v))}>
                      <span class="tile charge" aria-hidden="true">${icon("plug")}</span>
                      <span class="label">${t("overview.noCharge")}</span>
                    </a>`}
              </li>
            </ul>

            <div class="section-head">
              <h2>${t("overview.month")}</h2>
              <a href=${href({ name: "stats", vehicle: v, period: "month", count: 12 })}>${t("overview.seeAll")}</a>
            </div>
            <div class="card">
              <dl class="stats month">
                ${monthFacts(car.month).map((fact) => html`<div><dt>${fact.label}</dt><dd>${fact.value}</dd></div>`)}
              </dl>
            </div>

            ${facts.length > 0
              ? html`<div class="section-head"><h2>${t("overview.vehicle")}</h2></div>
                  <dl class="group facts">
                    ${facts.map(
                      (fact) => html`<div class="item"><dt class="label">${fact.label}</dt><dd class="value">${fact.value}</dd></div>`,
                    )}
                  </dl>`
              : nothing}
          </div>
        </div>
      </div>`;
    });
  }

  /** Charging or driving: the figures that matter right now, under the battery. */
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

  /** Doors, sentry and temperatures as icons at the top of the car card; each says its state to screen readers. */
  private stateIcons(car: Summary) {
    const live = car.live;
    const items: { icon: IconName; label: string; value?: string; tone?: string }[] = [];
    if (typeof live.locked === "boolean") {
      items.push(
        live.locked
          ? { icon: "lock", label: t("live.locked") }
          : { icon: "lock-open", label: t("live.unlocked"), tone: "warn" },
      );
    }
    if (typeof live.sentry === "boolean") {
      items.push({ icon: "shield", label: live.sentry ? t("live.sentry") : t("live.sentryOff"), tone: live.sentry ? "on" : "off" });
    }
    if (typeof live.inside_temp_c === "number") {
      items.push({ icon: "thermometer", label: t("live.inside"), value: fmt.temperature(live.inside_temp_c) });
    }
    if (typeof live.outside_temp_c === "number") {
      items.push({ icon: "sun", label: t("live.outside"), value: fmt.temperature(live.outside_temp_c) });
    }
    if (items.length === 0) return nothing;
    return html`<ul class="state">
      ${items.map(
        (item) => html`<li class=${item.tone ?? ""} title=${item.value ? `${item.label} ${item.value}` : item.label}>
          ${icon(item.icon)}${item.value ? html`<span aria-hidden="true">${item.value.replace(/\s?°C$/, "°")}</span>` : nothing}
          <span class="visually-hidden">${item.value ? `${item.label} ${item.value}` : item.label}</span>
        </li>`,
      )}
    </ul>`;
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
