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

  // Ориентация кадра: переключение меняет CSS-трансформации видео и оверлея.
  const orient = await page.evaluate(() => {
    const select = document.querySelector('#orient-select');
    if (!select) return { ok: false };
    select.value = 'rot180';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    const videoT = getComputedStyle(document.querySelector('#video')).transform;
    const overlayT = getComputedStyle(document.querySelector('#overlay')).transform;
    return { ok: true, value: select.value, videoT, overlayT };
  });
  if (orient.ok && orient.videoT !== 'none' && orient.overlayT !== 'none') {
    pass('ориентация кадра переключается', `${orient.value}: video=${orient.videoT}, overlay=${orient.overlayT}`);
  } else {
    fail('ориентация кадра не переключилась', JSON.stringify(orient));
  }
  await page.evaluate(() => {
    const select = document.querySelector('#orient-select');
    select.value = 'mirror';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });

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

  // QWERTY: выбор камеры, калибровка по синтетическим рукам, сектора и тап.
  const camOptions = await page.$$eval('#cam-select option', (els) => els.length);
  if (camOptions >= 1) pass('выбор камеры доступен', `${camOptions} вариант(а)`);
  else fail('в списке камер нет вариантов');

  const qwerty = await page.evaluate(async () => {
    const { synthResult } = await import('/app/engine/synth.js');
    const aspect = 16 / 9;
    const result = synthResult(
      {
        Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.72, 0.92], handScale: 0.19, mirror: false, rotation: 0.02 },
        Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.28, 0.92], handScale: 0.19, mirror: true, rotation: -0.02 },
      },
      { aspect },
    );
    for (let i = 0; i < 4; i++) window.__tabletype.processDetection(result, 1000 + i * 33, aspect);
    window.__tabletype.calibrate();
    const kb = window.__tabletype.state.qwerty;
    const sectors = kb.sectors();
    const cell = sectors.columns.find((c) => c.side === 'L' && c.finger === 'index' && !c.extra && c.row === 1);
    window.__tabletype.fireToken('clear', 1100);
    window.__tabletype.state.qwertyResolver.push({
      hand: 'Left',
      finger: 'index',
      x: cell.center.x,
      y: cell.center.y,
      t: 1200,
      speed: 5,
    });
    window.__tabletype.processDetection({ landmarks: [], handedness: [] }, 1400, aspect);
    return {
      mode: window.__tabletype.state.mode,
      chip: document.querySelector('#chip-mode')?.textContent,
      cells: sectors.columns.length,
      thumbs: sectors.thumbs.length,
      text: window.__tabletype.getText(),
      lastTokens: window.__tabletype.state.lastTokens,
    };
  });
  if (qwerty.mode === 'qwerty' && qwerty.chip === 'QWERTY') pass('QWERTY — режим по умолчанию', qwerty.chip);
  else fail('режим по умолчанию не QWERTY', JSON.stringify(qwerty));
  if (qwerty.cells === 36 && qwerty.thumbs === 6) {
    pass('сектора QWERTY построены', `${qwerty.cells} секторов, ${qwerty.thumbs} thumb-клавиш`);
  } else {
    fail('сектора QWERTY не построены', JSON.stringify(qwerty));
  }
  if (qwerty.text === 'а') pass('тап по сектору печатает букву', JSON.stringify(qwerty.lastTokens));
  else fail('тап по сектору не напечатал', JSON.stringify(qwerty));

  // Мастер калибровки: запускается и отменяется кнопкой.
  await page.click('#btn-calibrate');
  await page.waitForFunction(() => Boolean(window.__tabletype.state.wizard), { timeout: 5000 });
  const wizardStart = await page.evaluate(() => ({
    phase: window.__tabletype.state.wizard?.phase,
    skipHidden: Boolean(document.querySelector('#btn-wizard-skip')?.hidden),
  }));
  await page.click('#btn-calibrate');
  await page.waitForFunction(() => !window.__tabletype.state.wizard, { timeout: 5000 });
  if (wizardStart.phase === 'rest' && wizardStart.skipHidden) {
    pass('мастер калибровки запускается', `фаза ${wizardStart.phase}`);
  } else {
    fail('мастер калибровки не запустился', JSON.stringify(wizardStart));
  }

  // Печатный лист: привязка, ожидание неподвижных рук, примерная карта и обучение.
  const sheetState = await page.evaluate(async () => {
    const { SHEET, homographyFromQuad, applyHomography } = await import('/app/engine/sheet.js');
    const { synthResult } = await import('/app/engine/synth.js');
    const { HandAnalyzer } = await import('/app/engine/pipeline.js');
    const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
    const quad = [
      { x: 0.2, y: 0.25 },
      { x: 0.8, y: 0.25 },
      { x: 0.8, y: 0.85 },
      { x: 0.2, y: 0.85 },
    ];
    const map = homographyFromQuad(src, quad);
    const applied = window.__tabletype.applySheet(map, 'smoke');
    document.querySelector('#btn-calibrate').click();
    const wizard = window.__tabletype.state.wizard;
    const started = { phase: wizard?.phase, capture: Boolean(wizard?.captureMode) };
    const result = synthResult(
      {
        Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
        Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
      },
      { aspect: 16 / 9 },
    );
    const hands = new HandAnalyzer().analyze(result, 0, { aspect: 16 / 9 }).hands;
    let now = performance.now();
    for (let i = 0; i < 40 && wizard.phase === 'settle'; i++) {
      now += 50;
      wizard.update(hands, [], now);
    }
    const settled = {
      phase: wizard.phase,
      targets: wizard.targets.length,
      template: wizard.template.length,
      reps: wizard.target?.reps,
    };
    const target = wizard.target;
    const d1 = applyHomography(map, { x: 100, y: 110 });
    const d2 = applyHomography(map, { x: 102, y: 111 });
    const d3 = applyHomography(map, { x: 101, y: 112 });
    wizard.update({}, [{ x: d1.x, y: d1.y, hand: 'Left', finger: target.finger, t: now + 50 }], now + 50);
    const afterFirst = wizard.idx;
    wizard.update({}, [{ x: d2.x, y: d2.y, hand: 'Left', finger: target.finger, t: now + 100 }], now + 100);
    const afterSecond = Boolean(wizard.pending);
    wizard.update({}, [{ x: d3.x, y: d3.y, hand: 'Left', finger: target.finger, t: now + 150 }], now + 150);
    const pending = Boolean(wizard.pending);
    document.querySelector('#btn-wizard-ok').click();
    return {
      applied,
      started,
      settled,
      afterFirst,
      afterSecond,
      pending,
      idx: wizard.idx,
      learned: Object.keys(wizard.learned).length,
      spread: wizard.learned[target.ids[0]]?.spreadMm,
    };
  });
  await page.evaluate(() => {
    document.querySelector('#btn-calibrate')?.click();
    document.querySelector('#btn-sheet-reset').click();
    document.querySelector('#btn-layout-reset')?.click();
  });
  if (sheetState.started.phase === 'settle' && sheetState.started.capture) {
    pass('лист: сначала ждём неподвижные руки', sheetState.started.phase);
  } else {
    fail('лист: нет гейта покоя', JSON.stringify(sheetState));
  }
  if (sheetState.settled.phase === 'verify' && sheetState.settled.template === 42 && sheetState.settled.reps === 3) {
    pass('лист: примерная карта и 3 нажатия', `${sheetState.settled.template} клавиш, ${sheetState.settled.reps} нажатия`);
  } else {
    fail('лист: примерная карта не построилась', JSON.stringify(sheetState));
  }
  if (sheetState.afterFirst === 0 && !sheetState.afterSecond && sheetState.pending && sheetState.idx === 1 && sheetState.learned === 1) {
    pass('лист: клавиша записана после подтверждения', `разброс ${sheetState.spread} мм`);
  } else {
    fail('лист: подтверждение области не сработало', JSON.stringify(sheetState));
  }

  // Для скриншота: показываем синтетические руки поверх секторов (presence
  // держит их 220 мс, поэтому снимок успевает застать).
  await page.evaluate(async () => {
    const { synthResult } = await import('/app/engine/synth.js');
    const aspect = 16 / 9;
    const result = synthResult(
      {
        Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.72, 0.92], handScale: 0.19, mirror: false, rotation: 0.02 },
        Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.28, 0.92], handScale: 0.19, mirror: true, rotation: -0.02 },
      },
      { aspect },
    );
    const now = performance.now();
    for (let i = 0; i < 5; i++) window.__tabletype.processDetection(result, now - (5 - i) * 33, aspect);
    window.__tabletype.calibrate();
  });
  await sleep(60);
  // Для документации: прячем «зелёную» заглушку камеры, оставляем только
  // сектора и скелеты рук.
  await page.evaluate(() => {
    document.querySelector('#video').style.visibility = 'hidden';
  });
  await page.screenshot({ path: path.join('docs', 'screenshot-qwerty.png') });
  // Как это выглядит в перевёрнутом виде (когда камера смотрит иначе):
  // заново показываем синтетические руки, чтобы на снимке был скелет.
  await page.evaluate(async () => {
    const { synthResult } = await import('/app/engine/synth.js');
    const aspect = 16 / 9;
    const result = synthResult(
      {
        Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.72, 0.92], handScale: 0.19, mirror: false, rotation: 0.02 },
        Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.28, 0.92], handScale: 0.19, mirror: true, rotation: -0.02 },
      },
      { aspect },
    );
    const now = performance.now();
    for (let i = 0; i < 5; i++) window.__tabletype.processDetection(result, now - (5 - i) * 33, aspect);
    window.__tabletype.calibrate();
    const select = document.querySelector('#orient-select');
    select.value = 'rot180';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await sleep(80);
  await page.screenshot({ path: path.join('docs', 'screenshot-qwerty-rot180.png') });
  await page.evaluate(() => {
    const select = document.querySelector('#orient-select');
    select.value = 'mirror';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    document.querySelector('#video').style.visibility = '';
  });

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

  const mouseUI = await page.evaluate(() => ({
    checkbox: Boolean(document.querySelector('#set-mouse')),
    status: document.querySelector('#mouse-status')?.textContent || '',
    sens: Boolean(document.querySelector('#set-mouse-sens')),
  }));
  if (mouseUI.checkbox && mouseUI.sens) pass('настройки мыши на месте', `статус: ${mouseUI.status}`);
  else fail('настройки мыши не найдены', JSON.stringify(mouseUI));

  const soundUI = await page.evaluate(() => ({
    checkbox: Boolean(document.querySelector('#set-sound')),
    preset: Boolean(document.querySelector('#set-sound-preset')),
    test: Boolean(document.querySelector('#btn-sound-test')),
    played: window.__tabletype.getSound ? window.__tabletype.getSound().test() : false,
  }));
  if (soundUI.checkbox && soundUI.preset && soundUI.test) pass('настройки звука на месте');
  else fail('настройки звука не найдены', JSON.stringify(soundUI));
  if (soundUI.played) pass('звук нажатия проигрывается');
  else fail('звук нажатия не проигрался', JSON.stringify(soundUI));

  const sheetUI = await page.evaluate(() => ({
    button: Boolean(document.querySelector('#btn-sheet')),
    pdf: Boolean(document.querySelector('a[href*="tabletype-sheet-a4.pdf"]')),
    status: document.querySelector('#sheet-status')?.textContent || '',
  }));
  if (sheetUI.button && sheetUI.pdf) pass('настройки листа на месте', sheetUI.status);
  else fail('настройки листа не найдены', JSON.stringify(sheetUI));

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
