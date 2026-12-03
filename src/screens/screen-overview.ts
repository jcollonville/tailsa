import { html, nothing, type PropertyValues } from "lit";
import type { Summary } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import "../components/ts-mini-map.js";
import "../components/ts-rows.js";
import "../components/ts-summary-strip.js";
import "../components/ts-vehicle-card.js";
import { t } from "../i18n/i18n.js";
import { carName, monthFacts, noticeText, recentCharge, recentDrive } from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";

/** Vehicle overview: hero card, position, last drive and charge, month totals. */
export class ScreenOverview extends Screen {
  static override properties = { ...Screen.properties, vehicle: { type: Number }, load: { state: true } };

  declare vehicle: number;
  declare load: Load<Summary>;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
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
    if (!quiet && load.state === "ready") this.announceTitle(carName(load.data));
  }

  override render() {
    return this.show(this.load, t("overview.title"), (car) => {
      const v = this.vehicle;
      return html`<div class="stack">
        <h1 class="visually-hidden">${t("overview.heading", carName(car))}</h1>
        ${car.telemetry_notice ? this.telemetryNotice(car.telemetry_notice) : nothing}
        ${car.last_error ? html`<p class="notice alert" role="alert"><strong>${t("common.errorLabel")}</strong> ${car.last_error}</p>` : nothing}
        <div class="grid-2">
          <ts-vehicle-card .summary=${car}></ts-vehicle-card>
          <section class="card" aria-labelledby="where">
            <h2 id="where">${t("overview.position")}</h2>
            <ts-mini-map .model=${car.mini_map} place=${car.place?.name ?? ""}></ts-mini-map>
            ${car.place
              ? html`<p><strong>${car.place.name}</strong>${car.place.detail ? html`<br /><span class="muted">${car.place.detail}</span>` : nothing}</p>`
              : html`<p class="muted">${t("overview.unknownPosition")}</p>`}
          </section>
        </div>
        <div class="grid-2">
          <ts-recent-card
            heading=${t("overview.lastDrive")}
            empty=${t("overview.noDrive")}
            .recent=${car.last_drive ? recentDrive(car.last_drive, localTimeZone()) : null}
            href=${car.last_drive ? href({ name: "drive", vehicle: v, id: car.last_drive.id }) : ""}
            list-href=${href(listRoute("drives", v))}
            list-label=${t("overview.allDrives")}
          ></ts-recent-card>
          <ts-recent-card
            heading=${t("overview.lastCharge")}
            empty=${t("overview.noCharge")}
            .recent=${car.last_charge ? recentCharge(car.last_charge, localTimeZone()) : null}
            href=${car.last_charge ? href({ name: "charge", vehicle: v, id: car.last_charge.id }) : ""}
            list-href=${href(listRoute("charges", v))}
            list-label=${t("overview.allCharges")}
          ></ts-recent-card>
        </div>
        <section class="card" aria-labelledby="month">
          <h2 id="month">${t("overview.month")}</h2>
          <ts-summary-strip .facts=${monthFacts(car.month)}></ts-summary-strip>
        </section>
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
