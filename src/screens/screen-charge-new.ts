import { html, type PropertyValues } from "lit";
import { href, listRoute } from "../app/routes.js";
import { decimal, field, focusFirstError, formStyles, fromLocalInput, text, type FieldErrors } from "../components/forms.js";
import { Screen, type RefreshOptions } from "./common.js";

/** Manual charge entry, as the console's "Saisir une charge" form. */
export class ScreenChargeNew extends Screen {
  static override styles = [...Screen.styles, formStyles];
  static override properties = {
    ...Screen.properties,
    vehicle: { type: Number },
    errors: { state: true },
    formError: { state: true },
  };

  declare vehicle: number;
  declare errors: FieldErrors;
  declare formError: string;

  constructor() {
    super();
    this.vehicle = 0;
    this.errors = {};
    this.formError = "";
  }

  override willUpdate(changed: PropertyValues<this>) {
    if (changed.has("vehicle")) void this.refresh();
  }

  /** Nothing to load; the title is announced once. Live updates leave the form alone. */
  async refresh(options: RefreshOptions = {}) {
    if (options.quiet !== true) this.announceTitle("Saisir une charge");
    return Promise.resolve();
  }

  override render() {
    const errors = this.errors;
    return html`<div class="stack">
      <p><a class="text-link" href=${href(listRoute("charges", this.vehicle))}>← Toutes les charges</a></p>
      <h1>Saisir une charge</h1>
      <p class="muted">Pour une charge que la voiture n'a pas enregistrée (borne hors réseau, données manquantes). L'énergie est calculée quand des mesures existent sur la période.</p>
      ${this.statusRegion()}
      <form class="edit" id="manual-form" novalidate @submit=${this.onSave}>
        ${this.formError ? html`<p class="form-alert" role="alert" tabindex="-1">${this.formError}</p>` : ""}
        ${field({ id: "start", label: "Début", type: "datetime-local", value: "", required: true, error: errors.start, hint: "Date et heure locales." })}
        ${field({ id: "end", label: "Fin", type: "datetime-local", value: "", required: true, error: errors.end })}
        ${field({ id: "cost", label: "Coût", unit: "€", type: "number", step: "0.01", min: 0, value: "", error: errors.cost, hint: "Facultatif, par exemple 6,30." })}
        ${field({ id: "note", label: "Note", type: "textarea", value: "", error: errors.note, maxlength: 2000 })}
        <div class="actions">
          <button type="submit" class="primary" ?disabled=${this.busy}>Enregistrer la charge</button>
          <a class="button" href=${href(listRoute("charges", this.vehicle))}>Annuler</a>
        </div>
      </form>
    </div>`;
  }

  private readonly onSave = async (event: SubmitEvent) => {
    event.preventDefault();
    if (!(event.target instanceof HTMLFormElement)) return;
    const form = new FormData(event.target);
    const start = fromLocalInput(text(form, "start"));
    const end = fromLocalInput(text(form, "end"));
    const cost = decimal(text(form, "cost"));
    const note = text(form, "note");
    const errors: FieldErrors = {};
    if (start === null) errors.start = "Indiquez la date et l'heure de début.";
    if (end === null) errors.end = "Indiquez la date et l'heure de fin.";
    else if (start !== null && end <= start) errors.end = "La fin doit être après le début.";
    else if (end > new Date(Date.now() + 60_000).toISOString()) errors.end = "La fin ne peut pas être dans le futur.";
    if (cost !== null && (Number.isNaN(cost) || cost < 0 || cost > 100_000)) errors.cost = "Indiquez un montant entre 0 et 100 000 €.";
    if (note.length > 2000) errors.note = "2000 caractères au plus.";
    this.errors = errors;
    this.formError = "";
    if (start !== null && end !== null && Object.keys(errors).length === 0) {
      let created = 0;
      const failure = await this.perform(async (api) => {
        created = (await api.addCharge(this.vehicle, { start, end, cost, note: note === "" ? null : note })).id;
      }, "Charge enregistrée.");
      if (failure === null) {
        this.dispatchEvent(
          new CustomEvent("ts-navigate", {
            detail: { href: href({ name: "charge", vehicle: this.vehicle, id: created }), flash: "La charge a été enregistrée." },
            bubbles: true,
            composed: true,
          }),
        );
        return;
      }
      if (/fin de la charge/.test(failure)) this.errors = { end: failure };
      else this.formError = failure;
    }
    await this.updateComplete;
    focusFirstError(this.shadowRoot, "#manual-form");
  };
}

customElements.define("screen-charge-new", ScreenChargeNew);

declare global {
  interface HTMLElementTagNameMap {
    "screen-charge-new": ScreenChargeNew;
  }
}
