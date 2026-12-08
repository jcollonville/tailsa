// Headless Chromium against a local Tailsa server (synthetic data). Prints a JSON report.
import { chromium } from "playwright";
import AxeBuilder from "@axe-core/playwright";

const BASE = "http://localhost:4100";
const ADMIN = "browser-admin-session-000000000000000001";
const READER = "browser-reader-session-00000000000000001";
const results = [];
const problems = { csp: [], console: [], pageErrors: [] };

function check(name, ok, detail = "") {
  results.push({ name, ok: Boolean(ok), detail: String(detail) });
}

const browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) });

async function open(session, { width = 1280, height = 900, scheme = "light" } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme, locale: "fr-FR", timezoneId: "Europe/Paris" });
  const page = await context.newPage();
  // __Host- cookies cannot carry a Domain, which addCookies always sets: set it from the page.
  await page.goto(`${BASE}/healthz`);
  await page.evaluate((value) => { document.cookie = `__Host-tl_session=${value}; path=/; secure; samesite=lax`; }, session);
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (e) => {
      console.error(`CSP-VIOLATION ${e.violatedDirective} ${e.blockedURI}`);
    });
  });
  page.on("console", (msg) => {
    const text = msg.text();
    if (text.startsWith("CSP-VIOLATION") || /Content Security Policy/.test(text)) problems.csp.push(`${page.url()} ${text}`);
    else if (msg.type() === "error" && !/tiles|Failed to load resource|AJAXError/.test(text)) problems.console.push(`${page.url()} ${text}`);
  });
  page.on("pageerror", (err) => problems.pageErrors.push(`${page.url()} ${err.message}`));
  return { context, page };
}

async function ready(page) {
  await page.waitForFunction(() => {
    const walk = (root) => [...root.querySelectorAll("*")].flatMap((el) => (el.shadowRoot ? [el, ...walk(el.shadowRoot)] : [el]));
    const all = walk(document);
    return all.some((el) => el.tagName === "H1") && !all.some((el) => /Chargement/.test(el.textContent ?? "") && el.children.length === 0);
  }, null, { timeout: 15000 });
}

async function axe(page, label) {
  const result = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]).analyze();
  const serious = result.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  check(`axe ${label}`, serious.length === 0, serious.map((v) => `${v.id}: ${v.nodes.length} (${v.nodes[0]?.target.join(" ")})`).join("; "));
}

async function noHorizontalScroll(page, label) {
  const { scroll, width } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
  check(`360 px without horizontal scrolling: ${label}`, scroll <= width, `${scroll} > ${width}`);
}

