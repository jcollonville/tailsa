import { LitElement, css, html } from "lit";
import { shared } from "../theme/shared.js";

export class TailsaApp extends LitElement {
  static override styles = [
    shared,
    css`
      :host {
        display: block;
        min-height: 100vh;
        background: var(--ts-bg);
      }
      .skip-link {
        position: absolute;
        left: 8px;
        top: -100px;
        z-index: 10;
        padding: 12px 16px;
        background: var(--ts-surface);
        border-radius: 10px;
      }
      .skip-link:focus {
        top: 8px;
      }
      header {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 56px;
        padding: 0 16px;
        background: var(--ts-surface);
        border-bottom: 1px solid color-mix(in srgb, var(--ts-text) 10%, transparent);
      }
      .brand {
        font-weight: 700;
        font-size: 1.25rem;
        margin: 0;
      }
      main {
        max-width: 1100px;
        margin: 0 auto;
        padding: 16px;
      }
      main:focus {
        outline: none;
      }
    `,
  ];

  override render() {
    return html`
      <a class="skip-link" href="#contenu" @click=${this.skipToMain}>Aller au contenu</a>
      <header>
        <p class="brand">Tailsa</p>
      </header>
      <main id="contenu" tabindex="-1">
        <slot></slot>
      </main>
    `;
  }

  private readonly skipToMain = (event: Event): void => {
    event.preventDefault();
    this.shadowRoot?.querySelector<HTMLElement>("main")?.focus();
  };
}

customElements.define("tailsa-app", TailsaApp);

declare global {
  interface HTMLElementTagNameMap {
    "tailsa-app": TailsaApp;
  }
}
