import type { Pushed } from "../lib/live-patch.js";
import { LitElement, css, html, type ReactiveController, type ReactiveControllerHost, type TemplateResult } from "lit";
import { ApiError, AuthRequiredError, type Api } from "../api/client.js";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";
import { link } from "../app/link.js";
import { loader } from "../components/loader.js";
import { forgetReads, remember, remembered } from "./reads.js";

/** Re-renders its host whenever the server connection (`app/link.ts`) changes. */
class LinkController implements ReactiveController {
  private off: (() => void) | null = null;
  constructor(private readonly host: ReactiveControllerHost) {
    host.addController(this);
  }
  hostConnected(): void {
    this.off ??= link.subscribe(() => {
      this.host.requestUpdate();
    });
  }
  hostDisconnected(): void {
    this.off?.();
    this.off = null;
  }
}

export type Load<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };

/** `quiet`: a live update. Keep what is shown (focus, scroll), no "Chargement…", no title announcement. */
export interface RefreshOptions {
  quiet?: boolean;
  /**
   * The link came back, or the user pulled to refresh: read everything the screen shows again from
   * the server, including what a quiet live update leaves alone. Shown data stays until the answer.
   */
  full?: boolean;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return t("common.err404");
    if (error.status === 403) return t("common.err403");
    return t("common.errStatus", error.status);
  }
  return t("common.errOffline");
}

/** Message for a refused or failed write. 422 messages are already French (see refusalMessage). */
export function writeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 422) return error.message;
    if (error.status === 403) return t("common.write403");
    if (error.status === 404) return t("common.write404");
    if (error.status === 400) return t("common.write400");
    return t("common.writeStatus", error.status);
  }
  return t("common.writeOffline");
}

export function localTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Paris";
}

/** Start of a local calendar day as an RFC 3339 instant (inclusive bound). */
export function dayStart(day: string): string {
  return new Date(`${day}T00:00:00`).toISOString();
}

/** Start of the day after `day` (exclusive bound), so the whole last day is included. */
export function dayEnd(day: string): string {
  const date = new Date(`${day}T00:00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export const screenStyles = css`
  :host {
    display: block;
  }
  /* A page that replaces another fades in instead of popping in (the header and bars stay put). */
  @media (prefers-reduced-motion: no-preference) {
    :host {
      animation: screen-in 140ms ease-out;
    }
  }
  @keyframes screen-in {
    from {
      opacity: 0;
    }
  }
  h1 {
    font-size: var(--ts-text-2xl);
    margin: 0 0 var(--ts-space-4);
  }
  /* First load only: keeps the page's height so nothing below jumps when the content arrives. */
  .loading {
    min-height: 60vh;
  }
  h2 {
    font-size: var(--ts-text-lg);
    font-weight: 600;
    margin: 0 0 var(--ts-space-3);
  }
  .stack {
    display: grid;
    gap: var(--ts-gap);
    /* minmax(0, …): a wide table scrolls inside its .table-wrap instead of widening the page. */
    grid-template-columns: minmax(0, 1fr);
  }
  .stack > *,
  .grid-2 > * {
    min-width: 0;
  }
  /* The grid gap spaces the blocks; their own margins would double it. */
  .stack > * {
    margin-top: 0;
    margin-bottom: 0;
  }
  select,
  input,
  textarea {
    max-width: 100%;
  }
  .grid-2 {
    display: grid;
    gap: var(--ts-space-4);
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  }
  .notice {
    margin: 0;
    padding: var(--ts-space-3) var(--ts-space-4);
    border-radius: var(--ts-radius);
    border: 1px solid var(--ts-hairline);
    border-left: 4px solid var(--ts-accent);
    background: var(--ts-surface);
  }
  .notice.alert {
    border-left-color: var(--ts-danger);
  }
  .notice.alert strong {
    color: var(--ts-danger);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ts-space-2) var(--ts-space-4);
    align-items: flex-end;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: var(--ts-space-1);
  }
  .field > label,
  label.field {
    font-size: var(--ts-text-sm);
    font-weight: 500;
    color: var(--ts-muted);
  }
  .day h2 {
    margin: var(--ts-space-5) 0 var(--ts-space-2);
    font-size: var(--ts-text-sm);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ts-muted);
  }
  .day ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: var(--ts-space-2);
  }
  .pager ul {
    display: flex;
    gap: var(--ts-space-2);
    align-items: center;
    list-style: none;
    padding: 0;
    margin: var(--ts-space-4) 0 0;
    flex-wrap: wrap;
  }
  .plain {
    list-style: none;
    margin: 0;
    padding: 0;
  }
  .text-link {
    display: inline-flex;
    align-items: center;
    min-height: 44px;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ts-space-2);
    align-items: center;
  }
  table {
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
    font-size: var(--ts-text-sm);
    width: 100%;
  }
  th,
  td {
    padding: 10px 12px;
    text-align: right;
    border-bottom: 1px solid var(--ts-hairline);
    white-space: nowrap;
  }
  th {
    font-size: var(--ts-text-xs);
    font-weight: 600;
    letter-spacing: 0.04em;
    text-transform: uppercase;
    color: var(--ts-muted);
  }
  tbody tr:hover {
    background: color-mix(in srgb, var(--ts-surface-2) 60%, transparent);
  }
  th:first-child,
  td:first-child {
    text-align: left;
  }
  .table-wrap {
    overflow-x: auto;
    -webkit-overflow-scrolling: touch;
  }