async function smallTargets(page) {
  return page.evaluate(() => {
    const walk = (root) => [...root.querySelectorAll("*")].flatMap((el) => (el.shadowRoot ? [el, ...walk(el.shadowRoot)] : [el]));
    return walk(document)
      .filter((el) => el.matches("button, select, input:not([type=hidden]):not([type=range]):not([type=checkbox]), a.button, nav a, .toolbar a"))
      .map((el) => ({ el, box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0 && (box.height < 44 || box.width < 44))
      .map(({ el, box }) => `${el.tagName.toLowerCase()}#${el.id || ""}"${(el.textContent ?? "").trim().slice(0, 20)}" ${Math.round(box.width)}x${Math.round(box.height)}`);
  });
}

// 1. Admin, desktop, light theme: main flows.
{
  const { context, page } = await open(ADMIN);
  const sockets = [];
  page.on("websocket", (ws) => sockets.push(ws.url()));
  const response = await page.goto(`${BASE}/v/1`);
  const csp = response?.headers()["content-security-policy"] ?? "";
  check("strict CSP served at the root", !csp.includes("unsafe") && csp.includes("frame-ancestors 'none'"), csp);
  await ready(page);
  check("overview: title", (await page.title()).length > 0, await page.title());
  await page.waitForTimeout(1500);
  check("live: WebSocket open on /api/v1/ws", sockets.some((u) => u.endsWith("/api/v1/ws")), sockets.join(","));

  // Keyboard: skip link first, then focus moves to main.
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return `${el?.tagName} ${(el?.textContent ?? "").trim()}`;
  });
  check("keyboard: the first Tab reaches the skip link", /Aller au contenu/i.test(first), first);

  // Drive list: filters and sort via the form.
  await page.goto(`${BASE}/v/1/drives`);
  await ready(page);
  await page.locator("screen-list details > summary").first().click();
  await page.locator("#sort").selectOption("distance");
  await page.locator("#min_km").fill("15,5");
  await page.locator("form.toolbar button[type=submit]").click();
  await page.waitForURL(/sort=distance/);
  check("list: sort and filter in the URL", /min_km=15.5/.test(page.url()) && /sort=distance/.test(page.url()), page.url());
  await ready(page);
  const firstRow = await page.locator("ts-drive-row").first().evaluate((el) => el.shadowRoot?.textContent ?? "");
  check("list: longest drive first", /40/.test(firstRow ?? ""), (firstRow ?? "").replace(/\s+/g, " ").slice(0, 80));
  await page.goto(`${BASE}/v/1/drives`);
  await ready(page);
  const rowTexts = await page.locator("ts-drive-row").evaluateAll((rows) => rows.map((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " ")));
  check("list: mean outside temperature (“4 °C”)", rowTexts.some((t) => /Temp\. ext\.-?\d+ °C/.test(t)), rowTexts[0]?.slice(0, 160));
  check("list: “not measured” when missing", rowTexts.some((t) => /Temp\. ext\.non mesurée/.test(t)), rowTexts.length);
  check("list: never a made-up “0 °C”", !rowTexts.some((t) => /Temp\. ext\.0 °C/.test(t)));
  await axe(page, "drive list (light)");

  // Drive detail: keyboard cursor. The basemap (style, vector tiles, glyphs, sprites) must
  // come only from this origin, through the server's /tiles/p/ cache.
  const foreign = [];
  const basemap = {};
  page.on("request", (r) => {
    const u = new URL(r.url());
    if (/^https?:$/.test(u.protocol) && u.origin !== BASE) foreign.push(r.url());
  });
  page.on("response", (r) => {
    const u = new URL(r.url());
    if (u.pathname.startsWith("/tiles/p/")) {
      const key = `${u.pathname.split("/")[3]?.replace(/\.\w+$/, "")} ${r.status()}`;
      basemap[key] = (basemap[key] ?? 0) + 1;
    }
  });
  await page.goto(`${BASE}/v/1/drives/3`);
  await ready(page);
  await page.waitForTimeout(4000);
  for (let i = 0; i < 12; i++) {
    await page.locator("ts-route-map .maplibregl-ctrl-zoom-out").click().catch(() => undefined);
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(4000);
  check("map: no request outside the origin", foreign.length === 0, foreign.slice(0, 5).join(", "));
  check("map: style and tiles served by /tiles/p/ (same origin)", (basemap["styles 200"] ?? 0) === 1 && Object.keys(basemap).some((k) => /^(backup_)?planet 200$/.test(k)), JSON.stringify(basemap));
  const cursor = page.locator("input#cursor");
  await cursor.focus();
  const v0 = await cursor.getAttribute("aria-valuetext");
  await page.keyboard.press("ArrowRight");
  const v1 = await cursor.getAttribute("aria-valuetext");
  await page.keyboard.press("PageUp");
  const v2 = await cursor.getAttribute("aria-valuetext");
  const out = await page.locator("output.cursor-value").textContent();
  check("cursor: arrow = one point (30 s)", v0 !== v1 && Number(await cursor.inputValue()) >= 1, `${v0} → ${v1}`);
  check("cursor: Page Down/Up = one minute", v2 !== v1, `${v1} → ${v2}`);
  check("cursor: value as text next to it", out === v2, `${out}`);
  check(
    "cursor: format “14 h 32, 87 km/h, 62 %, outside 4 °C, cabin 19 °C”",
    /^\d{1,2} h \d{2}, \d+ km\/h, \d+ %, extérieur (-?\d+ °C|non mesurée), habitacle (-?\d+ °C|non mesurée)$/.test(v2 ?? ""),
    v2,
  );
  const tempChart = await page.locator("ts-chart").evaluateAll((charts) => {
    const chart = charts.find((el) => el.shadowRoot?.querySelector("h3")?.textContent === "Température");
    const root = chart?.shadowRoot;
    return root
      ? {
          summary: root.querySelector(".summary")?.textContent ?? "",
          dashes: [...root.querySelectorAll("path.line")].map((p) => p.getAttribute("stroke-dasharray") ?? ""),
          hatched: root.querySelectorAll("rect.missing").length,
          legend: root.querySelector(".legend")?.textContent?.replace(/\s+/g, " ") ?? "",
          cells: [...root.querySelectorAll("tbody td")].map((td) => td.textContent ?? ""),
        }
      : null;
  });
  check("temperature: separate chart, outside solid, cabin dashed", tempChart?.dashes[0] === "" && (tempChart?.dashes[1] ?? "") !== "", JSON.stringify(tempChart?.dashes));
  check("temperature: the summary says “not measured on 3 points”", /Extérieur : .*Non mesurée sur 3 points sur 40/.test(tempChart?.summary ?? ""), tempChart?.summary);
  check("temperature: hatching only where both measurements are missing", tempChart?.hatched === 1 && /Aucune mesure sur 1 point sur 40 \(\d{2}:\d{2}\) : zone hachurée\./.test(tempChart?.summary ?? ""), `${tempChart?.hatched} ${tempChart?.summary.slice(-90)}`);
  check("temperature: legend for the hatching", /Hachures : aucune mesure/.test(tempChart?.legend ?? ""), tempChart?.legend);
  check("temperature: table says “not measured”, neither “—” nor 0", (tempChart?.cells ?? []).includes("non mesurée") && !(tempChart?.cells ?? []).includes("—"), "");
  const figures = await page.locator("ts-summary-strip").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  check("figures: outside and cabin, avg./min./max.", /Température extérieure moy\. [\d,]+ °C ?min\. [\d,]+ °C, max\. [\d,]+ °C/.test(figures) && /Température habitacle moy\./.test(figures), figures.slice(-200));
  await page.goto(`${BASE}/v/1/drives/2`);
  await ready(page);
  const bare = await page.locator("screen-drive").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  const bareFigures = await page.locator("ts-summary-strip").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  const bareCharts = await page.locator("ts-chart").evaluateAll((charts) => charts.map((el) => el.shadowRoot?.querySelector("h3")?.textContent ?? ""));
  check(
    "drive without measurements: “not measured”, no curve at 0 °C",
    /Température extérieure ?non mesurée/.test(bareFigures) && /Température : non mesurée sur ce trajet/.test(bare) && !bareCharts.includes("Température"),
    bareFigures.slice(-120),
  );
  await page.goto(`${BASE}/v/1/drives/3`);
  await ready(page);
  await page.waitForTimeout(1500);
  await axe(page, "drive detail");

  // Manual charge: errors under fields, focus on first error, then save.
  await page.goto(`${BASE}/v/1/charges/new`);
  await ready(page);
  await page.getByRole("button", { name: "Enregistrer la charge" }).click();
  const focused = await page.evaluate(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el?.id;
  });
  check("entry: focus on the first field in error", focused === "start", focused);
  const described = await page.locator("#start").getAttribute("aria-describedby");
  check("entry: error linked by aria-describedby", described?.includes("start-error"), described);
  check("entry: label with unit", /Coût \(€\)/.test((await page.locator("label[for=cost]").textContent()) ?? ""));
  await page.locator("#start").fill("2026-11-20T20:00");
  await page.locator("#end").fill("2026-11-20T21:30");
  await page.locator("#cost").fill("7,40");
  await page.getByRole("button", { name: "Enregistrer la charge" }).click();
  await page.waitForURL(/\/charges\/\d+$/);
  await ready(page);
  check("entry: saved, then the charge detail", /\/v\/1\/charges\/\d+$/.test(page.url()), page.url());
  check("entry: confirmation message", await page.getByText("La charge a été enregistrée.").isVisible());
  await axe(page, "charge detail");

  // Delete: confirmation names the charge, Escape cancels and focus returns.
  const del = page.getByRole("button", { name: "Supprimer la charge" });
  await del.click();
  const dialog = page.locator("dialog#confirm");
  check("deletion: dialog open", await dialog.isVisible());
  const message = await page.locator("#confirm-message").textContent();
  check("deletion: names the charge", /charge du/i.test(message ?? ""), message);
  await page.keyboard.press("Escape");
  check("deletion: Escape cancels", !(await dialog.isVisible()));
  await del.click();
  await page.locator("dialog#confirm button[type=submit], dialog#confirm form button.danger").first().click();
  await page.waitForURL(/\/charges$/);
  check("deletion: back to the list with a message", await page.getByText("La charge a été supprimée.").isVisible());

  // Admin screens.
  for (const [path, title] of [["/settings", "Réglages"], ["/system", "Système"], ["/v/1/connection", "Connexion Tesla"], ["/v/1/drives/suspects", "Trajets peut-être coupés"], ["/v/1/stats", "Statistiques"]]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    const h1 = await page.locator("h1").first().textContent();
    check(`écran ${title}`, (h1 ?? "").includes(title), h1);
    await axe(page, title);
  }

  // Settings: out-of-range value stays in the form with the error under the field.
  await page.goto(`${BASE}/settings`);
  await ready(page);
  if (await page.locator("#value").count()) {
    await page.locator("#key").selectOption({ index: 0 }).catch(() => undefined);
    await page.locator("#value").fill("-5");
    await page.locator("#setting-form button[type=submit]").click();
    check("settings: error under the field", await page.locator("#value-error").isVisible());
  }

  // Login link carries ?next=
  await context.clearCookies();
  await page.goto(`${BASE}/v/1/drives?sort=duration`);
  await page.waitForTimeout(1500);
  const login = page.locator("a[href^='/?next=']").first();
  const href = (await login.count()) ? await login.getAttribute("href") : null;
  check("signed out: sign-in link with ?next=", href === "/?next=%2Fapp%2Fv%2F1%2Fdrives%3Fsort%3Dduration", href);
  await context.close();
}

