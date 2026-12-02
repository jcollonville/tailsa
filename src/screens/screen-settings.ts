import { css, html, nothing, type PropertyValues } from "lit";
import type { EditableSetting, Settings, Vehicle, Wheels } from "../api/client.js";
import "../components/ts-car-image.js";
import { field, focusFirstError, formStyles, text, type FieldErrors } from "../components/forms.js";
import { Screen, type Load, type RefreshOptions } from "./common.js";

/** Unit shown in the label, read from the setting key. */
export function settingUnit(key: string): string | undefined {
  if (key.endsWith("_MS")) return "ms";
  if (key.endsWith("_SECS")) return "s";
  if (key === "ENERGY_PRICE_PER_KWH") return "€/kWh";
  if (key.endsWith("_CAP")) return "appels";
  return undefined;
}

/** Client-side check matching the server's (the server checks again). */
export function checkSetting(spec: EditableSetting, value: string): string | null {
  if (value === "") return null;
  switch (spec.kind) {
    case "bool":
      return value === "true" || value === "false" ? null : "Choisissez oui ou non.";
    case "integer": {
      if (!/^\d+$/.test(value)) return "Indiquez un nombre entier.";
      const n = Number(value);
      if (typeof spec.min === "number" && typeof spec.max === "number" && (n < spec.min || n > spec.max)) {
        return `Indiquez une valeur entre ${String(spec.min)} et ${String(spec.max)}.`;
      }
      return null;
    }
    case "number":
      return /^\d+([.,]\d+)?$/.test(value) ? null : "Indiquez un nombre, par exemple 0,25.";
    default:
      return value.length > 2000 ? "2000 caractères au plus." : null;
  }
}

/** Réglages: the effective values (read for all), and the admin form to change one without a restart. */
export class ScreenSettings extends Screen {
  static override styles = [
    ...Screen.styles,
    formStyles,
    css`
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
    if (!quiet) this.announceTitle("Réglages");
  }

  override render() {
    return this.show(this.load, "Réglages", (settings) => html`<div class="stack">
      <h1>Réglages</h1>
      ${this.statusRegion()}
      ${settings.editable.length > 0 ? this.editor(settings) : html`<p class="muted">Seul un administrateur peut modifier les réglages.</p>`}
      ${this.wheelSection()}
      <section class="card" aria-labelledby="effective">
        <h2 id="effective">Valeurs en vigueur</h2>
        <div class="table-wrap" tabindex="0" role="region" aria-labelledby="effective">
          <table>
            <thead><tr><th scope="col">Réglage</th><th scope="col">Valeur</th><th scope="col">Origine</th></tr></thead>
            <tbody>
              ${settings.rows.map((row) => html`<tr><th scope="row">${row.label}</th><td>${row.value}</td><td>${row.source}</td></tr>`)}
            </tbody>
          </table>
        </div>
      </section>
    </div>`);
  }

  private editor(settings: Settings) {
    const spec = settings.editable.find((item) => item.key === this.key) ?? settings.editable[0];
    if (spec === undefined) return nothing;
    const groups = [...new Set(settings.editable.map((item) => item.group))];
    const current = settings.rows.find((row) => row.key === spec.key)?.value ?? "";
    const range = typeof spec.min === "number" && typeof spec.max === "number" ? `Entre ${String(spec.min)} et ${String(spec.max)}. ` : "";
    const valueField =
      spec.kind === "bool"
        ? field({
            id: "value",
            label: "Valeur",
            type: "select",
            value: "",
            error: this.errors.value,
            options: [
              { value: "", label: "Revenir à l'environnement" },
              { value: "true", label: "Oui (true)" },
              { value: "false", label: "Non (false)" },
            ],
          })
        : field({
            id: "value",
            label: "Valeur",
            unit: settingUnit(spec.key),
            type: spec.kind === "text" ? "text" : "number",
            step: spec.kind === "number" ? "any" : "1",
            value: "",
            error: this.errors.value,
            hint: `${range}Valeur actuelle : ${current || "—"}. Laisser vide pour revenir à l'environnement.`,
          });
    return html`<section class="card" aria-labelledby="change">
      <h2 id="change">Modifier un réglage</h2>
      <p class="muted">La valeur est appliquée tout de suite, sans redémarrage. Les secrets restent dans l'environnement.</p>
      <form class="edit" id="setting-form" novalidate @submit=${this.onSave} @input=${this.onTyping}>
        ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : nothing}
        <div class="field">
          <label for="key">Réglage</label>
          <select id="key" name="key" @change=${this.onKey}>
            ${groups.map(
              (group) => html`<optgroup label=${group}>
                ${settings.editable
                  .filter((item) => item.group === group)
                  .map((item) => html`<option value=${item.key} ?selected=${item.key === spec.key}>${item.label}</option>`)}
              </optgroup>`,
            )}
          </select>
        </div>
        ${valueField}
        ${field({
          id: "vehicle",
          label: "Voiture concernée",
          type: "select",
          value: "",
          error: this.errors.vehicle,
          options: [{ value: "", label: "Toutes les voitures" }, ...this.vehicles.map((car) => ({ value: String(car.id), label: car.name ?? `Voiture ${String(car.id)}` }))],
        })}
        <div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Enregistrer</button></div>
      </form>
    </section>`;
  }

  private wheelSection() {
    const cars = this.vehicles.filter((car) => this.wheels[car.id] !== undefined);
    if (cars.length === 0) return nothing;
    return html`<section class="card" aria-labelledby="vehicle-heading">
      <h2 id="vehicle-heading">Véhicule</h2>
      ${cars.map((car) => this.wheelForm(car, this.wheels[car.id] as Wheels))}
    </section>`;
  }

  private wheelForm(car: Vehicle, wheels: Wheels) {
    const name = car.name ?? `Voiture ${String(car.id)}`;
    const picked = this.picked[car.id] ?? "";
    const pickedLabel =
      picked === "" ? wheels.auto_label : (wheels.options.find((wheel) => wheel.code === picked)?.label ?? wheels.auto_label);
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
          <legend>Jantes affichées</legend>
          ${option("", wheels.auto_label, wheels.auto_wheel)}
          ${wheels.options.map((wheel) => option(wheel.code, wheel.label, wheel.code))}
        </fieldset>
        <ts-car-image class="wheel-preview" src=${url(picked === "" ? wheels.auto_wheel : picked)} alt=${`Aperçu : ${name}, ${pickedLabel}`}></ts-car-image>
      </div>
      ${wheels.can_edit
        ? html`<div class="actions"><button type="submit" class="primary" ?disabled=${this.busy}>Enregistrer</button></div>`
        : html`<p class="muted">Seul un administrateur peut changer les jantes.</p>`}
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
    }, "Jantes enregistrées");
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
        value === "" ? `« ${spec.label} » revient à la valeur de l'environnement.` : `« ${spec.label} » enregistré : ${value}.`,
      );
      if (failure === null) {
        this.editing = false;
        event.target.reset();
        const load = await this.fetch((api) => api.settings());
        if (load.state === "ready") this.load = load;
        return;
      }
      if (/^Indiquez|^Cette adresse|^L'adresse/.test(failure)) this.errors = { value: failure };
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
