import { css } from "lit";

/**
 * Base styles every Tailsa component adopts. Colours come from `--ts-*` (tokens.ts),
 * sizes from global.css. Calm graphite surfaces, one indigo for the main action and
 * activity colours (drive, charge, DC) used as small touches: icon tiles, chips, bars.
 * Touch targets are 44 px minimum.
 *
 * Controls:
 * - `button` / `.button`: secondary action (grey fill, pill).
 * - `.primary`: the one main action of a view (indigo).
 * - `.danger`: destructive action (red text, red outline).
 * - `.ghost`: quiet action without fill (toolbars, menus).
 * - `.icon-button`: round, icon only, with an accessible name.
 * - `a`: inline links are underlined; `.link-quiet` drops the underline until hover.
 *
 * Building blocks:
 * - `.card`: a surface block. `.section-head`: heading row above a block, with a link.
 * - `.tile.drive|.charge|.dc|.park`: square icon tile in the activity colour.
 * - `.chip` (`.on`, `.warn`, `.alert`): small status pill, icon optional.
 * - `.stats` > `div` > `dt` + `dd`: grid of labelled figures.
 * - `.group` > `.item`: inset grouped list (label left, value or chevron right).
 * - `.segmented`: a row of mutually exclusive choices (links or buttons, `aria-current`/`aria-pressed`).
 */
