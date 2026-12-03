import { css } from "lit";

/**
 * Base styles every Tailsa component adopts. Colours come from `--ts-*` (tokens.ts),
 * sizes from global.css. Tesla-like: quiet surfaces, one blue for the main action,
 * flat controls with generous touch targets (44 px minimum).
 *
 * Controls:
 * - `button` / `.button`: secondary action (grey fill).
 * - `.primary`: the one main action of a view (blue).
 * - `.danger`: destructive action (red text, red outline).
 * - `.ghost`: quiet action without fill (toolbars, menus).
 * - `.icon-button`: square, icon only, with an accessible name.
 * - `a`: inline links are underlined; `.link-quiet` drops the underline until hover.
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
    letter-spacing: -0.01em;
    line-height: 1.2;
    text-wrap: balance;
  }
  h1 {
    font-size: var(--ts-text-2xl);
    font-weight: 500;
  }
  h2 {
    font-size: var(--ts-text-xl);
    font-weight: 500;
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
    border-radius: var(--ts-radius-sm);
    border: 1px solid transparent;
    background: var(--ts-surface-2);
    color: var(--ts-text);
    font-size: var(--ts-text-sm);
    font-weight: 500;
    letter-spacing: 0.01em;
    line-height: 1.2;
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-decoration: none;
    white-space: nowrap;
    transition:
      background-color 0.2s var(--ts-ease),
      border-color 0.2s var(--ts-ease),
      color 0.2s var(--ts-ease);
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
  }
  button.primary:hover,
  .button.primary:hover {
    background: color-mix(in srgb, var(--ts-accent) 88%, black);
  }
  button.danger,
  .button.danger {
    background: transparent;
    color: var(--ts-danger);
    border-color: var(--ts-danger);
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
  button:disabled,
  .button[aria-disabled="true"] {
    opacity: 0.55;
    cursor: not-allowed;
  }
  input,
  select,
  textarea {
    min-height: 44px;
    padding: 8px 12px;
    border-radius: var(--ts-radius-sm);
    border: 1px solid var(--ts-control-border);
    background: var(--ts-surface);
    font-size: max(16px, var(--ts-text-base));
  }
  select {
    -webkit-appearance: none;
    appearance: none;
    padding-right: 36px;
    background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='16' height='16' viewBox='0 0 24 24' fill='none' stroke='%23808389' stroke-width='2.5' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
    background-repeat: no-repeat;
    background-position: right 12px center;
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
    min-height: 44px;
    cursor: pointer;
    font-weight: 500;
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
  .eyebrow {
    margin: 0;
    font-size: var(--ts-text-xs);
    font-weight: 600;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: var(--ts-muted);
  }
  .figure {
    font-size: var(--ts-text-figure);
    font-weight: 500;
    letter-spacing: -0.02em;
    font-variant-numeric: tabular-nums;
    line-height: 1.1;
  }
  .card {
    background: var(--ts-surface);
    border-radius: var(--ts-radius);
    padding: clamp(16px, 2.5vw, 24px);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
  }
  .card > h2:first-child,
  .card > h3:first-child {
    margin-top: 0;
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
    button,
    .button {
      border: 1px solid ButtonText;
    }
  }
`;
