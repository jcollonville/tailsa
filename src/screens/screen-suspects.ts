import { html, type PropertyValues } from "lit";
import type { SplitCandidate } from "../api/client.js";
import { href, listRoute } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import { clock, dayLabel } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
import { gapDistance, odometerDelta } from "../lib/describe.js";
import { Screen, localTimeZone, type Load, type RefreshOptions } from "./common.js";

/** "Trajets peut-être coupés": consecutive drives close in time and place, each pair can be merged. */
export class ScreenSuspects extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    load: { state: true },
    confirmation: { state: true },
  };

  declare vehicle: number;
  declare load: Load<SplitCandidate[]>;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
    this.confirmation = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && this.confirmation !== null) return;
    const vehicle = this.vehicle;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.splitCandidates(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(t("suspects.title"));
  }

  private describe(item: SplitCandidate, timeZone: string): string {
    return t("suspects.describe", clock(item.earlier_start, timeZone), clock(item.earlier_end, timeZone), clock(item.later_start, timeZone), clock(item.later_end, timeZone), dayLabel(item.earlier_start, timeZone).toLocaleLowerCase());
  }

  override render() {
    return this.show(this.load, t("suspects.title"), (items) => {
      const timeZone = localTimeZone();
      const v = this.vehicle;
      return html`<div class="stack">
        <p><a class="text-link" href=${href(listRoute("drives", v))}>← Tous les trajets</a></p>
        <h1>${t("suspects.title")}</h1>
        <p class="muted">${t("suspects.intro")}</p>
        ${this.statusRegion()}
        ${items.length === 0
          ? html`<p class="notice">${t("suspects.none")}</p>`
          : html`<ul class="plain stack">
              ${items.map(
                (item) => html`<li class="card">
                  <h2>${dayLabel(item.earlier_start, timeZone)}</h2>
                  <p>
                    <a href=${href({ name: "drive", vehicle: v, id: item.earlier_id })}>Trajet ${clock(item.earlier_start, timeZone)} → ${clock(item.earlier_end, timeZone)}</a><br />
                    <a href=${href({ name: "drive", vehicle: v, id: item.later_id })}>Trajet ${clock(item.later_start, timeZone)} → ${clock(item.later_end, timeZone)}</a>
                  </p>
                  <p class="muted">${t("suspects.gap", Math.round(item.gap_secs / 60), gapDistance(item.gap_m), odometerDelta(item.odometer_delta_km))}</p>
                  <button type="button" ?disabled=${this.busy}
                    @click=${(event: Event) => {
                      this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                      this.confirmation = {
                        title: t("suspects.confirmTitle"),
                        message: t("suspects.confirmMessage", this.describe(item, timeZone)),
                        confirmLabel: t("suspects.merge"),
                        run: () => this.merge(item),
                      };
                    }}>${t("suspects.mergeThese")}</button>
                </li>`,
              )}
            </ul>`}
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  private async merge(item: SplitCandidate) {
    const failure = await this.perform((api) => api.mergeDrives(this.vehicle, item.earlier_id, item.later_id), t("suspects.merged"));
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    const load = await this.fetch((api) => api.splitCandidates(this.vehicle));
    if (load.state === "ready") this.load = load;
  }
}

customElements.define("screen-suspects", ScreenSuspects);

declare global {
  interface HTMLElementTagNameMap {
    "screen-suspects": ScreenSuspects;
  }
}
