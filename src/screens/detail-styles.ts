import { css } from "lit";

/**
 * Layout shared by the drive and charge details: the map on top, the title with the stops,
 * the key figures, then cards (figures, curves) and the folded edit sections.
 */
export const detailStyles = css`
  .hero-map {
    --map-radius: var(--ts-radius-lg);
  }
  .title h1 {
    margin: 0;
    font-size: var(--ts-text-xl);
  }
  .stops {
    position: relative;
    display: grid;
    gap: var(--ts-space-3);
    margin: var(--ts-space-3) 0 0;
    padding: 0;
    list-style: none;
  }
  .stops li {
    position: relative;
    display: grid;
    grid-template-columns: 3.25rem minmax(0, 1fr);
    gap: var(--ts-space-3);
    align-items: baseline;
    padding-left: 22px;
  }
  /* A dot per stop, joined by a line: start hollow, end filled. */
  .stops li::before {
    content: "";
    position: absolute;
    left: 2px;
    top: 0.45em;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    border: 2px solid var(--ts-drive);
    background: var(--ts-surface);
  }
  .stops li:last-child::before {
    background: var(--ts-drive);
  }
  .stops li:first-child::after {
    content: "";
    position: absolute;
    left: 7px;
    top: calc(0.45em + 13px);
    bottom: calc(-1 * var(--ts-space-3) - 0.2em);
    width: 2px;
    border-radius: 1px;
    background: color-mix(in srgb, var(--ts-drive) 35%, transparent);
  }
  .stops .time {
    font-size: var(--ts-text-sm);
    font-weight: 600;
    color: var(--ts-muted);
    font-variant-numeric: tabular-nums;
  }
  .stops .where {
    min-width: 0;
  }
  .stops .detail {
    display: block;
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
  }
  dl.key {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: var(--ts-space-2);
    margin: 0;
  }
  dl.key div {
    padding: 14px 12px;
    border-radius: var(--ts-radius);
    background: var(--ts-surface);
    border: 1px solid var(--ts-hairline);
    box-shadow: var(--ts-shadow-1);
  }
  dl.key dt {
    font-size: var(--ts-text-xs);
    color: var(--ts-muted);
  }
  dl.key dd {
    margin: 4px 0 0;
    font-size: var(--ts-text-lg);
    font-weight: 650;
    letter-spacing: -0.02em;
    line-height: 1.2;
    font-variant-numeric: tabular-nums;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  @media (max-width: 639.98px) {
    dl.key div {
      padding: 10px;
    }
    dl.key dd {
      font-size: var(--ts-text-base);
    }
  }
  .curves {
    display: grid;
    gap: var(--ts-space-3);
  }
  .curves > h2 {
    margin: 0;
  }
  /* Curve choices wrap onto more rows instead of scrolling out of sight (hidden scrollbar). */
  .curves .segmented {
    flex-wrap: wrap;
    border-radius: var(--ts-radius);
  }
  .curves .segmented button {
    flex: 1 0 auto;
  }
  .curves ts-chart[hidden] {
    display: none;
  }
  .cursor .field {
    gap: var(--ts-space-2);
  }
  .cursor input[type="range"] {
    width: 100%;
    min-height: 44px;
    padding: 0;
    border: 0;
    background: transparent;
    accent-color: var(--ts-accent);
  }
  .cursor output {
    font-weight: 550;
    font-variant-numeric: tabular-nums;
  }
  .cursor .hint {
    margin: 0;
    font-size: var(--ts-text-xs);
  }
  details.fold {
    padding: 0;
  }
  details.fold > summary {
    justify-content: flex-start;
    padding: var(--ts-space-3) var(--ts-space-4);
    min-height: 64px;
  }
  details.fold > summary h2 {
    flex: 1;
    margin: 0;
    font-size: var(--ts-text-base);
    font-weight: 600;
  }
  details.fold > :not(summary) {
    margin: 0 var(--ts-space-4) var(--ts-space-4);
  }
  details.fold[open] > summary {
    border-bottom: 1px solid var(--ts-hairline);
    margin-bottom: var(--ts-space-4);
  }
  @media (min-width: 900px) {
    dl.key {
      grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
    }
  }
`;
