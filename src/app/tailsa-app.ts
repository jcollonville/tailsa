import { LitElement, css, html, nothing, unsafeCSS, type TemplateResult } from "lit";
import { totpRequired, type Api } from "../api/client.js";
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
import { LocaleController, t } from "../i18n/i18n.js";
import { parentOf, type Parent } from "./back.js";
import { applyThemePreference } from "./theme-preference.js";
import { boot, type BootState } from "./boot.js";
import { clickTarget } from "./navigation.js";
import { LiveFeed } from "./live.js";
import { href, listRoute, parseRoute, type Route } from "./routes.js";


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
  /** Shorter caption under the icon in the bottom bar. */
  short?: string;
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
        min-height: 100dvh;
        background: var(--ts-bg);
      }
      .skip-link {
        position: absolute;
        left: 8px;
        top: -100px;
        z-index: 40;
        padding: 12px 16px;
        background: var(--ts-surface);
        border-radius: var(--ts-radius-sm);
        box-shadow: var(--ts-shadow-2);
      }
      .skip-link:focus {
        top: 8px;
      }
      header,
      .mobilebar {
        position: sticky;
        top: 0;
        z-index: 20;
        background: color-mix(in srgb, var(--ts-surface) 82%, transparent);
        -webkit-backdrop-filter: saturate(180%) blur(16px);
        backdrop-filter: saturate(180%) blur(16px);
        border-bottom: 1px solid var(--ts-hairline);
      }
      .bar {
        display: flex;
        align-items: center;
        gap: var(--ts-space-2) var(--ts-space-4);
        max-width: var(--ts-content);
        margin: 0 auto;
        padding: 0 var(--ts-gutter);
        min-height: 60px;
      }
      .brand {
        flex: none;
        margin: 0;
        color: var(--ts-text);
        text-decoration: none;
        min-height: 44px;
        display: inline-flex;
        align-items: center;
        font-size: 1.0625rem;
        font-weight: 600;
        letter-spacing: 0.32em;
        text-transform: uppercase;
      }
      .brand:hover {
        text-decoration: none;
      }
      .bar ts-tabs {
        flex: 1;
        min-width: 0;
        display: flex;
        justify-content: center;
      }
      .car {
        display: flex;
        align-items: center;
        gap: var(--ts-space-2);
      }
      .car label {
        font-size: var(--ts-text-sm);
        color: var(--ts-muted);
      }
      .car select {
        min-width: 0;
        max-width: 16rem;
        min-height: 40px;
        border-color: transparent;
        border-radius: var(--ts-radius-pill);
        background-color: var(--ts-surface-2);
        font-size: var(--ts-text-sm);
        font-weight: 500;
      }
      .car select:hover {
        border-color: var(--ts-control-border);
      }
      .spacer {
        flex: 1;
      }
      .sections {
        display: none;
      }
      details.menu {
        position: relative;
        flex: none;
      }
      details.menu summary {
        list-style: none;
        min-height: 44px;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 0 10px 0 6px;
        border-radius: var(--ts-radius-pill);
        cursor: pointer;
        font-size: var(--ts-text-sm);
        font-weight: 500;
      }
      details.menu summary::-webkit-details-marker,
      details.menu > summary::after {
        display: none;
      }
      details.menu summary:hover,
      details.menu[open] summary {
        background: var(--ts-surface-2);
      }
      details.menu summary svg {
        width: 20px;
        height: 20px;
      }
      details.menu summary .chevron svg {
        width: 16px;
        height: 16px;
      }
      details.menu ul {
        position: absolute;
        right: 0;
        z-index: 30;
        min-width: 240px;
        margin: 8px 0 0;
        padding: 6px;
        list-style: none;
        background: var(--ts-surface);
        border: 1px solid var(--ts-hairline);
        border-radius: var(--ts-radius);
        box-shadow: var(--ts-shadow-2);
      }
      .menu-list li.sep {
        margin: 6px 4px;
        border-top: 1px solid var(--ts-hairline);
      }
      details.menu li a,
      details.menu li button,
      .sheet li a,
      .sheet li button {
        display: flex;
        align-items: center;
        width: 100%;
        min-height: 44px;
        padding: 0 12px;
        border: 0;
        border-radius: var(--ts-radius-sm);
        background: none;
        color: var(--ts-text);
        justify-content: flex-start;
        font-size: var(--ts-text-sm);
        font-weight: 500;
        text-decoration: none;
      }
      details.menu li a:hover,
      details.menu li button:hover,
      .sheet li a:hover,
      .sheet li button:hover {
        background: var(--ts-surface-2);
      }
      details.menu li a[aria-current="page"],
      .sheet li a[aria-current="page"] {
        background: var(--ts-nav-active);
        color: var(--ts-accent);
        box-shadow: inset 3px 0 0 var(--ts-accent);
      }
      .menu-list li button.sign-out {
        color: var(--ts-danger);
      }
      main {
        max-width: var(--ts-content);
        margin: 0 auto;
        padding: var(--ts-space-5) var(--ts-gutter) var(--ts-space-7);
      }
      main:focus {
        outline: none;
      }
      .back {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        min-height: 44px;
        margin: calc(-1 * var(--ts-space-3)) 0 var(--ts-space-2) -10px;
        padding: 0 12px 0 4px;
        border-radius: var(--ts-radius-pill);
        color: var(--ts-text);
        font-size: var(--ts-text-sm);
        font-weight: 500;
        text-decoration: none;
      }
      .back:hover {
        background: var(--ts-surface-2);
        text-decoration: none;
      }
      .back svg {
        width: 20px;
        height: 20px;
      }
      .flash {
        margin: 0 0 var(--ts-space-4);
        padding: var(--ts-space-3) var(--ts-space-4);
        border-radius: var(--ts-radius);
        border: 1px solid var(--ts-hairline);
        border-left: 4px solid var(--ts-success);
        background: var(--ts-surface);
      }
      .mobilebar,
      .tabbar {
        display: none;
      }
      dialog.sheet {
        position: fixed;
        inset: auto 0 0;
        width: 100%;
        max-width: 560px;
        max-height: 85vh;
        max-height: 85dvh;
        margin: auto auto 0;
        padding: 0;
        border: 0;
        border-radius: var(--ts-radius-lg) var(--ts-radius-lg) 0 0;
        overflow-y: auto;
        background: var(--ts-surface);
        color: var(--ts-text);
        box-shadow: var(--ts-shadow-2);
      }
      dialog.sheet::backdrop {
        background: rgb(0 0 0 / 45%);
      }
      .sheet-body {
        padding: 8px 16px calc(16px + env(safe-area-inset-bottom));
      }
      .sheet-body::before {
        content: "";
        display: block;
        width: 36px;
        height: 4px;
        margin: 0 auto 8px;
        border-radius: 2px;
        background: var(--ts-control-border);
      }
      .sheet-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }
      .sheet-head h2 {
        margin: 0;
        font-size: var(--ts-text-lg);
      }
      .sheet .who {
        margin: 0 0 8px;
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
      }
      .sheet .car {
        margin: 8px 0 12px;
      }
      .sheet .car select {
        flex: 1;
        max-width: none;
      }
      .sheet ul {
        margin: 0;
        padding: 0;
        list-style: none;
      }
      .sheet li a,
      .sheet li button {
        min-height: 48px;
        font-size: var(--ts-text-base);
      }
      @media (max-width: 899.98px) {
        .bar ts-tabs {
          display: none;
        }
        .sections {
          display: block;
          max-width: var(--ts-content);
          margin: 0 auto;
          padding: 0 var(--ts-gutter) 8px;
        }
      }
      @media (max-width: ${unsafeCSS(PHONE)}) {
        :host {
          --tabbar-height: 64px;
        }
        header {
          display: none;
        }
        .mobilebar {
          display: block;
          padding-top: env(safe-area-inset-top);
        }
        .mobilebar .bar {
          min-height: 52px;
        }
        .mobilebar .title {
          flex: 1;
          min-width: 0;
          margin: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: var(--ts-text-base);
          font-weight: 600;
          text-align: right;
          color: var(--ts-muted);
        }
        main {
          padding-top: var(--ts-space-4);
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
          background: color-mix(in srgb, var(--ts-surface) 88%, transparent);
          -webkit-backdrop-filter: saturate(180%) blur(16px);
          backdrop-filter: saturate(180%) blur(16px);
          border-top: 1px solid var(--ts-hairline);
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
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 2px;
          min-height: 48px;
          min-width: 48px;
          width: 100%;
          padding: 0;
          border: 0;
          border-radius: 12px;
          background: none;
          color: var(--ts-muted);
          font-size: 0.6875rem;
          font-weight: 500;
          text-decoration: none;
        }
        .tabbar .label {
          max-width: 100%;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .pill {
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 56px;
          height: 30px;
        }
        .tabbar a[aria-current="page"],
        .tabbar button[aria-expanded="true"] {
          color: var(--ts-accent);
        }
      }
      @media (max-width: 359.98px) {
        .tabbar .label {
          display: none;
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
  /** Result of the action that led here (e.g. "The charge has been deleted."). */
  declare flash: string;
  /** Live updates (WebSocket, polling fallback). Tests replace it. */
  declare liveFeed: ((onChange: (vehicle: number | null) => void) => Feed) | null;

  /** The mobile menu panel is open. */
  declare menuOpen: boolean;
  /** A text field has focus: on a phone the keyboard is up, so the bottom bar hides. */
  declare typing: boolean;

  private feed: Feed | null = null;
  /** Last list address per car and kind (`drives:1` → `/v/1/drives?from=…`), so back keeps filters. */
  private readonly lastList = new Map<string, string>();
  /** Shown title, from the screen's `ts-title` (mobile top bar). */
  private pageTitle = "";

  constructor() {
    super();
    new LocaleController(this);
    applyThemePreference();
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
    // Number the entry Tailsa starts on, so "back" knows whether an earlier Tailsa page exists.
    if (depthOf(history.state) === null) history.replaceState({ ...asRecord(history.state), tsDepth: 0 }, "");
    addEventListener("popstate", this.onPopState);
    addEventListener("keydown", this.onKey);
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
    removeEventListener("keydown", this.onKey);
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
    if (changed.has("route")) {
      const route = this.route;
      if (route.name === "drives" || route.name === "charges") {
        this.lastList.set(`${route.name}:${String(route.vehicle)}`, location.pathname + location.search);
      }
    }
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
    const screen = this.shadowRoot?.querySelector("main > :not(.flash):not(.back)");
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
    const depth = depthOf(history.state) ?? 0;
    if (replace) history.replaceState({ tsDepth: depth }, "", target);
    else history.pushState({ tsDepth: depth + 1, tsFrom: location.pathname }, "", target);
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
    this.closeMenu();
    this.route = parseRoute(location.pathname, location.search);
    void this.updateComplete.then(() => {
      this.shadowRoot?.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
    });
  };

  /** Where back leads from the shown page, or null on a top page. */
  private parent(): Parent | null {
    if (this.state.kind !== "ready") return null;
    return parentOf(this.route, this.state.vehicles.length, this.lastList);
  }

  /**
   * Back always leads to the page its label names. When the previous entry is that page, it
   * goes back in history (scroll and filters kept, same as the system back); otherwise it
   * opens the parent page.
   */
  private readonly onBack = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    const parent = this.parent();
    if (parent === null) return;
    const from = asRecord(history.state)["tsFrom"];
    if ((depthOf(history.state) ?? 0) > 0 && from === new URL(parent.href, location.origin).pathname) history.back();
    else this.go(parent.href);
  };

  /** Escape closes the account menu and gives focus back to its button. */
  private readonly onKey = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    const menu = this.shadowRoot?.querySelector<HTMLDetailsElement>("details.menu");
    if (menu?.open !== true) return;
    menu.open = false;
    menu.querySelector("summary")?.focus();
  };

  private readonly onClick = (event: MouseEvent) => {
    // A click outside the open account menu closes it.
    const menu = this.shadowRoot?.querySelector<HTMLDetailsElement>("details.menu");
    if (menu?.open === true && !event.composedPath().includes(menu)) menu.open = false;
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
      history.pushState({ tsDepth: (depthOf(history.state) ?? 0) + 1, tsFrom: location.pathname }, "", detail.href);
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
    this.pageTitle = event.detail;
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
    this.state = { kind: "login", totp_required: true };
    void this.refreshLoginTotpFlag();
  };

  /** Prefer the server flag after logout; default stays required (older servers). */
  private async refreshLoginTotpFlag() {
    try {
      const session = await this.api?.session();
      if (session !== undefined && this.state.kind === "login") {
        this.state = { kind: "login", totp_required: totpRequired(session) };
      }
    } catch {
      // Keep the required default.
    }
  }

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

  private crumb(): TemplateResult | typeof nothing {
    const parent = this.parent();
    if (parent === null) return nothing;
    const label = t(parent.label);
    return html`<a class="back" href=${parent.href} aria-label=${t("nav.backTo", label)} @click=${this.onBack}
      >${icon("chevron-left")}<span>${label}</span></a
    >`;
  }

  override render() {
    return html`
      <a class="skip-link" href="#contenu" @click=${this.skipToMain}>${t("nav.skip")}</a>
      <header>${this.header()}</header>
      ${this.mobileBar()}
      <main id="contenu" tabindex="-1">
        ${this.crumb()}${this.flash === "" ? nothing : html`<p class="flash notice" role="status">${this.flash}</p>`}${this.body()}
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
      { label: t("nav.overview"), short: t("nav.overviewShort"), icon: "gauge", href: href({ name: "overview", vehicle }), current: name === "overview" },
      {
        label: t("nav.drives"),
        icon: "route",
        href: href(listRoute("drives", vehicle)),
        current: name === "drives" || name === "drive" || name === "suspects",
      },
      {
        label: t("nav.charges"),
        icon: "plug-zap",
        href: href(listRoute("charges", vehicle)),
        current: name === "charges" || name === "charge" || name === "charge-new",
      },
      {
        label: t("nav.stats"),
        icon: "chart-column",
        href: href({ name: "stats", vehicle, period: "month", count: 12 }),
        current: name === "stats",
      },
    ];
  }

  /** Account and admin links: the menu at the user's name, or the mobile menu panel. */
  private menuItems(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null): TemplateResult {
    const name = this.route.name;
    const item = (target: string, label: string, current: boolean) =>
      html`<li><a href=${target} aria-current=${current ? "page" : nothing}>${label}</a></li>`;
    return html`${state.vehicles.length > 1 ? item("/", t("nav.fleet"), name === "home") : nothing}
      ${item(href({ name: "connection", vehicle }), t("nav.connection"), name === "connection")}
      ${item(href({ name: "settings" }), t("nav.settings"), name === "settings")}
      ${item(href({ name: "system" }), t("nav.system"), name === "system")}
      ${item(href({ name: "security" }), t("nav.security"), name === "security")}
      <li class="sep" role="presentation"></li>
      <li><button type="button" class="sign-out" @click=${this.onSignOut}>${t("nav.signOut")}</button></li>`;
  }

  private header(): TemplateResult {
    const state = this.state;
    const brand = html`<a class="brand" href="/" aria-label=${t("nav.home")}>Tailsa</a>`;
    if (state.kind !== "ready") return html`<div class="bar">${brand}</div>`;
    const vehicle = this.vehicleOf(this.route);
    const sections = this.sections(vehicle);
    // Wide screens: the section tabs sit in the bar; narrower ones get them on a second row.
    const tabs = (cls: string) =>
      html`<ts-tabs class=${cls} label=${t("nav.sections")} .items=${sections}></ts-tabs>`;
    return html`<div class="bar">
        ${brand}
        ${sections.length > 0 ? tabs("inline") : html`<span class="spacer"></span>`}
        ${state.vehicles.length > 1 ? this.carPicker(state, vehicle, "car") : nothing}
        <details class="menu">
          <summary aria-label=${t("nav.account", state.me.username)}>
            ${icon("circle-user")}<span>${state.me.username}</span><span class="chevron">${icon("chevron-down")}</span>
          </summary>
          <ul class="menu-list">
            ${this.menuItems(state, vehicle)}
          </ul>
        </details>
      </div>
      ${sections.length > 0 ? html`<div class="sections">${tabs("row")}</div>` : nothing}`;
  }

  /** Phones: a slim top bar with the wordmark and the page title (the header is hidden). */
  private mobileBar(): TemplateResult {
    return html`<div class="mobilebar">
      <div class="bar">
        <a class="brand" href="/" aria-label=${t("nav.home")}>Tailsa</a>
        <p class="title" aria-hidden="true">${this.state.kind === "ready" ? this.pageTitle : ""}</p>
      </div>
    </div>`;
  }

  /* eslint-disable lit-a11y/click-events-have-key-events -- the dialog click is a tap on its
     backdrop; the keyboard closes it with Escape (native to <dialog>) or the Fermer button. */
  /** Phones: the sections as icons and a Menu button with the header's other content. */
  private tabbar(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state.kind !== "ready") return nothing;
    const vehicle = this.vehicleOf(this.route);
    return html`<nav class="tabbar" aria-label=${t("nav.sections")}>
        <ul>
          ${this.sections(vehicle).map(
            (item) => html`<li>
              <a href=${item.href} aria-label=${item.label} aria-current=${item.current ? "page" : nothing}
                ><span class="pill">${icon(item.icon, item.current)}</span
                ><span class="label" aria-hidden="true">${item.short ?? item.label}</span></a
              >
            </li>`,
          )}
          <li>
            <button
              type="button"
              class="menu-button"
              aria-label=${t("nav.menu")}
              aria-expanded=${this.menuOpen ? "true" : "false"}
              aria-controls="mobile-menu"
              @click=${this.openMenu}
            >
              <span class="pill">${icon("menu", this.menuOpen)}</span
              ><span class="label" aria-hidden="true">${t("nav.menu")}</span>
            </button>
          </li>
        </ul>
      </nav>
      <dialog id="mobile-menu" class="sheet" aria-label=${t("nav.menu")} @click=${this.onSheetClick} @close=${this.onSheetClose}>
        <div class="sheet-body">
          <div class="sheet-head">
            <h2>${t("nav.menu")}</h2>
            <button type="button" class="ghost" @click=${this.closeMenu}>${t("nav.close")}</button>
          </div>
          <p class="who">${state.me.username}</p>
          ${state.vehicles.length > 1 ? this.carPicker(state, vehicle, "car-menu") : nothing}
          <ul class="menu-list">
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
      <label for=${id}>${t("nav.car")}</label>
      <select id=${id} @change=${this.onPickCar}>
        ${vehicle === null ? html`<option value="" selected>${t("nav.allCars")}</option>` : nothing}
        ${state.vehicles.map(
          (car) => html`<option value=${String(car.id)} ?selected=${car.id === vehicle}>${car.name ?? t("nav.carN", car.id)}</option>`,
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
        return html`<p class="center" role="status">${t("boot.loading")}</p>`;
      case "login":
        return html`<screen-login .api=${this.api} .totpRequired=${state.totp_required}></screen-login>`;
      case "setup":
        return html`<screen-setup .api=${this.api} .session=${state.session}></screen-setup>`;
      case "incompatible":
        return html`<div class="center card" role="alert">
          <h1>${t("boot.updateTitle")}</h1>
          <p>${state.message}</p>
          <p><button type="button" class="primary" @click=${this.reload}>${t("boot.reload")}</button></p>
        </div>`;
      case "error":
        return html`<div class="center card" role="alert">
          <h1>${t("boot.errorTitle")}</h1>
          <p>${state.message}</p>
          <p><button type="button" class="primary" @click=${this.retry}>${t("boot.retry")}</button></p>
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
          <h1>${t("boot.missingTitle")}</h1>
          <p>${t("boot.missingText")}</p>
          <p><a class="button primary" href="/">${t("boot.home")}</a></p>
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

function asRecord(state: unknown): Record<string, unknown> {
  return typeof state === "object" && state !== null ? (state as Record<string, unknown>) : {};
}

/** Position of a history entry among Tailsa's own (0 = the first one loaded), or null. */
function depthOf(state: unknown): number | null {
  const depth = asRecord(state)["tsDepth"];
  return typeof depth === "number" && Number.isInteger(depth) && depth >= 0 ? depth : null;
}

customElements.define("tailsa-app", TailsaApp);

declare global {
  interface HTMLElementTagNameMap {
    "tailsa-app": TailsaApp;
  }
}
