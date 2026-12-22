import { css, html, nothing, type PropertyValues, type TemplateResult } from "lit";
import { ApiError, type CommandName, type Controls } from "../api/client.js";
import { confirmDialog, openDialog, type Confirmation } from "../components/confirm.js";
import { formStyles } from "../components/forms.js";
import { icon } from "../components/icons.js";
import "../components/toast.js";
import type { Toast } from "../components/toast.js";
import { CONTROLS, commandErrorText, freshness, sameSetpoint, saveShownControls, shownControls, tk, type Control, type ControlId, type Freshness } from "../lib/controls.js";
import { commandConfirmation } from "../lib/critical-commands.js";
import { duration, number } from "../lib/format.js";
import { t } from "../i18n/i18n.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/**
 * Remote controls as cards, like the Tesla app: tap a card to lock, open, turn on… Edit picks
 * which cards this device shows. The state comes from the car; after a command the page reads
 * it again at once, then about 2 s and 12 s later (the server reads the car back at 10 s and
 * 30 s). A state the car has not confirmed lately is dimmed and says how old it is.
 */

/** Quiet re-reads after a command, in ms. */
const FOLLOW_UP_MS: readonly number[] = [2_000, 12_000];
/** Wait after the last temperature tap before sending `set_temperature`. */
const TEMP_DEBOUNCE_MS = 1_000;
/** How long the « sent » note stays. */
const TEMP_SENT_MS = 1_500;

