/* eslint-disable @typescript-eslint/no-deprecated -- the server still sends the deprecated `sudo` fields (always false) for one release. */
// Fictional data only: no real VIN, addresses or positions.
import type {
  Api,
  Charge,
  ChargeDetail,
  Controls,
  ChargeRow,
  ChargeTotals,
  Connection,
  Drive,
  DriveDetail,
  DriveRow,
  DriveTotals,
  Me,
  Security,
  Session,
  TotpSecret,
  Quality,
  Settings,
  SplitCandidate,
  Summary,
  SystemInfo,
  Vehicle,
  Wheels,
} from "../api/client.js";

/**
 * Deliberately not typed `Info`: it must satisfy the logger contract both before and after
 * `api_minor` joined it (the contract CI job runs against the latest logger).
 */
export const info = { api_version: 2, api_minor: 0, server_version: "0.1.0", server_revision: "test" };
export const infoOf = (changes: { api_version?: number; api_minor?: number; server_version?: string } = {}) => ({
  ...info,
  ...changes,
});
export const me: Me = { username: "demo", admin: false, sudo: false, last_vehicle: 1, csrf: "csrf-test" };
export const session: Session = {
  signed_in: true,
  csrf: "csrf-test",
  username: "demo",
  admin: false,
  sudo: false,
  must_change_password: false,
  totp_enabled: true,
  totp_required: true,
  needs_setup: false,
};
export const security: Security = {
  username: "demo",
  admin: true,
  sudo: false,
  totp_enabled: true,
  devices: [
    {
      family_id: "f".repeat(43),
      label: "Mozilla/5.0 (X11; Ubuntu; Linux x86_64; rv:158.0) Gecko/20100101 Firefox/158.0",
      last_used: "2026-12-01T10:00:00Z", expires: "2027-01-01T00:00:00Z",
    },
  ],
  sessions: [{ id: "a".repeat(64), username: "demo", last_seen: "2026-12-03T10:00:00Z", current: true }],
  tokens: [{ id: 3, name: "Home Assistant", scopes: ["read", "read:live"], active: true, expires_at: null }],
  users: [
    { id: 1, username: "demo", role: "admin", totp_enabled: true, must_change_password: false, current: true },
    { id: 2, username: "invité", role: "user", totp_enabled: false, must_change_password: true, current: false },
  ],
  access: [{ user_id: 2, username: "invité", vehicle_id: 1, vehicle: "Voiture A", role: "viewer" }],
  audit: [{ at: "2026-12-03T10:00:00Z", action: "login", outcome: "ok" }],
};
export const totpSecret: TotpSecret = {
  secret: "JBSWY3DPEHPK3PXP",
  grouped: "JBSW Y3DP EHPK 3PXP",
  otpauth_uri: "otpauth://totp/Tailsa:demo?secret=JBSWY3DPEHPK3PXP",
  qr_svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><rect width="1" height="1"/></svg>',
};
export const vehicles = [
  { id: 1, vin: "TESTVIN0000000001", name: "Voiture A", car_render: false },
  { id: 2, vin: "TESTVIN0000000002", name: "Voiture B", car_render: false },
] as Vehicle[];

export const drive: Drive = {
  id: 41,
  vehicle_id: 1,
  start_at: "2026-11-30T08:00:00Z",
  end_at: "2026-11-30T08:30:00Z",
  elevation_gain_m: 20,
  elevation_loss_m: 10,
  start_address: "1 Rue de l'Exemple, 00000 Villetest",
  end_address: "2 Avenue Fictive, 00000 Villetest",
  start_geofence: "Maison",
  distance_km: 23.4,
  duration_s: 1800,
  energy_used_kwh: 3.5,
  start_battery_level: 80,
  end_battery_level: 75,
  source: "poll",
  note: null,
  tag: null,
  outside_temp_avg_c: 4.2,
  inside_temp_avg_c: 19.4,
};

