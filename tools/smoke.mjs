/**
 * Дымовой тест в реальном headless Chrome.
 *
 * Проверяет: страница грузится без JS-ошибок, MediaPipe инициализируется
 * (или честно сообщает об ошибке), синтетическое демо печатает «привет»,
 * переключаются режимы, рисуется шпаргалка, работает камера-заглушка.
 *
 * Запуск (сервер должен быть уже запущен):
 *   node tools/smoke.mjs
 * Переменные: APP_URL, CHROME_PATH.
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:8765/app/';

const results = [];
const fail = (name, detail = '') => {
  results.push({ name, ok: false, detail });
  console.error(`✖ ${name}${detail ? ' — ' + detail : ''}`);
};
const pass = (name, detail = '') => {
  results.push({ name, ok: true, detail });
  console.log(`✔ ${name}${detail ? ' — ' + detail : ''}`);
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME_PATH,
  headless: true,
  args: [
    '--no-sandbox',
    '--disable-dev-shm-usage',
    '--use-fake-ui-for-media-stream',
    '--use-fake-device-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
    '--enable-unsafe-swiftshader',
    '--window-size=1440,1080',
  ],
  defaultViewport: { width: 1440, height: 980 },
});

const page = await browser.newPage();
const pageErrors = [];
const consoleErrors = [];
page.on('pageerror', (err) => pageErrors.push(String(err?.message || err)));
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});

try {
  console.log('→ goto', APP_URL);
  // Локальный сервер может изредка сбросить соединение при параллельной
  // нагрузке — перезагружаем страницу, пока модули не встанут.
  let loaded = false;
  for (let attempt = 1; attempt <= 4 && !loaded; attempt++) {
    try {
      if (attempt > 1) {
        console.log(`  повторная загрузка (попытка ${attempt})…`);
        await page.goto('about:blank');
      }
      await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForFunction(() => Boolean(window.__tabletype?.state), { timeout: 20000 });
      loaded = true;
    } catch (err) {
      if (attempt === 4) throw err;
      await sleep(600);
    }
  }
  pass('страница загрузилась, JS-модули подключились');

  try {
    await page.waitForFunction(() => Boolean(window.__tabletype?.state), { timeout: 30000 });
  } catch (err) {
    const debug = await page.evaluate(() => ({
      hasApi: Boolean(window.__tabletype),
      ready: document.readyState,
      bodyLen: document.body?.innerHTML.length,
      scripts: [...document.scripts].map((s) => s.src),
      chips: [...document.querySelectorAll('.chip')].map((c) => `${c.id}:${c.dataset.state}`),
    }));
    console.error('DEBUG', JSON.stringify(debug), 'pageErrors', pageErrors, 'consoleErrors', consoleErrors.slice(0, 8));
    throw err;
  }

  // Ждём инициализации модели и камеры (не дольше 90 с).
  await page.waitForFunction(
    () => {
      const model = document.querySelector('#chip-model')?.dataset.state;
      const camera = document.querySelector('#chip-camera')?.dataset.state;
      return model !== 'loading' && camera !== 'loading';
    },
    { timeout: 90000 },
  );
  const chips = await page.evaluate(() => ({
    model: document.querySelector('#chip-model')?.dataset.state,
    camera: document.querySelector('#chip-camera')?.dataset.state,
    modelText: document.querySelector('#chip-model .chip-text')?.textContent,
    cameraText: document.querySelector('#chip-camera .chip-text')?.textContent,
  }));
  if (chips.model === 'ok') pass('MediaPipe HandLandmarker инициализирован', chips.modelText);
  else fail('MediaPipe HandLandmarker не инициализировался', JSON.stringify(chips));
  if (chips.camera === 'ok') pass('камера-заглушка открылась', chips.cameraText);
  else fail('камера (fake device) не открылась', JSON.stringify(chips));

  // Проверка на реальных пикселях: фотография открытой ладони через MediaPipe.
  const photo = await page.evaluate(() => window.__tabletype.detectImage('/tests/fixtures/palm-open.jpg'));
  const hand = photo.left || photo.right;
  if (hand && hand.extension.index > 0.85 && hand.extension.middle > 0.85) {
    pass('реальная фотография руки распознана MediaPipe', `extension index=${hand.extension.index}, middle=${hand.extension.middle}`);
  } else {
    fail('реальная фотография руки не распознана', JSON.stringify(photo).slice(0, 300));
  }

  // Демо без камеры: синтетические руки -> аккорды -> текст.
  const demoText = await page.evaluate(() => window.__tabletype.runDemoInstant());
  if (demoText === 'привет') pass('демо печатает аккордами', `«${demoText}»`);
  else fail('демо напечатало не то', `получено «${demoText}»`);

  const outValue = await page.$eval('#out', (el) => el.value);
  if (outValue === 'привет') pass('текст появился в поле ввода');
  else fail('в поле ввода неверный текст', outValue);

  const chordState = await page.evaluate(() => ({
    fired: window.__tabletype.state.lastTokens,
    mapSize: Object.keys(window.__tabletype.getMap()).length,
  }));
  if (chordState.mapSize > 40) pass('раскладка загружена', `${chordState.mapSize} аккордов`);
  else fail('раскладка пустая', JSON.stringify(chordState));

  // Переключение режима.
  await page.click('#mode-switch [data-mode="grid"]');
  await page.waitForFunction(() => window.__tabletype.state.mode === 'grid', { timeout: 5000 });
  const gridInfo = await page.evaluate(() => ({
    cells: window.__tabletype.state.grid.cells.length,
    modeChip: document.querySelector('#chip-mode')?.textContent,
  }));
  if (gridInfo.cells === 44) pass('режим «Сетка» включился', `${gridInfo.cells} клетки, чип ${gridInfo.modeChip}`);
  else fail('сетка построилась неверно', JSON.stringify(gridInfo));

  // Шпаргалка.
  await page.click('#btn-cheat');
  await page.waitForSelector('#modal-cheat:not([hidden])', { timeout: 5000 });
  const cheatCards = await page.$$eval('#cheat-content .cheat-card', (els) => els.length);
  if (cheatCards > 40) pass('шпаргалка отрисована', `${cheatCards} карточек`);
  else fail('шпаргалка пустая', String(cheatCards));
  mkdirSync('docs', { recursive: true });
  await page.screenshot({ path: path.join('docs', 'screenshot-cheatsheet.png') });

  await page.evaluate(() => {
    document.querySelector('#modal-cheat').hidden = true;
    window.__tabletype.setMode('chord');
    window.__tabletype.startDemo();
  });
  await sleep(1700);
  const demoRunning = await page.evaluate(() => window.__tabletype.state.demo);
  if (demoRunning) pass('анимация демо запускается в браузере');
  await page.screenshot({ path: path.join('docs', 'screenshot.png') });
  console.log('  скриншоты: docs/screenshot.png, docs/screenshot-cheatsheet.png');

  // Настройки открываются.
  await page.click('#btn-settings');
  await page.waitForSelector('#modal-settings:not([hidden])', { timeout: 5000 });
  const mapJsonLen = await page.$eval('#map-json', (el) => el.value.length);
  if (mapJsonLen > 500) pass('редактор раскладки заполнен', `${mapJsonLen} символов JSON`);
  else fail('редактор раскладки пуст', String(mapJsonLen));

  // Ошибки JS.
  const critical = consoleErrors.filter(
    (e) => !/deprecated|wasm|GPU|swiftshader|WebGL|favicon|ERR_CONNECTION_RESET|Failed to load resource|XNNPACK|TensorFlow Lite|INFO:/i.test(e),
  );
  if (pageErrors.length === 0) pass('нет необработанных JS-ошибок');
  else fail('есть JS-исключения', pageErrors.slice(0, 3).join(' | '));
  if (critical.length === 0) pass('нет критичных ошибок в консоли');
  else fail('ошибки в консоли', critical.slice(0, 3).join(' | '));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} проверок пройдено`);
if (failed.length) {
  process.exitCode = 1;
}
