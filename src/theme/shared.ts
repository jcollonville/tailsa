import { css } from "lit";

/** Base styles every Tailsa component adopts. Tokens come from `--ts-*`. */
export const shared = css`
  :host {
    color: var(--ts-text);
    font-family: var(--ts-font, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif);
  }
  *,
  *::before,
  *::after {
    box-sizing: border-box;
  }
  a {
    color: var(--ts-link);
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
    padding: 0 16px;
    border-radius: 10px;
    border: 1px solid var(--ts-control-border);
    background: var(--ts-surface);
    color: var(--ts-text);
    cursor: pointer;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    text-decoration: none;
  }
  button.primary,
  .button.primary {
    background: var(--ts-accent);
    border-color: var(--ts-accent);
    color: var(--ts-on-accent);
  }
  button.danger {
    color: var(--ts-danger);
    border-color: var(--ts-danger);
  }
  button:disabled {
    opacity: 0.6;
    cursor: not-allowed;
  }
  input,
  select,
  textarea {
    min-height: 44px;
    padding: 8px 12px;
    border-radius: 10px;
    border: 1px solid var(--ts-control-border);
    background: var(--ts-surface);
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
  .card {
    background: var(--ts-surface);
    border-radius: 14px;
    padding: 16px;
    border: 1px solid color-mix(in srgb, var(--ts-text) 10%, transparent);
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
`;