export const driveDetail: DriveDetail = {
  ...drive,
  temperatures: { outside_min_c: 3.5, outside_max_c: 5, inside_min_c: 18, inside_max_c: 21 },
  elevation: { min_m: 100, max_m: 120, origin: "estimated" },
  route: [
    { latitude: 10, longitude: 20, recorded_at: "2026-11-30T08:00:00Z" },
    { latitude: 10.01, longitude: 20.01, recorded_at: "2026-11-30T08:30:00Z" },
  ],
  series: [
    { recorded_at: "2026-11-30T08:00:00Z", speed_kmh: 0, battery_level: 80, power_kw: 0, elevation_m: 100, outside_temp_c: 3.5, inside_temp_c: 18 },
    { recorded_at: "2026-11-30T08:15:00Z", speed_kmh: 90, battery_level: 78, power_kw: 20, elevation_m: 120, outside_temp_c: null, inside_temp_c: 21 },
    { recorded_at: "2026-11-30T08:30:00Z", speed_kmh: 0, battery_level: 75, power_kw: 0, elevation_m: 110, outside_temp_c: 5, inside_temp_c: 20 },
  ],
};

export const charge: Charge = {
  id: 7,
  vehicle_id: 1,
  start_at: "2026-11-29T20:00:00Z",
  end_at: "2026-11-29T23:00:00Z",
  geofence: "Maison",
  energy_added_kwh: 30,
  duration_s: 10800,
  is_dc: false,
  start_battery_level: 40,
  end_battery_level: 80,
  max_power_kw: 11,
  cost: 6.3,
  source: "poll",
  note: null,
};

export const chargeDetail: ChargeDetail = {
  ...charge,
  samples: [
    { recorded_at: "2026-11-29T20:00:00Z", charger_power_kw: 11, battery_level: 40, charger_voltage: 230, charger_current: 16 },
    { recorded_at: "2026-11-29T23:00:00Z", charger_power_kw: 0, battery_level: 80, charger_voltage: 230, charger_current: 0 },
  ],
};

export const controls: Controls = {
  available: true,
  locked: true,
  sentry: false,
  climate_on: false,
  inside_temp_c: 19.5,
  driver_temp_c: 21,
  charge_limit_pct: 80,
  charging: false,
  plugged_in: false,
  charge_port_open: false,
  preconditioning: false,
  windows_open: false,
  frunk_open: false,
  trunk_open: false,
  age_s: {
    locked: 30,
    sentry: 30,
    climate_on: 30,
    preconditioning: 30,
    charge_port_open: 30,
    charging: 30,
    charge_limit_pct: 30,
    plugged_in: 30,
    windows_open: 30,
    frunk_open: 30,
    trunk_open: 30,
  },
};

const minutesAgo = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();

export function summary(id: number): Summary {
  return {
    id,
    vin: `TESTVIN000000000${String(id)}`,
    name: id === 1 ? "Voiture A" : "Voiture B",
    model: "Model 3",
    status: "parked",
    battery_pct: 75,
    limit_pct: 80,
    range_km: 300,
    updated_at: new Date().toISOString(),
    live: {
      locked: true,
      sentry: false,
      inside_temp_c: 19.5,
      climate_on: false,
      odometer_km: 21370,
      software_version: "2026.38.6",
      update_available: false,
      tyres_bar: { front_left: 2.9, front_right: 2.9, rear_left: 2.95, rear_right: 2.9 },
      tyres_detail: {
        front_left: { last_seen_at: minutesAgo(5), soft_warning: false, hard_warning: false },
        front_right: { last_seen_at: minutesAgo(5), soft_warning: false, hard_warning: false },
        rear_left: { last_seen_at: minutesAgo(6), soft_warning: false, hard_warning: false },
        rear_right: { last_seen_at: minutesAgo(5), soft_warning: false, hard_warning: false },
        recommended_front_bar: 2.9,
        recommended_rear_bar: 2.9,
      },
      charge_unknown: false,
      data_source: "polling",
      age_s: { locked: 30, sentry: 30, climate_on: 30 },
    },
    place: { name: "Maison", short: "Maison", geofence: true, detail: "1 Rue de l'Exemple, Villetest" },
    month: { distance_km: 500, drives: 12, wh_per_km: 150, energy_charged_kwh: 80, cost: null },
    last_30_days: { distance_km: 620, drives: 15, wh_per_km: 152, energy_charged_kwh: 95, cost: 18.5 },
    totals: { drives: 320, distance_km: 21000, charges: 64, energy_added_kwh: 3120 },
    mini_map: { empty: true, roads: [], moving: false, width: 360, height: 220, scale_m: 0, scale_width: 0 },
    last_drive: {
      id: 41,
      start_at: new Date(Date.now() - 86_400_000).toISOString(),
      open: false,
      from: { name: "Maison", short: "Maison", geofence: true },
      to: { name: "Bureau", short: "Bureau", geofence: true },
      distance_km: 23.4,
      duration_s: 1800,
    },
  };
}

