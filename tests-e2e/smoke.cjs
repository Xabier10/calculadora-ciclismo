/*
 * Prueba de humo en un navegador de verdad (Chromium con Playwright).
 * Sirve la carpeta del proyecto, abre la app como un iPhone y comprueba
 * los flujos principales. Ejecuta: npm run test:e2e
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const { chromium, devices } = require("playwright");

const ROOT = path.resolve(__dirname, "..");
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png" };

function serve() {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const file = path.join(ROOT, url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname));
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function step(name, fn) {
  await fn();
  console.log(`ok - ${name}`);
}

(async () => {
  const server = await serve();
  const base = `http://127.0.0.1:${server.address().port}/`;
  const browser = await chromium.launch();
  const context = await browser.newContext({ ...devices["iPhone 13"], acceptDownloads: true });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("dialog", (dialog) => dialog.accept(dialog.type() === "prompt" ? "Prueba" : undefined));
  const hero = () => page.textContent(".hero-value");

  try {
    await page.goto(base);

    await step("calcula el puerto de fábrica", async () => {
      assert.equal(await hero(), "12,38");
    });

    await step("± cambia el signo del viento", async () => {
      await page.click("#params summary");
      await page.fill("#wind", "10");
      await page.click('[data-sign-for="wind"]');
      assert.equal(await page.inputValue("#wind"), "-10");
      assert.match(await page.textContent("#params-summary"), /a favor 10/);
      await page.click('[data-sign-for="wind"]');
      await page.fill("#wind", "0");
    });

    await step("la pendiente se desactiva en Puerto", async () => {
      assert.equal(await page.isDisabled("#grade"), true);
      await page.click("#tab-v2p");
      assert.equal(await page.isDisabled("#grade"), false);
      await page.click("#tab-puerto");
    });

    await step("puerto por tramos", async () => {
      await page.click('[data-sub="segments"]');
      assert.match(await hero(), /^0:\d\d:\d\d$/);
      assert.equal(await page.locator(".seg-table tbody tr").count(), 3);
      await page.click("#segment-add");
      assert.equal(await page.locator(".seg-table tbody tr").count(), 4);
      await page.click('[data-remove-seg="3"]');
      await page.click('[data-sub="power"]');
    });

    await step("comparar con B", async () => {
      await page.click("#compare summary");
      await page.fill("#cmp-mass-bike", "7");
      assert.match(await page.textContent("#compare-chip"), /^−\d+:\d\d$/);
      await page.click("#compare-clear");
      assert.equal(await page.isHidden("#compare-chip"), true);
    });

    await step("perfil y puerto guardados", async () => {
      await page.click("#profile-save");
      assert.equal(await page.inputValue("#profile-select"), "Prueba");
      await page.fill("#mass-rider", "70");
      assert.equal(await page.inputValue("#profile-select"), "");
      await page.selectOption("#profile-select", "Prueba");
      assert.equal(await page.inputValue("#mass-rider"), "75");
      await page.click("#climb-save");
      assert.equal(await page.inputValue("#climb-select"), "Prueba");
    });

    await step("sin zoom", async () => {
      assert.match(await page.getAttribute('meta[name="viewport"]', "content"), /user-scalable=no/);
    });

    await step("pruebas de CdA guardadas en orden cronológico", async () => {
      await page.click("#tab-cda");
      for (const [date, power, speed] of [["2026-11-20", "230", "36"], ["2026-10-05", "220", "34"]]) {
        await page.fill("#cda-power", power);
        await page.fill("#cda-speed", speed);
        await page.fill("#test-date", date);
        await page.fill("#test-note", `Prueba ${date}`);
        await page.click("#test-save");
      }
      assert.equal(await page.locator(".tests-chart .dot").count(), 2);
      // La lista va de la más reciente a la más antigua.
      assert.deepEqual(await page.locator(".tests-list .test-date").allTextContents(), ["20 nov 26", "5 oct 26"]);
      // Al guardar queda marcada la última prueba; se elige la otra en la lista.
      assert.match(await page.textContent("#tests-readout"), /^5 oct 26 · CdA 0,\d{3} m²/);
      await page.click(".tests-list .test-main >> nth=0");
      assert.match(await page.textContent("#tests-readout"), /^20 nov 26 · CdA 0,\d{3} m²/);
      assert.equal(await page.locator(".tests-chart .dot.is-active").count(), 1);
      const [csv] = await Promise.all([page.waitForEvent("download"), page.click("#tests-csv")]);
      assert.equal(csv.suggestedFilename(), "pruebas-cda.csv");
      await page.click("#tab-puerto");
    });

    let exported;
    await step("exportar descarga la copia y la marca al día", async () => {
      assert.equal(await page.isVisible("#export.pending"), true);
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#export")]);
      assert.equal(download.suggestedFilename(), "calculadora-ciclismo.json");
      exported = await download.path();
      assert.match(await page.textContent("#sync-status"), /al día/);
      assert.equal(await page.isVisible("#export.pending"), false);
    });

    await step("importar en otro dispositivo recupera perfiles y puertos", async () => {
      const other = await browser.newContext({ ...devices["iPhone 13"] });
      const second = await other.newPage();
      second.on("dialog", (dialog) => dialog.accept());
      await second.goto(base);
      await second.setInputFiles("#import-file", exported);
      await second.waitForFunction(() => document.querySelector("#profile-select").options.length > 1);
      assert.equal(await second.inputValue("#climb-select"), "Prueba");
      await second.click("#tab-cda");
      assert.equal(await second.locator(".tests-list li").count(), 2);
      assert.match(await second.textContent("#sync-status"), /al día/);
      await other.close();
    });

    await step("un enlace compartido carga el cálculo", async () => {
      const other = await browser.newContext({ ...devices["iPhone 13"] });
      const second = await other.newPage();
      await second.goto(`${base}#v=1&m=p2v&p2v-power=300`);
      assert.equal(await second.getAttribute("#tab-p2v", "aria-selected"), "true");
      assert.equal(await second.inputValue("#p2v-power"), "300");
      assert.equal(new URL(second.url()).hash, "");
      await other.close();
    });

    await step("funciona sin conexión tras la primera carga", async () => {
      await page.evaluate(() => navigator.serviceWorker.ready);
      await page.reload();
      await page.waitForFunction(() => navigator.serviceWorker.controller);
      await context.setOffline(true);
      await page.reload();
      assert.ok(await hero());
      await context.setOffline(false);
    });

    assert.deepEqual(errors, []);
    console.log("Todo bien.");
  } finally {
    await browser.close();
    server.close();
  }
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
