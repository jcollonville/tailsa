import { LitElement, css, html, nothing, unsafeCSS, type TemplateResult } from "lit";
import type { Api } from "../api/client.js";
import { icon, type IconName } from "../components/icons.js";
import "../components/ts-tabs.js";
import type { NavItem } from "../components/ts-tabs.js";
import "../screens/screen-charge-new.js";
import "../screens/screen-charge.js";
import "../screens/screen-connection.js";
import "../screens/screen-drive.js";
import "../screens/screen-fleet.js";
import "../screens/screen-list.js";
import "../screens/screen-login.js";
import "../screens/screen-security.js";
import "../screens/screen-setup.js";
import "../screens/screen-overview.js";
import "../screens/screen-settings.js";
import "../screens/screen-stats.js";
import "../screens/screen-suspects.js";
import "../screens/screen-system.js";
import type { RefreshOptions } from "../screens/common.js";
import { shared } from "../theme/shared.js";
import { boot, type BootState } from "./boot.js";
import { clickTarget } from "./navigation.js";
import { LiveFeed } from "./live.js";
import { href, listRoute, parseRoute, type Route } from "./routes.js";

/** Console pages not ported: Tailsa links to them instead (same session). */
const CONSOLE_LINKS: { label: string; path: string; admin: boolean }[] = [
  { label: "Debug", path: "/debug", admin: true },
];

/** Below this width the header gives way to the bottom bar (UX/UI spec). */
const PHONE = "639.98px";

/** Input types that bring up the on-screen keyboard (the bottom bar hides meanwhile). */
const KEYBOARD_INPUTS = new Set(["", "text", "search", "email", "url", "tel", "password", "number"]);

/** True for a field typed into with the on-screen keyboard. */
export function isTextEntry(el: Element | null | undefined): boolean {
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) return KEYBOARD_INPUTS.has((el.getAttribute("type") ?? "").toLowerCase());
  return el instanceof HTMLElement && el.isContentEditable;
}

interface Section extends NavItem {
  icon: IconName;
}

export interface Feed {
  start(): void;
  stop(): void;
}

/** `ts-navigate` detail: a path, or a path with a message to show on the next screen. */
type NavigateDetail = string | { href: string; flash?: string; reload?: boolean };

interface Refreshable extends HTMLElement {
  refresh(options?: RefreshOptions): Promise<void>;
}