export const driveRow: DriveRow = {
  id: 41,
  start_at: "2026-11-30T08:00:00Z",
  end_at: "2026-11-30T08:30:00Z",
  start_address: "1 Rue de l'Exemple, 00000 Villetest",
  end_address: "2 Avenue Fictive, 00000 Villetest",
  start_geofence: "Maison",
  distance_km: 23.4,
  duration_s: 1800,
  energy_used_kwh: 3.5,
  start_battery_level: 80,
  end_battery_level: 75,
  source: "poll",
};

export const chargeRow: ChargeRow = {
  id: 7,
  start_at: "2026-11-29T20:00:00Z",
  end_at: "2026-11-29T23:00:00Z",
  geofence: "Maison",
  energy_added_kwh: 30,
  duration_s: 10800,
  is_dc: false,
  start_battery_level: 40,
  end_battery_level: 80,
  max_power_kw: 11,
  cost: 6.3,
  source: "poll",
};

export const driveTotals: DriveTotals = { count: 1, distance_km: 23.4, duration_s: 1800, energy_kwh: 3.5, wh_per_km: 150 };
export const chargeTotals: ChargeTotals = { count: 1, energy_added_kwh: 30, duration_s: 10800, cost: 6.3, dc_share_pct: 0 };

export const candidate: SplitCandidate = {
  earlier_id: 40,
  earlier_start: "2026-11-30T07:00:00Z",
  earlier_end: "2026-11-30T07:20:00Z",
  later_id: 41,
  later_start: "2026-11-30T07:22:00Z",
  later_end: "2026-11-30T07:50:00Z",
  gap_m: 40,
  gap_secs: 120,
  odometer_delta_km: 0.1,
};

export const quality: Quality = {
  drives_without_energy: 2,
  charges_without_energy: 0,
  gap_days: 1,
  points: [{ source: "poll", count: 1200 }],
};

export const wheels: Wheels = {
  selected: null,
  declared: { name: "Gemini", inches: 19 },
  auto_wheel: "WY19B",
  options: [
    { code: "WY18B", name: "Aero", inches: 18, red_calipers: false },
    { code: "WY19B", name: "Gemini", inches: 19, finish: "grey_covers", red_calipers: false },
    { code: "WY20P", name: "Induction", inches: 20, finish: "black", red_calipers: false },
  ],
  can_edit: true,
};

export const settings: Settings = {
  rows: [
    { key: "POLL_PARKED_SECS", value: "900", source: "default", editable: true },
    { key: "TESLA_DOMAIN", value: "logger.example", source: "env", editable: false },
  ],
  editable: [
    { key: "POLL_PARKED_SECS", group: "polling", kind: "integer", min: 60, max: 86400, sudo: false },
    { key: "ENERGY_PRICE_PER_KWH", group: "misc", kind: "number", sudo: false },
    { key: "MQTT_ENABLED", group: "mqtt", kind: "bool", sudo: false },
  ],
};

export const system: SystemInfo = {
  database_bytes: 125_829_120,
  migrations: 20,
  default_rows: 0,
  storage_alert: null,
  auth_mode: "local",
  oidc_configured: false,
  proxy_allowlist: 0,
  fleet: {
    pause: null,
    billing_paused: false,
    today_calls: 12,
    today_cost_usd: 0.024,
    month_calls: 300,
    month_cost_usd: 0.6,
    daily_cap: 1000,
    monthly_cap: 20000,
    blocked_since: null,
    next_probe: null,
  },
  accounts: [{ id: 1, label: "Principal", status: "connected" }],
  cursors: [{ source: "teslamate", cursor: 42 }],
  admin: true,
  sudo: false,
};

