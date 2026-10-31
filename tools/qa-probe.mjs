/**
 * Независимая headless-проба TableType (puppeteer-core + настоящий Chrome).
 *
 * Проверяет готовность UI к демонстрации: страница грузится без JS-ошибок,
 * MediaPipe и камера-заглушка инициализируются, демо печатает «привет»,
 * переключаются режимы, шпаргалка содержит все 48 аккордов, настройки
 * открываются. Отдельно — что без рук в кадре приложение не падает.
 *
 * Запуск (сервер должен быть поднят):
 *   cd tabletype && node tools/qa-probe.mjs
 * Переменные окружения: APP_URL, CHROME_PATH.
 */

import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const CHROME_PATH =
  process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const APP_URL = process.env.APP_URL || 'http://127.0.0.1:8765/app/';
const SCREENSHOT = path.resolve('docs', 'qa-screenshot.png');

const results = [];
const pass = (name, detail = '') => {
  results.push({ name, ok: true, detail });
  console.log(`✔ ${name}${detail ? ' — ' + detail : ''}`);
};
const fail = (name, detail = '') => {
  results.push({ name, ok: false, detail });
  console.error(`✖ ${name}${detail ? ' — ' + detail : ''}`);
};
const check = (name, cond, detail = '') => (cond ? pass(name, detail) : fail(name, detail));
// Информационные находки: не влияют на exit code (это ревью-риски, а не приёмка).
const warn = (name, detail = '') => console.log(`⚠ ${name}${detail ? ' — ' + detail : ''}`);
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
  await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });

  // 1. Модули и отладочный API.
  try {
    await page.waitForFunction(() => Boolean(window.__tabletype?.state), { timeout: 30000 });
    pass('страница загрузилась, window.__tabletype доступен');
  } catch (err) {
    const debug = await page.evaluate(() => ({
      hasApi: Boolean(window.__tabletype),
      ready: document.readyState,
      scripts: [...document.scripts].map((s) => s.src),
      chips: [...document.querySelectorAll('.chip')].map((c) => `${c.id}:${c.dataset.state}`),
    }));
    fail('window.__tabletype не появился', JSON.stringify(debug));
    throw err;
  }

  // 2. Камера-заглушка и модель.
  try {
    await page.waitForFunction(
      () => {
        const camera = document.querySelector('#chip-camera')?.dataset.state;
        const model = document.querySelector('#chip-model')?.dataset.state;
        return camera !== 'loading' && model !== 'loading';
      },
      { timeout: 120000 },
    );
  } catch (err) {
    fail('камера/модель не завершили инициализацию за 120 с');
    throw err;
  }
  const chips = await page.evaluate(() => ({
    camera: document.querySelector('#chip-camera')?.dataset.state,
    model: document.querySelector('#chip-model')?.dataset.state,
    cameraText: document.querySelector('#chip-camera .chip-text')?.textContent,
    modelText: document.querySelector('#chip-model .chip-text')?.textContent,
  }));
  check('камера (fake device) = ok', chips.camera === 'ok', `${chips.cameraText}`);
  check('MediaPipe HandLandmarker = ok', chips.model === 'ok', `${chips.modelText}`);

  // 3. Без рук в кадре (fake camera) приложение не падает.
  await sleep(1200);
  const noHands = await page.evaluate(() => ({
    left: Boolean(window.__tabletype.state.hands.Left),
    right: Boolean(window.__tabletype.state.hands.Right),
    chip: document.querySelector('#chip-hands')?.dataset.state,
    banner: !document.querySelector('#banner')?.hidden,
    mode: window.__tabletype.state.mode,
  }));
  check('без рук: нет исключений/падения', pageErrors.length === 0, pageErrors.slice(0, 2).join(' | '));
  check('без рук: состояние рук пустое', noHands.left === false && noHands.right === false, JSON.stringify(noHands));
  check('без рук: чип «руки» = idle', noHands.chip === 'idle', String(noHands.chip));

  // 3b. MediaPipe на реальных пикселях: открытая ладонь из фикстуры.
  // (debug-хук window.__tabletype.detectImage гоняет фото через IMAGE-режим.)
  const real = await page.evaluate(async () => {
    try {
      return await window.__tabletype.detectImage('/tests/fixtures/palm-open.jpg');
    } catch (err) {
      return { error: String((err && err.message) || err) };
    }
  });
  const realHand = real.left || real.right;
  const realExt = realHand?.extension || {};
  const realFingers = ['index', 'middle', 'ring', 'pinky'];
  check(
    'MediaPipe на реальной фотографии: рука найдена',
    Boolean(realHand),
    realHand ? `роль ${realHand.role}, rawLabels ${JSON.stringify(real.rawLabels)}` : JSON.stringify(real),
  );
  check(
    'реальная открытая ладонь: 4 пальца выпрямлены (extension > 0.8)',
    Boolean(realHand) && realFingers.every((f) => realExt[f] > 0.8),
    JSON.stringify(realExt),
  );
  const mirroredReal = await page.evaluate(async () => {
    try {
      return await window.__tabletype.detectImage('/tests/fixtures/palm-open-mirrored.jpg');
    } catch (err) {
      return { error: String((err && err.message) || err) };
    }
  });
  check(
    'зеркалирование картинки меняет raw handedness',
    Boolean(real.rawLabels?.[0] && mirroredReal.rawLabels?.[0]) &&
      real.rawLabels[0] !== mirroredReal.rawLabels[0],
    `${real.rawLabels?.[0]} -> ${mirroredReal.rawLabels?.[0]}`,
  );

  // 4. Демо без камеры: синтетические руки -> аккорды -> «привет».
  const demoText = await page.evaluate(() => window.__tabletype.runDemoInstant());
  check('демо печатает «привет»', demoText === 'привет', `«${demoText}»`);
  const outValue = await page.$eval('#out', (el) => el.value);
  check('текст попал в #out', outValue === 'привет', JSON.stringify(outValue));
  const mapSize = await page.evaluate(() => Object.keys(window.__tabletype.getMap()).length);
  check('раскладка загружена', mapSize === 48, `${mapSize} аккордов`);

  // 5. Переключение режима grid (44 клетки) и обратно.
  await page.click('#mode-switch [data-mode="grid"]');
  await page.waitForFunction(() => window.__tabletype.state.mode === 'grid', { timeout: 5000 });
  const grid = await page.evaluate(() => ({
    cells: window.__tabletype.state.grid.cells.length,
    firstToken: window.__tabletype.state.grid.cells[0].token,
    chip: document.querySelector('#chip-mode')?.textContent,
  }));
  check('режим «Сетка»: 44 клетки', grid.cells === 44, `${grid.cells}, чип ${grid.chip}`);
  check('верхняя левая клетка — space', grid.firstToken === 'space', String(grid.firstToken));

  // Информационная проверка (риск grid-режима): pickPointer в main.js берёт
  // кончик указательного пальца даже при полностью согнутой руке. Лежащая на
  // столе рука, чей согнутый палец оказался над клеткой, «печатает» за dwellMs.
  const curled = await page.evaluate(async () => {
    const st = window.__tabletype;
    // Чистое состояние: иначе сглаживатель/буферы от демо и «телепорт» руки
    // между кадрами сами по себе дают и тапы, и смещённые координаты.
    st.state.analyzer.reset();
    st.state.presence.reset();
    st.state.tap.reset();
    st.state.decoder.reset();
    st.state.text.setText('');
    st.panels.setText('', st.state.text.stats());
    const { synthResult } = await import('./engine/synth.js');
    const result = synthResult(
      { Left: { extension: {}, wrist: [0.9028900565171879, 0.7278944206693305], handScale: 0.12 } },
      { aspect: 16 / 9 },
    );
    // 3 кадра, чтобы сглаживание/гистерезис стабилизировались; dwell 320 мс.
    for (const t of [1000, 1200, 1400]) st.processDetection(result, t, 16 / 9);
    return {
      text: st.state.text.text,
      last: st.state.lastTokens,
      hover: st.state.hoverCell?.id,
      ext: st.state.hands.Left?.extension.index,
    };
  });
  if (curled.text.includes(' ')) {
    warn(
      'grid: полностью согнутая (лежащая) рука всё равно «наводит» и печатает',
      `extension.index=${curled.ext}, текст="${curled.text}", last=${JSON.stringify(curled.last)}`,
    );
  } else {
    pass('grid: согнутая рука не печатает (курсор требует выпрямленного пальца)');
  }

  await page.click('#mode-switch [data-mode="chord"]');
  await page.waitForFunction(() => window.__tabletype.state.mode === 'chord', { timeout: 5000 });
  const backChip = await page.$eval('#chip-mode', (el) => el.textContent);
  check('возврат в режим «Аккорды»', backChip === 'АККОРДЫ', String(backChip));

  // После информационной grid-проверки восстанавливаем демо-текст для скриншота.
  const restored = await page.evaluate(() => window.__tabletype.runDemoInstant());
  if (restored !== 'привет') warn('не удалось восстановить демо-текст для скриншота', JSON.stringify(restored));

  // 6. Шпаргалка: 48 карточек для RU.
  await page.evaluate(() => window.__tabletype.setLang('ru'));
  await page.click('#btn-cheat');
  await page.waitForSelector('#modal-cheat:not([hidden])', { timeout: 5000 });
  const cheat = await page.evaluate(() => ({
    cards: document.querySelectorAll('#cheat-content .cheat-card').length,
    countText: document.querySelector('#cheat-count')?.textContent || '',
    title: document.querySelector('#modal-cheat h2')?.textContent || '',
  }));
  check('шпаргалка открылась', cheat.title.length > 0, cheat.title.trim());
  check('шпаргалка: 48 карточек', cheat.cards === 48, `${cheat.cards}; ${cheat.countText}`);
  await page.evaluate(() => {
    document.querySelector('#modal-cheat').hidden = true;
  });

  // 7. Настройки открываются, JSON раскладки заполнен.
  await page.click('#btn-settings');
  await page.waitForSelector('#modal-settings:not([hidden])', { timeout: 5000 });
  const settings = await page.evaluate(() => ({
    visible: !document.querySelector('#modal-settings').hidden,
    mapJsonLen: document.querySelector('#map-json')?.value.length || 0,
    modeValue: document.querySelector('#set-chord-mode')?.value,
  }));
  check('настройки открылись', settings.visible === true);
  check('редактор раскладки заполнен', settings.mapJsonLen > 500, `${settings.mapJsonLen} символов JSON`);
  await page.evaluate(() => {
    document.querySelector('#modal-settings').hidden = true;
  });

  // 8. Скриншот финального состояния (после демо, режим аккордов).
  mkdirSync(path.dirname(SCREENSHOT), { recursive: true });
  await page.screenshot({ path: SCREENSHOT });
  console.log(`  скриншот: ${path.relative(process.cwd(), SCREENSHOT)}`);

  // 9. Ошибки JS/консоли.
  const critical = consoleErrors.filter(
    (e) =>
      !/deprecated|wasm|GPU|swiftshader|WebGL|favicon|Failed to load resource|XNNPACK|TensorFlow Lite|INFO:/i.test(
        e,
      ),
  );
  check('нет необработанных JS-ошибок (pageerror)', pageErrors.length === 0, pageErrors.slice(0, 3).join(' | '));
  check('нет критичных ошибок в консоли', critical.length === 0, critical.slice(0, 3).join(' | '));
  if (consoleErrors.length) {
    console.log(`  (всего ошибок консоли: ${consoleErrors.length}, из них отфильтровано как некритичные: ${consoleErrors.length - critical.length})`);
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} проверок пройдено`);
if (failed.length) process.exitCode = 1;
