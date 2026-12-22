import { LitElement, css, html, nothing, unsafeCSS, type TemplateResult } from "lit";
import { AuthRequiredError, ApiError, isGatewayError, totpRequired, type Api } from "../api/client.js";
import { icon, type IconName } from "../components/icons.js";
import "../components/ts-tabs.js";
import "../components/update-toast.js";
import { loader } from "../components/loader.js";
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
import "../screens/screen-location.js";
import "../screens/screen-controls.js";
import "../screens/screen-tyres.js";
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
import { applyTextSizePreference } from "./text-size-preference.js";
import { boot, type BootState } from "./boot.js";
import { clickTarget } from "./navigation.js";
import { attachSink, forgetReads } from "../screens/reads.js";
import { CacheStore, browserBackend } from "../lib/cache-store.js";
import { hydrateReads, loadBoot, readsSink, saveBoot, scopeOf, wipe, type BootSnapshot, type DeviceReads } from "./cache.js";
import { link } from "./link.js";
import { prefetchBase } from "./prefetch.js";
import { withFreshReads } from "./fresh.js";
import { clearCarImages } from "./car-images.js";
import { modelName } from "../lib/describe.js";
import { LiveFeed, type ConnectionStatus } from "./live.js";
import { href, listRoute, parseRoute, type Route } from "./routes.js";
import { applyUiUpdate, UiUpdateMonitor } from "./ui-update.js";

/** A probe of the server that gets no answer in this time counts as failed. */
const PROBE_TIMEOUT_MS = 8_000;
/** While the app is shown, ask the server now and then: screens that do not re-read (a finished
 * trip or charge) would otherwise never notice that it stopped answering. */
const HEARTBEAT_MS = 30_000;
/** Retry of a failed start: 5 s, then doubling to 30 s. */
const START_RETRY_MS = [5_000, 10_000, 20_000, 30_000] as const;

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

interface Pushable extends HTMLElement {
  applyLive(fields: Record<string, unknown>): void;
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
      /* Bars and connection banner stay together at the top. */
      .top {
        position: sticky;
        top: 0;
        z-index: 20;
      }
      header,
      .mobilebar {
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
      .mobilebar {
        display: none;
      }
      .compat-banner {
        margin: var(--ts-space-2) var(--ts-gutter) 0;
        padding: 10px 16px;
        border-radius: var(--ts-radius);
        background: var(--ts-dc-soft);
        color: var(--ts-text);
        font-size: var(--ts-text-sm);
      }
      /* Under the top bar, so the bar keeps the notch inset; the sides keep theirs. */
      .link-banner {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 10px;
        min-height: 32px;
        padding: 4px max(var(--ts-gutter), env(safe-area-inset-right)) 4px max(var(--ts-gutter), env(safe-area-inset-left));
        border-bottom: 1px solid var(--ts-hairline);
        background: var(--ts-surface-2);
        color: var(--ts-text);
        font-size: var(--ts-text-sm);
        font-weight: 550;
      }
      .link-banner.ok {
        background: var(--ts-charge-soft);
      }
      .link-banner.failed {
        justify-content: space-between;
        border-bottom-color: transparent;
        background: var(--ts-danger);
        color: var(--ts-on-danger);
      }
      .link-banner .copy {
        display: grid;
        gap: 2px;
        min-width: 0;
      }
      .link-banner .sub {
        font-weight: 400;
      }
      .link-banner button {
        flex: none;
        min-height: 36px;
        padding: 0 14px;
        background: var(--ts-surface);
        color: var(--ts-text);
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
          padding-bottom: calc(env(safe-area-inset-bottom) + 32px);
        }
      }
      @media (max-width: 359.98px) {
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
    cache: { attribute: false },
    typing: { type: Boolean, reflect: true },
    scrolled: { type: Boolean, reflect: true },
    updateAvailable: { state: true },
  };

  declare api: Api | null;
  declare state: BootState;
  declare route: Route;
  declare announce: string;
  /** Result of the action that led here (e.g. "The charge has been deleted."). */
  declare flash: string;
  /** Live updates (WebSocket, polling fallback). Tests replace it. */
  declare liveFeed:
    | ((
        onChange: (vehicle: number | null) => void,
        onStatus?: (status: ConnectionStatus) => void,
        onMessage?: (vehicle: number, fields: Record<string, unknown>) => void,
      ) => Feed)
    | null;

