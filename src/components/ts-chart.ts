import { LitElement, css, html, nothing, svg } from "lit";
import { LocaleController, t } from "../i18n/i18n.js";
import { shared } from "../theme/shared.js";
import { areaPath, cellText, isTimed, jointGaps, linePath, niceTicks, summarize, tickLabel, type ChartData } from "./chart-model.js";

/** Drawing size before the first measure; then the width follows the element (1 unit = 1 px). */
const DEFAULT_WIDTH = 640;
const HEIGHT = 200;
const PAD = { top: 12, right: 8, bottom: 26, left: 40 };
const DASHES = ["", "7 5", "2 4", "10 4 2 4"];

let nextId = 0;

/** True when some stretch has no measurement at all: it is hatched over the full height. */
const hatched = (data: ChartData) => jointGaps(data).length > 0;

/**
 * Accessible chart: an SVG drawing with a text summary, a legend that does not rely on colour
 * (line dashes, bar hatching) and the full data as a table.
 */
export class TsChart extends LitElement {
  /** Re-render when the language changes. */
  protected readonly i18n = new LocaleController(this);
  static override styles = [
    shared,
    css`
      :host {
        display: block;
      }
      figure {
        margin: 0;
      }
      h3 {
        margin: 0 0 8px;
        font-size: var(--ts-text-sm);
        font-weight: 600;
        color: var(--ts-muted);
      }
      /* The text summary is for screen readers (the drawing's description); the table shows the data. */
      .summary {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: -1px;
        overflow: hidden;
        clip: rect(0 0 0 0);
        white-space: nowrap;
      }
      svg {
        display: block;
        width: 100%;
        height: auto;
        overflow: visible;
      }
      .grid {
        stroke: var(--ts-control-border);
        stroke-opacity: 0.25;
        stroke-dasharray: 3 4;
      }
      .axis {
        fill: var(--ts-muted);
        font-size: 0.6875rem;
        font-variant-numeric: tabular-nums;
      }
      .cursor line {
        stroke: var(--ts-text);
        stroke-width: 2;
        stroke-dasharray: 4 3;
      }
      .cursor rect {
        fill: var(--ts-surface);
        stroke: var(--ts-text);
        stroke-width: 2;
      }
      .s0 {
        --c: var(--ts-chart-1);
      }
      .s1 {
        --c: var(--ts-chart-2);
      }
      .s2 {
        --c: var(--ts-chart-3);
      }
      .s3 {
        --c: var(--ts-chart-4);
      }
      .area {
        fill: var(--c);
        fill-opacity: 0.2;
        stroke: none;
      }
      .line {
        fill: none;
        stroke: var(--c);
        stroke-width: 2.5;
        stroke-linejoin: round;
        stroke-linecap: round;
      }
      .bar {
        fill: var(--c);
        stroke: var(--c);
      }
      .bar-outline {
        fill: none;
        stroke: var(--c);
        stroke-width: 2;
      }
      .gap-hatch {
        stroke: var(--ts-muted);
        stroke-width: 1.5;
      }
      .missing,
      .missing-key {
        stroke: var(--ts-muted);
        stroke-width: 1;
        stroke-dasharray: 2 2;
      }
      .hatch {
        stroke: var(--c);
        stroke-width: 2;
      }
      .legend {
        display: flex;
        flex-wrap: wrap;
        gap: 4px 16px;
        margin: 8px 0 0;
        padding: 0;
        list-style: none;
        font-size: 0.875rem;
      }
      .legend svg {
        width: 28px;
        height: 12px;
        display: inline-block;
        vertical-align: middle;
        margin-right: 6px;
      }
      details {
        margin-top: 8px;
      }
      summary {
        min-height: 44px;
        display: flex;
        align-items: center;
        cursor: pointer;
        color: var(--ts-link);
        font-size: var(--ts-text-sm);
        font-weight: 550;
      }
      .table-wrap {
        overflow-x: auto;
      }
      table {
        border-collapse: collapse;
        font-size: 0.875rem;
        font-variant-numeric: tabular-nums;
      }
      th,
      td {
        padding: 6px 10px;
        text-align: right;
        border-bottom: 1px solid var(--ts-control-border);
      }
      th:first-child {
        text-align: left;
      }
    `,
  ];

  static override properties = { data: { attribute: false }, cursor: { type: Number }, width: { state: true } };

  declare data: ChartData | null;
  /** Index of the shared cursor in `data.x`, drawn as a dashed vertical line; -1 for none. */
  declare cursor: number;
  /** Drawing width in px, kept equal to the element's width so text stays at its real size. */
  declare width: number;

  private resize: ResizeObserver | null = null;

  constructor() {
    super();
    this.data = null;
    this.cursor = -1;
    this.width = DEFAULT_WIDTH;
  }

