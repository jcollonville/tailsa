// Headless Chromium against a local tesla-rs (synthetic data). Prints a JSON report.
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
  check(`360 px sans défilement horizontal : ${label}`, scroll <= width, `${scroll} > ${width}`);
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
  const response = await page.goto(`${BASE}/app/v/1`);
  const csp = response?.headers()["content-security-policy"] ?? "";
  check("CSP stricte servie sur /app", !csp.includes("unsafe") && csp.includes("frame-ancestors 'none'"), csp);
  await ready(page);
  check("vue d'ensemble : titre", (await page.title()).length > 0, await page.title());
  await page.waitForTimeout(1500);
  check("temps réel : WebSocket ouvert sur /api/v1/ws", sockets.some((u) => u.endsWith("/api/v1/ws")), sockets.join(","));

  // Keyboard: skip link first, then focus moves to main.
  await page.keyboard.press("Tab");
  const first = await page.evaluate(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return `${el?.tagName} ${(el?.textContent ?? "").trim()}`;
  });
  check("clavier : le premier Tab atteint le lien d'évitement", /Aller au contenu/i.test(first), first);

  // Drive list: filters and sort via the form.
  await page.goto(`${BASE}/app/v/1/drives`);
  await ready(page);
  await page.locator("screen-list details > summary").first().click();
  await page.locator("#sort").selectOption("distance");
  await page.locator("#min_km").fill("15,5");
  await page.locator("form.toolbar button[type=submit]").click();
  await page.waitForURL(/sort=distance/);
  check("liste : tri et filtre dans l'URL", /min_km=15.5/.test(page.url()) && /sort=distance/.test(page.url()), page.url());
  await ready(page);
  const firstRow = await page.locator("ts-drive-row").first().evaluate((el) => el.shadowRoot?.textContent ?? "");
  check("liste : le plus long trajet en tête", /40/.test(firstRow ?? ""), (firstRow ?? "").replace(/\s+/g, " ").slice(0, 80));
  await page.goto(`${BASE}/app/v/1/drives`);
  await ready(page);
  const rowTexts = await page.locator("ts-drive-row").evaluateAll((rows) => rows.map((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " ")));
  check("liste : température extérieure moyenne (« 4 °C »)", rowTexts.some((t) => /Temp\. ext\.-?\d+ °C/.test(t)), rowTexts[0]?.slice(0, 160));
  check("liste : « non mesurée » quand absente", rowTexts.some((t) => /Temp\. ext\.non mesurée/.test(t)), rowTexts.length);
  check("liste : jamais « 0 °C » inventé", !rowTexts.some((t) => /Temp\. ext\.0 °C/.test(t)));
  await axe(page, "liste des trajets (clair)");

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
  await page.goto(`${BASE}/app/v/1/drives/3`);
  await ready(page);
  await page.waitForTimeout(4000);
  for (let i = 0; i < 12; i++) {
    await page.locator("ts-route-map .maplibregl-ctrl-zoom-out").click().catch(() => undefined);
    await page.waitForTimeout(300);
  }
  await page.waitForTimeout(4000);
  check("carte : aucune requête hors de l'origine", foreign.length === 0, foreign.slice(0, 5).join(", "));
  check("carte : style et tuiles servis par /tiles/p/ (même origine)", (basemap["styles 200"] ?? 0) === 1 && Object.keys(basemap).some((k) => /^(backup_)?planet 200$/.test(k)), JSON.stringify(basemap));
  const cursor = page.locator("input#cursor");
  await cursor.focus();
  const v0 = await cursor.getAttribute("aria-valuetext");
  await page.keyboard.press("ArrowRight");
  const v1 = await cursor.getAttribute("aria-valuetext");
  await page.keyboard.press("PageUp");
  const v2 = await cursor.getAttribute("aria-valuetext");
  const out = await page.locator("output.cursor-value").textContent();
  check("curseur : flèche = un point (30 s)", v0 !== v1 && Number(await cursor.inputValue()) >= 1, `${v0} → ${v1}`);
  check("curseur : Page suiv./préc. = une minute", v2 !== v1, `${v1} → ${v2}`);
  check("curseur : valeur en texte à côté", out === v2, `${out}`);
  check(
    "curseur : format « 14 h 32, 87 km/h, 62 %, extérieur 4 °C, habitacle 19 °C »",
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
  check("température : graphique séparé, extérieur plein, habitacle en tirets", tempChart?.dashes[0] === "" && (tempChart?.dashes[1] ?? "") !== "", JSON.stringify(tempChart?.dashes));
  check("température : le résumé dit « Non mesurée sur 3 points »", /Extérieur : .*Non mesurée sur 3 points sur 40/.test(tempChart?.summary ?? ""), tempChart?.summary);
  check("température : hachure seulement là où les deux mesures manquent", tempChart?.hatched === 1 && /Aucune mesure sur 1 point sur 40 \(\d{2}:\d{2}\) : zone hachurée\./.test(tempChart?.summary ?? ""), `${tempChart?.hatched} ${tempChart?.summary.slice(-90)}`);
  check("température : légende « Hachures : aucune mesure »", /Hachures : aucune mesure/.test(tempChart?.legend ?? ""), tempChart?.legend);
  check("température : tableau « non mesurée », ni « — » ni 0", (tempChart?.cells ?? []).includes("non mesurée") && !(tempChart?.cells ?? []).includes("—"), "");
  const figures = await page.locator("ts-summary-strip").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  check("chiffres : extérieur et habitacle, moy./min./max.", /Température extérieure moy\. [\d,]+ °C ?min\. [\d,]+ °C, max\. [\d,]+ °C/.test(figures) && /Température habitacle moy\./.test(figures), figures.slice(-200));
  await page.goto(`${BASE}/app/v/1/drives/2`);
  await ready(page);
  const bare = await page.locator("screen-drive").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  const bareFigures = await page.locator("ts-summary-strip").evaluate((el) => (el.shadowRoot?.textContent ?? "").replace(/\s+/g, " "));
  const bareCharts = await page.locator("ts-chart").evaluateAll((charts) => charts.map((el) => el.shadowRoot?.querySelector("h3")?.textContent ?? ""));
  check(
    "trajet sans mesure : « non mesurée », pas de courbe à 0 °C",
    /Température extérieure ?non mesurée/.test(bareFigures) && /Température : non mesurée sur ce trajet/.test(bare) && !bareCharts.includes("Température"),
    bareFigures.slice(-120),
  );
  await page.goto(`${BASE}/app/v/1/drives/3`);
  await ready(page);
  await page.waitForTimeout(1500);
  await axe(page, "détail d'un trajet");

  // Manual charge: errors under fields, focus on first error, then save.
  await page.goto(`${BASE}/app/v/1/charges/new`);
  await ready(page);
  await page.getByRole("button", { name: "Enregistrer la charge" }).click();
  const focused = await page.evaluate(() => {
    let el = document.activeElement;
    while (el?.shadowRoot?.activeElement) el = el.shadowRoot.activeElement;
    return el?.id;
  });
  check("saisie : focus sur le premier champ en erreur", focused === "start", focused);
  const described = await page.locator("#start").getAttribute("aria-describedby");
  check("saisie : erreur reliée par aria-describedby", described?.includes("start-error"), described);
  check("saisie : libellé avec unité", /Coût \(€\)/.test((await page.locator("label[for=cost]").textContent()) ?? ""));
  await page.locator("#start").fill("2026-11-20T20:00");
  await page.locator("#end").fill("2026-11-20T21:30");
  await page.locator("#cost").fill("7,40");
  await page.getByRole("button", { name: "Enregistrer la charge" }).click();
  await page.waitForURL(/\/charges\/\d+$/);
  await ready(page);
  check("saisie : enregistrée puis détail de la charge", /\/app\/v\/1\/charges\/\d+$/.test(page.url()), page.url());
  check("saisie : message de confirmation", await page.getByText("La charge a été enregistrée.").isVisible());
  await axe(page, "détail d'une charge");

  // Delete: confirmation names the charge, Escape cancels and focus returns.
  const del = page.getByRole("button", { name: "Supprimer la charge" });
  await del.click();
  const dialog = page.locator("dialog#confirm");
  check("suppression : boîte de dialogue ouverte", await dialog.isVisible());
  const message = await page.locator("#confirm-message").textContent();
  check("suppression : nomme la charge", /charge du/i.test(message ?? ""), message);
  await page.keyboard.press("Escape");
  check("suppression : Échap annule", !(await dialog.isVisible()));
  await del.click();
  await page.locator("dialog#confirm button[type=submit], dialog#confirm form button.danger").first().click();
  await page.waitForURL(/\/charges$/);
  check("suppression : retour à la liste avec message", await page.getByText("La charge a été supprimée.").isVisible());

  // Admin screens.
  for (const [path, title] of [["/app/settings", "Réglages"], ["/app/system", "Système"], ["/app/v/1/connection", "Connexion Tesla"], ["/app/v/1/drives/suspects", "Trajets peut-être coupés"], ["/app/v/1/stats", "Statistiques"]]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    const h1 = await page.locator("h1").first().textContent();
    check(`écran ${title}`, (h1 ?? "").includes(title), h1);
    await axe(page, title);
  }

  // Settings: out-of-range value stays in the form with the error under the field.
  await page.goto(`${BASE}/app/settings`);
  await ready(page);
  if (await page.locator("#value").count()) {
    await page.locator("#key").selectOption({ index: 0 }).catch(() => undefined);
    await page.locator("#value").fill("-5");
    await page.locator("#setting-form button[type=submit]").click();
    check("réglages : erreur sous le champ", await page.locator("#value-error").isVisible());
  }

  // Login link carries ?next=
  await context.clearCookies();
  await page.goto(`${BASE}/app/v/1/drives?sort=duration`);
  await page.waitForTimeout(1500);
  const login = page.locator("a[href^='/?next=']").first();
  const href = (await login.count()) ? await login.getAttribute("href") : null;
  check("déconnecté : lien de connexion avec ?next=", href === "/?next=%2Fapp%2Fv%2F1%2Fdrives%3Fsort%3Dduration", href);
  await context.close();
}