export class TailsaApp extends LitElement {
  static override styles = [
    shared,
    css`
      :host {
        display: block;
        min-height: 100vh;
        background: var(--ts-bg);
      }
      .skip-link {
        position: absolute;
        left: 8px;
        top: -100px;
        z-index: 10;
        padding: 12px 16px;
        background: var(--ts-surface);
        border-radius: 10px;
      }
      .skip-link:focus {
        top: 8px;
      }
      header {
        background: var(--ts-surface);
        border-bottom: 1px solid color-mix(in srgb, var(--ts-text) 10%, transparent);
      }
      .bar {
        display: flex;
        align-items: center;
        flex-wrap: wrap;
        gap: 8px 16px;
        max-width: 1100px;
        margin: 0 auto;
        padding: 8px 16px;
        min-height: 56px;
      }
      .brand {
        font-weight: 700;
        font-size: 1.25rem;
        margin: 0;
        color: var(--ts-text);
        text-decoration: none;
        min-height: 44px;
        display: inline-flex;
        align-items: center;
      }
      .car {
        display: flex;
        align-items: center;
        gap: 8px;
      }
      .spacer {
        flex: 1;
      }
      .sections {
        max-width: 1100px;
        margin: 0 auto;
        padding: 0 16px 8px;
      }
      details.menu {
        position: relative;
      }
      details.menu summary {
        min-height: 44px;
        display: inline-flex;
        align-items: center;
        padding: 0 12px;
        border-radius: 10px;
        border: 1px solid var(--ts-control-border);
        cursor: pointer;
      }
      details.menu ul {
        position: absolute;
        right: 0;
        z-index: 5;
        min-width: 220px;
        margin: 4px 0 0;
        padding: 8px;
        list-style: none;
        background: var(--ts-surface);
        border: 1px solid var(--ts-control-border);
        border-radius: 12px;
      }
      details.menu li a,
      details.menu li button {
        display: flex;
        align-items: center;
        width: 100%;
        min-height: 44px;
        padding: 0 8px;
        border: 0;
        border-radius: 8px;
        background: none;
        justify-content: flex-start;
      }
      details.menu form {
        margin: 0;
      }
      main {
        max-width: 1100px;
        margin: 0 auto;
        padding: 16px;
      }
      main:focus {
        outline: none;
      }
      .tabbar {
        display: none;
      }
      dialog.sheet {
        position: fixed;
        inset: auto 0 0;
        width: 100%;
        max-width: 560px;
        max-height: 85vh;
        margin: auto auto 0;
        padding: 0;
        border: 0;
        border-radius: 16px 16px 0 0;
        overflow-y: auto;
        background: var(--ts-surface);
        color: var(--ts-text);
      }
      dialog.sheet::backdrop {
        background: rgb(0 0 0 / 45%);
      }
      .sheet-body {
        padding: 8px 16px calc(16px + env(safe-area-inset-bottom));
      }
      .sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .sheet-head h2 {
        margin: 0;
        font-size: 1.125rem;
      }
      .sheet .car {
        margin: 8px 0;
      }
      .sheet ul {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .sheet li a,
      .sheet li button {
        display: flex;
        align-items: center;
        width: 100%;
        min-height: 48px;
        padding: 0 8px;
        border: 0;
        border-radius: 8px;
        background: none;
        justify-content: flex-start;
      }
      .sheet form {
        margin: 0;
      }
      @media (max-width: ${unsafeCSS(PHONE)}) {
        :host {
          --tabbar-height: 64px;
        }
        header {
          display: none;
        }
        main {
          padding-bottom: calc(var(--tabbar-height) + env(safe-area-inset-bottom) + 16px);
        }
        .tabbar {
          display: block;
          position: fixed;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 20;
          padding-bottom: env(safe-area-inset-bottom);
          background: var(--ts-surface);
          border-top: 1px solid color-mix(in srgb, var(--ts-text) 10%, transparent);
        }
        :host([typing]) .tabbar {
          display: none;
        }
        :host([typing]) main {
          padding-bottom: 16px;
        }
        .tabbar ul {
          display: flex;
          align-items: center;
          justify-content: flex-end;
          height: var(--tabbar-height);
          margin: 0;
          padding: 0 4px;
          list-style: none;
        }
        .tabbar li {
          flex: 1;
          display: flex;
          justify-content: center;
        }
        .tabbar a,
        .tabbar button {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          min-height: 48px;
          min-width: 48px;
          width: 100%;
          padding: 0;
          border: 0;
          border-radius: 12px;
          background: none;
          color: var(--ts-muted);
        }
        .pill {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          box-sizing: border-box;
          width: 64px;
          height: 32px;
          border: 1.5px solid transparent;
          border-radius: 16px;
        }
        .tabbar a[aria-current="page"],
        .tabbar button[aria-expanded="true"] {
          color: var(--ts-accent);
        }
        .tabbar a[aria-current="page"] .pill,
        .tabbar button[aria-expanded="true"] .pill {
          background: var(--ts-nav-active);
          border: 1.5px solid var(--ts-accent);
        }
      }
      .center {
        max-width: 560px;
        margin: 48px auto;
      }
    `,
  ];

  static override properties = {
    api: { attribute: false },
    state: { state: true },
    route: { state: true },
    announce: { state: true },
    flash: { state: true },
    liveFeed: { attribute: false },
    menuOpen: { state: true },
    typing: { type: Boolean, reflect: true },
  };