  /** Last known state kept on the device (`null`: no persistent cache). Tests replace it. */
  declare cache: CacheStore | null;
  /** A text field has focus: on a phone the keyboard is up, so the bottom bar hides. */
  declare typing: boolean;
  /** The page has scrolled: the bars get their hairline and the compact title shows. */
  declare scrolled: boolean;
  /** A newer web build is deployed: the persistent reload toast is shown. */
  declare updateAvailable: boolean;

  private feed: Feed | null = null;
  /** The first start has reached the server (a cached start is not booted yet). */
  private booted = false;
  /** A start that reads the cache or the server; an older one that ends later is ignored. */
  private bootRun = 0;
  private bootFailures = 0;
  private bootRetry: ReturnType<typeof setTimeout> | null = null;
  private cacheLoaded = false;
  private deviceReads: DeviceReads | null = null;
  /** The live socket is open (its status says so), not merely being tried. */
  private socketOpen = false;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private offLink: (() => void) | null = null;
  private offReach: (() => void) | null = null;
  private reachApi: Api | null = null;
  private uiUpdates: UiUpdateMonitor | null = null;
  private offUiUpdates: (() => void) | null = null;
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
    applyTextSizePreference();
    this.api = null;
    this.state = { kind: "loading" };
    this.route = parseRoute(location.pathname, location.search);
    this.announce = "";
    this.flash = "";
    this.liveFeed = (onChange, onStatus, onMessage) =>
      new LiveFeed({
        onChange,
        ...(onStatus !== undefined ? { onStatus } : {}),
        ...(onMessage !== undefined ? { onMessage } : {}),
      });
    this.cache = (() => {
      const backend = browserBackend();
      return backend === null ? null : new CacheStore(backend, { pinned: ["boot"] });
    })();
    this.typing = false;
    this.scrolled = false;
    this.updateAvailable = false;
  }

  override connectedCallback() {
    super.connectedCallback();
    // Number the entry Tailsa starts on, so "back" knows whether an earlier Tailsa page exists.
    if (depthOf(history.state) === null) history.replaceState({ ...asRecord(history.state), tsDepth: 0 }, "");
    addEventListener("popstate", this.onPopState);
    addEventListener("keydown", this.onKey);
    addEventListener("click", this.onClick);
    addEventListener("scroll", this.onScroll, { passive: true });
    addEventListener("online", this.onOnline);
    addEventListener("offline", this.onOffline);
    addEventListener("pagehide", this.onPageHide);
    this.offLink ??= link.subscribe(() => {
      this.requestUpdate();
      this.watchLink();
    });
    this.addEventListener("ts-navigate", this.onNavigate);
    this.addEventListener("ts-title", this.onTitle);
    this.addEventListener("ts-subtitle", this.onSubtitle);
    this.addEventListener("ts-car", this.onCar);
    this.addEventListener("ts-reconnect", this.onReconnect);
    this.addEventListener("ts-auth-required", this.onAuthRequired);
    this.addEventListener("ts-signed-in", this.onSignedIn);
    this.addEventListener("ts-sign-out", this.onSignOut);
    this.addEventListener("focusin", this.onFocusIn);
    this.addEventListener("focusout", this.onFocusOut);
    this.startUiUpdates();
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("popstate", this.onPopState);
    removeEventListener("keydown", this.onKey);
    removeEventListener("click", this.onClick);
    removeEventListener("scroll", this.onScroll);
    removeEventListener("online", this.onOnline);
    removeEventListener("offline", this.onOffline);
    removeEventListener("pagehide", this.onPageHide);
    this.offLink?.();
    this.offLink = null;
    this.offReach?.();
    this.offReach = this.reachApi = null;
    this.removeEventListener("ts-navigate", this.onNavigate);
    this.removeEventListener("ts-title", this.onTitle);
    this.removeEventListener("ts-subtitle", this.onSubtitle);
    this.removeEventListener("ts-car", this.onCar);
    this.removeEventListener("ts-reconnect", this.onReconnect);
    this.removeEventListener("ts-auth-required", this.onAuthRequired);
    this.removeEventListener("ts-signed-in", this.onSignedIn);
    this.removeEventListener("ts-sign-out", this.onSignOut);
    this.removeEventListener("focusin", this.onFocusIn);
    this.removeEventListener("focusout", this.onFocusOut);
    document.removeEventListener("visibilitychange", this.onVisible);
    this.stopUiUpdates();
    this.feed?.stop();
    this.stopHeartbeat();
    this.feed = null;
    this.clearBootRetry();
    this.bootRun += 1;
    void this.deviceReads?.flush();
    link.end();
  }

  override willUpdate(changed: Map<string, unknown>) {
    if (changed.has("api") && this.api !== null) {
      this.watchReach(this.api);
      void this.start();
    }
    if (changed.has("route")) {
      const route = this.route;
      if (route.name === "drives" || route.name === "charges") {
        this.lastList.set(`${route.name}:${String(route.vehicle)}`, location.pathname + location.search);
      }
    }
  }

  /** Follows the requests of this API: did the server answer? */
  private watchReach(api: Api): void {
    if (this.reachApi === api) return;
    this.offReach?.();
    this.reachApi = api;
    this.offReach = api.reachability.subscribe(this.onReach);
  }

  async start() {
    const api = this.api;
    if (api === null) return;
    const run = ++this.bootRun;
    this.clearBootRetry();
    link.begin();
    const cache = this.cache;
    if (this.state.kind !== "ready") {
      this.state = { kind: "loading" };
      // The last known state, if any, is shown at once; the server is asked behind it.
      const cached = cache === null ? null : await this.openCache(cache, api);
      if (run !== this.bootRun) return;
      if (cached !== null) {
        this.state = { kind: "ready", ...cached };
        this.landing(this.state);
      }
    }
    const next = await boot(api);
    if (run !== this.bootRun) return;
    await this.settleBoot(run, api, next, cache);
  }

  /** Loads the device cache once, then gives back the last boot answer and refills the screens' reads. */
  private async openCache(cache: CacheStore, api: Api): Promise<BootSnapshot | null> {
    if (!this.cacheLoaded) {
      await cache.load();
      this.cacheLoaded = true;
    }
    this.deviceReads ??= readsSink(cache);
    attachSink(api, this.deviceReads);
    const snapshot = loadBoot(cache);
    if (snapshot !== null) hydrateReads(cache, api);
    return snapshot;
  }

  private async settleBoot(run: number, api: Api, next: BootState, cache: CacheStore | null): Promise<void> {
    switch (next.kind) {
      case "ready": {
        link.report("rest", true);
        const wasShown = this.state.kind === "ready";
        if (cache !== null) {
          // Another account than the one cached: nothing of it may show, so the screens start over.
          const other = cache.scope !== null && cache.scope !== scopeOf(next.me);
          if (other) void clearCarImages();
          if (other) {
            forgetReads(api);
            this.state = { kind: "loading" };
          }
          await saveBoot(cache, next);
          if (run !== this.bootRun) return;
          if (other) await this.updateComplete;
        }
        const firstBoot = !this.booted;
        this.booted = true;
        this.bootFailures = 0;
        this.state = next;
        this.landing(next);
        this.startLive();
        // What the screens read while the server was out of reach is old: read it again, quietly.
        if (firstBoot && wasShown) void this.liveRefresh(null, true);
        // Base pages (trips, charges, stats) are read ahead so they open offline even if never visited.
        if (firstBoot && cache !== null) void prefetchBase(api, next.vehicles.map((car) => car.id));
        return;
      }
      case "login":
        if (cache !== null) await wipe(cache, api);
        else forgetReads(api);
        void clearCarImages();
        link.end();
        this.state = next;
        return;
      case "error":
        if (this.state.kind === "ready") {
          // The cached app stays; the banner tells, and the start is retried in the background.
          link.report("rest", false);
          this.scheduleBootRetry();
        } else {
          link.end();
          this.state = next;
        }
        return;
      default:
        link.end();
        this.state = next;
    }
  }

  private scheduleBootRetry(): void {
    const delay = START_RETRY_MS[Math.min(this.bootFailures, START_RETRY_MS.length - 1)] ?? 30_000;
    this.bootFailures += 1;
    this.clearBootRetry();
    this.bootRetry = setTimeout(() => {
      this.bootRetry = null;
      void this.start();
    }, delay);
  }

  private clearBootRetry(): void {
    if (this.bootRetry !== null) clearTimeout(this.bootRetry);
    this.bootRetry = null;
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
      (vehicle, fields) => {
        this.liveMessage(vehicle, fields);
      },
    );
    this.feed.start();
    document.addEventListener("visibilitychange", this.onVisible);
    this.heartbeat ??= setInterval(() => {
      if (!document.hidden && this.booted) void this.probe();
    }, HEARTBEAT_MS);
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) clearInterval(this.heartbeat);
    this.heartbeat = null;
  }

  /** The socket opened or dropped. A drop asks the server directly: reachable over REST is still connected. */
  private onLiveStatus(status: ConnectionStatus) {
    const open = status === "online";
    const dropped = this.socketOpen && !open;
    this.socketOpen = open;
    link.report("socket", open);
    // A socket that opens again is not proof that reads work: ask the server.
    if (dropped || (open && !link.connected)) void this.probe();
  }

  /** One cheap request, to know whether the server answers; a socket that claims to be open but is not gets re-opened. */
  private async probe(): Promise<void> {
    const api = this.api;
    if (api === null) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const answered = await Promise.race([
      api.info().then(
        () => true,
        (error: unknown) => error instanceof AuthRequiredError || (error instanceof ApiError && !isGatewayError(error.status)),
      ),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => {
          resolve(false);
        }, PROBE_TIMEOUT_MS);
      }),
    ]);
    clearTimeout(timer);
    if (this.api !== api) return;
    link.report("rest", answered);
    if (!answered && this.socketOpen) this.feed?.reconnect?.();
  }

  /** Every REST request says whether the server answered. */
  private readonly onReach = (ok: boolean) => {
    link.report("rest", ok);
    // Requests fail while the socket says it is open: it may be dead without having noticed.
    if (!ok && this.socketOpen) this.feed?.reconnect?.();
  };

  /** « Retry » on the banner (or the network coming back): try the server again now. */
  private readonly onRetryLink = () => {
    if (!this.booted) {
      void this.start();
      return;
    }
    this.feed?.reconnect?.();
    void this.probe();
    void this.liveRefresh(null);
  };

  /** The device lost its network: the server cannot be reached, whatever the socket says. */
  private readonly onOffline = () => {
    link.report("rest", false);
    link.report("socket", false);
  };

  private readonly onOnline = () => {
    if (!this.booted || !this.socketOpen) this.onRetryLink();
  };

  /** Back to a visible tab: one quiet refresh, since polling paused while hidden. */
  private readonly onVisible = () => {
    if (document.hidden) {
      // Last chance to save what was read: a backgrounded page may be dropped without notice.
      void this.deviceReads?.flush();
      return;
    }
    void this.liveRefresh(null);
    if (!this.booted) return;
    if (!this.socketOpen) this.feed?.reconnect?.();
    void this.probe();
  };

  /** A pushed message for the car on screen is shown at once; the re-read follows, throttled. */
  private liveMessage(vehicle: number, fields: Record<string, unknown>): void {
    if (this.state.kind !== "ready" || this.vehicleOf(this.route) !== vehicle) return;
    const screen = this.shadowRoot?.querySelector("main > :not(.flash):not(.back)");
    if (screen && "applyLive" in screen && typeof screen.applyLive === "function") {
      (screen as Pushable).applyLive(fields);
    }
  }

  /** Ask the current screen to update in place (no loading state, focus and scroll kept). */
  private linkWasConnected = link.connected;
  /** The link dropped since it was last connected: the next connection is a reconnect. */
  private linkLost = false;
  /** The link has been connected at least once since the start. */
  private linkSeen = false;

  /**
   * The link went from not connected to connected: the shown screen reads all its data again from
   * the server, and the base pages are read ahead again.
   */
  private watchLink(): void {
    const connected = link.connected;
    if (connected === this.linkWasConnected) return;
    this.linkWasConnected = connected;
    if (!connected) {
      // The first connection after the start is not a reconnect: the start reads everything itself.
      if (this.linkSeen) this.linkLost = true;
      return;
    }
    this.linkSeen = true;
    if (!this.linkLost) return;
    this.linkLost = false;
    if (!this.booted || this.state.kind !== "ready") return;
    void this.liveRefresh(null, true);
    if (this.api !== null) {
      const state = this.state;
      void prefetchBase(this.api, state.vehicles.map((car) => car.id));
    }
  }

  async liveRefresh(vehicle: number | null, full = false): Promise<void> {
    if (this.state.kind !== "ready") return;
    const shown = this.vehicleOf(this.route);
    if (vehicle !== null && shown !== null && shown !== vehicle) return;
    const screen = this.shadowRoot?.querySelector("main > :not(.flash):not(.back)");
    if (screen && "refresh" in screen && typeof screen.refresh === "function") {
      if (full) await withFreshReads(() => (screen as Refreshable).refresh({ quiet: true, full: true }));
      else await (screen as Refreshable).refresh({ quiet: true });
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

  /** A pull-to-refresh on a screen: open the live connection again, whatever state it is in. */
  private readonly onReconnect = () => {
    if (!this.booted) void this.start();
    this.feed?.reconnect?.();
  };

  private readonly onPageHide = () => {
    void this.deviceReads?.flush();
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
    // Sign-out or lost session: what the screens remembered, in memory and on the device, must not
    // show to the next user.
    if (this.api !== null) {
      if (this.cache !== null) void wipe(this.cache, this.api);
      else forgetReads(this.api);
      void clearCarImages();
    }
    this.feed?.stop();
    this.stopHeartbeat();
    this.feed = null;
    this.bootRun += 1;
    this.booted = false;
    this.socketOpen = false;
    this.clearBootRetry();
    link.end();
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
      <div class="top">
        <header>${this.header()}</header>
        ${this.mobileBar()}
        ${this.linkBanner()}
      </div>
      ${this.compatBanner()}
      <main id="contenu" tabindex="-1">
        ${this.crumb()}${this.flash === "" ? nothing : html`<p class="flash notice" role="status">${this.flash}</p>`}${this.body()}
      </main>
      <p class="visually-hidden" role="status" aria-live="polite">${this.announce}</p>
      <ts-update-toast .open=${this.updateAvailable} @ts-update-reload=${this.onReloadUi}></ts-update-toast>
    `;
  }

  /** Production only: look for a newer static build without touching the logger. */
  private startUiUpdates(): void {
    if (!import.meta.env.PROD || this.uiUpdates !== null) return;
    const monitor = new UiUpdateMonitor();
    this.uiUpdates = monitor;
    this.offUiUpdates = monitor.subscribe((available) => {
      this.updateAvailable = available;
    });
    monitor.start();
  }

  private stopUiUpdates(): void {
    this.offUiUpdates?.();
    this.offUiUpdates = null;
    this.uiUpdates?.stop();
    this.uiUpdates = null;
  }

  private readonly onReloadUi = () => {
    void applyUiUpdate();
  };

  /** Logger older than the API minor this build needs: informs, never blocks. */
  private compatBanner(): TemplateResult | typeof nothing {
    const warning = this.state.kind === "ready" ? this.state.warning : undefined;
    return warning === undefined ? nothing : html`<p class="compat-banner" role="status">${warning}</p>`;
  }

  /**
   * The server connection, small, under the top bar (which keeps the notch inset): « Reconnecting »
   * while it is being established or re-established, red with a retry button once it failed
   * (after the grace timeout; retries go on behind it), « restored » for a moment after.
   */
  private linkBanner(): TemplateResult | typeof nothing {
    if (this.state.kind !== "ready" && this.state.kind !== "setup") return nothing;
    if (link.restored) return html`<div class="link-banner ok" role="status">${t("connection.restored")}</div>`;
    if (link.phase === "connecting") {
      return html`<div class="link-banner connecting" role="status" aria-live="polite">${t("connection.connecting")}</div>`;
    }
    if (link.phase === "failed") {
      return html`<div class="link-banner failed" role="alert">
        <div class="copy">
          <span>${t("connection.offline")}</span>
          <span class="sub">${t("connection.retrying")}</span>
        </div>
        <button type="button" @click=${this.onRetryLink}>${t("connection.retry")}</button>
      </div>`;
    }
    return nothing;
  }

  private vehicleOf(route: Route): number | null {
    return "vehicle" in route ? route.vehicle : null;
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
      { label: t("nav.overview"), short: t("nav.overviewShort"), icon: "gauge", href: href({ name: "overview", vehicle }), current: name === "overview" || name === "location" || name === "controls" || name === "tyres" },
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
        return loader(t("boot.loading"));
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
      case "location":
        return html`<screen-location .api=${api} .vehicle=${route.vehicle}></screen-location>`;
      case "controls":
        return html`<screen-controls .api=${api} .vehicle=${route.vehicle}></screen-controls>`;
      case "tyres":
        return html`<screen-tyres .api=${api} .vehicle=${route.vehicle}></screen-tyres>`;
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
