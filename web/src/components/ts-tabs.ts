import { LitElement, css, html, nothing } from "lit";
import { shared } from "../theme/shared.js";

export interface NavItem {
  label: string;
  href: string;
  current: boolean;
}

/**
 * Navigation links styled as tabs or chips. These are links (each one changes the URL), so the
 * current one carries aria-current rather than the ARIA tab pattern.
 */
export class TsTabs extends LitElement {
  static override styles = [
    shared,
    css`
      :host {
        display: block;
        min-width: 0;
      }
      nav {
        max-width: 100%;
      }
      /* Segmented control: a quiet track, the current item raised on it. */
      ul {
        display: inline-flex;
        gap: 2px;
        max-width: 100%;
        margin: 0;
        padding: 3px;
        list-style: none;
        overflow-x: auto;
        scrollbar-width: none;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
      }
      ul::-webkit-scrollbar {
        display: none;
      }
      li {
        flex: none;
      }
      a {
        display: inline-flex;
        align-items: center;
        min-height: 40px;
        padding: 0 18px;
        border-radius: var(--ts-radius-pill);
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
        font-weight: 500;
        text-decoration: none;
        white-space: nowrap;
      }
      a:hover {
        color: var(--ts-text);
        text-decoration: none;
      }
      a[aria-current] {
        background: var(--ts-surface);
        color: var(--ts-text);
        font-weight: 600;
        box-shadow: var(--ts-shadow-1), inset 0 0 0 1px var(--ts-hairline);
      }
      @media (forced-colors: active) {
        a[aria-current] {
          outline: 2px solid LinkText;
        }
      }
    `,
  ];

  static override properties = {
    items: { attribute: false },
    label: {},
    currentKind: { attribute: "current-kind" },
  };

  declare items: NavItem[];
  declare label: string;
  /** "page" for site sections, "true" for a filter inside a page. */
  declare currentKind: "page" | "true";

  constructor() {
    super();
    this.items = [];
    this.label = "";
    this.currentKind = "page";
  }

  override render() {
    return html`<nav aria-label=${this.label}>
      <ul>
        ${this.items.map(
          (item) => html`<li>
            <a href=${item.href} aria-current=${item.current ? this.currentKind : nothing}>${item.label}</a>
          </li>`,
        )}
      </ul>
    </nav>`;
  }
}

customElements.define("ts-tabs", TsTabs);

declare global {
  interface HTMLElementTagNameMap {
    "ts-tabs": TsTabs;
  }
}
