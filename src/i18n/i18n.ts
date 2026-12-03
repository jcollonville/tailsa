import type { ReactiveController, ReactiveControllerHost } from "lit";
import { en } from "./en.js";
import { fr, type Messages } from "./fr.js";

/** Languages Tailsa ships. French is the reference catalogue; every other one must match it. */
export type Locale = "fr" | "en";
export const LOCALES: readonly Locale[] = ["fr", "en"];

/** What the user chose in Réglages: follow the system, or one language. */
export type LocalePreference = "system" | Locale;

const CATALOGS: Record<Locale, Messages> = { fr, en };
const STORAGE_KEY = "tailsa.locale";
const FALLBACK: Locale = "en";

type Params<K extends keyof Messages> = Messages[K] extends (...args: infer A) => string ? A : [];

let preference: LocalePreference = readPreference();
let current: { locale: Locale; tag: string } = resolve(preference);
const listeners = new Set<() => void>();

function readPreference(): LocalePreference {
  try {
    const stored = globalThis.localStorage.getItem(STORAGE_KEY);
    return stored === "fr" || stored === "en" ? stored : "system";
  } catch {
    return "system";
  }
}

/**
 * The first supported language in the browser's list (`navigator.languages`), with the
 * full tag kept for dates and numbers (`en-US` vs `en-GB`). Unsupported systems get English.
 */
export function systemLocale(languages: readonly string[] = navigatorLanguages()): { locale: Locale; tag: string } {
  for (const tag of languages) {
    const base = tag.toLowerCase().split("-")[0];
    const locale = LOCALES.find((candidate) => candidate === base);
    if (locale !== undefined) return { locale, tag };
  }
  return { locale: FALLBACK, tag: "en" };
}

function navigatorLanguages(): readonly string[] {
  if (typeof navigator === "undefined") return [];
  return navigator.languages.length > 0 ? navigator.languages : [navigator.language];
}

function resolve(choice: LocalePreference): { locale: Locale; tag: string } {
  if (choice === "system") return systemLocale();
  const system = systemLocale();
  // Keep the system region when it matches the chosen language (en-US stays en-US).
  return { locale: choice, tag: system.locale === choice ? system.tag : choice === "fr" ? "fr-FR" : "en-GB" };
}

function apply() {
  current = resolve(preference);
  if (typeof document !== "undefined") document.documentElement.lang = current.locale;
  for (const listener of listeners) listener();
}

export function locale(): Locale {
  return current.locale;
}

/** BCP 47 tag for `Intl` (dates, numbers). */
export function intlTag(): string {
  return current.tag;
}

export function localePreference(): LocalePreference {
  return preference;
}

export function setLocalePreference(choice: LocalePreference): void {
  preference = choice;
  try {
    if (choice === "system") globalThis.localStorage.removeItem(STORAGE_KEY);
    else globalThis.localStorage.setItem(STORAGE_KEY, choice);
  } catch {
    // Private mode or blocked storage: the choice lasts until the page reloads.
  }
  apply();
}

/** Tests: force a language without touching storage. */
export function useLocaleForTests(choice: Locale): void {
  preference = choice;
  current = { locale: choice, tag: choice === "fr" ? "fr-FR" : "en-GB" };
  for (const listener of listeners) listener();
}

export function onLocaleChange(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The text for `key` in the current language, with its parameters. */
export function t<K extends keyof Messages>(key: K, ...params: Params<K>): string {
  const entry: unknown = CATALOGS[current.locale][key];
  if (typeof entry === "function") return (entry as (...args: unknown[]) => string)(...params);
  return String(entry);
}

/** Re-renders a Lit host when the language changes. */
export class LocaleController implements ReactiveController {
  private stop: (() => void) | null = null;
  constructor(private readonly host: ReactiveControllerHost) {
    host.addController(this);
  }
  hostConnected() {
    this.stop = onLocaleChange(() => {
      this.host.requestUpdate();
    });
  }
  hostDisconnected() {
    this.stop?.();
    this.stop = null;
  }
}

if (typeof document !== "undefined") document.documentElement.lang = current.locale;
if (typeof window !== "undefined") {
  window.addEventListener("languagechange", () => {
    if (preference === "system") apply();
  });
}
