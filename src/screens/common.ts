import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import { ApiError, AuthRequiredError, type Api } from "../api/client.js";
import { shared } from "../theme/shared.js";

export type Load<T> = { state: "loading" } | { state: "ready"; data: T } | { state: "error"; message: string };

/** `quiet`: a live update. Keep what is shown (focus, scroll), no "Chargement…", no title announcement. */
export interface RefreshOptions {
  quiet?: boolean;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 404) return "Cette page n'existe pas ou a été supprimée.";
    if (error.status === 403) return "Vous n'avez pas accès à cette voiture.";
    return `Le serveur a répondu par une erreur (${String(error.status)}).`;
  }
  return "Le serveur ne répond pas. Réessayez dans un instant.";
}

/** Message for a refused or failed write. 422 messages are already French (see refusalMessage). */
export function writeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 422) return error.message;
    if (error.status === 403) return "Action réservée : il faut être administrateur, avec le mode sudo actif pour certaines actions (à activer dans la console, page Sécurité).";
    if (error.status === 404) return "Cet élément n'existe plus ou n'est pas accessible.";
    if (error.status === 400) return "La demande n'est pas valide (texte trop long ou caractère interdit ?).";
    return `Le serveur a répondu par une erreur (${String(error.status)}). Rien n'a été modifié.`;
  }
  return "Le serveur ne répond pas. Rien n'a été modifié ; réessayez dans un instant.";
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
  h1 {
    font-size: 1.5rem;
    margin: 0 0 12px;
  }
  h2 {
    font-size: 1.125rem;
    margin: 0 0 8px;
  }
  .stack {
    display: grid;
    gap: 16px;
    /* minmax(0, …): a wide table scrolls inside its .table-wrap instead of widening the page. */
    grid-template-columns: minmax(0, 1fr);
  }
  .stack > *,
  .grid-2 > * {
    min-width: 0;
  }
  select,
  input,
  textarea {
    max-width: 100%;
  }
  .grid-2 {
    display: grid;
    gap: 16px;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
  }
  .notice {
    padding: 12px 16px;
    border-radius: 12px;
    border: 1px solid var(--ts-control-border);
    background: var(--ts-surface);
  }
  .notice.alert {
    border-color: var(--ts-danger);
  }
  .notice.alert strong {
    color: var(--ts-danger);
  }
  .toolbar {
    display: flex;
    flex-wrap: wrap;
    gap: 8px 16px;
    align-items: flex-end;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 4px;
  }
  .day h2 {
    margin: 16px 0 4px;
  }
  .day ul {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 8px;
  }
  .pager ul {
    display: flex;
    gap: 8px;
    align-items: center;
    list-style: none;
    padding: 0;
    margin: 16px 0 0;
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
  table {
    border-collapse: collapse;
    font-variant-numeric: tabular-nums;
    font-size: 0.875rem;
  }
  th,
  td {
    padding: 6px 10px;
    text-align: right;
    border-bottom: 1px solid var(--ts-control-border);
    white-space: nowrap;
  }
  th:first-child,
  td:first-child {
    text-align: left;
  }
  .table-wrap {
    overflow-x: auto;
  }
`;

/** Base for routed screens: shared styles, loading/error rendering, auth and title events. */
export abstract class Screen extends LitElement {
  static override styles = [shared, screenStyles];

  static override properties = {
    api: { attribute: false },
    liveError: { state: true },
    notice: { state: true },
    busy: { state: true },
  };

  declare api: Api | null;
  /** Error of the last live update while older data stays on screen. */
  declare liveError: string;
  /** Result of the last action, read out by the screen's role="status" region. */
  declare notice: string;
  declare busy: boolean;

  constructor() {
    super();
    this.api = null;
    this.liveError = "";
    this.notice = "";
    this.busy = false;
  }

  /**
   * Run a write. Returns null when it worked (and sets `notice`), or the French error text.
   * A missing session sends the shell to the login screen.
   */
  protected async perform(work: (api: Api) => Promise<unknown>, success: string): Promise<string | null> {
    const api = this.api;
    if (api === null || this.busy) return "Patientez, une action est en cours.";
    this.busy = true;
    this.notice = "";
    try {
      await work(api);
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

  /**
   * What to show after a refresh. A quiet refresh never replaces shown data with an error and
   * keeps the very same error object when the message did not change, so a `role="alert"`
   * is only announced again when its text changes.
   */
  protected settle<T>(previous: Load<T>, next: Load<T>, quiet: boolean): Load<T> {
    if (next.state !== "error") {
      this.liveError = "";
      return next;
    }
    if (!quiet) {
      this.liveError = "";
      return next;
    }
    if (previous.state === "ready") {
      this.liveError = `La mise à jour automatique a échoué. ${next.message}`;
      return previous;
    }
    return previous.state === "error" && previous.message === next.message ? previous : next;
  }

  protected async fetch<T>(work: (api: Api) => Promise<T>): Promise<Load<T>> {
    const api = this.api;
    if (api === null) return { state: "loading" };
    try {
      return { state: "ready", data: await work(api) };
    } catch (error) {
      if (error instanceof AuthRequiredError) {
        this.dispatchEvent(new CustomEvent("ts-auth-required", { bubbles: true, composed: true }));
      }
      return { state: "error", message: errorMessage(error) };
    }
  }

  protected announceTitle(title: string): void {
    this.dispatchEvent(new CustomEvent("ts-title", { detail: title, bubbles: true, composed: true }));
  }

  protected show<T>(load: Load<T>, title: string, view: (data: T) => TemplateResult): TemplateResult {
    if (load.state === "loading") return html`<h1>${title}</h1><p role="status">Chargement…</p>`;
    if (load.state === "error") return html`<h1>${title}</h1><p class="notice alert" role="alert">${load.message}</p>`;
    return html`${this.liveError === "" ? nothing : html`<p class="notice alert" role="alert">${this.liveError}</p>`}${view(load.data)}`;
  }
}
