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
      }
      ul {
        display: flex;
        gap: 8px;
        margin: 0;
        padding: 0;
        list-style: none;
        overflow-x: auto;
      }
      a {
        display: inline-flex;
        align-items: center;
        min-height: 44px;
        padding: 0 16px;
        border-radius: 999px;
        border: 1px solid var(--ts-control-border);
        color: var(--ts-text);
        text-decoration: none;
        white-space: nowrap;
      }
      a[aria-current] {
        background: var(--ts-accent);
        border-color: var(--ts-accent);
        color: var(--ts-on-accent);
        font-weight: 600;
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
