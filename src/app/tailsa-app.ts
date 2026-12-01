import { LitElement, css, html, nothing, type TemplateResult } from "lit";
import type { Api } from "../api/client.js";
import "../components/ts-tabs.js";
import "../screens/screen-charge-new.js";
import "../screens/screen-charge.js";
import "../screens/screen-connection.js";
import "../screens/screen-drive.js";
import "../screens/screen-fleet.js";
import "../screens/screen-list.js";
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
  { label: "Sécurité", path: "/security", admin: false },
  { label: "Debug", path: "/debug", admin: true },
];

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
  };

  declare api: Api | null;
  declare state: BootState;
  declare route: Route;
  declare announce: string;
  /** Result of the action that led here (e.g. "La charge a été supprimée."). */
  declare flash: string;
  /** Live updates (WebSocket, polling fallback). Tests replace it. */
  declare liveFeed: ((onChange: (vehicle: number | null) => void) => Feed) | null;

  private feed: Feed | null = null;

  constructor() {
    super();
    this.api = null;
    this.state = { kind: "loading" };
    this.route = parseRoute(location.pathname, location.search);
    this.announce = "";
    this.flash = "";
    this.liveFeed = (onChange) => new LiveFeed({ onChange });
  }

  override connectedCallback() {
    super.connectedCallback();
    addEventListener("popstate", this.onPopState);
    addEventListener("click", this.onClick);
    this.addEventListener("ts-navigate", this.onNavigate);
    this.addEventListener("ts-title", this.onTitle);
    this.addEventListener("ts-auth-required", this.onAuthRequired);
  }

  override disconnectedCallback() {
    super.disconnectedCallback();
    removeEventListener("popstate", this.onPopState);
    removeEventListener("click", this.onClick);
    this.removeEventListener("ts-navigate", this.onNavigate);
    this.removeEventListener("ts-title", this.onTitle);
    this.removeEventListener("ts-auth-required", this.onAuthRequired);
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

  private readonly onAuthRequired = () => {
    this.state = { kind: "login" };
  };

  override render() {
    return html`
      <a class="skip-link" href="#contenu" @click=${this.skipToMain}>Aller au contenu</a>
      <header>${this.header()}</header>
      <main id="contenu" tabindex="-1">
        ${this.flash === "" ? nothing : html`<p class="flash notice" role="status">${this.flash}</p>`}${this.body()}
      </main>
      <p class="visually-hidden" role="status" aria-live="polite">${this.announce}</p>
    `;
  }

  private vehicleOf(route: Route): number | null {
    return "vehicle" in route ? route.vehicle : null;
  }

  private header(): TemplateResult {
    const state = this.state;
    const brand = html`<a class="brand" href="/app/">Tailsa</a>`;
    if (state.kind !== "ready") return html`<div class="bar">${brand}</div>`;
    const vehicle = this.vehicleOf(this.route);
    const sections =
      vehicle === null
        ? []
        : [
            { label: "Vue d'ensemble", href: href({ name: "overview", vehicle }), current: this.route.name === "overview" },
            {
              label: "Trajets",
              href: href(listRoute("drives", vehicle)),
              current: this.route.name === "drives" || this.route.name === "drive" || this.route.name === "suspects",
            },
            {
              label: "Charges",
              href: href(listRoute("charges", vehicle)),
              current: this.route.name === "charges" || this.route.name === "charge" || this.route.name === "charge-new",
            },
            {
              label: "Statistiques",
              href: href({ name: "stats", vehicle, period: "month", count: 12 }),
              current: this.route.name === "stats",
            },
          ];
    return html`<div class="bar">
        ${brand}
        ${state.vehicles.length > 1 ? this.carPicker(state, vehicle) : nothing}
        <span class="spacer"></span>
        <details class="menu">
          <summary>${state.me.username}</summary>
          <ul>
            ${state.vehicles.length > 1 ? html`<li><a href="/app/">Flotte</a></li>` : nothing}
            <li><a href=${href({ name: "connection", vehicle })}>Connexion Tesla</a></li>
            <li><a href=${href({ name: "settings" })}>Réglages</a></li>
            <li><a href=${href({ name: "system" })}>Système</a></li>
            ${CONSOLE_LINKS.filter((link) => state.me.admin || !link.admin).map(
              (link) => html`<li><a href=${link.path}>${link.label} (console)</a></li>`,
            )}
            <li><a href=${vehicle === null ? "/" : `/v/${String(vehicle)}`}>Console classique</a></li>
            <li>
              <form method="post" action="/logout">
                <input type="hidden" name="csrf" .value=${state.me.csrf} />
                <button type="submit">Se déconnecter</button>
              </form>
            </li>
          </ul>
        </details>
      </div>
      ${sections.length > 0
        ? html`<div class="sections"><ts-tabs label="Sections" .items=${sections}></ts-tabs></div>`
        : nothing}`;
  }

  private carPicker(state: Extract<BootState, { kind: "ready" }>, vehicle: number | null) {
    return html`<div class="car">
      <label for="car">Voiture</label>
      <select id="car" @change=${this.onPickCar}>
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
        return html`<div class="center card">
          <h1>Connexion requise</h1>
          <p>Connectez-vous : vous reviendrez ensuite sur cette page de Tailsa.</p>
          <p><a class="button primary" href=${`/?next=${encodeURIComponent(location.pathname + location.search)}`}>Se connecter</a></p>
        </div>`;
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