// 2. 360 px, dark theme.
{
  const { context, page } = await open(ADMIN, { width: 360, height: 780, scheme: "dark" });
  for (const path of ["/", "/v/1", "/v/1/drives", "/v/1/drives/3", "/v/1/charges/new", "/v/1/stats", "/settings", "/system", "/v/1/connection"]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    await page.waitForTimeout(400);
    await noHorizontalScroll(page, path);
    const small = await smallTargets(page);
    check(`360 px cibles ≥ 44 px : ${path}`, small.length === 0, small.slice(0, 6).join(", "));
  }
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check("dark theme applied", bg !== "rgb(255, 255, 255)", bg);
  for (const path of ["/v/1", "/v/1/drives", "/v/1/charges/new", "/settings"]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    await axe(page, `${path} (sombre, 360 px)`);
  }
  await context.close();
}

// 3. Reader: no admin menu, admin pages refused politely.
{
  const { context, page } = await open(READER);
  await page.goto(`${BASE}/v/1`);
  await ready(page);
  check("reader: no Debug link (admin)", (await page.locator("a[href='/debug']").count()) === 0);
  await page.goto(`${BASE}/system`);
  await ready(page);
  check("reader: System without admin actions", (await page.locator("screen-system button").count()) === 0, await page.locator("screen-system button").allTextContents());
  await page.goto(`${BASE}/settings`);
  await ready(page);
  check("reader: settings without a form", (await page.locator("#setting-form").count()) === 0);
  await context.close();
}

await browser.close();
check("no CSP violation", problems.csp.length === 0, problems.csp.slice(0, 5).join(" | "));
check("no JavaScript error", problems.pageErrors.length === 0, problems.pageErrors.slice(0, 5).join(" | "));
check("no console error", problems.console.length === 0, problems.console.slice(0, 5).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 1));
process.exit(failed.length ? 1 : 0);