  declare api: Api | null;
  declare state: BootState;
  declare route: Route;
  declare announce: string;
  /** Result of the action that led here (e.g. "La charge a été supprimée."). */
  declare flash: string;
  /** Live updates (WebSocket, polling fallback). Tests replace it. */
  declare liveFeed: ((onChange: (vehicle: number | null) => void) => Feed) | null;

  /** The mobile menu panel is open. */
  declare menuOpen: boolean;
  /** A text field has focus: on a phone the keyboard is up, so the bottom bar hides. */
  declare typing: boolean;

  private feed: Feed | null = null;

  constructor() {
    super();
    this.api = null;
    this.state = { kind: "loading" };
    this.route = parseRoute(location.pathname, location.search);
    this.announce = "";
    this.flash = "";
    this.liveFeed = (onChange) => new LiveFeed({ onChange });
    this.menuOpen = false;
    this.typing = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    addEventListener("popstate", this.onPopState);
    addEventListener("click", this.onClick);
    this.addEventListener("ts-navigate", this.onNavigate);
    this.addEventListener("ts-title", this.onTitle);
    this.addEventListener("ts-auth-required", this.onAuthRequired);
    this.addEventListener("ts-signed-in", this.onSignedIn);
    this.addEventListener("focusin", this.onFocusIn);
    this.addEventListener("focusout", this.onFocusOut);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("popstate", this.onPopState);
    removeEventListener("click", this.onClick);
    this.removeEventListener("ts-navigate", this.onNavigate);
    this.removeEventListener("ts-title", this.onTitle);
    this.removeEventListener("ts-auth-required", this.onAuthRequired);
    this.removeEventListener("ts-signed-in", this.onSignedIn);
    this.removeEventListener("focusin", this.onFocusIn);
    this.removeEventListener("focusout", this.onFocusOut);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.feed?.stop();
    this.feed = null;
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("api") && this.api !== null) void this.start();
  }

  async start() {
    const api = this.api;
    if (api === null) return;
    this.state = { kind: "loading" };
    this.state = await boot(api);
    if (this.state.kind === "ready") {
      this.landing(this.state);
      this.startLive();
    }
  }

  private startLive() {
    if (this.feed !== null || this.liveFeed === null) return;
    this.feed = this.liveFeed((vehicle) => {
      void this.liveRefresh(vehicle);
    });
    this.feed.start();
    document.addEventListener("visibilitychange", this.onVisible);
  }

  /** Back to a visible tab: one quiet refresh, since polling paused while hidden. */
  private readonly onVisible = () => {
    if (!document.hidden) void this.liveRefresh(null);
  };

  /** Ask the current screen to update in place (no loading state, focus and scroll kept). */
  async liveRefresh(vehicle: number | null): Promise<void> {
    if (this.state.kind !== "ready") return;
    const shown = this.vehicleOf(this.route);
    if (vehicle !== null && shown !== null && shown !== vehicle) return;
    const screen = this.shadowRoot?.querySelector("main > :not(.flash)");
    if (screen && "refresh" in screen && typeof screen.refresh === "function") {
      await (screen as Refreshable).refresh({ quiet: true });
    }
  }

  /** A single car goes straight to its overview, like the console. */
  private landing(state: Extract<BootState, { kind: "ready" }>) {
    const only = state.vehicles.length === 1 ? state.vehicles[0] : undefined;
    if (this.route.name === "home" && only !== undefined) this.go(href({ name: "overview", vehicle: only.id }), true);
  }

  go(target: string, replace = false, flash = "") {
    this.closeMenu();
    this.flash = flash;
    if (replace) history.replaceState(null, "", target);
    else history.pushState(null, "", target);
    this.route = parseRoute(location.pathname, location.search);
    if (!replace) {
      scrollTo({ top: 0 });
      void this.updateComplete.then(() => {
        this.shadowRoot?.querySelector<HTMLElement>("main")?.focus();
      });
    }
  }

  private readonly onPopState = () => {
    this.flash = "";
    this.route = parseRoute(location.pathname, location.search);
  };

  private readonly onClick = (event: MouseEvent) => {
    if (this.state.kind !== "ready") return;
    const target = clickTarget(event, location.origin);
    if (target === null) return;
    event.preventDefault();
    this.go(target);
  };

  private readonly onNavigate = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail = event.detail as NavigateDetail;
    if (typeof detail === "string") {
      this.go(detail);
      return;
    }
    if (typeof detail.href !== "string") return;
    if (detail.reload === true && this.api !== null) {
      // The car list changed (a car was deleted): boot again, then show the message.
      history.pushState(null, "", detail.href);
      this.route = parseRoute(location.pathname, location.search);
      void this.start().then(() => {
        this.flash = detail.flash ?? "";
      });
      return;
    }
    this.go(detail.href, false, detail.flash ?? "");
  };

  private readonly onTitle = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    document.title = `${event.detail} · Tailsa`;
    this.announce = event.detail;
  };

  private readonly onFocusIn = (event: FocusEvent) => {
    this.typing = isTextEntry(event.composedPath()[0] as Element | undefined);
  };

  private readonly onFocusOut = () => {
    this.typing = false;
  };

  private readonly onAuthRequired = () => {
    this.feed?.stop();
    this.feed = null;
    this.state = { kind: "login" };
  };

  /** Signed in, or first sign-in finished: boot again, staying on the requested page. */
  private readonly onSignedIn = () => {
    void this.start();
  };

  private readonly onSignOut = async () => {
    try {
      await this.api?.signOut();
    } catch {
      // Signed out or not, the login screen is the right place now.
    }
    this.closeMenu();
    this.onAuthRequired();
  };

  override render() {
    return html`
      <a class="skip-link" href="#contenu" @click=${this.skipToMain}>Aller au contenu</a>
      <header>${this.header()}</header>
      <main id="contenu" tabindex="-1">
        ${this.flash === "" ? nothing : html`<p class="flash notice" role="status">${this.flash}</p>`}${this.body()}
      </main>
      ${this.tabbar()}
      <p class="visually-hidden" role="status" aria-live="polite">${this.announce}</p>
    `;
  }

  private vehicleOf(route: Route): number | null {
    return "vehicle" in route ? route.vehicle : null;
  }

  /** The sections of the shown car: tabs in the header, icons in the bottom bar. */
  private sections(vehicle: number | null): Section[] {
    if (vehicle === null) return [];
    const name = this.route.name;
    return [
      { label: "Vue d'ensemble", icon: "gauge", href: href({ name: "overview", vehicle }), current: name === "overview" },
      {
        label: "Trajets",
        icon: "route",
        href: href(listRoute("drives", vehicle)),
        current: name === "drives" || name === "drive" || name === "suspects",
      },
      {
        label: "Charges",
        icon: "plug-zap",
        href: href(listRoute("charges", vehicle)),
        current: name === "charges" || name === "charge" || name === "charge-new",
      },
      {
        label: "Statistiques",
        icon: "chart-column",
        href: href({ name: "stats", vehicle, period: "month", count: 12 }),
        current: name === "stats",
      },
    ];
  }

  /** Account and admin links: the menu at the user's name, or the mobile menu panel. */
  private menuItems(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null): TemplateResult {
    return html`${state.vehicles.length > 1 ? html`<li><a href="/app/">Flotte</a></li>` : nothing}
      <li><a href=${href({ name: "connection", vehicle })}>Connexion Tesla</a></li>
      <li><a href=${href({ name: "settings" })}>Réglages</a></li>
      <li><a href=${href({ name: "system" })}>Système</a></li>
      <li><a href=${href({ name: "security" })}>Sécurité</a></li>
      ${CONSOLE_LINKS.filter((link) => state.me.admin || !link.admin).map(
        (link) => html`<li><a href=${link.path}>${link.label} (console)</a></li>`,
      )}
      <li><a href=${vehicle === null ? "/" : `/v/${String(vehicle)}`}>Console classique</a></li>
      <li><button type="button" @click=${this.onSignOut}>Se déconnecter</button></li>`;
  }

  private header(): TemplateResult {
    const state = this.state;
    const brand = html`<a class="brand" href="/app/">Tailsa</a>`;
    if (state.kind !== "ready") return html`<div class="bar">${brand}</div>`;
    const vehicle = this.vehicleOf(this.route);
    const sections = this.sections(vehicle);
    return html`<div class="bar">
        ${brand}
        ${state.vehicles.length > 1 ? this.carPicker(state, vehicle, "car") : nothing}
        <span class="spacer"></span>
        <details class="menu">
          <summary>${state.me.username}</summary>
          <ul>
            ${this.menuItems(state, vehicle)}
          </ul>
        </details>
      </div>
      ${sections.length > 0
        ? html`<div class="sections"><ts-tabs label="Sections" .items=${sections}></ts-tabs></div>`
        : nothing}`;
  }

  /* eslint-disable lit-a11y/click-events-have-key-events -- the dialog click is a tap on its
     backdrop; the keyboard closes it with Escape (native to <dialog>) or the Fermer button. */
  /** Phones: the sections as icons and a Menu button with the header's other content. */
  private tabbar(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state.kind !== "ready") return nothing;
    const vehicle = this.vehicleOf(this.route);
    return html`<nav class="tabbar" aria-label="Sections">
        <ul>
          ${this.sections(vehicle).map(
            (item) => html`<li>
              <a href=${item.href} aria-label=${item.label} aria-current=${item.current ? "page" : nothing}
                ><span class="pill">${icon(item.icon, item.current)}</span></a
              >
            </li>`,
          )}
          <li>
            <button
              type="button"
              class="menu-button"
              aria-label="Menu"
              aria-expanded=${this.menuOpen ? "true" : "false"}
              aria-controls="mobile-menu"
              @click=${this.openMenu}
            >
              <span class="pill">${icon("menu", this.menuOpen)}</span>
            </button>
          </li>
        </ul>
      </nav>
      <dialog id="mobile-menu" class="sheet" aria-label="Menu" @click=${this.onSheetClick} @close=${this.onSheetClose}>
        <div class="sheet-body">
          <div class="sheet-head">
            <h2>Menu</h2>
            <button type="button" @click=${this.closeMenu}>Fermer</button>
          </div>
          ${state.vehicles.length > 1 ? this.carPicker(state, vehicle, "car-menu") : nothing}
          <ul>
            ${this.menuItems(state, vehicle)}
          </ul>
        </div>
      </dialog>`;
  }

  /* eslint-enable lit-a11y/click-events-have-key-events */

  private dialog(): HTMLDialogElement | null {
    return this.shadowRoot?.querySelector<HTMLDialogElement>("dialog#mobile-menu") ?? null;
  }

  private readonly openMenu = () => {
    const dialog = this.dialog();
    if (dialog === null || dialog.open) return;
    dialog.showModal();
    this.menuOpen = true;
  };

  private readonly closeMenu = () => {
    const dialog = this.dialog();
    if (dialog?.open === true) dialog.close();
  };

  /** A tap on the backdrop lands on the dialog itself, not on its content. */
  private readonly onSheetClick = (event: MouseEvent) => {
    if (event.target === event.currentTarget) this.closeMenu();
  };

  /** Closed by Escape, a tap outside, Fermer or a link: focus goes back to Menu. */
  private readonly onSheetClose = () => {
    this.menuOpen = false;
    this.shadowRoot?.querySelector<HTMLButtonElement>("button.menu-button")?.focus();
  };

  private carPicker(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null, id: string) {
    return html`<div class="car">
      <label for=${id}>Voiture</label>
      <select id=${id} @change=${this.onPickCar}>
        ${vehicle === null ? html`<option value="" selected>Toutes (flotte)</option>` : nothing}
        ${state.vehicles.map(
          (car) => html`<option value=${String(car.id)} ?selected=${car.id === vehicle}>${car.name ?? `Voiture ${String(car.id)}`}</option>`,
        )}
      </select>
    </div>`;
  }

  private readonly onPickCar = (event: Event) => {
    if (!(event.target instanceof HTMLSelectElement)) return;
    const id = Number(event.target.value);
    if (!Number.isInteger(id) || id <= 0) return;
    const route = this.route;
    // Keep the same section when switching car; details belong to one car, so go to its list.
    const next: Route =
      route.name === "drives" || route.name === "drive"
        ? listRoute("drives", id)
        : route.name === "charges" || route.name === "charge"
          ? listRoute("charges", id)
          : route.name === "stats"
            ? { ...route, vehicle: id }
            : { name: "overview", vehicle: id };
    this.go(href(next));
  };

  private body(): TemplateResult {
    const state = this.state;
    switch (state.kind) {
      case "loading":
        return html`<p class="center" role="status">Chargement…</p>`;
      case "login":
        return html`<screen-login .api=${this.api}></screen-login>`;
      case "setup":
        return html`<screen-setup .api=${this.api} .session=${state.session}></screen-setup>`;
      case "incompatible":
        return html`<div class="center card" role="alert">
          <h1>Mise à jour nécessaire</h1>
          <p>${state.message}</p>
          <p><button type="button" class="primary" @click=${this.reload}>Recharger la page</button></p>
        </div>`;
      case "error":
        return html`<div class="center card" role="alert">
          <h1>Tailsa ne peut pas démarrer</h1>
          <p>${state.message}</p>
          <p><button type="button" class="primary" @click=${this.retry}>Réessayer</button></p>
        </div>`;
      case "ready":
        return this.screen(state);
    }
  }

  private screen(state: Extract<BootState, { kind: "ready" }>): TemplateResult {
    const route = this.route;
    const api = this.api;
    switch (route.name) {
      case "home":
        return html`<screen-fleet .api=${api} .vehicles=${state.vehicles}></screen-fleet>`;
      case "overview":
        return html`<screen-overview .api=${api} .vehicle=${route.vehicle}></screen-overview>`;
      case "drives":
      case "charges":
        return html`<screen-list .api=${api} .route=${route}></screen-list>`;
      case "drive":
        return html`<screen-drive .api=${api} .me=${state.me} .vehicle=${route.vehicle} .drive=${route.id}></screen-drive>`;
      case "suspects":
        return html`<screen-suspects .api=${api} .vehicle=${route.vehicle}></screen-suspects>`;
      case "charge-new":
        return html`<screen-charge-new .api=${api} .vehicle=${route.vehicle}></screen-charge-new>`;
      case "settings":
        return html`<screen-settings .api=${api} .vehicles=${state.vehicles}></screen-settings>`;
      case "system":
        return html`<screen-system .api=${api}></screen-system>`;
      case "security":
        return html`<screen-security .api=${api}></screen-security>`;
      case "connection":
        return html`<screen-connection .api=${api} .vehicle=${route.vehicle}></screen-connection>`;
      case "charge":
        return html`<screen-charge .api=${api} .vehicle=${route.vehicle} .charge=${route.id}></screen-charge>`;
      case "stats":
        return html`<screen-stats .api=${api} .route=${route}></screen-stats>`;
      case "missing":
        return html`<div class="center card">
          <h1>Page introuvable</h1>
          <p>Cette adresse ne correspond à aucune page de Tailsa.</p>
          <p><a class="button" href="/app/">Retour à l'accueil</a></p>
        </div>`;
    }
  }

  private readonly reload = () => {
    location.reload();
  };

  private readonly retry = () => {
    void this.start();
  };

  private readonly skipToMain = (event: Event): void => {
    event.preventDefault();
    this.shadowRoot?.querySelector<HTMLElement>("main")?.focus();
  };
}

customElements.define("tailsa-app", TailsaApp);

declare global {
  interface HTMLElementTagNameMap {
    "tailsa-app": TailsaApp;
  }
}
