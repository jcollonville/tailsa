import { html, nothing, type TemplateResult } from "lit";
import { t } from "../i18n/i18n.js";

/**
 * A pending confirmation. Every deletion names what it deletes; `typed` asks the user to type a
 * word back (a vehicle name, a drive number) before the button works, like the console.
 * `password` asks for the user's own password, passed to `run`; the server checks it, and a
 * refusal comes back as `error` while the dialog stays open.
 */
export interface Confirmation {
  title: string;
  message: string;
  confirmLabel: string;
  danger?: boolean;
  typed?: { label: string; expected: string };
  password?: boolean;
  error?: string;
  run: (password: string) => Promise<void>;
}

export interface ConfirmHost {
  confirmation: Confirmation | null;
  shadowRoot: ShadowRoot | null;
  requestUpdate(): void;
}

/** Native modal dialog in the host's shadow root. The host re-renders it from `confirmation`. */
export function confirmDialog(host: ConfirmHost, busy: boolean): TemplateResult | typeof nothing {
  const pending = host.confirmation;
  if (pending === null) return nothing;
  const submit = (event: SubmitEvent) => {
    event.preventDefault();
    if (pending.typed) {
      const input = host.shadowRoot?.querySelector<HTMLInputElement>("#confirm-typed");
      if (input?.value.trim() !== pending.typed.expected) {
        input?.setAttribute("aria-invalid", "true");
        const error = host.shadowRoot?.querySelector<HTMLElement>("#confirm-typed-error");
        if (error) error.textContent = t("confirm.typedError", pending.typed.expected);
        input?.focus();
        return;
      }
    }
    let password = "";
    if (pending.password === true) {
      const input = host.shadowRoot?.querySelector<HTMLInputElement>("#confirm-password");
      password = input?.value ?? "";
      if (password === "") {
        host.confirmation = { ...pending, error: t("confirm.passwordEmpty") };
        host.requestUpdate();
        input?.focus();
        return;
      }
    }
    void pending.run(password);
  };
  const cancel = () => {
    host.confirmation = null;
    host.requestUpdate();
  };
  return html`<dialog id="confirm" aria-labelledby="confirm-title" aria-describedby="confirm-message" @cancel=${cancel}>
    <form method="dialog" @submit=${submit}>
      <h2 id="confirm-title">${pending.title}</h2>
      <p id="confirm-message">${pending.message}</p>
      ${pending.typed
        ? html`<div class="field">
            <label for="confirm-typed">${pending.typed.label}</label>
            <input id="confirm-typed" autocomplete="off" aria-describedby="confirm-typed-error" />
            <p class="field-error" id="confirm-typed-error" aria-live="polite"></p>
          </div>`
        : nothing}
      ${pending.password === true
        ? html`<div class="field">
            <label for="confirm-password">${t("confirm.password")}</label>
            <input id="confirm-password" type="password" aria-required="true" autocomplete="current-password"
              aria-describedby="confirm-password-error" aria-invalid=${pending.error ? "true" : "false"} />
            <p class="field-error" id="confirm-password-error" aria-live="polite">${pending.error ?? ""}</p>
          </div>`
        : nothing}
      <div class="actions">
        <button type="submit" class=${pending.danger ? "danger" : "primary"} ?disabled=${busy}>${pending.confirmLabel}</button>
        <button type="button" @click=${cancel}>${t("confirm.cancel")}</button>
      </div>
    </form>
  </dialog>`;
}

/** Open the dialog once rendered and give focus back to `opener` when it closes. */
export function openDialog(root: ShadowRoot | null, opener: HTMLElement | null): void {
  const dialog = root?.querySelector<HTMLDialogElement>("dialog#confirm");
  if (!dialog || dialog.open) return;
  if (typeof dialog.showModal === "function") dialog.showModal();
  else dialog.setAttribute("open", "");
  dialog.addEventListener("close", () => opener?.focus(), { once: true });
  (dialog.querySelector<HTMLElement>("#confirm-typed, #confirm-password") ?? dialog.querySelector<HTMLElement>("button.danger, button.primary"))?.focus();
}

/**
 * Keeps a password confirmation open after a refusal: shows `failure` under the field,
 * clears it and gives it focus again.
 */
export async function refusePassword(host: ConfirmHost & { updateComplete: Promise<boolean> }, failure: string): Promise<void> {
  if (host.confirmation === null) return;
  host.confirmation = { ...host.confirmation, error: failure };
  await host.updateComplete;
  const input = host.shadowRoot?.querySelector<HTMLInputElement>("#confirm-password");
  if (input) {
    input.value = "";
    input.focus();
  }
}