  override connectedCallback() {
    super.connectedCallback();
    if (typeof ResizeObserver === "undefined") return;
    this.resize = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect.width ?? 0);
      if (width > 0 && Math.abs(width - this.width) > 1) this.width = width;
    });
    this.resize.observe(this);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    this.resize?.disconnect();
    this.resize = null;
  }

  private readonly uid = `ts-chart-${String(++nextId)}`;

  override render() {
    const data = this.data;
    if (data === null) return nothing;
    const titleId = `${this.uid}-title`;
    const summaryId = `${this.uid}-summary`;
    return html`
      <figure>
        <figcaption>
          <h3 id=${titleId}>${data.title}</h3>
          <p class="summary muted" id=${summaryId}>${summarize(data)}</p>
        </figcaption>
        <svg viewBox="0 0 ${this.width} ${HEIGHT}" width=${this.width} height=${HEIGHT} role="img" aria-labelledby=${titleId} aria-describedby=${summaryId}>
          ${this.drawing(data)}
        </svg>
        ${data.series.length > 1 || hatched(data) ? this.legend(data) : nothing}
        <details>
          <summary>${t("chart.showData")}</summary>
          <div class="table-wrap" tabindex="0" role="region" aria-label=${t("chart.dataOf", data.title)}>
            <table>
              <caption class="visually-hidden">${data.title}</caption>
              <thead>
                <tr>
                  <th scope="col">${data.xTitle}</th>
                  ${data.series.map((series) => html`<th scope="col">${series.label} (${series.unit})</th>`)}
                </tr>
              </thead>
              <tbody>
                ${data.xLabels.map(
                  (label, index) => html`<tr>
                    <th scope="row">${label}</th>
                    ${data.series.map((series) => html`<td>${cellText(series, index)}</td>`)}
                  </tr>`,
                )}
              </tbody>
            </table>
          </div>
        </details>
      </figure>
    `;
  }

  private legend(data: ChartData) {
    return html`<ul class="legend" aria-hidden="true">
      ${data.series.map(
        (series, index) => html`<li class=${`s${String(index)}`}>
          <svg viewBox="0 0 28 12">
            ${isTimed(data)
              ? data.kind === "area"
                ? svg`<rect class="area" x="4" y="2" width="20" height="8"></rect>
                    <path class="line" d="M4 2H24"></path>`
                : svg`<path class="line" d="M2 6H26" stroke-dasharray=${DASHES[index] ?? ""}></path>`
              : index === 0
                ? svg`<rect class="bar" x="4" y="1" width="20" height="10"></rect>`
                : svg`<rect fill=${`url(#${this.uid}-h${String(index)})`} x="4" y="1" width="20" height="10"></rect>
                    <rect class="bar-outline" x="4" y="1" width="20" height="10"></rect>`}
          </svg>
          ${series.label}
        </li>`,
      )}
      ${!hatched(data)
        ? nothing
        : html`<li>
            <svg viewBox="0 0 28 12"><rect fill=${`url(#${this.uid}-gap)`} class="missing-key" x="4" y="1" width="20" height="10"></rect></svg>
            Hachures : aucune mesure
          </li>`}
    </ul>`;
  }

  private drawing(data: ChartData) {
    const values = data.series.flatMap((series) => series.values).filter((v): v is number => typeof v === "number" && Number.isFinite(v));
    if (values.length === 0) {
      return svg`<text class="axis" x=${this.width / 2} y=${HEIGHT / 2} text-anchor="middle">${t("chart.noData")}</text>`;
    }
    const min = Math.min(...values);
    const max = Math.max(...values);
    // Area charts start the Y axis a little below the minimum, so the fill is visible at the lowest point.
    const pad = data.kind === "area" ? Math.max((max - min) * 0.15, 1) : 0;
    const low = isTimed(data) ? min - pad : Math.min(0, ...values);
    const high = isTimed(data) ? max : Math.max(0, ...values);
    const ticks = niceTicks(low, high, 4);
    const y0 = ticks[0] ?? low;
    const y1 = ticks.at(-1) ?? high;
    const step = ticks.length > 1 ? (ticks[1] ?? 0) - y0 : 1;
    const plotW = this.width - PAD.left - PAD.right;
    const plotH = HEIGHT - PAD.top - PAD.bottom;
    const sy = (value: number) => PAD.top + plotH - ((value - y0) / (y1 - y0 || 1)) * plotH;
    const xs = data.x;
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);
    const slots = Math.max(1, xs.length);
    const sx =
      !isTimed(data)
        ? (_x: number, index = 0) => PAD.left + (index + 0.5) * (plotW / slots)
        : (x: number) => PAD.left + ((x - xMin) / (xMax - xMin || 1)) * plotW;
    // About one label per 64 px, so short times never overlap on a phone.
    const labelEvery = Math.max(1, Math.ceil(xs.length / Math.max(2, Math.floor(plotW / 64))));
    return svg`
      <defs>
        ${data.series.map(
          (_series, index) => svg`<pattern id=${`${this.uid}-h${String(index)}`} class=${`s${String(index)}`}
            width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line class="hatch" x1="0" y1="0" x2="0" y2="6"></line></pattern>`,
        )}
        <pattern id=${`${this.uid}-gap`} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(-45)">
          <line class="gap-hatch" x1="0" y1="0" x2="0" y2="8"></line></pattern>
      </defs>
      ${isTimed(data) ? this.gaps(data, sx) : nothing}
      ${ticks.map(
        (tick) => svg`<line class="grid" x1=${PAD.left} x2=${this.width - PAD.right} y1=${sy(tick)} y2=${sy(tick)}></line>
          <text class="axis" x=${PAD.left - 6} y=${sy(tick) + 4} text-anchor="end">${tickLabel(tick, step)}</text>`,
      )}
      ${xs.map((x, index) =>
        index % labelEvery === 0
          ? svg`<text class="axis" x=${isTimed(data) ? sx(x) : sx(x, index)} y=${HEIGHT - 8} text-anchor="middle">${data.xLabels[index] ?? ""}</text>`
          : nothing,
      )}
      ${isTimed(data) ? this.series(data, sx, sy, sy(y0)) : this.bars(data, plotW / slots, sy, y0)}
      ${isTimed(data) && this.cursor >= 0 && this.cursor < xs.length ? this.cursorMark(data, sx, sy) : nothing}
    `;
  }

  private cursorMark(data: ChartData, sx: (x: number) => number, sy: (y: number) => number) {
    const index = this.cursor;
    const x = sx(data.x[index] ?? 0);
    return svg`<g class="cursor">
      <line x1=${x} x2=${x} y1=${PAD.top} y2=${HEIGHT - PAD.bottom}></line>
      ${data.series.map((series) => {
        const value = series.values[index];
        return typeof value === "number" && Number.isFinite(value)
          ? svg`<rect x=${x - 5} y=${sy(value) - 5} width="10" height="10"></rect>`
          : nothing;
      })}
    </g>`;
  }

  /** Full-height hatched bands where no series measured anything (see `jointGaps`). */
  private gaps(data: ChartData, sx: (x: number) => number) {
    return jointGaps(data).map(([from, to]) => {
      const left = sx(from);
      const span = sx(to) - left;
      return svg`<rect class="missing" fill=${`url(#${this.uid}-gap)`} x=${span < 4 ? left - 2 : left}
        y=${PAD.top} width=${Math.max(4, span)} height=${HEIGHT - PAD.top - PAD.bottom}></rect>`;
    });
  }

  private series(data: ChartData, sx: (x: number) => number, sy: (y: number) => number, yBase: number) {
    return data.series.map((series, index) => {
      const line = svg`<path class=${`line s${String(index)}`} stroke-dasharray=${data.kind === "area" ? "" : (DASHES[index] ?? "")}
        d=${linePath(data.x, series.values, sx, sy)}></path>`;
      if (data.kind !== "area") return line;
      return svg`<g class=${`s${String(index)}`}>
        <path class="area" d=${areaPath(data.x, series.values, sx, sy, yBase)}></path>
        ${line}
      </g>`;
    });
  }

  private bars(data: ChartData, slot: number, sy: (y: number) => number, y0: number) {
    const groups = data.series.length;
    const width = (slot * 0.7) / groups;
    const base = sy(Math.max(0, y0));
    return data.series.map((series, seriesIndex) =>
      series.values.map((value, index) => {
        if (typeof value !== "number" || !Number.isFinite(value)) return nothing;
        const left = PAD.left + index * slot + slot * 0.15 + seriesIndex * width;
        const top = Math.min(base, sy(value));
        const height = Math.max(1, Math.abs(base - sy(value)));
        const hatched = seriesIndex > 0;
        const w = Math.max(1, width - 2);
        if (!hatched) return svg`<rect class=${`bar s${String(seriesIndex)}`} x=${left} y=${top} width=${w} height=${height}></rect>`;
        return svg`<g class=${`s${String(seriesIndex)}`}>
          <rect fill=${`url(#${this.uid}-h${String(seriesIndex)})`} x=${left} y=${top} width=${w} height=${height}></rect>
          <rect class="bar-outline" x=${left} y=${top} width=${w} height=${height}></rect></g>`;
      }),
    );
  }
}

customElements.define("ts-chart", TsChart);

declare global {
  interface HTMLElementTagNameMap {
    "ts-chart": TsChart;
  }
}
