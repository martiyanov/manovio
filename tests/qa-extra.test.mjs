/**
 * Дополнительные (независимые) QA-тесты TableType.
 *
 * Не дублируют tests/engine.test.mjs: здесь сквозные сценарии и граничные
 * случаи, найденные при ревью кода (сетка от руки до текста, direct-режим,
 * ложные тапы при переносе руки, стабильность при пропадании руки,
 * перестановка handedness, валидация пользовательской раскладки).
 *
 * Запуск: node --test tests/*.test.mjs  (или npm test)
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult, synthChordSequence } from '../app/engine/synth.js';
import { HandAnalyzer, HandPresenceBuffer } from '../app/engine/pipeline.js';
import { ChordDecoder, bitsFromHands, parseCode } from '../app/engine/chord.js';
import { LANG_MAPS, activeMap, validateMap } from '../app/engine/maps.js';
import { TextEngine } from '../app/engine/text.js';
import { TapDetector, DwellSelector } from '../app/engine/tap.js';
import { buildGrid, hitTest, DEFAULT_GRID_RECT } from '../app/engine/layout.js';

const ASPECT = 16 / 9;

// ---------------------------------------------------------------------------
// сквозной grid-режим: синтетическая рука -> analyzer -> hitTest -> dwell -> текст
// ---------------------------------------------------------------------------

test('qa grid: палец в клетке «space» проходит путь analyzer -> hitTest -> dwell -> токен', () => {
  // Рука в «сырых» (незеркальных) координатах кадра. Кладём её так, чтобы
  // после зеркалирования кончик указательного оказался в клетке r0c0 (space).
  const result = synthResult(
    {
      Left: { extension: { index: 1 }, wrist: [0.9195, 0.8485], handScale: 0.12 },
      Right: { extension: {}, wrist: [0.08, 0.9], handScale: 0.15 },
    },
    { aspect: ASPECT },
  );
  // Новая конвенция handedness: метки synthResult = реальным ролям, анализ по умолчанию не меняет их.
  const analyzer = new HandAnalyzer();
  const out = analyzer.analyze(result, 0, { aspect: ASPECT });

  assert.ok(out.hands.Left && out.hands.Right, 'обе руки распознаны');
  // Зеркальный кадр: левая рука пользователя должна быть левее правой.
  assert.ok(out.hands.Left.palm.x < out.hands.Right.palm.x, 'Л слева, П справа');

  const hand = out.hands.Left;
  assert.equal(hand.extended.index, true);
  const tip = hand.tips.index;
  assert.ok(tip && Number.isFinite(tip.x) && Number.isFinite(tip.y));

  const grid = buildGrid(DEFAULT_GRID_RECT, 'ru');
  assert.equal(grid.cells.length, 44);
  const cell = hitTest(grid, { x: tip.x, y: tip.y });
  assert.ok(cell, `кончик (${tip.x.toFixed(3)}, ${tip.y.toFixed(3)}) должен попасть в клетку`);
  assert.equal(cell.token, 'space', `ожидали space, получили ${cell.token}`);
  assert.equal(cell.id, 'r0c0');

  // Координаты зеркальные: «сырая» (незеркальная) точка в сетку не попадает.
  assert.equal(hitTest(grid, { x: 1 - tip.x, y: tip.y }), null, 'сетка живёт в зеркальном пространстве');

  // Dwell: до истечения задержки не срабатывает, после — ровно один раз.
  const dwell = new DwellSelector({ dwellMs: 320 });
  assert.equal(dwell.update(cell.id, 0).fired, false);
  assert.equal(dwell.update(cell.id, 300).fired, false, '300 < 320 мс');
  const fired = dwell.update(cell.id, 330);
  assert.equal(fired.fired, true);
  assert.equal(dwell.update(cell.id, 700).fired, false, 'без ухода с клетки не повторяется');

  const text = new TextEngine();
  text.apply([cell.token]);
  assert.equal(text.text, ' ');
});

// ---------------------------------------------------------------------------
// direct-режим декодера
// ---------------------------------------------------------------------------

test('qa chord/direct: переключение между разными аккордами без нейтрали печатает каждый', () => {
  const decoder = new ChordDecoder({ holdMs: 100, cooldownMs: 40, mode: 'direct' });
  const a = parseCode('L:01000|R:00000');
  const b = parseCode('L:00100|R:00000');
  const events = [];
  const feed = (bits, t) => {
    for (const ev of decoder.push(bits, t).events) events.push([t, ev.code]);
  };
  decoder.push(a, 0);
  feed(a, 120); // a напечатан
  decoder.push(b, 160);
  feed(b, 280); // b напечатан без нейтрали
  decoder.push(a, 320);
  feed(a, 440); // снова a без нейтрали
  assert.deepEqual(
    events.map((e) => e[1]),
    ['L:01000|R:00000', 'L:00100|R:00000', 'L:01000|R:00000'],
    'три переключения — три события',
  );
});

test('qa chord/direct (регрессия): удержанный аккорд печатается один раз, после нейтрали — снова', () => {
  // Ранее в direct-режиме armed=true после срабатывания давал автоповтор:
  // удержанный аккорд печатался каждые holdMs+cooldown. Починено в
  // app/engine/chord.js: повтор того же кода запрещён, но ДРУГОЙ аккорд
  // по-прежнему печатается без нейтрали (см. тест выше).
  const code = 'L:01000|R:00000';
  const bits = parseCode(code);
  const decoder = new ChordDecoder({ holdMs: 100, cooldownMs: 40, mode: 'direct' });
  let fires = 0;
  for (let t = 0; t <= 800; t += 20) fires += decoder.push(bits, t).events.length;
  assert.equal(fires, 1, `удержание не должно автоповторяться (срабатываний: ${fires})`);

  // Возврат в нейтраль снова разрешает печать того же аккорда.
  decoder.push(parseCode('L:00000|R:00000'), 820);
  decoder.push(bits, 840);
  const afterNeutral = decoder.push(bits, 960).events.length;
  assert.equal(afterNeutral, 1, 'после нейтрали тот же аккорд печатается снова');
});

// ---------------------------------------------------------------------------
// tap-детектор
// ---------------------------------------------------------------------------

test('qa tap: быстрый «горб» пальца детектится', () => {
  const tap = new TapDetector();
  let fired = [];
  // подъём (y уменьшается) и быстрое опускание на стол
  const series = [
    [0, 0.52],
    [30, 0.45],
    [60, 0.42],
    [90, 0.58],
  ];
  for (const [t, y] of series) {
    fired = tap.update([{ key: 'R:index', hand: 'Right', finger: 'index', x: 0.6, y, scale: 0.2 }], t);
    if (fired.length) break;
  }
  assert.equal(fired.length, 1);
  assert.equal(fired[0].hand, 'Right');
  assert.equal(fired[0].finger, 'index');
});

test('qa tap: медленный перенос руки вниз/вбок не даёт ложного тапа', () => {
  const tap = new TapDetector();
  let fires = 0;
  // 0.25 кадра по y и 0.3 по x за 900 мс — обычный перенос руки.
  for (let t = 0; t <= 900; t += 33) {
    const k = t / 900;
    const s = { key: 'L:index', hand: 'Left', finger: 'index', x: 0.3 + 0.3 * k, y: 0.35 + 0.25 * k, scale: 0.2 };
    fires += tap.update([s], t).length;
  }
  assert.equal(fires, 0, 'плавный перенос не должен печатать');
});

test('qa tap (регрессия): пропажа руки >200 мс и возврат ниже не даёт ложного тапа', () => {
  // Ранее буфер тапа хранил старые точки: рука исчезала и появлялась в новом
  // (более низком) месте — детектор видел «быстрое опускание» и печатал.
  // Починено в app/engine/tap.js: при паузе >200 мс буфер и armed сбрасываются.
  const tap = new TapDetector();
  const sample = (t, y) => [{ key: 'L:index', hand: 'Left', finger: 'index', x: 0.4, y, scale: 0.2 }];
  let fires = 0;
  for (const t of [0, 33, 66]) fires += tap.update(sample(t, 0.45), t).length;
  for (const t of [100, 200, 300]) fires += tap.update([], t).length; // рука пропала
  fires += tap.update(sample(400, 0.95), 400).length; // вернулась намного ниже
  assert.equal(fires, 0, 'возврат руки в новом месте не должен считаться тапом');
});

// ---------------------------------------------------------------------------
// валидация пользовательской раскладки
// ---------------------------------------------------------------------------

test('qa maps: validateMap ловит дубликаты токенов и пустые аккорды', () => {
  const good = validateMap(LANG_MAPS.ru);
  assert.equal(good.ok, true, `встроенная ru-раскладка должна быть валидной: ${good.errors.join('; ')}`);

  const broken = JSON.parse(JSON.stringify(LANG_MAPS.ru));
  broken['L:00010|R:00000'] = ['е']; // «е» уже закреплена за L:01000
  broken['L:00000|R:00000'] = ['x']; // аккорд из нуля пальцев = состояние отдыха
  const res = validateMap(broken);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('дважды')), `нет ошибки дубликата: ${res.errors.join('; ')}`);
  assert.ok(res.errors.some((e) => e.includes('пустой аккорд')), `нет ошибки пустого аккорда: ${res.errors.join('; ')}`);
});

test('qa maps: validateMap отвергает не-объект и пустой список токенов', () => {
  assert.equal(validateMap(null).ok, false);
  assert.equal(validateMap([]).ok, false);
  const bad = { 'L:01000|R:00000': [], 'L:00100|R:00000': ['а'] };
  const res = validateMap(bad);
  assert.equal(res.ok, false);
  assert.ok(res.errors.some((e) => e.includes('пустой список токенов')));
});

// ---------------------------------------------------------------------------
// TextEngine: backspace / space / enter / lang / макрос
// ---------------------------------------------------------------------------

test('qa text: backspace, space, enter, макрос, lang и граница пустой строки', () => {
  const t = new TextEngine();
  t.apply(['м', 'а', 'к']);
  t.apply(['backspace']);
  assert.equal(t.text, 'ма');
  t.apply(['space']);
  assert.equal(t.text, 'ма ');
  t.apply(['enter']);
  assert.equal(t.text, 'ма \n');
  t.apply(['привет']);
  assert.equal(t.text, 'ма \nпривет', 'макрос вставляется целиком');

  const ev = t.apply(['lang']);
  assert.equal(ev.events[0].type, 'lang');
  assert.equal(t.text, 'ма \nпривет', 'переключение языка не меняет текст');

  t.apply(['clear']);
  assert.equal(t.text, '');
  const empty = t.apply(['backspace']);
  assert.equal(empty.events[0].type, 'noop', 'backspace на пустой строке — noop');
  assert.equal(empty.changed, false);
});

// ---------------------------------------------------------------------------
// handedness / зеркалирование
// ---------------------------------------------------------------------------

test('qa pipeline: конвенция handedness по умолчанию, swap переключает роли', () => {
  const cfg = {
    // Незеркальный кадр: левая рука пользователя справа (x=0.64), правая слева (x=0.36).
    Left: { extension: { index: 1 }, wrist: [0.64, 0.85] },
    Right: { extension: { middle: 1 }, wrist: [0.36, 0.85] },
  };
  // Новая конвенция (MediaPipe >= 0.10.5, незеркальный getUserMedia):
  // метки = реальным рукам, HandAnalyzer по умолчанию их НЕ меняет.
  const result = synthResult(cfg, { aspect: ASPECT });
  assert.deepEqual(
    result.handedness.map((h) => h[0].categoryName),
    ['Left', 'Right'],
    'synthResult по умолчанию отдаёт метки, равные ролям',
  );

  const normal = new HandAnalyzer().analyze(result, 0, { aspect: ASPECT });
  assert.equal(normal.hands.Left.extended.index, true);
  assert.equal(normal.hands.Right.extended.middle, true);
  assert.ok(normal.hands.Left.palm.x < normal.hands.Right.palm.x, 'Л слева на экране');

  // Кнопка «Л↔П» (swapHandedness=true) меняет роли: левая рука станет «правой»
  // и окажется на правой половине экрана — этот случай ловит checkHandOrder().
  const swapped = new HandAnalyzer({ swapHandedness: true }).analyze(result, 0, { aspect: ASPECT });
  assert.equal(swapped.hands.Right.extended.index, true);
  assert.equal(swapped.hands.Left.extended.middle, true);
  assert.ok(swapped.hands.Left.palm.x > swapped.hands.Right.palm.x);
});

// ---------------------------------------------------------------------------
// стабильность при пропадании руки
// ---------------------------------------------------------------------------

test('qa presence: 1-2 кадра без руки удерживаются со старым состоянием, после grace — сброс', () => {
  const analyzer = new HandAnalyzer();
  const presence = new HandPresenceBuffer({ graceMs: 220 });
  const result = synthResult({ Left: { extension: { index: 1 }, wrist: [0.4, 0.85] } });

  const first = analyzer.analyze(result, 0, { aspect: ASPECT });
  let hands = presence.update(first.hands, 0);
  assert.ok(hands.Left, 'рука есть');

  // Рука пропала на 1 кадр (33 мс) и на 2-й (66 мс) — состояние держится.
  hands = presence.update({ Left: null, Right: null }, 33);
  assert.ok(hands.Left && hands.Left.stale, 'пропажа 1 кадра удержана');
  assert.equal(hands.Left.extended.index, true, 'биты не сброшены');
  hands = presence.update({ Left: null, Right: null }, 66);
  assert.ok(hands.Left && hands.Left.stale, 'пропажа 2 кадров удержана');

  // После grace (220 мс от последнего реального кадра) рука пропадает.
  hands = presence.update({ Left: null, Right: null }, 250);
  assert.equal(hands.Left, null, 'после grace состояние сбрасывается');
});

test('qa stability: 2 кадра без рук посреди удержания не рвут ввод', () => {
  const frames = synthChordSequence({
    lang: 'ru',
    tokens: ['п', 'р', 'и'],
    fps: 30,
    holdFrames: 7,
    neutralFrames: 4,
    aspect: ASPECT,
  });
  const analyzer = new HandAnalyzer();
  const presence = new HandPresenceBuffer({ graceMs: 220 });
  const decoder = new ChordDecoder({ holdMs: 120, mode: 'neutral' });
  const text = new TextEngine();
  const map = activeMap('ru');

  for (let i = 0; i < frames.length; i++) {
    const frame = frames[i];
    // Кадры 5-6 приходятся на первое удержание: модель «моргнула» на 2 кадра.
    const result = i === 5 || i === 6 ? { landmarks: [], handedness: [] } : frame.result;
    const out = analyzer.analyze(result, frame.t, { aspect: ASPECT });
    const hands = presence.update(out.hands, frame.t);
    for (const ev of decoder.push(bitsFromHands(hands), frame.t).events) {
      const tokens = map[ev.code];
      if (tokens) text.apply(tokens);
    }
  }
  assert.equal(text.text, 'при', 'двухкадровая пропажа не должна терять/дублировать буквы');
});
