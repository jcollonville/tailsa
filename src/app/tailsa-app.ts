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
import "../screens/screen-install.js";
import "../screens/screen-login.js";
import "../screens/screen-users.js";
import "../screens/screen-setup.js";
import "../screens/screen-overview.js";
import "../screens/screen-profile.js";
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
import { LiveFeed, type ConnectionStatus } from "./live.js";
import { href, listRoute, parseRoute, type Route } from "./routes.js";

/** Shell connection banner: quiet until the live channel stays down past the grace timeout. */
type LinkState = "ok" | "down" | "restored";

/** Wait this long without a live channel before showing the connection error. */
export const CONNECTION_ERROR_GRACE_MS = 10_000;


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
  reconnect?(): void;
}

/** `ts-navigate` detail: a path, or a path with a message to show on the next screen. */
type NavigateDetail = string | { href: string; flash?: string; reload?: boolean };

interface Refreshable extends HTMLElement {
  refresh(options?: RefreshOptions): Promise<void>;
}

/** "modely" → "Model Y": the server's model code, for the bar until the overview names the car. */
export function modelName(code: string | null | undefined): string {
  if (typeof code !== "string" || code === "") return "";
  const known: Record<string, string> = { model3: "Model 3", modely: "Model Y", models: "Model S", modelx: "Model X", cybertruck: "Cybertruck" };
  return known[code.toLowerCase()] ?? code;
}