export const shared = css`
  :host {
    color: var(--ts-text);
    font-family: var(--ts-font);
    font-size: var(--ts-text-base);
    line-height: 1.5;
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  h1,
  h2,
  h3 {
    font-weight: 600;
    letter-spacing: -0.02em;
    line-height: 1.15;
    text-wrap: balance;
  }
  h1 {
    font-size: var(--ts-text-2xl);
    letter-spacing: -0.03em;
  }
  h2 {
    font-size: var(--ts-text-xl);
  }
  h3 {
    font-size: var(--ts-text-lg);
  }
  p {
    text-wrap: pretty;
  }
  a {
    color: var(--ts-link);
    text-decoration-thickness: 1px;
    text-underline-offset: 0.2em;
  }
  a:hover {
    text-decoration-thickness: 2px;
  }
  a.link-quiet {
    color: inherit;
    text-decoration: none;
  }
  a.link-quiet:hover {
    text-decoration: underline;
  }
  :focus-visible {
    outline: 3px solid var(--ts-focus);
    outline-offset: 2px;
  }
  button,
  input,
  select,
  textarea {
    font: inherit;
    color: inherit;
  }
  button,
  .button {
    min-height: 44px;
    min-width: 44px;
    padding: 0 20px;
    border-radius: var(--ts-radius-pill);
    border: 1px solid transparent;
    background: var(--ts-surface-2);
    color: var(--ts-text);
    font-size: var(--ts-text-sm);
    font-weight: 550;
    line-height: 1.2;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    max-width: 100%;
    padding-block: 8px;
    text-align: center;
    text-decoration: none;
    overflow-wrap: anywhere;
    transition:
      background-color 0.2s var(--ts-ease),
      border-color 0.2s var(--ts-ease),
      color 0.2s var(--ts-ease),
      transform 0.15s var(--ts-ease);
  }
  button:active,
  .button:active {
    transform: scale(0.97);
  }
  button svg,
  .button svg {
    width: 18px;
    height: 18px;
    flex: none;
  }
  button:hover,
  .button:hover {
    background: color-mix(in srgb, var(--ts-surface-2) 85%, var(--ts-text));
    text-decoration: none;
  }
  button.primary,
  .button.primary {
    background: var(--ts-accent);
    color: var(--ts-on-accent);
    box-shadow: 0 6px 16px color-mix(in srgb, var(--ts-accent) 28%, transparent);
  }
  button.primary:hover,
  .button.primary:hover {
    background: color-mix(in srgb, var(--ts-accent) 88%, black);
  }
  button.danger,
  .button.danger {
    background: transparent;
    color: var(--ts-danger);
    border-color: color-mix(in srgb, var(--ts-danger) 55%, transparent);
  }
  button.danger:hover,
  .button.danger:hover {
    background: color-mix(in srgb, var(--ts-danger) 10%, transparent);
  }
  button.ghost,
  .button.ghost {
    background: transparent;
  }
  button.ghost:hover,
  .button.ghost:hover {
    background: var(--ts-surface-2);
  }
  .icon-button {
    padding: 0;
    width: 44px;
    border-radius: var(--ts-radius-pill);
    background: transparent;
  }
  .icon-button svg {
    width: 22px;
    height: 22px;
  }
  button:disabled,
  .button[aria-disabled="true"] {
    opacity: 0.5;
    cursor: not-allowed;
    transform: none;
  }
  input,
  select,
  textarea {
    min-height: 48px;
    padding: 10px 14px;
    border-radius: var(--ts-radius-sm);
    border: 1px solid var(--ts-control-border);
    background: var(--ts-surface);
    font-size: max(16px, var(--ts-text-base));
  }
  input[type="checkbox"],
  input[type="radio"] {
    min-height: 0;
    width: 22px;
    height: 22px;
    padding: 0;
    accent-color: var(--ts-accent);
  }
  select {
    -webkit-appearance: none;
    appearance: none;
    padding-right: 40px;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23808389' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 14px center;
    background-size: 16px;
    cursor: pointer;
  }
  input:hover,
  select:hover,
  textarea:hover {
    border-color: var(--ts-text);
  }
  details > summary {
    list-style: none;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    min-height: 48px;
    cursor: pointer;
    font-weight: 550;
  }
  details > summary::-webkit-details-marker {
    display: none;
  }
  details > summary::after {
    content: "";
    flex: none;
    width: 8px;
    height: 8px;
    margin-right: 4px;
    border-right: 2px solid var(--ts-muted);
    border-bottom: 2px solid var(--ts-muted);
    transform: translateY(-2px) rotate(45deg);
    transition: transform 0.2s var(--ts-ease);
  }
  details[open] > summary::after {
    transform: translateY(2px) rotate(-135deg);
  }
  .visually-hidden {
    position: absolute !important;
    width: 1px;
    height: 1px;
    margin: -1px;
    padding: 0;
    overflow: hidden;
    clip: rect(0 0 0 0);
    white-space: nowrap;
    border: 0;
  }
  .muted {
    color: var(--ts-muted);
  }
  .num {
    font-variant-numeric: tabular-nums;
  }
  .eyebrow {
    margin: 0;
    font-size: var(--ts-text-xs);
    font-weight: 600;
    letter-spacing: 0.06em;
    text-transform: uppercase;
    color: var(--ts-muted);
  }
  .figure {
    font-size: var(--ts-text-figure);
    font-weight: 600;
    letter-spacing: -0.03em;
    font-variant-numeric: tabular-nums;
    line-height: 1.05;
  }
  .unit {
    font-size: 0.55em;
    font-weight: 500;
    letter-spacing: 0;
    color: var(--ts-muted);
    margin-left: 0.15em;
  }
  .card {
    background: var(--ts-surface);
    border-radius: var(--ts-radius);
    padding: var(--ts-pad);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
  }
  .card > h2:first-child,
  .card > h3:first-child {
    margin-top: 0;
  }
  .section-head {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: var(--ts-space-3);
    margin: var(--ts-space-2) 0 calc(-1 * var(--ts-space-1));
  }
  .section-head h2,
  .section-head h3 {
    margin: 0;
    font-size: var(--ts-text-lg);
    font-weight: 600;
  }
  .section-head a {
    font-size: var(--ts-text-sm);
    font-weight: 550;
    text-decoration: none;
    min-height: 44px;
    display: inline-flex;
    align-items: center;
  }
  .tile {
    flex: none;
    display: inline-grid;
    place-items: center;
    width: 40px;
    height: 40px;
    border-radius: 12px;
    background: var(--ts-surface-2);
    color: var(--ts-muted);
  }
  .tile svg {
    width: 20px;
    height: 20px;
  }
  .tile.drive {
    background: var(--ts-drive-soft);
    color: var(--ts-drive);
  }
  .tile.charge {
    background: var(--ts-charge-soft);
    color: var(--ts-charge);
  }
  .tile.dc {
    background: var(--ts-dc-soft);
    color: var(--ts-dc);
  }
  .chip {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    min-height: 32px;
    padding: 0 12px;
    border-radius: var(--ts-radius-pill);
    background: var(--ts-surface-2);
    color: var(--ts-text);
    font-size: var(--ts-text-sm);
    font-weight: 500;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  .chip svg {
    width: 16px;
    height: 16px;
    color: var(--ts-muted);
  }
  .chip.on {
    background: var(--ts-charge-soft);
  }
  .chip.on svg {
    color: var(--ts-charge);
  }
  .chip.warn {
    background: var(--ts-dc-soft);
  }
  .chip.warn svg {
    color: var(--ts-dc);
  }
  .chip.alert svg {
    color: var(--ts-danger);
  }
  dl.stats {
    display: grid;
    grid-template-columns: repeat(auto-fill, minmax(min(100%, 9rem), 1fr));
    gap: var(--ts-space-4) var(--ts-space-3);
    margin: 0;
  }
  dl.stats dt {
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
  }
  dl.stats dd {
    margin: 2px 0 0;
    font-size: var(--ts-text-lg);
    font-weight: 600;
    letter-spacing: -0.01em;
    font-variant-numeric: tabular-nums;
  }
  dl.stats dd small {
    display: block;
    font-size: var(--ts-text-xs);
    font-weight: 400;
    color: var(--ts-muted);
    letter-spacing: 0;
  }
  .group {
    margin: 0;
    padding: 0;
    list-style: none;
    background: var(--ts-surface);
    border-radius: var(--ts-radius);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
    overflow: hidden;
  }
  .group .item {
    display: flex;
    align-items: center;
    gap: var(--ts-space-3);
    min-height: 48px;
    padding: 8px var(--ts-pad);
    color: inherit;
    text-decoration: none;
  }
  .group > li + li > .item,
  .group > .item + .item,
  .group > div + div {
    border-top: 1px solid var(--ts-hairline);
  }
  .group .item > .label,
  .group .item > .label-text {
    flex: 1;
    min-width: 0;
  }
  .group .item > .value {
    color: var(--ts-muted);
    text-align: right;
    font-variant-numeric: tabular-nums;
    overflow-wrap: anywhere;
  }
  a.item:hover {
    background: color-mix(in srgb, var(--ts-surface-2) 60%, transparent);
  }
  a.item::after {
    content: "";
    flex: none;
    width: 8px;
    height: 8px;
    border-right: 2px solid var(--ts-muted);
    border-top: 2px solid var(--ts-muted);
    transform: rotate(45deg);
    margin-right: 2px;
  }
  .segmented {
    display: flex;
    gap: 4px;
    padding: 4px;
    margin: 0;
    list-style: none;
    border-radius: var(--ts-radius-pill);
    background: var(--ts-surface-2);
    overflow-x: auto;
    scrollbar-width: none;
  }
  .segmented > li {
    flex: 1;
    display: flex;
  }
  .segmented a,
  .segmented button {
    flex: 1;
    min-height: 40px;
    padding: 0 14px;
    border: 0;
    border-radius: var(--ts-radius-pill);
    background: transparent;
    color: var(--ts-muted);
    font-size: var(--ts-text-sm);
    font-weight: 550;
    text-decoration: none;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    white-space: nowrap;
    box-shadow: none;
  }
  .segmented a:hover,
  .segmented button:hover {
    color: var(--ts-text);
    background: transparent;
  }
  .segmented [aria-current="page"],
  .segmented [aria-current="true"],
  .segmented [aria-pressed="true"] {
    background: var(--ts-surface);
    color: var(--ts-text);
    box-shadow: var(--ts-shadow-1);
  }
  /* Loading: a spinner centered in the space the content will take (components/loader.ts). */
  .loader {
    display: grid;
    place-items: center;
    min-height: 60vh;
  }
  .loader.inline {
    min-height: 0;
    padding: var(--ts-space-4) 0;
  }
  .spinner {
    display: block;
    width: 36px;
    height: 36px;
    border-radius: 50%;
    border: 3px solid var(--ts-surface-2);
    border-top-color: var(--ts-accent);
    animation: ts-spin 0.8s linear infinite;
  }
  .loader.inline .spinner {
    width: 24px;
    height: 24px;
    border-width: 2.5px;
  }
  @keyframes ts-spin {
    to {
      transform: rotate(360deg);
    }
  }
  /* Reduced motion: the global rule below stops the turn; a slow fade still says "working". */
  @media (prefers-reduced-motion: reduce) {
    .spinner {
      animation: ts-pulse 1.6s ease-in-out infinite !important;
    }
  }
  @keyframes ts-pulse {
    50% {
      opacity: 0.35;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    *,
    *::before,
    *::after {
      animation-duration: 0.01ms !important;
      animation-iteration-count: 1 !important;
      transition-duration: 0.01ms !important;
      scroll-behavior: auto !important;
    }
  }
  @media (forced-colors: active) {
    .spinner {
      border-color: CanvasText;
      border-top-color: Highlight;
    }
    button,
    .button {
      border: 1px solid ButtonText;
    }
  }
`;
