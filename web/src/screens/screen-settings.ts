import { css, html, nothing, type PropertyValues } from "lit";
import type { EditableSetting, Settings, Vehicle, Wheels } from "../api/client.js";
import "../components/ts-car-image.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import { autoWheelLabel, settingGroup, settingLabel, settingSource, settingValue, wheelLabel } from "../lib/describe.js";
import { localePreference, setLocalePreference, t, type LocalePreference } from "../i18n/i18n.js";
import { setThemePreference, themePreference, type ThemePreference } from "../app/theme-preference.js";
import { TEXT_SIZES, setTextSizePreference, textSizePreference, type TextSize } from "../app/text-size-preference.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** A refusal about the value itself, shown next to the field rather than above the form. */
function isFieldRefusal(text: string): boolean {
  const between = t("refusal.between", "\u0000", "\u0001").replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace("\u0000", "\\d+").replace("\u0001", "\\d+");
  return (
    new RegExp(`^${between}$`).test(text) ||
    [t("refusal.bool"), t("refusal.integer"), t("refusal.number"), t("refusal.https"), t("refusal.url")].includes(text)
  );
}

/** Unit shown in the label, read from the setting key. */
export function settingUnit(key: string): string | undefined {
  if (key.endsWith("_MS")) return "ms";
  if (key.endsWith("_SECS")) return "s";
  if (key === "ENERGY_PRICE_PER_KWH") return "€/kWh";
  if (key.endsWith("_CAP")) return t("settings.unitCalls");
  return undefined;
}

/** Client-side check matching the server's (the server checks again). */
export function checkSetting(spec: EditableSetting, value: string): string | null {
  if (value === "") return null;
  switch (spec.kind) {
    case "bool":
      return value === "true" || value === "false" ? null : t("settings.chooseBool");
    case "integer": {
      if (!/^\d+$/.test(value)) return t("settings.integer");
      const n = Number(value);
      if (typeof spec.min === "number" && typeof spec.max === "number" && (n < spec.min || n > spec.max)) {
        return t("settings.between", spec.min, spec.max);
      }
      return null;
    }
    case "number":
      return /^\d+([.,]\d+)?$/.test(value) ? null : t("settings.number");
    default:
      return value.length > 2000 ? t("settings.tooLong") : null;
  }
}

const TEXT_SIZE_LABELS = {
  xsmall: "prefs.textXsmall",
  small: "prefs.textSmall",
  medium: "prefs.textMedium",
  large: "prefs.textLarge",
} as const satisfies Record<TextSize, string>;