/** First letter of the user name, for the account avatar. */
function initial(name: string): string {
  return Array.from(name.trim())[0] ?? "?";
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
        --bar-height: 64px;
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
        /* The surface colour, as the system bar above it (theme_color). */
        background: color-mix(in srgb, var(--ts-surface) 86%, transparent);
        -webkit-backdrop-filter: saturate(180%) blur(20px);
        backdrop-filter: saturate(180%) blur(20px);
        border-bottom: 1px solid transparent;
      }
      :host([scrolled]) header,
      :host([scrolled]) .mobilebar {
        border-bottom-color: var(--ts-hairline);
      }
      .bar {
        display: flex;
        align-items: center;
        gap: var(--ts-space-2) var(--ts-space-4);
        max-width: var(--ts-content);
        margin: 0 auto;
        padding: 0 var(--ts-gutter);
        min-height: 64px;
      }
      .brand {
        flex: none;
        margin: 0;
        color: var(--ts-text);
        text-decoration: none;
        min-height: 44px;
        display: inline-flex;
        align-items: center;
        gap: 10px;
        font-size: 1.0625rem;
        font-weight: 650;
        letter-spacing: -0.02em;
      }
      .brand:hover {
        text-decoration: none;
      }
      .mark {
        display: inline-block;
        width: 26px;
        height: 26px;
        border-radius: 9px;
        background:
          linear-gradient(white, white) 50% 62% / 4px 10px no-repeat,
          linear-gradient(white, white) 50% 30% / 12px 4px no-repeat,
          linear-gradient(140deg, var(--ts-accent) 20%, var(--ts-charge) 120%);
        box-shadow: 0 4px 12px color-mix(in srgb, var(--ts-accent) 35%, transparent);
      }
      .bar ts-tabs {
        flex: 1;
        min-width: 0;
        display: flex;
        justify-content: center;
      }
      .car {
        position: relative;
        display: flex;
        align-items: center;
        min-width: 0;
      }
      .car select {
        min-width: 0;
        max-width: 14rem;
        min-height: 40px;
        padding: 0 36px 0 16px;
        border-color: transparent;
        border-radius: var(--ts-radius-pill);
        background-color: var(--ts-surface-2);
        font-size: var(--ts-text-sm);
        font-weight: 600;
        text-overflow: ellipsis;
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
        gap: 8px;
        padding: 0 10px 0 4px;
        border-radius: var(--ts-radius-pill);
        cursor: pointer;
        font-size: var(--ts-text-sm);
        font-weight: 550;
      }
      details.menu summary::-webkit-details-marker,
      details.menu > summary::after {
        display: none;
      }
      details.menu summary:hover,
      details.menu[open] summary {
        background: var(--ts-surface-2);
      }
      .avatar {
        display: inline-grid;
        place-items: center;
        width: 34px;
        height: 34px;
        border-radius: 50%;
        background: var(--ts-nav-active);
        color: var(--ts-nav-ink);
        font-size: var(--ts-text-sm);
        font-weight: 650;
        text-transform: uppercase;
        text-decoration: none;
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
      details.menu li button {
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
        box-shadow: none;
      }
      details.menu li a:hover,
      details.menu li button:hover {
        background: var(--ts-surface-2);
      }
      details.menu li a[aria-current="page"] {
        background: var(--ts-nav-active);
        color: var(--ts-nav-ink);
      }
      .menu-list li button.sign-out {
        color: var(--ts-danger);
      }
      main {
        max-width: var(--ts-content);
        margin: 0 auto;
        padding: var(--ts-space-4) var(--ts-gutter) var(--ts-space-7);
      }
      main:focus {
        outline: none;
      }
      .back {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        min-height: 44px;
        margin: calc(-1 * var(--ts-space-2)) 0 var(--ts-space-2) -10px;
        padding: 0 14px 0 4px;
        border-radius: var(--ts-radius-pill);
        color: var(--ts-muted);
        font-size: var(--ts-text-sm);
        font-weight: 550;
        text-decoration: none;
      }
      .back:hover {
        background: var(--ts-surface-2);
        color: var(--ts-text);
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
        background: var(--ts-charge-soft);
        color: var(--ts-text);
        font-weight: 500;
      }
      .mobilebar,
      .tabbar {
        display: none;
      }
      .link-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        margin: var(--ts-space-2) var(--ts-gutter) 0;
        padding: 10px 10px 10px 16px;
        border-radius: var(--ts-radius);
        background: var(--ts-dc-soft);
        color: var(--ts-text);
        font-size: var(--ts-text-sm);
        font-weight: 550;
      }
      .link-banner.ok {
        background: var(--ts-charge-soft);
      }
      .link-banner .copy {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .link-banner .sub {
        font-weight: 400;
        color: var(--ts-muted);
      }
      .link-banner button {
        flex: none;
        min-height: 36px;
        padding: 0 14px;
        background: var(--ts-surface);
      }
      @media (max-width: 899.98px) {
        .bar ts-tabs {
          display: none;
        }
        .sections {
          display: block;
          max-width: var(--ts-content);
          margin: 0 auto;
          padding: 0 var(--ts-gutter) 10px;
        }
      }
      @media (max-width: ${unsafeCSS(PHONE)}) {
        header,
        .back {
          display: none;
        }
        .mobilebar {
          display: block;
          padding-top: env(safe-area-inset-top);
        }
        .mobilebar .bar {
          min-height: 56px;
          gap: var(--ts-space-2);
          padding: 0 max(8px, env(safe-area-inset-right)) 0 max(8px, env(safe-area-inset-left));
        }
        .mobilebar .brand {
          padding-left: 8px;
        }
        .mobilebar .lead {
          flex: 1;
          min-width: 0;
          display: flex;
          align-items: center;
          gap: 4px;
        }
        .mobilebar .up {
          flex: none;
          color: var(--ts-text);
        }
        .mobilebar .up svg {
          width: 24px;
          height: 24px;
        }
        .mobilebar .car-title {
          position: relative;
          flex: 1;
          min-width: 0;
          padding: 4px 8px;
          border-radius: var(--ts-radius-sm);
        }
        .mobilebar .car-title.switch:focus-within {
          outline: 3px solid var(--ts-focus);
        }
        .mobilebar .title {
          display: flex;
          align-items: center;
          gap: 4px;
          margin: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: var(--ts-text-base);
          font-weight: 650;
          letter-spacing: -0.01em;
          line-height: 1.25;
        }
        .mobilebar .chevron svg {
          width: 16px;
          height: 16px;
          color: var(--ts-muted);
        }
        .mobilebar .updated {
          margin: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
          font-size: var(--ts-text-xs);
          color: var(--ts-muted);
          line-height: 1.3;
        }
        /* The native select covers the name: the system picker opens on tap. */
        .mobilebar select.overlay {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          min-height: 0;
          opacity: 0;
          cursor: pointer;
        }
        .mobilebar .car select {
          max-width: 10rem;
          min-height: 36px;
        }
        .mobilebar .avatar {
          width: 36px;
          height: 36px;
          margin: 4px;
        }
        main {
          padding-top: var(--ts-space-2);
          padding-bottom: calc(var(--bar-height) + env(safe-area-inset-bottom) + 24px);
        }
        .tabbar {
          display: block;
          position: fixed;
          left: 0;
          right: 0;
          bottom: 0;
          z-index: 20;
          padding-bottom: env(safe-area-inset-bottom);
          background: color-mix(in srgb, var(--ts-surface) 86%, transparent);
          -webkit-backdrop-filter: saturate(180%) blur(20px);
          backdrop-filter: saturate(180%) blur(20px);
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
          align-items: stretch;
          height: var(--bar-height);
          margin: 0 auto;
          max-width: 520px;
          padding: 6px 6px 4px;
          list-style: none;
        }
        .tabbar li {
          flex: 1;
          display: flex;
          justify-content: center;
          min-width: 0;
        }
        .tabbar a {
          display: inline-flex;
          flex-direction: column;
          align-items: center;
          justify-content: center;
          gap: 3px;
          min-height: 48px;
          width: 100%;
          padding: 0;
          border-radius: 14px;
          color: var(--ts-muted);
          font-size: 0.6875rem;
          font-weight: 550;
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
          border-radius: var(--ts-radius-pill);
        }
        .pill svg {
          width: 22px;
          height: 22px;
        }
        .tabbar a[aria-current="page"] {
          color: var(--ts-text);
        }
        .tabbar a[aria-current="page"] .pill {
          background: var(--ts-nav-active);
          color: var(--ts-nav-ink);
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
    link: { state: true },
    typing: { type: Boolean, reflect: true },
    scrolled: { type: Boolean, reflect: true },
  };

  declare api: Api | null;
  declare state: BootState;
  declare route: Route;
  declare announce: string;
  /** Result of the action that led here (e.g. "The charge has been deleted."). */
  declare flash: string;
  /** Live updates (WebSocket, polling fallback). Tests replace it. */
  declare liveFeed:
    | ((onChange: (vehicle: number | null) => void, onStatus?: (status: ConnectionStatus) => void) => Feed)
    | null;

  /** Connection banner: ok (hidden), down (retrying), restored (brief). */
  declare link: LinkState;
  /** A text field has focus: on a phone the keyboard is up, so the bottom bar hides. */
  declare typing: boolean;
  /** The page has scrolled: the bars get their hairline and the compact title shows. */
  declare scrolled: boolean;

  private feed: Feed | null = null;
  private graceTimer: ReturnType<typeof setTimeout> | null = null;
  private restoredTimer: ReturnType<typeof setTimeout> | null = null;
  /** Last list address per car and kind (`drives:1` → `/v/1/drives?from=…`), so back keeps filters. */
  private readonly lastList = new Map<string, string>();
  /** Shown title, from the screen's `ts-title` (mobile top bar). */
  private pageTitle = "";
  /** Smaller line under the title, from `ts-subtitle` (overview update time). */
  private pageSubtitle = "";
  /** Name and model of each car, as its overview last described it (the bar shows them). */
  private carTitles = new Map<number, { name: string; model: string }>();

  constructor() {
    super();
    new LocaleController(this);
    applyThemePreference();
    this.api = null;
    this.state = { kind: "loading" };
    this.route = parseRoute(location.pathname, location.search);
    this.announce = "";
    this.flash = "";
    this.liveFeed = (onChange, onStatus) =>
      new LiveFeed(onStatus !== undefined ? { onChange, onStatus } : { onChange });
    this.link = "ok";
    this.typing = false;
    this.scrolled = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    // Number the entry Tailsa starts on, so "back" knows whether an earlier Tailsa page exists.
    if (depthOf(history.state) === null) history.replaceState({ ...asRecord(history.state), tsDepth: 0 }, "");
    addEventListener("popstate", this.onPopState);
    addEventListener("keydown", this.onKey);
    addEventListener("click", this.onClick);
    addEventListener("scroll", this.onScroll, { passive: true });
    this.addEventListener("ts-navigate", this.onNavigate);
    this.addEventListener("ts-title", this.onTitle);
    this.addEventListener("ts-subtitle", this.onSubtitle);
    this.addEventListener("ts-car", this.onCar);
    this.addEventListener("ts-auth-required", this.onAuthRequired);
    this.addEventListener("ts-signed-in", this.onSignedIn);
    this.addEventListener("ts-sign-out", this.onSignOut);
    this.addEventListener("focusin", this.onFocusIn);
    this.addEventListener("focusout", this.onFocusOut);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("popstate", this.onPopState);
    removeEventListener("keydown", this.onKey);
    removeEventListener("click", this.onClick);
    removeEventListener("scroll", this.onScroll);
    this.removeEventListener("ts-navigate", this.onNavigate);
    this.removeEventListener("ts-title", this.onTitle);
    this.removeEventListener("ts-subtitle", this.onSubtitle);
    this.removeEventListener("ts-car", this.onCar);
    this.removeEventListener("ts-auth-required", this.onAuthRequired);
    this.removeEventListener("ts-signed-in", this.onSignedIn);
    this.removeEventListener("ts-sign-out", this.onSignOut);
    this.removeEventListener("focusin", this.onFocusIn);
    this.removeEventListener("focusout", this.onFocusOut);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.feed?.stop();
    this.feed = null;
    this.clearLinkTimers();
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
    this.feed = this.liveFeed(
      (vehicle) => {
        void this.liveRefresh(vehicle);
      },
      (status) => {
        this.onLiveStatus(status);
      },
    );
    this.feed.start();
    document.addEventListener("visibilitychange", this.onVisible);
  }

  private clearLinkTimers(): void {
    if (this.graceTimer !== null) clearTimeout(this.graceTimer);
    if (this.restoredTimer !== null) clearTimeout(this.restoredTimer);
    this.graceTimer = this.restoredTimer = null;
  }

  private onLiveStatus(status: ConnectionStatus) {
    if (status === "online") {
      if (this.graceTimer !== null) {
        clearTimeout(this.graceTimer);
        this.graceTimer = null;
      }
      if (this.link === "down") {
        this.link = "restored";
        if (this.restoredTimer !== null) clearTimeout(this.restoredTimer);
        this.restoredTimer = setTimeout(() => {
          this.restoredTimer = null;
          this.link = "ok";
        }, 2000);
      } else {
        this.link = "ok";
      }
      return;
    }
    if (this.restoredTimer !== null) {
      clearTimeout(this.restoredTimer);
      this.restoredTimer = null;
    }
    if (this.link === "restored") this.link = "ok";
    if (this.link === "down" || this.graceTimer !== null) return;
    this.graceTimer = setTimeout(() => {
      this.graceTimer = null;
      this.link = "down";
    }, CONNECTION_ERROR_GRACE_MS);
  }

  private readonly onRetryLink = () => {
    if (this.graceTimer !== null) {
      clearTimeout(this.graceTimer);
      this.graceTimer = null;
    }
    this.link = "down";
    this.feed?.reconnect?.();
    void this.liveRefresh(null);
  };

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

  private readonly onScroll = () => {
    const scrolled = scrollY > 40;
    if (scrolled !== this.scrolled) this.scrolled = scrolled;
  };

  private readonly onTitle = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    document.title = `${event.detail} · Tailsa`;
    this.pageTitle = event.detail;
    this.pageSubtitle = "";
    this.announce = event.detail;
  };

  private readonly onCar = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail = event.detail as { id?: unknown; name?: unknown; model?: unknown };
    if (typeof detail.id !== "number" || typeof detail.name !== "string" || typeof detail.model !== "string") return;
    this.carTitles.set(detail.id, { name: detail.name, model: detail.model });
    this.requestUpdate();
  };

  private readonly onSubtitle = (event: Event) => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== "string") return;
    this.pageSubtitle = event.detail;
    this.requestUpdate();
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

  private readonly onSignOut = () => {
    void this.signOut();
  };

  private async signOut() {
    try {
      await this.api?.signOut();
    } catch {
      // Signed out or not, the login screen is the right place now.
    }
    this.onAuthRequired();
  }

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
      ${this.linkBanner()}
      <main id="contenu" tabindex="-1">
        ${this.crumb()}${this.flash === "" ? nothing : html`<p class="flash notice" role="status">${this.flash}</p>`}${this.body()}
      </main>
      ${this.tabbar()}
      <p class="visually-hidden" role="status" aria-live="polite">${this.announce}</p>
    `;
  }

  private linkBanner(): TemplateResult | typeof nothing {
    if (this.state.kind !== "ready" || this.link === "ok") return nothing;
    if (this.link === "restored") {
      return html`<div class="link-banner ok" role="status">${t("connection.restored")}</div>`;
    }
    return html`<div class="link-banner" role="alert">
      <div class="copy">
        <span>${t("connection.offline")}</span>
        <span class="sub">${t("connection.retrying")}</span>
      </div>
      <button type="button" @click=${this.onRetryLink}>${t("connection.retry")}</button>
    </div>`;
  }

  private vehicleOf(route: Route): number | null {
    return "vehicle" in route ? route.vehicle : null;
  }

  /** Car used for section tabs when the route has none (profile / settings / fleet). */
  private navVehicle(state: Extract<BootState, { kind: "ready" }>): number | null {
    const fromRoute = this.vehicleOf(this.route);
    if (fromRoute !== null) return fromRoute;
    const last = state.me.last_vehicle;
    if (typeof last === "number" && state.vehicles.some((car) => car.id === last)) return last;
    return state.vehicles[0]?.id ?? null;
  }

  private profileCurrent(): boolean {
    const name = this.route.name;
    return (
      name === "profile" ||
      name === "settings" ||
      name === "system" ||
      name === "users" ||
      name === "connection" ||
      name === "home"
    );
  }

  /** The sections of the shown car: tabs in the header, icons in the bottom bar. */
  private sections(vehicle: number | null, withProfile = false): Section[] {
    if (vehicle === null) {
      return withProfile
        ? [{ label: t("nav.profile"), icon: "circle-user", href: href({ name: "profile" }), current: this.profileCurrent() }]
        : [];
    }
    const name = this.route.name;
    const items: Section[] = [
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
    if (withProfile) {
      items.push({
        label: t("nav.profile"),
        icon: "circle-user",
        href: href({ name: "profile" }),
        current: this.profileCurrent(),
      });
    }
    return items;
  }

  /** Account and admin links: the menu at the user's name, or the mobile menu panel. */
  private menuItems(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null): TemplateResult {
    const name = this.route.name;
    const item = (target: string, label: string, current: boolean) =>
      html`<li><a href=${target} aria-current=${current ? "page" : nothing}>${label}</a></li>`;
    return html`${item(href({ name: "profile" }), t("nav.myProfile"), name === "profile")}
      ${state.vehicles.length > 1 ? item("/", t("nav.fleet"), name === "home") : nothing}
      ${item(href({ name: "connection", vehicle }), t("nav.connection"), name === "connection")}
      ${item(href({ name: "settings" }), t("nav.settings"), name === "settings")}
      ${state.me.admin ? item(href({ name: "users" }), t("nav.users"), name === "users") : nothing}
      ${state.me.admin ? item(href({ name: "system" }), t("nav.system"), name === "system") : nothing}
      <li class="sep" role="presentation"></li>
      <li><button type="button" class="sign-out" @click=${this.onSignOut}>${t("nav.signOut")}</button></li>`;
  }

  private header(): TemplateResult {
    const state = this.state;
    const brand = html`<a class="brand" href="/" aria-label=${t("nav.home")}><span class="mark" aria-hidden="true"></span>Tailsa</a>`;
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
            <span class="avatar" aria-hidden="true">${initial(state.me.username)}</span><span>${state.me.username}</span
            ><span class="chevron">${icon("chevron-down")}</span>
          </summary>
          <ul class="menu-list">
            ${this.menuItems(state, vehicle)}
          </ul>
        </details>
      </div>
      ${sections.length > 0 ? html`<div class="sections">${tabs("row")}</div>` : nothing}`;
  }

  /**
   * Phones: back, then the car shown (name and model; a car switcher when there are several) or,
   * away from a car, the page title; the account button on the right.
   */
  private mobileBar(): TemplateResult {
    const state = this.state;
    const ready = state.kind === "ready";
    const parent = ready ? this.parent() : null;
    const vehicle = this.vehicleOf(this.route);
    const back =
      parent !== null
        ? html`<a class="button icon-button up" href=${parent.href} aria-label=${t("nav.backTo", t(parent.label))} @click=${this.onBack}
            >${icon("chevron-left")}</a
          >`
        : nothing;
    let title: TemplateResult;
    if (!ready) {
      title = html`<span class="brand"><span class="mark" aria-hidden="true"></span>Tailsa</span>`;
    } else if (vehicle !== null) {
      const car = state.vehicles.find((item) => item.id === vehicle);
      const name = this.carTitles.get(vehicle)?.name ?? car?.name ?? t("nav.carN", vehicle);
      const model = this.carTitles.get(vehicle)?.model ?? modelName(car?.model);
      const several = state.vehicles.length > 1;
      title = html`<div class=${several ? "car-title switch" : "car-title"}>
        <p class="title">${name}${several ? html`<span class="chevron" aria-hidden="true">${icon("chevron-down")}</span>` : nothing}</p>
        ${model !== "" ? html`<p class="updated">${model}</p>` : nothing}
        ${several
          ? html`<select class="overlay" aria-label=${t("nav.car")} @change=${this.onPickCar}>
              ${state.vehicles.map(
                (item) => html`<option value=${String(item.id)} ?selected=${item.id === vehicle}>${item.name ?? t("nav.carN", item.id)}</option>`,
              )}
            </select>`
          : nothing}
      </div>`;
    } else if (parent === null && this.route.name === "home") {
      title = html`<a class="brand" href="/" aria-label=${t("nav.home")}><span class="mark" aria-hidden="true"></span>Tailsa</a>`;
    } else {
      title = html`<div class="car-title" aria-hidden="true">
        <p class="title">${this.pageTitle}</p>
        ${this.pageSubtitle !== "" ? html`<p class="updated">${this.pageSubtitle}</p>` : nothing}
      </div>`;
    }
    return html`<div class="mobilebar">
      <div class="bar">
        <div class="lead">${back}${title}</div>
        ${ready
          ? html`<a class="avatar" href=${href({ name: "profile" })} aria-label=${t("nav.account", state.me.username)}
              aria-current=${this.profileCurrent() ? "page" : nothing}>${initial(state.me.username)}</a
            >`
          : nothing}
      </div>
    </div>`;
  }

  /** Phones: the four sections of the shown car (the account sits in the top bar). */
  private tabbar(): TemplateResult | typeof nothing {
    const state = this.state;
    if (state.kind !== "ready") return nothing;
    const vehicle = this.navVehicle(state);
    const items = this.sections(vehicle);
    if (items.length === 0) return nothing;
    return html`<nav class="tabbar" aria-label=${t("nav.sections")}>
      <ul>
        ${items.map(
          (item) => html`<li>
            <a href=${item.href} aria-label=${item.label} aria-current=${item.current ? "page" : nothing}
              ><span class="pill">${icon(item.icon, item.current)}</span
              ><span class="label" aria-hidden="true">${item.short ?? item.label}</span></a
            >
          </li>`,
        )}
      </ul>
    </nav>`;
  }

  private carPicker(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null, id: string) {
    return html`<div class="car">
      <label class="visually-hidden" for=${id}>${t("nav.car")}</label>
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
      case "install":
        return html`<screen-install .api=${this.api} .needs=${state.needs}></screen-install>`;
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
      case "profile":
        return html`<screen-profile .api=${api} .me=${state.me} .vehicles=${state.vehicles}></screen-profile>`;
      case "settings":
        return html`<screen-settings .api=${api} .vehicles=${state.vehicles}></screen-settings>`;
      case "system":
        return html`<screen-system .api=${api}></screen-system>`;
      case "users":
        return html`<screen-users .api=${api} .vehicles=${state.vehicles}></screen-users>`;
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