function freshnessNote(state: Freshness | null): string {
  switch (state?.kind) {
    case "stale":
      return t("controls.seen", duration(state.seconds));
    case "unconfirmed":
      return t("controls.unconfirmed");
    case "waiting":
      return t("controls.waiting");
    default:
      return "";
  }
}
export class ScreenControls extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .title-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ts-space-2);
      }
      .title-row h1 {
        margin: 0;
      }
      .grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: var(--ts-gap);
        margin: 0;
        padding: 0;
        list-style: none;
      }
      @media (min-width: 720px) {
        .grid {
          grid-template-columns: repeat(auto-fill, minmax(13rem, 1fr));
        }
      }
      .control {
        position: relative;
        display: grid;
        gap: var(--ts-space-2);
        align-content: start;
        min-height: 124px;
        padding: var(--ts-pad);
        border-radius: var(--ts-radius);
        background: var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        box-shadow: var(--ts-shadow-1);
      }
      .control.active {
        background: color-mix(in srgb, var(--ts-charge-soft) 70%, var(--ts-surface));
      }
      .control.warn {
        background: color-mix(in srgb, var(--ts-dc-soft) 70%, var(--ts-surface));
      }
      .control .tile {
        width: 36px;
        height: 36px;
        border-radius: 11px;
      }
      .control.active .tile {
        background: var(--ts-charge-soft);
        color: var(--ts-charge);
      }
      .control.warn .tile {
        background: var(--ts-dc-soft);
        color: var(--ts-dc);
      }
      .control h2 {
        margin: 0;
        font-size: var(--ts-text-base);
        font-weight: 600;
      }
      .control .state {
        margin: -4px 0 0;
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      /* The whole card is the button of a one-tap control. */
      .control > button.cover {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        min-height: 0;
        padding: 0;
        border-radius: inherit;
        background: transparent;
        box-shadow: none;
        opacity: 0;
      }
      .control > button.cover:focus-visible {
        opacity: 1;
        background: transparent;
        outline: 3px solid var(--ts-focus);
      }
      .control:has(button.cover:active) {
        transform: scale(0.98);
      }
      .control .do {
        font-size: var(--ts-text-sm);
        font-weight: 600;
        color: var(--ts-link);
      }
      .pair {
        display: flex;
        gap: var(--ts-space-2);
      }
      .pair button {
        flex: 1;
        min-height: 38px;
        padding: 0 10px;
      }
      .stepper {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: var(--ts-space-1);
      }
      .stepper .value {
        white-space: nowrap;
        font-size: var(--ts-text-base);
        font-weight: 650;
        font-variant-numeric: tabular-nums;
      }
      .stepper .icon-button {
        width: 34px;
        min-width: 34px;
        min-height: 34px;
        background: var(--ts-surface-2);
      }
      .stepper + button {
        min-height: 38px;
      }
      .temp-note {
        margin: 0;
        font-size: 12px;
        font-style: italic;
        line-height: 1.4;
        color: var(--ts-muted);
      }
      .temp-note.error {
        color: var(--ts-danger);
      }
      .control.editing {
        cursor: pointer;
      }
      .control.hidden-choice {
        opacity: 0.55;
      }
      .control .pick {
        position: absolute;
        top: 12px;
        right: 12px;
      }
      .busy-label {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      /* An old or unconfirmed state: muted card and icon, and the age in words (not colour only). */
      .control.stale,
      .control.stale.active,
      .control.stale.warn {
        background: var(--ts-surface);
        border-style: dashed;
      }
      .control.stale .tile {
        opacity: 0.55;
        filter: grayscale(1);
      }
      .control.stale .state {
        font-style: italic;
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    load: { state: true },
    editing: { state: true },
    shown: { state: true },
    pending: { state: true },
    values: { state: true },
    confirmation: { state: true },
    toast: { state: true },
    sentAt: { state: true },
    tempDraft: { state: true },
    tempPhase: { state: true },
    tempNote: { state: true },
    tempAccepted: { state: true },
  };

  declare vehicle: number;
  declare load: Load<Controls>;
  /** Choosing which controls to show. */
  declare editing: boolean;
  declare shown: ControlId[];
  /** Control whose command is on its way. */
  declare pending: ControlId | null;
  /** Values of the steppers before they are applied. */
  declare values: Partial<Record<ControlId, number>>;
  /** Confirmation of a critical command waiting for the user. */
  declare confirmation: Confirmation | null;
  /** Button that opened the confirmation, to give it the focus back. */
  private opener: HTMLElement | null = null;
  /** Small floating message about the last command (pending, sent or failed). */
  declare toast: Toast | null;
  /** When each control's last successful command was sent (ms), to wait for its confirmation. */
  declare sentAt: Partial<Record<ControlId, number>>;
  /** Temperature the user is editing; null follows the server setpoint. */
  declare tempDraft: number | null;
  /** `saving` while the command is in flight, `sent` briefly after, `error` on failure. */
  declare tempPhase: "idle" | "saving" | "sent" | "error";
  /** Error text for the temperature note. */
  declare tempNote: string;
  /** Last setpoint we sent, kept until the server echoes it. */
  declare tempAccepted: number | null;
  /** Quiet re-reads after a command, in ms. */
  followUpMs: readonly number[] = FOLLOW_UP_MS;
  private followUps: ReturnType<typeof setTimeout>[] = [];
  /** Setpoint shown when the user started the current burst of taps. */
  private tempBaseline: number | null = null;
  /** Bumps when a newer tap should ignore an in-flight temperature command. */
  private tempGen = 0;
  private tempTimer: ReturnType<typeof setTimeout> | null = null;
  private tempSentTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    super();
    this.vehicle = 0;
    this.load = { state: "loading" };
    this.editing = false;
    this.shown = shownControls();
    this.pending = null;
    this.values = {};
    this.confirmation = null;
    this.toast = null;
    this.sentAt = {};
    this.tempDraft = null;
    this.tempPhase = "idle";
    this.tempNote = "";
    this.tempAccepted = null;
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    for (const timer of this.followUps) clearTimeout(timer);
    this.followUps = [];
    this.cancelTemperature();
  }

  override updated() {
    if (this.confirmation !== null) openDialog(this.shadowRoot, this.opener);
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle")) this.cancelTemperature();
    if (changed.has("vehicle") || changed.has("api")) void this.refresh();
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    const vehicle = this.vehicle;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.controls(vehicle));
    if (vehicle !== this.vehicle) return;
    this.load = this.settle(this.load, load, quiet);
    this.adoptSetpoint();
    if (!quiet) this.announceTitle(t("controls.title"));
  }

  override render() {
    return this.show(this.load, t("controls.title"), (state) => {
      const list = this.editing ? CONTROLS : CONTROLS.filter((control) => this.shown.includes(control.id));
      return html`<div class="stack">
        <div class="title-row">
          <h1>${t("controls.title")}</h1>
          <button type="button" class=${this.editing ? "primary" : "ghost"} aria-pressed=${this.editing ? "true" : "false"}
            @click=${this.onEdit}>${this.editing ? html`${icon("check")}${t("controls.done")}` : html`${icon("pencil")}${t("controls.edit")}`}</button>
        </div>
        ${this.statusRegion()}
        ${state.available ? nothing : html`<p class="notice">${commandErrorText(state.reason ?? "read_only")}</p>`}
        ${this.editing ? html`<p class="muted">${t("controls.editHint")}</p>` : nothing}
        ${list.length === 0 ? html`<p class="muted">${t("controls.none")}</p>` : nothing}
        <ul class="grid">${list.map((control) => html`<li>${this.card(control, state)}</li>`)}</ul>
        ${confirmDialog(this, this.busy)}
        <ts-toast .toast=${this.toast} @ts-toast-dismiss=${this.onToastDismiss}></ts-toast>
      </div>`;
    });
  }

  private card(control: Control, state: Controls): TemplateResult {
    const label = tk(`ctl.${control.id}`);
    if (this.editing) {
      const on = this.shown.includes(control.id);
      return html`<div class=${on ? "control editing" : "control editing hidden-choice"}>
        <span class="tile" aria-hidden="true">${icon(control.icon)}</span>
        <h2><label for=${`pick-${control.id}`}>${label}</label></h2>
        <input class="pick" type="checkbox" id=${`pick-${control.id}`} .checked=${on} @change=${() => { this.toggleShown(control.id); }} />
      </div>`;
    }
    const disabled = !state.available || this.locked;
    const sending = this.pending === control.id;
    const fresh = freshness(control, state, this.sentAt[control.id]);
    const note = freshnessNote(fresh);
    const stale = note === "" ? "" : " stale";
    const withNote = (text: string) => (note === "" ? text : text === "" ? note : `${text} · ${note}`);
    const stateLine = (text: string) =>
      html`<p class="state">${sending ? html`<span class="busy-label">${t("controls.sending")}</span>` : withNote(text)}</p>`;
    switch (control.kind) {
      case "toggle": {
        const active = control.active(state);
        const unplugged = control.needsPlug === true && state.plugged_in === false;
        const text = unplugged
          ? t("controls.unplugged")
          : active === null
            ? t("controls.unknownState")
            : tk(`ctl.${control.id}.${active ? "on" : "off"}`);
        const next: CommandName = active === true ? control.off : control.on;
        const doLabel = tk(`ctl.${control.id}.${active === true ? "doOff" : "doOn"}`);
        const warn = control.id === "lock" && active === false;
        return html`<div class=${(warn ? "control warn" : active === true && control.id !== "lock" ? "control active" : "control") + stale}>
          <span class="tile" aria-hidden="true">${icon(control.id === "lock" && active === false ? "lock-open" : control.icon)}</span>
          <h2>${label}</h2>
          ${stateLine(text)}
          <span class="do" aria-hidden="true">${doLabel}</span>
          <button type="button" class="cover" aria-label=${`${doLabel} · ${label} (${withNote(text)})`} ?disabled=${disabled || unplugged}
            @click=${(event: Event) => { this.request(event, control.id, next); }}></button>
        </div>`;
      }
      case "action": {
        const active = control.active?.(state) ?? null;
        const text = active === null ? (control.id === "wake" ? t("controls.billed") : "") : tk(`ctl.${control.id}.${active ? "on" : "off"}`);
        const doLabel = tk(`ctl.${control.id}.do`);
        return html`<div class=${(active === true ? "control warn" : "control") + stale}>
          <span class="tile" aria-hidden="true">${icon(control.icon)}</span>
          <h2>${label}</h2>
          ${stateLine(text)}
          <span class="do" aria-hidden="true">${doLabel}</span>
          <button type="button" class="cover" aria-label=${note === "" ? `${doLabel} · ${label}` : `${doLabel} · ${label} (${withNote(text)})`} ?disabled=${disabled}
            @click=${(event: Event) => { this.request(event, control.id, control.command); }}></button>
        </div>`;
      }
      case "pair":
        return html`<div class="control">
          <span class="tile" aria-hidden="true">${icon(control.icon)}</span>
          <h2 id=${`h-${control.id}`}>${label}</h2>
          ${stateLine("")}
          <div class="pair" role="group" aria-labelledby=${`h-${control.id}`}>
            <button type="button" ?disabled=${disabled} @click=${(event: Event) => { this.request(event, control.id, control.on); }}>${tk(`ctl.${control.id}.doOn`)}</button>
            <button type="button" ?disabled=${disabled} @click=${(event: Event) => { this.request(event, control.id, control.off); }}>${tk(`ctl.${control.id}.doOff`)}</button>
          </div>
        </div>`;
      case "stepper": {
        if (control.id === "temperature") return this.temperatureCard(control, state, disabled);
        const value = this.values[control.id] ?? control.current(state) ?? control.fallback;
        const shown = `${number(value, control.step < 1 ? 1 : 0)} ${control.unit}`;
        const move = (delta: number) => {
          const next = Math.min(control.max, Math.max(control.min, Math.round((value + delta) / control.step) * control.step));
          this.values = { ...this.values, [control.id]: next };
        };
        return html`<div class="control" data-control=${control.id}>
          <span class="tile" aria-hidden="true">${icon(control.icon)}</span>
          <h2 id=${`h-${control.id}`}>${label}</h2>
          <div class="stepper" role="group" aria-labelledby=${`h-${control.id}`}>
            <button type="button" class="icon-button" aria-label=${t("controls.decrease", label)} ?disabled=${disabled || value <= control.min}
              @click=${() => { move(-control.step); }}>${icon("minus")}</button>
            <span class="value" aria-live="polite">${sending ? t("controls.sending") : shown}</span>
            <button type="button" class="icon-button" aria-label=${t("controls.increase", label)} ?disabled=${disabled || value >= control.max}
              @click=${() => { move(control.step); }}>${icon("plus")}</button>
          </div>
          <button type="button" ?disabled=${disabled} @click=${(event: Event) => { this.request(event, control.id, control.command, value); }}>${t("controls.set")}</button>
        </div>`;
      }
    }
  }

  /** Climate temperature: the number updates at once and the command goes out 1 s after the last tap. */
  private temperatureCard(control: Extract<Control, { kind: "stepper" }>, state: Controls, disabled: boolean): TemplateResult {
    const label = tk(`ctl.${control.id}`);
    const server = control.current(state);
    const value = this.tempDraft ?? this.tempAccepted ?? server ?? control.fallback;
    const shown = `${number(value, control.step < 1 ? 1 : 0)} ${control.unit}`;
    const note = this.tempPhase === "saving"
      ? t("controls.temp.saving")
      : this.tempPhase === "sent"
        ? this.tempNote === "" ? t("controls.temp.sent") : `${t("controls.temp.sent")} ${this.tempNote}`
        : this.tempPhase === "error"
          ? this.tempNote
          : "";
    return html`<div class="control" data-control="temperature">
      <span class="tile" aria-hidden="true">${icon(control.icon)}</span>
      <h2 id="h-temperature">${label}</h2>
      <div class="stepper" role="group" aria-labelledby="h-temperature">
        <button type="button" class="icon-button" aria-label=${t("controls.decrease", label)} ?disabled=${disabled || value <= control.min}
          @click=${() => { this.adjustTemperature(control, -control.step); }}>${icon("minus")}</button>
        <span class="value" aria-live="polite">${shown}</span>
        <button type="button" class="icon-button" aria-label=${t("controls.increase", label)} ?disabled=${disabled || value >= control.max}
          @click=${() => { this.adjustTemperature(control, control.step); }}>${icon("plus")}</button>
      </div>
      ${note === "" ? nothing : html`<p class=${this.tempPhase === "error" ? "temp-note error" : "temp-note"} aria-live="polite">${note}</p>`}
    </div>`;
  }

  private adjustTemperature(control: Extract<Control, { kind: "stepper" }>, delta: number) {
    if (this.load.state !== "ready" || !this.load.data.available || this.offline) return;
    if (this.tempPhase === "saving") this.tempGen += 1;
    if (this.tempSentTimer !== null) {
      clearTimeout(this.tempSentTimer);
      this.tempSentTimer = null;
    }
    const server = control.current(this.load.data);
    const shown = this.tempDraft ?? this.tempAccepted ?? server ?? control.fallback;
    if (this.tempDraft === null) this.tempBaseline = this.tempAccepted ?? server ?? control.fallback;
    const next = Math.min(control.max, Math.max(control.min, Math.round((shown + delta) / control.step) * control.step));
    this.tempDraft = next;
    this.tempPhase = "idle";
    this.tempNote = "";
    if (this.tempTimer !== null) clearTimeout(this.tempTimer);
    this.tempTimer = setTimeout(() => {
      this.tempTimer = null;
      void this.commitTemperature();
    }, TEMP_DEBOUNCE_MS);
  }

  /** Drops a pending temperature command. An in-flight one is ignored when it returns. */
  private cancelTemperature() {
    if (this.tempTimer !== null) clearTimeout(this.tempTimer);
    if (this.tempSentTimer !== null) clearTimeout(this.tempSentTimer);
    this.tempTimer = null;
    this.tempSentTimer = null;
    this.tempGen += 1;
    this.tempDraft = null;
    this.tempBaseline = null;
    this.tempAccepted = null;
    this.tempPhase = "idle";
    this.tempNote = "";
  }

  private serverSetpoint(): number | null {
    if (this.load.state !== "ready") return null;
    const control = CONTROLS.find((item) => item.id === "temperature");
    return control?.kind === "stepper" ? control.current(this.load.data) : null;
  }

  /**
   * The server setpoint replaces the one we sent once they agree. After the brief
   * confirmation, a different server value wins too. A refresh never starts a command.
   */
  private adoptSetpoint() {
    if (this.tempDraft !== null || this.tempPhase === "saving" || this.tempAccepted === null) return;
    const server = this.serverSetpoint();
    if (server === null) return;
    if (sameSetpoint(server, this.tempAccepted) || this.tempPhase !== "sent") this.tempAccepted = null;
  }

  private async commitTemperature() {
    const control = CONTROLS.find((item) => item.id === "temperature");
    if (control?.kind !== "stepper" || this.tempDraft === null) return;
    const value = this.tempDraft;
    const active = this.serverSetpoint() ?? this.tempBaseline;
    if (active !== null && sameSetpoint(value, active)) {
      this.tempDraft = null;
      this.tempBaseline = null;
      this.tempPhase = "idle";
      if (this.toast?.tone === "pending") this.toast = null;
      return;
    }
    const api = this.api;
    const vehicle = this.vehicle;
    const gen = this.tempGen;
    if (api === null || this.offline || this.load.state !== "ready" || !this.load.data.available) {
      const text = t("common.writeOffline");
      this.failTemperature(text);
      this.toast = { tone: "error", text };
      return;
    }
    this.tempPhase = "saving";
    const shown = `${number(value, 1)} ${control.unit}`;
    this.toast = { tone: "pending", text: t("controls.toast.temp.sending", shown) };
    try {
      const result = await api.command(vehicle, control.command, value);
      if (gen !== this.tempGen || vehicle !== this.vehicle) return;
      this.sentAt = { ...this.sentAt, temperature: Date.now() };
      this.scheduleFollowUps();
      this.tempAccepted = value;
      this.tempDraft = null;
      this.tempBaseline = null;
      this.tempPhase = "sent";
      this.tempNote = result.woke ? t("controls.woke") : "";
      const sent = t("controls.toast.temp.sent", shown);
      this.toast = { tone: "success", text: result.woke ? `${sent} ${t("controls.woke")}` : sent };
      if (this.tempSentTimer !== null) clearTimeout(this.tempSentTimer);
      this.tempSentTimer = setTimeout(() => {
        this.tempSentTimer = null;
        if (this.tempPhase === "sent") this.tempPhase = "idle";
        this.adoptSetpoint();
      }, TEMP_SENT_MS);
    } catch (error) {
      if (gen !== this.tempGen || vehicle !== this.vehicle) return;
      const text = error instanceof ApiError && error.status === 422
        ? commandErrorText(error.message)
        : error instanceof Error
          ? error.message
          : t("controls.error.failed");
      this.failTemperature(text);
      this.toast = { tone: "error", text };
    }
    if (gen === this.tempGen && vehicle === this.vehicle) await this.refresh({ quiet: true });
  }

  /** Back to the server setpoint. The draft is what the user had not confirmed. */
  private failTemperature(text: string) {
    this.tempDraft = null;
    this.tempBaseline = null;
    this.tempPhase = "error";
    this.tempNote = text;
  }

  /** Asks for a confirmation before a critical command; sends the others at once. */
  private request(event: Event, id: ControlId, command: CommandName, value?: number) {
    const confirmation = commandConfirmation(command, async () => {
      this.closeConfirmation();
      await this.send(id, command, value);
    });
    if (confirmation === null) {
      void this.send(id, command, value);
      return;
    }
    this.opener = event.currentTarget instanceof HTMLElement ? event.currentTarget : null;
    this.confirmation = confirmation;
  }

  private closeConfirmation() {
    this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#confirm")?.close();
    this.confirmation = null;
  }

  private async send(id: ControlId, command: CommandName, value?: number) {
    const api = this.api;
    if (api === null || this.busy || this.offline) return;
    this.pending = id;
    this.busy = true;
    this.toast = { tone: "pending", text: t("controls.toast.sending") };
    const label = tk(`ctl.${id}`);
    try {
      const result = await api.command(this.vehicle, command, value);
      this.sentAt = { ...this.sentAt, [id]: Date.now() };
      this.scheduleFollowUps();
      this.toast = { tone: "success", text: result.woke ? `${t("controls.sent", label)} ${t("controls.woke")}` : t("controls.sent", label) };
    } catch (error) {
      this.toast = {
        tone: "error",
        text: error instanceof ApiError && error.status === 422 ? commandErrorText(error.message) : error instanceof Error ? error.message : t("controls.error.failed"),
      };
    } finally {
      this.busy = false;
      this.pending = null;
    }
    await this.refresh({ quiet: true });
  }

  /** The car applies a command in a few seconds: read its state again, quietly. */
  private scheduleFollowUps() {
    for (const timer of this.followUps) clearTimeout(timer);
    this.followUps = this.followUpMs.map((ms) =>
      setTimeout(() => {
        void this.refresh({ quiet: true });
      }, ms),
    );
  }

  private readonly onToastDismiss = () => {
    this.toast = null;
  };

  private readonly onEdit = () => {
    if (this.editing) saveShownControls(this.shown);
    this.editing = !this.editing;
  };

  private toggleShown(id: ControlId) {
    this.shown = this.shown.includes(id) ? this.shown.filter((item) => item !== id) : CONTROLS.map((c) => c.id).filter((c) => c === id || this.shown.includes(c));
  }
}

customElements.define("screen-controls", ScreenControls);

declare global {
  interface HTMLElementTagNameMap {
    "screen-controls": ScreenControls;
  }
}
