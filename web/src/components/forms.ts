import { css, html, nothing, type TemplateResult } from "lit";
import { ifDefined } from "lit/directives/if-defined.js";
import { t } from "../i18n/i18n.js";

/**
 * Form fields rendered inside the calling screen's own shadow root, so every label and its
 * control share one root (label[for] works). Each field shows its unit in the visible label;
 * an error sits under the field and is linked with aria-describedby.
 */
export interface FieldSpec {
  id: string;
  label: string;
  /** Unit shown in the label, e.g. "€", "kWh", "%", "s". */
  unit?: string | undefined;
  type?: "text" | "number" | "datetime-local" | "date" | "textarea" | "select" | "checkbox";
  value: string;
  error?: string | undefined;
  hint?: string;
  min?: number;
  max?: number;
  step?: string;
  required?: boolean;
  maxlength?: number;
  options?: { value: string; label: string }[];
  autocomplete?: string;
}

export type FieldErrors = Record<string, string>;

export function labelText(spec: Pick<FieldSpec, "label" | "unit">): string {
  return spec.unit ? `${spec.label} (${spec.unit})` : spec.label;
}

export function field(spec: FieldSpec): TemplateResult {
  const errorId = `${spec.id}-error`;
  const hintId = `${spec.id}-hint`;
  const described = [spec.hint ? hintId : "", spec.error ? errorId : ""].filter(Boolean).join(" ");
  const invalid = spec.error ? "true" : undefined;
  const type = spec.type ?? "text";
  let control: TemplateResult;
  if (type === "textarea") {
    control = html`<textarea id=${spec.id} name=${spec.id} rows="3" .value=${spec.value}
      maxlength=${ifDefined(spec.maxlength)} aria-describedby=${ifDefined(described || undefined)}
      aria-invalid=${ifDefined(invalid)}></textarea>`;
  } else if (type === "select") {
    control = html`<select id=${spec.id} name=${spec.id} aria-describedby=${ifDefined(described || undefined)}
      aria-invalid=${ifDefined(invalid)} ?required=${spec.required === true}>
      ${(spec.options ?? []).map((option) => html`<option value=${option.value} ?selected=${option.value === spec.value}>${option.label}</option>`)}
    </select>`;
  } else if (type === "checkbox") {
    return html`<div class="field check">
      <input id=${spec.id} name=${spec.id} type="checkbox" .checked=${spec.value === "true"}
        aria-describedby=${ifDefined(described || undefined)} aria-invalid=${ifDefined(invalid)} />
      <label for=${spec.id}>${labelText(spec)}</label>
      ${spec.hint ? html`<p class="hint muted" id=${hintId}>${spec.hint}</p>` : nothing}
      ${spec.error ? html`<p class="field-error" id=${errorId}>Erreur : ${spec.error}</p>` : nothing}
    </div>`;
  } else {
    // Decimal fields are text: a native number input drops "6,30" in some locales,
    // so `decimal()` parses either separator and the screen checks the range.
    const decimalField = type === "number";
    control = html`<input id=${spec.id} name=${spec.id} type=${decimalField ? "text" : type} .value=${spec.value}
      min=${ifDefined(decimalField ? undefined : spec.min)} max=${ifDefined(decimalField ? undefined : spec.max)} step=${ifDefined(decimalField ? undefined : spec.step)}
      maxlength=${ifDefined(spec.maxlength)} autocomplete=${ifDefined(spec.autocomplete)}
      inputmode=${ifDefined(type === "number" ? "decimal" : undefined)}
      ?required=${spec.required === true}
      aria-describedby=${ifDefined(described || undefined)} aria-invalid=${ifDefined(invalid)} />`;
  }
  return html`<div class="field">
    <label for=${spec.id}>${labelText(spec)}${spec.required ? html` <span class="muted">${t("common.required")}</span>` : nothing}</label>
    ${control}
    ${spec.hint ? html`<p class="hint muted" id=${hintId}>${spec.hint}</p>` : nothing}
    ${spec.error ? html`<p class="field-error" id=${errorId}>Erreur : ${spec.error}</p>` : nothing}
  </div>`;
}

