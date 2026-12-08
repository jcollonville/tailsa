import { LitElement, css, html, nothing, type PropertyValues } from "lit";
import { icon } from "./icons.js";
import { t } from "../i18n/i18n.js";

/** How long a success toast stays on screen. */
export const TOAST_SUCCESS_MS = 3000;

export type ToastTone = "pending" | "success" | "error";

export interface Toast {
  tone: ToastTone;
  text: string;
}

/**
 * Small floating message for the result of a command, in place of a banner. Fixed at the bottom, so it never shifts the page nor covers the cards. A success goes away by
 * itself after 3 s; a pending message stays until it is replaced; an error is an alert and stays
 * until the user closes it. Fires `ts-toast-dismiss` when it should be removed.
 */
export class TsToast extends LitElement {
  static override properties = {
    toast: { attribute: false },
  };

  declare toast: Toast | null;

  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    super();
    this.toast = null;
  }

  static override styles = css`
    :host {
      position: fixed;
      z-index: 15;
      /* Bottom: on phones the top is taken by the app bar and the page title row. */
      bottom: calc(env(safe-area-inset-bottom) + 16px);
      left: 0;
      right: 0;
      display: flex;
      justify-content: center;
      padding: 0 var(--ts-gutter);
      pointer-events: none;
    }
    .toast {
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: var(--ts-space-2);
      max-width: min(420px, 100%);
      padding: 8px 14px;
      border-radius: var(--ts-radius-pill);
      border: 1px solid var(--ts-hairline);
      background: var(--ts-surface);
      color: var(--ts-text);
      box-shadow: var(--ts-shadow-2);
      font-size: var(--ts-text-sm);
      line-height: 1.35;
      animation: toast-in 160ms var(--ts-ease) both;
    }
    .toast.error {
      border-radius: var(--ts-radius);
      border-color: color-mix(in srgb, var(--ts-danger) 45%, transparent);
      padding-right: 4px;
    }
    .toast.success .mark {
      color: var(--ts-success);
    }
    .toast.error .mark {
      color: var(--ts-danger);
    }
    .mark,
    .spinner {
      flex: none;
      width: 16px;
      height: 16px;
    }
    .mark svg {
      width: 16px;
      height: 16px;
    }
    .spinner {
      border-radius: 50%;
      border: 2px solid var(--ts-hairline);
      border-top-color: var(--ts-muted);
      animation: toast-spin 0.9s linear infinite;
    }
    .text {
      min-width: 0;
    }
    button.close {
      flex: none;
      width: 44px;
      min-width: 44px;
      height: 44px;
      min-height: 44px;
      padding: 0;
      border: 0;
      border-radius: 50%;
      background: transparent;
      color: var(--ts-muted);
    }
    @keyframes toast-in {
      from {
        opacity: 0;
        transform: translateY(6px);
      }
    }
    @keyframes toast-spin {
      to {
        transform: rotate(360deg);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .toast,
      .spinner {
        animation: none;
      }
    }
  `;

  override disconnectedCallback() {
    clearTimeout(this.timer);
    super.disconnectedCallback();
  }

  override updated(changed: PropertyValues<this>) {
    // Only a new toast restarts the timer: live updates re-render the screen with the same toast.
    if (!changed.has("toast")) return;
    clearTimeout(this.timer);
    if (this.toast?.tone === "success") {
      this.timer = setTimeout(() => { this.dismiss(); }, TOAST_SUCCESS_MS);
    }
  }

  private dismiss() {
    this.dispatchEvent(new CustomEvent("ts-toast-dismiss", { bubbles: true, composed: true }));
  }

  override render() {
    const toast = this.toast;
    if (toast === null) return nothing;
    const error = toast.tone === "error";
    return html`<div class=${`toast ${toast.tone}`} role=${error ? "alert" : "status"} aria-live=${error ? "assertive" : "polite"}
      aria-busy=${toast.tone === "pending" ? "true" : "false"}>
      ${toast.tone === "pending"
        ? html`<span class="spinner" aria-hidden="true"></span>`
        : html`<span class="mark" aria-hidden="true">${icon(error ? "shield" : "check")}</span>`}
      <span class="text">${toast.text}</span>
      ${error ? html`<button type="button" class="close" aria-label=${t("toast.close")} @click=${() => { this.dismiss(); }}>${icon("x")}</button>` : nothing}
    </div>`;
  }
}

customElements.define("ts-toast", TsToast);

declare global {
  interface HTMLElementTagNameMap {
    "ts-toast": TsToast;
  }
  interface HTMLElementEventMap {
    "ts-toast-dismiss": CustomEvent<void>;
  }
}