// 2. 360 px, dark theme.
{
  const { context, page } = await open(ADMIN, { width: 360, height: 780, scheme: "dark" });
  for (const path of ["/app/", "/app/v/1", "/app/v/1/drives", "/app/v/1/drives/3", "/app/v/1/charges/new", "/app/v/1/stats", "/app/settings", "/app/system", "/app/v/1/connection"]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    await page.waitForTimeout(400);
    await noHorizontalScroll(page, path);
    const small = await smallTargets(page);
    check(`360 px cibles ≥ 44 px : ${path}`, small.length === 0, small.slice(0, 6).join(", "));
  }
  const bg = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  check("thème sombre appliqué", bg !== "rgb(255, 255, 255)", bg);
  for (const path of ["/app/v/1", "/app/v/1/drives", "/app/v/1/charges/new", "/app/settings"]) {
    await page.goto(`${BASE}${path}`);
    await ready(page);
    await axe(page, `${path} (sombre, 360 px)`);
  }
  await context.close();
}

// 3. Reader: no admin menu, admin pages refused politely.
{
  const { context, page } = await open(READER);
  await page.goto(`${BASE}/app/v/1`);
  await ready(page);
  check("lecteur : pas de lien Debug (admin)", (await page.locator("a[href='/debug']").count()) === 0);
  await page.goto(`${BASE}/app/system`);
  await ready(page);
  check("lecteur : Système sans action d'administration", (await page.locator("screen-system button").count()) === 0, await page.locator("screen-system button").allTextContents());
  await page.goto(`${BASE}/app/settings`);
  await ready(page);
  check("lecteur : réglages sans formulaire", (await page.locator("#setting-form").count()) === 0);
  await context.close();
}

await browser.close();
check("aucune violation CSP", problems.csp.length === 0, problems.csp.slice(0, 5).join(" | "));
check("aucune erreur JavaScript", problems.pageErrors.length === 0, problems.pageErrors.slice(0, 5).join(" | "));
check("aucune erreur console", problems.console.length === 0, problems.console.slice(0, 5).join(" | "));
const failed = results.filter((r) => !r.ok);
console.log(JSON.stringify({ passed: results.length - failed.length, failed: failed.length, results }, null, 1));
process.exit(failed.length ? 1 : 0);