/** Move focus to the first invalid field (or the form alert) once the form re-rendered. */
export function focusFirstError(root: ShadowRoot | null, scope = ""): void {
  const target =
    root?.querySelector<HTMLElement>(`${scope} [aria-invalid="true"]`) ??
    root?.querySelector<HTMLElement>(`${scope} .form-alert`);
  target?.focus();
}

/** Text of a form field, trimmed. */
export function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value.trim() : "";
}

/** Parse a decimal typed with a comma or a dot; null when blank, NaN when not a number. */
export function decimal(value: string): number | null {
  if (value === "") return null;
  return /^-?\d+([.,]\d+)?$/.test(value) ? Number(value.replace(",", ".")) : Number.NaN;
}

/** `datetime-local` value ("2026-11-30T09:15") for an instant, in the browser's zone. */
export function localInput(instant: string | null | undefined): string {
  if (!instant) return "";
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getFullYear())}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** RFC 3339 instant for a `datetime-local` value, or null. */
export function fromLocalInput(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export const formStyles = css`
  form.edit {
    display: grid;
    gap: var(--ts-space-4);
    max-width: 560px;
  }
  .field {
    display: flex;
    flex-direction: column;
    gap: 6px;
    min-width: 0;
  }
  .field > input:not([type="checkbox"]):not([type="radio"]):not([type="range"]),
  .field > select,
  .field > textarea {
    width: 100%;
  }
  .field > label {
    font-size: var(--ts-text-sm);
    font-weight: 500;
  }
  .field.check {
    flex-direction: row;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
  }
  .field.check input {
    width: 22px;
    height: 22px;
    min-height: 22px;
    margin: 11px;
    accent-color: var(--ts-accent);
  }
  .field.check > label {
    font-size: var(--ts-text-base);
    font-weight: 400;
  }
  .field.check .hint,
  .field.check .field-error {
    flex-basis: 100%;
  }
  .hint {
    margin: 0;
    font-size: var(--ts-text-sm);
    color: var(--ts-muted);
  }
  .field-error,
  .form-alert {
    margin: 0;
    color: var(--ts-danger);
    font-weight: 600;
    font-size: var(--ts-text-sm);
  }
  .form-alert {
    padding: var(--ts-space-3) var(--ts-space-4);
    border-radius: var(--ts-radius-sm);
    background: color-mix(in srgb, var(--ts-danger) 8%, transparent);
  }
  [aria-invalid="true"] {
    border-color: var(--ts-danger);
    border-width: 2px;
  }
  input:focus-visible,
  select:focus-visible,
  textarea:focus-visible {
    outline: 3px solid var(--ts-focus);
    outline-offset: 0;
    border-color: var(--ts-focus);
  }
  textarea {
    min-height: 6rem;
    resize: vertical;
  }
  fieldset {
    margin: 0;
    padding: 0;
    border: 0;
    min-width: 0;
  }
  legend {
    padding: 0;
    margin-bottom: 8px;
    font-size: var(--ts-text-sm);
    font-weight: 600;
  }
  .actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--ts-space-2);
    padding-top: var(--ts-space-1);
  }
  dialog {
    width: min(520px, calc(100vw - 32px));
    max-width: none;
    border: 0;
    border-radius: var(--ts-radius-lg);
    background: var(--ts-surface);
    color: var(--ts-text);
    padding: var(--ts-space-5);
    box-shadow: var(--ts-shadow-2);
  }
  dialog::backdrop {
    background: rgb(0 0 0 / 50%);
    -webkit-backdrop-filter: blur(2px);
    backdrop-filter: blur(2px);
  }
  dialog h2 {
    margin-top: 0;
    font-size: var(--ts-text-xl);
  }
  dialog .actions {
    justify-content: flex-end;
  }
  @media (max-width: 479.98px) {
    dialog .actions {
      flex-direction: column-reverse;
      align-items: stretch;
    }
  }
`;
