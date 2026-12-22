import { UI_BUILD, isNewerBuild, parseUiBuild, type UiBuild } from "./ui-build.js";

/** How often a visible tab asks whether a new web build is deployed. */
export const UI_UPDATE_POLL_MS = 5 * 60_000;
/** Minimum gap between checks when the tab or installed app becomes visible again. */
export const UI_UPDATE_VISIBLE_MS = 30_000;
const VERSION_URL = "/version.json";
const WORKER_WAIT_MS = 5_000;

export interface UiUpdateOptions {
  current?: UiBuild;
  fetchVersion?: () => Promise<UiBuild | null>;
  pollMs?: number;
  visibleMs?: number;
  now?: () => number;
  hidden?: () => boolean;
  updateWorker?: () => Promise<void>;
}

/** Fetches the static build manifest. Never talks to the logger or to Tesla. */
export async function fetchRemoteBuild(fetcher: typeof fetch = fetch): Promise<UiBuild | null> {
  try {
    const response = await fetcher(VERSION_URL, { cache: "no-store", headers: { Accept: "application/json" } });
    if (!response.ok) return null;
    return parseUiBuild(await response.json());
  } catch {
    return null;
  }
}

async function defaultUpdateWorker(): Promise<void> {
  if (!("serviceWorker" in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration("/");
  await registration?.update();
}

function waitForWorker(worker: ServiceWorker, timeoutMs: number): Promise<void> {
  if (worker.state === "activated" || worker.state === "redundant") return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      worker.removeEventListener("statechange", onChange);
      resolve();
    };
    const onChange = () => {
      if (worker.state === "activated" || worker.state === "redundant") finish();
    };
    const timer = setTimeout(finish, timeoutMs);
    worker.addEventListener("statechange", onChange);
  });
}

/** Reloads into the newly deployed UI, after asking the service worker to pick it up. */
export async function applyUiUpdate(reload: () => void = () => {
  location.reload();
}): Promise<void> {
  try {
    if ("serviceWorker" in navigator) {
      const registration = await navigator.serviceWorker.getRegistration("/");
      if (registration !== undefined) {
        await registration.update();
        const pending = registration.installing ?? registration.waiting;
        if (pending !== null) await waitForWorker(pending, WORKER_WAIT_MS);
      }
    }
  } catch {
    // Reload even if the worker could not be refreshed: the next open still gets the new shell.
  }
  reload();
}

/**
 * Watches for a newer Tailsa web build. Checks `/version.json` (never cached by the
 * service worker) on start, at a low frequency, and when the page becomes visible
 * again. A service-worker take-over after the first install also counts.
 */
export class UiUpdateMonitor {
  private readonly current: UiBuild;
  private readonly fetchVersion: () => Promise<UiBuild | null>;
  private readonly pollMs: number;
  private readonly visibleMs: number;
  private readonly now: () => number;
  private readonly hidden: () => boolean;
  private readonly updateWorker: () => Promise<void>;
  private readonly listeners = new Set<(available: boolean) => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastCheck = 0;
  private checking = false;
  private started = false;
  private controlled = false;
  available = false;

  constructor(options: UiUpdateOptions = {}) {
    this.current = options.current ?? UI_BUILD;
    this.fetchVersion = options.fetchVersion ?? (() => fetchRemoteBuild());
    this.pollMs = options.pollMs ?? UI_UPDATE_POLL_MS;
    this.visibleMs = options.visibleMs ?? UI_UPDATE_VISIBLE_MS;
    this.now = options.now ?? (() => Date.now());
    this.hidden = options.hidden ?? (() => typeof document !== "undefined" && document.hidden);
    this.updateWorker = options.updateWorker ?? defaultUpdateWorker;
  }

  subscribe(listener: (available: boolean) => void): () => void {
    this.listeners.add(listener);
    listener(this.available);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.controlled = typeof navigator !== "undefined" && "serviceWorker" in navigator && navigator.serviceWorker.controller !== null;
    document.addEventListener("visibilitychange", this.onVisible);
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.addEventListener("controllerchange", this.onControllerChange);
    }
    this.timer = setInterval(() => {
      if (!this.hidden()) void this.check("interval");
    }, this.pollMs);
    void this.check("start");
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    document.removeEventListener("visibilitychange", this.onVisible);
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
      navigator.serviceWorker.removeEventListener("controllerchange", this.onControllerChange);
    }
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  async check(reason: "start" | "interval" | "visible" = "interval"): Promise<void> {
    if (this.available || this.checking) return;
    const at = this.now();
    if (reason === "visible" && at - this.lastCheck < this.visibleMs) return;
    this.checking = true;
    this.lastCheck = at;
    try {
      void this.updateWorker().catch(() => undefined);
      const remote = await this.fetchVersion();
      if (remote !== null && isNewerBuild(this.current, remote)) this.markAvailable();
    } finally {
      this.checking = false;
    }
  }

  private markAvailable(): void {
    if (this.available) return;
    this.available = true;
    for (const listener of this.listeners) listener(true);
  }

  private readonly onVisible = () => {
    if (!this.hidden()) void this.check("visible");
  };

  private readonly onControllerChange = () => {
    if (this.controlled) this.markAvailable();
    this.controlled = true;
  };
}
