import { html, nothing, type PropertyValues } from "lit";
import type { SystemInfo } from "../api/client.js";
import { confirmDialog, openDialog, refusePassword, type Confirmation } from "../components/confirm.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import "../components/ts-summary-strip.js";
import { t } from "../i18n/i18n.js";
import { bytes, dateTime, lookupText } from "../lib/describe.js";
import { number } from "../lib/format.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

const STATUS: Record<string, () => string> = {
  connected: () => t("system.connected"),
  disconnected: () => t("system.disconnected"),
  error: () => t("system.error"),
  pending: () => t("system.pending"),
};

/** System: database, Fleet API budget, Tesla accounts and import cursors. */
export class ScreenSystem extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    load: { state: true },
    errors: { state: true },
    confirmation: { state: true },
  };

  declare load: Load<SystemInfo>;
  declare errors: FieldErrors;
  declare confirmation: Confirmation | null;
  private opener: HTMLElement | null = null;
  /** Hands a downloaded file to the browser; replaced in tests. */
  saveFile: (blob: Blob, filename: string) => void = saveFile;

  constructor() {
    super();
    this.load = { state: "loading" };
    this.errors = {};
    this.confirmation = null;
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("api")) void this.refresh();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && this.confirmation !== null) return;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.system());
    this.load = this.settle(this.load, load, quiet);
    if (!quiet) this.announceTitle(t("system.title"));
  }

  override render() {
    return this.show(this.load, t("system.title"), (system) => {
      const fleet = system.fleet;
      return html`<div class="stack">
        <h1>${t("system.title")}</h1>
        ${this.statusRegion()}
        <section class="card" aria-labelledby="db">
          <h2 id="db">${t("system.db")}</h2>
          ${system.storage_alert ? html`<p class="notice alert" role="alert"><strong>${t("common.warningLabel")}</strong> ${lookupText("system.alert.", system.storage_alert)}</p>` : nothing}
          <ts-summary-strip .facts=${[
            { label: t("system.size"), value: bytes(system.database_bytes) },
            { label: t("system.migrations"), value: number(system.migrations, 0) },
            { label: t("system.rows"), value: number(system.default_rows, 0) },
            { label: t("system.auth"), value: t("system.oidc", system.auth_mode, system.oidc_configured) },
            { label: t("system.proxies"), value: number(system.proxy_allowlist, 0) },
          ]}></ts-summary-strip>
          ${system.admin
            ? html`<p><button type="button" ?disabled=${this.locked} @click=${this.onBackup}>${t("system.backup")}</button></p>`
            : nothing}
        </section>
        <section class="card" aria-labelledby="fleet">
          <h2 id="fleet">Fleet API</h2>
          ${fleet.pause ? html`<p class="notice alert" role="alert"><strong>${t("system.paused")}</strong> ${lookupText("system.pause.", fleet.pause)}</p>` : nothing}
          <ts-summary-strip .facts=${[
            { label: t("system.today"), value: t("system.calls", number(fleet.today_calls, 0), number(fleet.today_cost_usd, 3)) },
            { label: t("system.thisMonth"), value: t("system.calls", number(fleet.month_calls, 0), number(fleet.month_cost_usd, 3)) },
            { label: t("system.dailyCap"), value: number(fleet.daily_cap, 0) },
            { label: t("system.monthlyCap"), value: number(fleet.monthly_cap, 0) },
          ]}></ts-summary-strip>
          <p class="muted">${t("system.estimate")}</p>
          ${fleet.blocked_since ? html`<p>${t("system.blocked", dateTime(fleet.blocked_since), fleet.next_probe ? dateTime(fleet.next_probe) : "—")}</p>` : nothing}
          ${system.admin && fleet.billing_paused
            ? html`<button type="button" class="primary" ?disabled=${this.locked} @click=${this.onResume}>${t("system.resume")}</button>`
            : nothing}
        </section>
        <section class="card" aria-labelledby="accounts">
          <h2 id="accounts">${t("system.accounts")}</h2>
          <ul class="plain stack">
            ${system.accounts.map(
              (account) => html`<li class="actions">
                <span>${account.label} : ${STATUS[account.status]?.() ?? account.status}</span>
                ${system.admin
                  ? html`<button type="button" class="danger" ?disabled=${this.locked}
                      @click=${(event: Event) => {
                        this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
                        this.confirmation = {
                          title: t("system.disconnectTitle"),
                          message: t("system.disconnectMessage", account.label),
                          confirmLabel: t("system.disconnect", account.label),
                          danger: true,
                          run: () => this.disconnect(account.id, account.label),
                        };
                      }}>${t("system.disconnect", account.label)}</button>`
                  : nothing}
              </li>`,
            )}
          </ul>
          ${system.admin
            ? html`<form class="edit" id="account-form" novalidate @submit=${this.onAdd}>
                ${field({ id: "label", label: t("system.newLabel"), value: "", required: true, maxlength: 80, error: this.errors.label })}
                <div class="actions"><button type="submit" ?disabled=${this.locked}>${t("system.add")}</button></div>
              </form>`
            : nothing}
        </section>
        <section class="card" aria-labelledby="cursors">
          <h2 id="cursors">${t("system.cursors")}</h2>
          ${system.cursors.length === 0
            ? html`<p class="muted">${t("system.noImport")}</p>`
            : html`<ul>${system.cursors.map((item) => html`<li>${item.source} : ${String(item.cursor)}</li>`)}</ul>`}
        </section>
        ${confirmDialog(this, this.busy)}
      </div>`;
    });
  }

  private async reload() {
    const load = await this.fetch((api) => api.system());
    if (load.state === "ready") this.load = load;
  }

  private readonly onResume = async () => {
    const failure = await this.perform((api) => api.resumeFleet(), t("system.resumed"));
    if (failure !== null) this.notice = failure;
    else await this.reload();
  };

  private async disconnect(id: number, label: string) {
    const failure = await this.perform((api) => api.disconnectAccount(id), t("system.disconnected.done", label));
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
    if (failure !== null) this.notice = failure;
    else await this.reload();
  }

  /** The dump holds every stored secret: the server wants the admin's password with it. */
  private readonly onBackup = (event: Event) => {
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = {
      title: t("system.backupTitle"),
      message: t("system.backupMessage"),
      confirmLabel: t("system.backup"),
      password: true,
      run: async (password) => {
        const got: { file?: { blob: Blob; filename: string } } = {};
        const failure = await this.perform(async (api) => {
          got.file = await api.backup(password);
        }, t("system.backupReady"));
        if (failure !== null || got.file === undefined) {
          await refusePassword(this, failure ?? t("refusal.generic"));
          return;
        }
        this.saveFile(got.file.blob, got.file.filename);
        this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
        this.confirmation = null;
      },
    };
  };

  private readonly onAdd = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = event.target;
    const label = text(new FormData(form), "label");
    this.errors = label === "" ? { label: t("system.labelRequired") } : label.length > 80 ? { label: t("system.label80") } : {};
    if (label !== "" && label.length <= 80) {
      const failure = await this.perform((api) => api.addAccount(label), t("system.added", label));
      if (failure === null) {
        form.reset();
        await this.reload();
        return;
      }
      this.errors = { label: failure };
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#account-form");
  };
}

/** Saves `blob` through a temporary link, then frees it. */
function saveFile(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

customElements.define("screen-system", ScreenSystem);

declare global {
  interface HTMLElementTagNameMap {
    "screen-system": ScreenSystem;
  }
}