export const connection: Connection = {
  admin: true,
  sudo: false,
  validated: 3,
  required: 5,
  steps: [
    {
      index: 1,
      id: "app",
      optional: false,
      state: "done",
      detail: "configured",
      missing_scopes: [],
      expiring: false,
      refresh_failed: false,
      action: null,
      show_refresh: false,
      cars: [],
    },
    {
      index: 4,
      id: "key",
      optional: false,
      state: "todo",
      detail: "add_key",
      missing_scopes: [],
      expiring: false,
      refresh_failed: false,
      action: "pair",
      pair_url: "https://example.invalid/pair",
      pair_qr: "data:image/svg+xml;base64,PHN2Zy8+",
      manual: { copies: [{ label: "link", value: "https://example.invalid/pair" }] },
      show_refresh: true,
      cars: [{ name: "Voiture A", key: "unpaired", message_stale: false, health_tone: "" }],
    },
  ],
  shared_names: [],
  shared_ok: true,
  show_disconnect: true,
  revoke_url: null,
  deletions: [{ id: 1, name: "Voiture A" }],
};

const page = <T>(data: T[]) => ({ data, page: 1, per_page: 50, total: data.length });

/** Fake API answering from the fixtures; override any method per test. */
export function fakeApi(overrides: Partial<Api> = {}): Api {
  const api = {
    reachability: { subscribe: () => () => undefined },
    raw: { client: undefined as never, fetch: () => Promise.reject(new Error("raw not used")) },
    info: () => Promise.resolve(info),
    setup: () => Promise.resolve(null),
    completeSetup: () => Promise.resolve(),
    waitUntilReady: () => Promise.resolve(),
    session: () => Promise.resolve(session),
    signIn: () => Promise.resolve(session),
    signOut: () => Promise.resolve(),
    security: () => Promise.resolve(security),
    updateUser: () => Promise.resolve(),
    deleteUser: () => Promise.resolve(),
    changePassword: () => Promise.resolve(),
    startTotp: () => Promise.resolve(totpSecret),
    confirmTotp: () => Promise.resolve({ recovery_codes: ["aaaa-bbbb", "cccc-dddd"] }),
    backup: () => Promise.resolve({ blob: new Blob(["-- test dump"], { type: "application/sql" }), filename: "tailsa.sql" }),
    passkeyStart: () => Promise.resolve({}),
    passkeyFinish: () => Promise.resolve(),
    revokeDevice: () => Promise.resolve(),
    revokeSession: () => Promise.resolve(),
    createToken: () => Promise.resolve({ token: "tl_secret" }),
    revokeToken: () => Promise.resolve(),
    createUser: () => Promise.resolve(),
    setAccess: () => Promise.resolve(),
    me: () => Promise.resolve(me),
    vehicles: () => Promise.resolve(vehicles),
    summary: (id: number) => Promise.resolve(summary(id)),
    location: () =>
      Promise.resolve({
        latitude: 48.85,
        longitude: 2.35,
        heading_deg: 90,
        place: { name: "Maison", short: "Maison", geofence: true, detail: "1 Rue de l'Exemple, Villetest" },
        address: "1 Rue de l'Exemple, Villetest",
        updated_at: new Date().toISOString(),
      }),
    controls: () => Promise.resolve(controls),
    wake: () => Promise.resolve({ status: "online" as const }),
    command: () => Promise.resolve({ woke: false }),
    state: (id: number) => Promise.resolve({ activity: "parked", vehicle_id: id }),
    drives: () => Promise.resolve(page([drive])),
    drive: () => Promise.resolve(driveDetail),
    charges: () => Promise.resolve(page([charge])),
    charge: () => Promise.resolve(chargeDetail),
    series: () =>
      Promise.resolve({
        period: "month",
        buckets: [
          { start: "2026-10-01T00:00:00Z", distance_km: 400, drive_count: 20, drive_duration_s: 30000, ac_energy_kwh: 50, dc_energy_kwh: 10, energy_charged_kwh: 60, wh_per_km: 150 },
          { start: "2026-11-01T00:00:00Z", distance_km: 500, drive_count: 25, drive_duration_s: 36000, ac_energy_kwh: 60, dc_energy_kwh: 0, energy_charged_kwh: 60, wh_per_km: 160 },
        ],
      }),
    temperatureBins: () => Promise.resolve([{ temp_c_bucket: 5, distance_km: 300, wh_per_km: 170 }]),
    stats: () => Promise.reject(new Error("unused")),
    driveList: () => Promise.resolve({ items: [driveRow], totals: driveTotals, next: null }),
    chargeList: () => Promise.resolve({ items: [chargeRow], totals: chargeTotals, next: null }),
    splitCandidates: () => Promise.resolve([candidate]),
    quality: () => Promise.resolve(quality),
    editDrive: () => Promise.resolve(),
    recomputeDrive: () => Promise.resolve(),
    splitDrive: () => Promise.resolve({ id: 42 }),
    mergeDrives: () => Promise.resolve(),
    trashDrive: () => Promise.resolve(),
    restoreDrive: () => Promise.resolve(),
    purgeDrive: () => Promise.resolve(),
    addCharge: () => Promise.resolve({ id: 8 }),
    editCharge: () => Promise.resolve(),
    trashCharge: () => Promise.resolve(),
    recomputeVehicle: () => Promise.resolve({ drives: 3 }),
    wheels: () => Promise.resolve(wheels),
    saveWheel: (_vehicle, wheel) => Promise.resolve({ ...wheels, selected: wheel }),
    settings: () => Promise.resolve(settings),
    saveSetting: () => Promise.resolve(),
    system: () => Promise.resolve(system),
    resumeFleet: () => Promise.resolve(),
    addAccount: () => Promise.resolve(),
    disconnectAccount: () => Promise.resolve(),
    connection: () => Promise.resolve(connection),
    registerPartner: () => Promise.resolve(),
    resendTelemetry: () => Promise.resolve(),
    refreshFleet: () => Promise.resolve(),
    disconnectFleet: () => Promise.resolve(),
    deleteVehicle: () => Promise.resolve(),
  } satisfies Api;
  return { ...api, ...overrides };
}

