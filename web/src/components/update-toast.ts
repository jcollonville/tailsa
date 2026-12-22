import { LitElement, css, html, nothing } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";

/**
 * Persistent, non-blocking notice that a newer web UI is deployed. Stays until the
 * user reloads. `role="status"` so it is announced without interrupting.
 */
export class TsUpdateToast extends LitElement {
  static override properties = {
    open: { type: Boolean, reflect: true },
  };

  declare open: boolean;

  constructor() {
    super();
    new LocaleController(this);
    this.open = false;
  }

  static override styles = [
    shared,
    css`
    :host {
      position: fixed;
      z-index: 16;
      bottom: calc(env(safe-area-inset-bottom) + 16px);
      left: 0;
      right: 0;
      display: flex;
      justify-content: center;
      padding: 0 var(--ts-gutter);
      pointer-events: none;
    }
    :host(:not([open])) {
      display: none;
    }
    .toast {
      pointer-events: auto;
      display: flex;
      align-items: center;
      gap: var(--ts-space-2);
      max-width: min(420px, 100%);
      padding: 6px 6px 6px 14px;
      border-radius: var(--ts-radius-pill);
      border: 1px solid var(--ts-hairline);
      background: var(--ts-surface);
      color: var(--ts-text);
      box-shadow: var(--ts-shadow-2);
      font-size: var(--ts-text-sm);
      line-height: 1.35;
    }
    .text {
      min-width: 0;
    }
    button {
      flex: none;
      min-height: 44px;
      padding: 0 14px;
    }
  `,
  ];

  override render() {
    if (!this.open) return nothing;
    return html`<div class="toast" role="status" aria-live="polite">
      <span class="text">${t("update.available")}</span>
      <button type="button" class="primary" @click=${this.onReload}>${t("update.reload")}</button>
    </div>`;
  }

  private readonly onReload = () => {
    this.dispatchEvent(new CustomEvent("ts-update-reload", { bubbles: true, composed: true }));
  };
}

customElements.define("ts-update-toast", TsUpdateToast);

declare global {
  interface HTMLElementTagNameMap {
    "ts-update-toast": TsUpdateToast;
  }
  interface HTMLElementEventMap {
    "ts-update-reload": CustomEvent<void>;
  }
}
