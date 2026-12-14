import { html, nothing, type PropertyValues } from "lit";
import type { Api, Connection, GuideStep } from "../api/client.js";
import { href } from "../app/routes.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import { t } from "../i18n/i18n.js";
import { carLineText, copyLabel, stepDetail, stepHelp, stepManual, stepState, stepTitle, stepTone } from "../lib/describe.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Status words always come with a shape (✓, !, ✕, ·): never colour alone. */
const TONE_MARK: Record<string, string> = { ok: "✓", warn: "!", bad: "✕", muted: "·" };

/** Connexion Tesla: the console's setup guide, its actions and the destructive ones behind a named confirmation. */
export class ScreenConnection extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { attribute: false },
    load: { state: true },
    confirmation: { state: true },
  };

  declare vehicle: number | null;
  declare load: Load<Connection>;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;

  constructor() {
    super();
    this.vehicle = null;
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
    const load = await this.fetch((api) => api.connection(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(t("conn.title"));
  }

  override render() {
    return this.show(this.load, t("conn.title"), (connection) => html`<div class="stack">
      <h1>${t("conn.title")}</h1>
      ${this.statusRegion()}
      <p><strong>${t("conn.progress")}</strong> ${t("conn.progressText", connection.validated, connection.required)}</p>
      ${connection.shared_ok && connection.shared_names.length > 0
        ? html`<p class="muted">${t("conn.shared", connection.shared_names.join(", "))}</p>`
        : nothing}
      <ol class="plain stack">${connection.steps.map((step) => this.step(step))}</ol>
      <p class="muted">${t("conn.noSecret")}</p>
      ${connection.show_disconnect ? this.disconnect(connection) : nothing}
      ${connection.admin && connection.deletions.length > 0 ? this.deletions(connection) : nothing}
      ${confirmDialog(this, this.busy)}
    </div>`);
  }

  private step(step: GuideStep) {
    const id = `step-${String(step.index)}`;
    return html`<li class="card" aria-labelledby=${id}>
      <h2 id=${id}>${String(step.index + 1)}. ${stepTitle(step)}${step.optional ? t("conn.optional") : ""}</h2>
      <p><strong>${TONE_MARK[stepTone(step)] ?? "·"} ${stepState(step)}</strong></p>
      <p>${stepDetail(step)}</p>
      ${stepHelp(step) ? html`<p class="muted">${stepHelp(step)}</p>` : nothing}
      ${step.cars.length > 0
        ? html`<ul>
            ${step.cars.map(
              (car) => html`<li>
                <strong>${car.name}</strong>${carLineText(car) ? ` — ${carLineText(car)}` : ""}
              </li>`,
            )}
          </ul>`
        : nothing}
      <div class="actions">
        ${this.action(step)}
        ${step.show_refresh
          ? html`<button type="button" ?disabled=${this.locked} @click=${() => this.run((api) => api.refreshFleet(), t("conn.refreshed"))}>${t("conn.refresh")}</button>`
          : nothing}
      </div>
      ${step.manual
        ? html`<p class="muted">${stepManual(step)}${step.manual.copies.map((copy) => html`<br />${copyLabel(copy.label)} <code>${copy.value}</code>`)}</p>`
        : nothing}
    </li>`;
  }

  private action(step: GuideStep) {
    switch (step.action) {
      case "register_partner":
        return html`<button type="button" ?disabled=${this.locked} @click=${() => this.run((api) => api.registerPartner(), t("conn.registered"))}>${t("conn.register")}</button>`;
      case "connect":
        return html`<a class="button primary" href="/auth/login">${t("conn.connect")}</a>`;
      case "resend_telemetry":
        return html`<button type="button" ?disabled=${this.locked} @click=${() => this.run((api) => api.resendTelemetry(), t("conn.resent"))}>${t("conn.resend")}</button>`;
      case "pair":
        return step.pair_url
          ? html`<div class="stack">
              <a href=${step.pair_url} rel="noreferrer noopener" target="_blank">${t("conn.pair")}</a>
              ${step.pair_qr ? html`<img src=${step.pair_qr} width="180" height="180" alt=${t("conn.pairQr")} />` : nothing}
            </div>`
          : nothing;
      default:
        return nothing;
    }
  }

  private disconnect(connection: Connection) {
    return html`<section class="card" aria-labelledby="disconnect">
      <h2 id="disconnect">${t("conn.disconnectHeading")}</h2>
      <p>${t("conn.disconnectText")}</p>
      ${connection.revoke_url
        ? html`<p><a href=${connection.revoke_url} rel="noreferrer noopener" target="_blank">${t("conn.revoke")}</a></p>`
        : nothing}
      <button type="button" class="danger" ?disabled=${this.locked}
        @click=${(event: Event) => {
          this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
          this.confirmation = {
            title: t("conn.disconnectTitle"),
            message: t("conn.disconnectMessage"),
            confirmLabel: t("conn.disconnectHeading"),
            danger: true,
            run: async () => {
              await this.run((api) => api.disconnectFleet("disconnect"), t("conn.disconnected"));
              this.closeDialog();
            },
          };
        }}>${t("conn.disconnectHeading")}</button>
    </section>`;
  }

  private deletions(connection: Connection) {
    return html`<section class="card" aria-labelledby="delete-cars">
      <h2 id="delete-cars">${t("conn.deleteHeading")}</h2>
      <p>${t("conn.deleteText")}</p>
      <ul class="plain stack">
        ${connection.deletions.map(
          (car) => html`<li>
            <button type="button" class="danger" ?disabled=${this.locked}
              @click=${(event: Event) => {
                this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                this.confirmation = {
                  title: t("conn.deleteTitle", car.name),
                  message: t("conn.deleteMessage", car.name),
                  confirmLabel: t("conn.delete", car.name),
                  danger: true,
                  typed: { label: t("conn.deleteTyped", car.name), expected: car.name },
                  run: async () => {
                    const failure = await this.perform((api) => api.deleteVehicle(car.id, car.name), t("conn.deleted", car.name));
                    this.closeDialog();
                    if (failure !== null) {
                      this.notice = failure;
                      return;
                    }
                    this.dispatchEvent(
                      new CustomEvent("ts-navigate", {
                        detail: { href: href({ name: "home" }), flash: t("conn.deletedFlash", car.name), reload: true },
                        bubbles: true,
                        composed: true,
                      }),
                    );
                  },
                };
              }}>${t("conn.delete", car.name)}</button>
          </li>`,
        )}
      </ul>
    </section>`;
  }

  private closeDialog() {
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
  }

  private async run(work: (api: Api) => Promise<void>, success: string) {
    const failure = await this.perform(work, success);
    if (failure !== null) {
      this.notice = failure;
      return;
    }
    const vehicle = this.vehicle;
    const load = await this.fetch((api) => api.connection(vehicle));
    if (load.state === "ready" && vehicle === this.vehicle) this.load = load;
  }
}

customElements.define("screen-connection", ScreenConnection);

declare global {
  interface HTMLElementTagNameMap {
    "screen-connection": ScreenConnection;
  }
}
