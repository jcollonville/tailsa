import { LitElement, css, html } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";

/** Car render from the server, with a text placeholder until it loads (or when it fails). */
export class TsCarImage extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      .stage {
        position: relative;
        aspect-ratio: 16 / 7;
        display: grid;
        place-items: center;
      }
      img {
        max-width: 100%;
        max-height: 100%;
        object-fit: contain;
      }
      .placeholder {
        margin: 0;
        font-size: 0.875rem;
      }
    `,
  ];

  static override properties = {
    src: {},
    alt: {},
    failed: { state: true },
  };

  declare src: string;
  declare alt: string;
  declare failed: boolean;

  constructor() {
    super();
    this.src = "";
    this.alt = "";
    this.failed = false;
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("src")) this.failed = false;
  }

  override render() {
    const showImage = this.src !== "" && !this.failed;
    return html`<div class="stage">
      ${showImage
        ? html`<img src=${this.src} alt=${this.alt} decoding="async" @error=${this.onError} />`
        : html`<p class="placeholder muted">${t("car.imageMissing")}</p>`}
    </div>`;
  }

  private readonly onError = () => {
    this.failed = true;
  };
}

customElements.define("ts-car-image", TsCarImage);

declare global {
  interface HTMLElementTagNameMap {
    "ts-car-image": TsCarImage;
  }
}