`;

/** Base for routed screens: shared styles, loading/error rendering, auth and title events. */
export abstract class Screen extends LitElement {
  static override styles = [shared, screenStyles];

  static override properties = {
    api: { attribute: false },
    notice: { state: true },
    busy: { state: true },
  };

  declare api: Api | null;
  /** Result of the last action, read out by the screen's role="status" region. */
  declare notice: string;
  declare busy: boolean;

  constructor() {
    super();
    new LocaleController(this);
    new LinkController(this);
    this.api = null;
    this.notice = "";
    this.busy = false;
  }

  /** The server is not connected (opening, dropped or unreachable): commands and writes wait. */
  protected get offline(): boolean {
    return !link.connected;
  }

  /** Write controls are inactive: a write is running, or there is no connection to send it on. */
  protected get locked(): boolean {
    return this.busy || this.offline;
  }

  /**
   * Run a write. Returns null when it worked (and sets `notice`), or the French error text.
   * Not connected: nothing is sent. A missing session sends the shell to the login screen.
   */
  protected async perform(work: (api: Api) => Promise<unknown>, success: string): Promise<string | null> {
    const api = this.api;
    if (api === null || this.busy) return t("common.busy");
    if (this.offline) return t("common.writeOffline");
    this.busy = true;
    this.notice = "";
    try {
      await work(api);
      // What the screens remembered may be out of date now (a trashed drive, a changed setting).
      forgetReads(api);
      this.notice = success;
      return null;
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        this.dispatchEvent(new CustomEvent("ts-auth-required", { bubbles: true, composed: true }));
      }
      return writeError(error);
    } finally {
      this.busy = false;
    }
  }

  /** The polite status region; always in the DOM so screen readers hear changes. */
  protected statusRegion(): TemplateResult {
    return html`<p class=${this.notice === "" ? "visually-hidden" : "notice"} role="status">${this.notice}</p>`;
  }

  /** Re-read the screen's data. The shell calls it with `quiet` on live updates. */
  abstract refresh(options?: RefreshOptions): Promise<void>;

  /** What the socket pushed since the current re-read began: that read may predate it. */
  protected pushedDuringRead: Pushed = {};

  /** Starts a re-read: only what is pushed from now on can be newer than its answer. */
  protected beginRead(): void {
    this.pushedDuringRead = {};
  }

  /**
   * A message pushed by the socket for this screen's car, shown at once. The shell calls it for
   * every message; screens that show live readings override {@link showPushed}.
   */
  applyLive(pushed: Pushed): void {
    this.pushedDuringRead = { ...this.pushedDuringRead, ...pushed };
    this.showPushed(pushed);
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- nothing live here: the throttled re-read is enough.
  protected showPushed(_pushed: Pushed): void {}

  /**
   * What to show after a refresh. A quiet refresh never replaces shown data with an error and
   * keeps the very same error object when the message did not change, so a `role="alert"`
   * is only announced again when its text changes. A failed quiet refresh shows nothing on the
   * screen: the connection banner reports it.
   */
  protected settle<T>(previous: Load<T>, next: Load<T>, quiet: boolean): Load<T> {
    if (next.state !== "error") {
        return next;
    }
    if (!quiet) {
        return next;
    }
    // The connection banner is the one place that reports a failed refresh: no notice on the screen.
    if (previous.state === "ready") return previous;
    return previous.state === "error" && previous.message === next.message ? previous : next;
  }

  /**
   * First state of a non-quiet read: what the last visit read under `key` (shown at once, the
   * read goes on behind it), or the loading state on a first visit.
   */
  protected seed<T>(key: string): Load<T> {
    const api = this.api;
    const hit = api === null ? undefined : (remembered(api, key) as T | undefined);
    return hit === undefined ? { state: "loading" } : { state: "ready", data: hit };
  }

  /** `key`: remember the answer for the next visit (see `seed`). */
  protected async fetch<T>(work: (api: Api) => Promise<T>, key?: string): Promise<Load<T>> {
    const api = this.api;
    if (api === null) return { state: "loading" };
    try {
      const data = await work(api);
      if (key !== undefined) remember(api, key, data);
      return { state: "ready", data };
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        this.dispatchEvent(new CustomEvent("ts-auth-required", { bubbles: true, composed: true }));
      }
      return { state: "error", message: errorMessage(error) };
    }
  }

  protected announceTitle(title: string, subtitle = ""): void {
    this.dispatchEvent(new CustomEvent("ts-title", { detail: title, bubbles: true, composed: true }));
    this.announceSubtitle(subtitle);
  }

  /** Second line under the mobile title (cleared when `announceTitle` is called without one). */
  protected announceSubtitle(subtitle: string): void {
    this.dispatchEvent(new CustomEvent("ts-subtitle", { detail: subtitle, bubbles: true, composed: true }));
  }

  protected show<T>(load: Load<T>, title: string, view: (data: T) => TemplateResult): TemplateResult {
    if (load.state === "loading") return html`<h1>${title}</h1>${loader(t("common.loading"), { className: "loading" })}`;
    if (load.state === "error") return html`<h1>${title}</h1><p class="notice alert" role="alert">${load.message}</p>`;
    return view(load.data);
  }
}