/** Settings: the effective values (read for all), and the admin form to change one without a restart. */
export class ScreenSettings extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
      .prefs {
        display: grid;
        gap: 16px;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 220px), 1fr));
      }
      fieldset.text-size {
        margin: 16px 0 0;
        padding: 0;
        border: 0;
        min-width: 0;
      }
      fieldset.text-size legend {
        padding: 0;
        margin-bottom: 6px;
        font-size: var(--ts-text-sm);
        font-weight: 500;
      }
      .text-size-options {
        display: grid;
        grid-template-columns: repeat(4, minmax(0, 1fr));
        gap: 4px;
        padding: 4px;
        border-radius: var(--ts-radius-pill);
        background: var(--ts-surface-2);
      }
      .text-size-option {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 44px;
        padding: 4px 6px;
        border-radius: var(--ts-radius-pill);
        text-align: center;
        white-space: nowrap;
        cursor: pointer;
      }
      /* Phones: two rows of two, so « Très petit » stays on one line at every text size. */
      @media (max-width: 479.98px) {
        .text-size-options {
          grid-template-columns: repeat(2, minmax(0, 1fr));
          border-radius: var(--ts-radius);
        }
      }
      .text-size-option:has(input:checked) {
        background: var(--ts-surface);
        box-shadow: var(--ts-shadow-1), inset 0 0 0 1px var(--ts-control-border);
        font-weight: 600;
      }
      .text-size-option:has(input:focus-visible) {
        outline: 3px solid var(--ts-focus);
        outline-offset: 1px;
      }
      /* Native radio kept for keyboard and screen readers, visually replaced by the segment. */
      .text-size-option input {
        position: absolute;
        width: 1px;
        height: 1px;
        margin: 0;
        opacity: 0;
      }
      .wheel-layout {
        display: grid;
        gap: 16px;
        grid-template-columns: repeat(auto-fit, minmax(min(100%, 320px), 1fr));
        align-items: start;
      }
      fieldset.wheel-picker {
        display: grid;
        gap: 8px;
        margin: 0;
        padding: 0;
        border: 0;
        min-width: 0;
      }
      .wheel-picker legend {
        padding: 0;
        margin-bottom: 8px;
        font-weight: 600;
      }
      .wheel-option {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 44px;
        padding: 8px 12px;
        border: 1px solid var(--ts-control-border);
        border-radius: 12px;
        cursor: pointer;
      }
      .wheel-option:has(input:checked) {
        border: 2px solid var(--ts-accent);
      }
      .wheel-option:has(input:focus-visible) {
        outline: 3px solid var(--ts-focus);
        outline-offset: 2px;
      }
      .wheel-option input {
        flex: none;
        width: 1.125rem;
        height: 1.125rem;
        accent-color: var(--ts-accent);
      }
      .wheel-option img {
        flex: none;
        width: 96px;
        height: auto;
        aspect-ratio: 16 / 9;
        object-fit: contain;
      }
      fieldset:disabled .wheel-option {
        cursor: default;
        opacity: 0.75;
      }
    `,
  ];
  static override properties = {
    ...Screen.properties,
    vehicles: { attribute: false },
    load: { state: true },
    key: { state: true },
    errors: { state: true },
    formError: { state: true },
    wheels: { state: true },
    picked: { state: true },
    wheelErrors: { state: true },
  };

  declare vehicles: Vehicle[];
  declare load: Load<Settings>;
  declare key: string;
  declare errors: FieldErrors;
  declare formError: string;
  /** Wheel preference of each car that has an official render, by vehicle id. */
  declare wheels: Record<number, Wheels>;
  /** Option ticked in each car's group ("" is Automatique), not saved until Enregistrer. */
  declare picked: Record<number, string>;
  declare wheelErrors: Record<number, string>;
  private editing = false;

  constructor() {
    super();
    this.vehicles = [];
    this.load = { state: "loading" };
    this.key = "";
    this.errors = {};
    this.formError = "";
    this.wheels = {};
    this.picked = {};
    this.wheelErrors = {};
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("api")) void this.refresh();
    else if (changed.has("vehicles")) void this.loadWheels();
  }

  /** Cars without an official render have nothing to choose, so they get no group. */
  private async loadWheels() {
    const found: Record<number, Wheels> = {};
    await Promise.all(
      this.vehicles
        .filter((car) => car.car_render)
        .map(async (car) => {
          const load = await this.fetch((api) => api.wheels(car.id));
          if (load.state === "ready") found[car.id] = load.data;
        }),
    );
    this.wheels = found;
    this.picked = Object.fromEntries(Object.entries(found).map(([id, wheel]) => [id, this.picked[Number(id)] ?? wheel.selected ?? ""]));
  }

  async refresh(options: RefreshOptions = {}) {
    const quiet = options.quiet === true;
    if (quiet && this.editing) return;
    if (!quiet) this.load = { state: "loading" };
    const load = await this.fetch((api) => api.settings());
    this.load = this.settle(this.load, load, quiet);
    await this.loadWheels();
    if (load.state === "ready" && this.key === "") this.key = load.data.editable[0]?.key ?? "";
    if (!quiet) this.announceTitle(t("settings.title"));
  }

  override render() {
    return this.show(this.load, t("settings.title"), (settings) => html`<div class="stack">
      <h1>${t("settings.title")}</h1>
      ${this.statusRegion()}
      ${this.display()}
      ${settings.editable.length > 0 ? this.editor(settings) : html`<p class="muted">${t("settings.adminOnly")}</p>`}
      ${this.wheelSection()}
      <section class="card" aria-labelledby="effective">
        <h2 id="effective">${t("settings.effective")}</h2>
        <div class="table-wrap" tabindex="0" role="region" aria-labelledby="effective">
          <table>
            <thead><tr><th scope="col">${t("settings.colSetting")}</th><th scope="col">${t("settings.colValue")}</th><th scope="col">${t("settings.colSource")}</th></tr></thead>
            <tbody>
              ${settings.rows.map((row) => html`<tr><th scope="row">${settingLabel(row.key)}</th><td>${settingValue(row.key, row.value)}</td><td>${settingSource(row.source)}</td></tr>`)}
            </tbody>
          </table>
        </div>
      </section>
    </div>`);
  }

  /** Language and theme: stored on this device, applied at once. */
  private display() {
    const language = localePreference();
    const theme = themePreference();
    const textSize = textSizePreference();
    return html`<section class="card" aria-labelledby="display">
      <h2 id="display">${t("prefs.title")}</h2>
      <p class="muted">${t("prefs.hint")}</p>
      <div class="prefs">
        <div class="field">
          <label for="pref-language">${t("prefs.language")}</label>
          <select id="pref-language" @change=${this.onLanguage}>
            <option value="system" ?selected=${language === "system"}>${t("prefs.system")}</option>
            <option value="fr" lang="fr" ?selected=${language === "fr"}>${t("prefs.fr")}</option>
            <option value="en" lang="en" ?selected=${language === "en"}>${t("prefs.en")}</option>
          </select>
        </div>
        <div class="field">
          <label for="pref-theme">${t("prefs.theme")}</label>
          <select id="pref-theme" @change=${this.onTheme}>
            <option value="system" ?selected=${theme === "system"}>${t("prefs.themeSystem")}</option>
            <option value="light" ?selected=${theme === "light"}>${t("prefs.light")}</option>
            <option value="dark" ?selected=${theme === "dark"}>${t("prefs.dark")}</option>
          </select>
        </div>
      </div>
      <fieldset class="text-size">
        <legend>${t("prefs.textSize")}</legend>
        <div class="text-size-options">
          ${TEXT_SIZES.map(
            (size) => html`<label class="text-size-option">
              <input type="radio" name="pref-text-size" value=${size} .checked=${textSize === size} @change=${this.onTextSize} />
              <span>${t(TEXT_SIZE_LABELS[size])}</span>
            </label>`,
          )}
        </div>
      </fieldset>
    </section>`;
  }

  private readonly onTextSize = (event: Event) => {
    if (!(event.target instanceof HTMLInputElement)) return;
    setTextSizePreference(event.target.value as TextSize);
    this.requestUpdate();
  };

  private readonly onLanguage = (event: Event) => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    setLocalePreference(event.target.value as LocalePreference);
    this.announceTitle(t("settings.title"));
  };

  private readonly onTheme = (event: Event) => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    setThemePreference(event.target.value as ThemePreference);
    this.requestUpdate();
  };

  private editor(settings: Settings) {
    const spec = settings.editable.find((item) => item.key === this.key) ?? settings.editable[0];
    if (spec === undefined) return nothing;
    const groups = [...new Set(settings.editable.map((item) => item.group))];
    const current = settings.rows.find((row) => row.key === spec.key)?.value ?? "";
    const range = typeof spec.min === "number" && typeof spec.max === "number" ? t("settings.range", spec.min, spec.max) : "";
    const valueField =
      spec.kind === "bool"
        ? field({
            id: "value",
            label: t("settings.colValue"),
            type: "select",
            value: "",
            error: this.errors.value,
            options: [
              { value: "", label: t("settings.backToEnv") },
              { value: "true", label: t("settings.yes") },
              { value: "false", label: t("settings.no") },
            ],
          })
        : field({
            id: "value",
            label: t("settings.colValue"),
            unit: settingUnit(spec.key),
            type: spec.kind === "text" ? "text" : "number",
            step: spec.kind === "number" ? "any" : "1",
            value: "",
            error: this.errors.value,
            hint: t("settings.valueHint", range, current || "—"),
          });
    return html`<section class="card" aria-labelledby="change">
      <h2 id="change">${t("settings.change")}</h2>
      <p class="muted">${t("settings.changeHint")}</p>
      <form class="edit" id="setting-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
        ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
        <div class="field">
          <label for="key">${t("settings.colSetting")}</label>
          <select id="key" name="key" @change=${this.onKey}>
            ${groups.map(
              (group) => html`<optgroup label=${settingGroup(group)}>
                ${settings.editable
                  .filter((item) => item.group === group)
                  .map((item) => html`<option value=${item.key} ?selected=${item.key === spec.key}>${settingLabel(item.key)}</option>`)}
              </optgroup>`,
            )}
          </select>
        </div>
        ${valueField}
        ${field({
          id: "vehicle",
          label: t("settings.forCar"),
          type: "select",
          value: "",
          error: this.errors.vehicle,
          options: [{ value: "", label: t("settings.allCars") }, ...this.vehicles.map((car) => ({ value: String(car.id), label: car.name ?? t("nav.carN", car.id) }))],
        })}
        <div class="actions"><button type="submit" class="primary" ?disabled=${this.locked}>${t("settings.save")}</button></div>
      </form>
    </section>`;
  }

  private wheelSection() {
    const cars = this.vehicles.filter((car) => this.wheels[car.id] !== undefined);
    if (cars.length === 0) return nothing;
    return html`<section class="card" aria-labelledby="vehicle-heading">
      <h2 id="vehicle-heading">${t("settings.vehicle")}</h2>
      ${cars.map((car) => this.wheelForm(car, this.wheels[car.id] as Wheels))}
    </section>`;
  }

  private wheelForm(car: Vehicle, wheels: Wheels) {
    const name = car.name ?? t("nav.carN", car.id);
    const picked = this.picked[car.id] ?? "";
    const auto = autoWheelLabel(wheels.declared);
    const pickedWheel = wheels.options.find((wheel) => wheel.code === picked);
    const pickedLabel = picked === "" || pickedWheel === undefined ? auto : wheelLabel(pickedWheel);
    const url = (code: string | null | undefined) => (code ? `/api/v1/vehicles/${String(car.id)}/car.png?wheel=${code}` : "");
    const option = (value: string, label: string, preview: string | null | undefined) => html`<label class="wheel-option">
      <input type="radio" name="wheel-${String(car.id)}" value=${value} .checked=${picked === value} @change=${() => {
        this.onPick(car.id, value);
      }} />
      <img src=${url(preview)} alt="" width="96" height="54" loading="lazy" />
      <span>${label}</span>
    </label>`;
    const error = this.wheelErrors[car.id];
    return html`<form class="wheels stack" @submit=${(event: SubmitEvent) => void this.onSaveWheel(event, car.id)}>
      <h3>${name}</h3>
      ${error ? html`<p class="form-alert" role="alert">${error}</p>` : nothing}
      <div class="wheel-layout">
        <fieldset class="wheel-picker" ?disabled=${!wheels.can_edit}>
          <legend>${t("settings.wheels")}</legend>
          ${option("", auto, wheels.auto_wheel)}
          ${wheels.options.map((wheel) => option(wheel.code, wheelLabel(wheel), wheel.code))}
        </fieldset>
        <ts-car-image class="wheel-preview" src=${url(picked === "" ? wheels.auto_wheel : picked)} alt=${t("settings.preview", name, pickedLabel)}></ts-car-image>
      </div>
      ${wheels.can_edit
        ? html`<div class="actions"><button type="submit" class="primary" ?disabled=${this.locked}>${t("settings.save")}</button></div>`
        : html`<p class="muted">${t("settings.wheelsAdminOnly")}</p>`}
    </form>`;
  }

  private onPick(vehicle: number, value: string) {
    this.picked = { ...this.picked, [vehicle]: value };
    this.wheelErrors = { ...this.wheelErrors, [vehicle]: "" };
    this.notice = "";
  }

  private async onSaveWheel(event: SubmitEvent, vehicle: number) {
    event.preventDefault();
    const choice = this.picked[vehicle] ?? "";
    let saved: Wheels | undefined;
    const failure = await this.perform(async (api) => {
      saved = await api.saveWheel(vehicle, choice === "" ? null : choice);
    }, t("settings.wheelsSaved"));
    this.wheelErrors = { ...this.wheelErrors, [vehicle]: failure ?? "" };
    if (failure === null && saved !== undefined) this.wheels = { ...this.wheels, [vehicle]: saved };
  }

  private readonly onTyping = () => {
    this.editing = true;
  };

  private readonly onKey = (event: Event) => {
    if (event.target instanceof HTMLSelectElement) this.key = event.target.value;
    this.errors = {};
    this.formError = "";
  };

  private readonly onSave = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement) || this.load.state !== "ready") return;
    const form = new FormData(event.target);
    const spec = this.load.data.editable.find((item) => item.key === text(form, "key"));
    if (spec === undefined) return;
    const value = spec.kind === "number" ? text(form, "value").replace(",", ".") : text(form, "value");
    const vehicleText = text(form, "vehicle");
    const vehicle = vehicleText === "" ? null : Number(vehicleText);
    const problem = checkSetting(spec, value);
    this.errors = problem === null ? {} : { value: problem };
    this.formError = "";
    if (problem === null) {
      const failure = await this.perform(
        (api) => api.saveSetting(spec.key, value, vehicle),
        value === "" ? t("settings.resetDone", settingLabel(spec.key)) : t("settings.saved", settingLabel(spec.key), value),
      );
      if (failure === null) {
        this.editing = false;
        event.target.reset();
        const load = await this.fetch((api) => api.settings());
        if (load.state === "ready") this.load = load;
        return;
      }
      if (isFieldRefusal(failure)) this.errors = { value: failure };
      else this.formError = failure;
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#setting-form");
  };
}

customElements.define("screen-settings", ScreenSettings);

declare global {
  interface HTMLElementTagNameMap {
    "screen-settings": ScreenSettings;
  }
}