/** Wait until Lit and the pending promises have settled. */
export async function settle(el: Element & { updateComplete: Promise<boolean> }): Promise<void> {
  for (let round = 0; round < 5; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await el.updateComplete;
  }
}

/** Accessibility checks that must hold inside one shadow root. */
export function a11yProblems(root: ShadowRoot | Element): string[] {
  const problems: string[] = [];
  for (const control of root.querySelectorAll("input:not([type=hidden]), select, textarea")) {
    const id = control.getAttribute("id");
    const labelled =
      control.hasAttribute("aria-label") ||
      (id !== null && root.querySelector(`label[for="${id}"]`) !== null) ||
      control.closest("label") !== null;
    if (!labelled) problems.push(`unlabelled ${control.tagName.toLowerCase()}`);
  }
  for (const ref of root.querySelectorAll("[aria-labelledby], [aria-describedby]")) {
    for (const attr of ["aria-labelledby", "aria-describedby"]) {
      for (const id of (ref.getAttribute(attr) ?? "").split(/\s+/).filter(Boolean)) {
        if (root.querySelector(`[id="${id}"]`) === null) problems.push(`${attr} → missing #${id}`);
      }
    }
  }
  for (const img of root.querySelectorAll("img")) if (!img.hasAttribute("alt")) problems.push("img without alt");
  for (const el of root.querySelectorAll("[onclick], div[role=button], span[role=button], div[tabindex='0']:not([role=region])")) {
    problems.push(`non-native control <${el.tagName.toLowerCase()}>`);
  }
  for (const button of root.querySelectorAll("button, a[href]")) {
    if (button.textContent.trim() === "" && !button.hasAttribute("aria-label")) problems.push("control without a name");
  }
  return problems;
}
