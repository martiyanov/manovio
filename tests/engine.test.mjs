/**
 * Юнит-тесты движка TableType. Запуск: node --test tests/
 * Без браузера и без камеры: все данные синтетические.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { allExtensions, handScale, clamp01 } from '../app/engine/geometry.js';
import { handLocalPoints, synthResult, synthChordSequence, synthStrikeSequence } from '../app/engine/synth.js';
import { HandAnalyzer, HandPresenceBuffer } from '../app/engine/pipeline.js';
import {
  ChordDecoder,
  codeFromBits,
  parseCode,
  bitsFromHands,
  chordSize,
  NEUTRAL_CODE,
} from '../app/engine/chord.js';
import { LANG_MAPS, activeMap, findCodeForToken, validateMap, groupMapBySize } from '../app/engine/maps.js';
import { TextEngine } from '../app/engine/text.js';
import { TapDetector, DwellSelector } from '../app/engine/tap.js';
import { buildGrid, hitTest, fitGridRectFromHands, DEFAULT_GRID_RECT } from '../app/engine/layout.js';

// ---------- геометрия и синтетика ----------

test('geometry: выпрямленный палец даёт extension > 0.85, согнутый < 0.4', () => {
  const straight = allExtensions(handLocalPoints({ index: 1, middle: 1, ring: 1, pinky: 1, thumb: 1 }));
  for (const f of ['index', 'middle', 'ring', 'pinky']) {
    assert.ok(straight[f] > 0.85, `${f} straight: ${straight[f]}`);
  }
  assert.ok(straight.thumb > 0.8, `thumb straight: ${straight.thumb}`);

  const curled = allExtensions(handLocalPoints({}));
  for (const f of ['index', 'middle', 'ring', 'pinky']) {
    assert.ok(curled[f] < 0.42, `${f} curled: ${curled[f]}`);
  }
  assert.ok(curled.thumb < 0.42, `thumb curled: ${curled.thumb}`);
});

test('geometry: масштаб кисти инвариантен к переносу и масштабу', () => {
  const base = handLocalPoints({ index: 1 });
  const s1 = handScale(base);
  const moved = base.map(([x, y, z]) => [x + 3, y - 2, z]);
  const scaled = base.map(([x, y, z]) => [x * 2, y * 2, z * 2]);
  assert.ok(Math.abs(handScale(moved) - s1) < 1e-9);
  assert.ok(Math.abs(handScale(scaled) - s1 * 2) < 1e-9);
});

// ---------- пайплайн ----------

test('pipeline: назначает роли Left/Right и читает состояния пальцев', () => {
  const analyzer = new HandAnalyzer();
  const result = synthResult(
    {
      // Незеркальный кадр: левая рука пользователя справа, но метки
      // MediaPipe (>= 0.10.5) уже соответствуют реальным рукам.
      Left: { extension: { index: 1, middle: 0, ring: 0, pinky: 0, thumb: 0 }, wrist: [0.64, 0.85] },
      Right: { extension: { index: 0, middle: 1, ring: 0, pinky: 0, thumb: 0 }, wrist: [0.36, 0.85] },
    },
  );
  const out = analyzer.analyze(result, 1000, { aspect: 16 / 9 });
  assert.ok(out.hands.Left && out.hands.Right, 'обе руки найдены');
  assert.equal(out.hands.Left.extended.index, true);
  assert.equal(out.hands.Left.extended.middle, false);
  assert.equal(out.hands.Right.extended.middle, true);
  assert.equal(out.hands.Right.extended.index, false);
  // зеркальные координаты: у левой руки палец левее
  assert.ok(out.hands.Left.palm.x < out.hands.Right.palm.x);
});

test('pipeline: гистерезис не дёргается на границе порога', () => {
  const analyzer = new HandAnalyzer({ swapHandedness: false, enterThreshold: 0.6, exitThreshold: 0.45 });
  // Уровни синтетики подобраны так, чтобы метрика extension была
  // между exit (0.45) и enter (0.6): ~0.47-0.55.
  const values = [
    handLocalPoints({ index: 0.45 }),
    handLocalPoints({ index: 0.47 }),
    handLocalPoints({ index: 0.43 }),
  ];
  const res = {
    landmarks: [values[0].map(([x, y, z]) => ({ x, y, z }))],
    handedness: [[{ categoryName: 'Left', score: 1 }]],
  };
  // После первого кадра бит остаётся false, пока extension < enter.
  analyzer.analyze(res, 0, { aspect: 1 });
  for (let i = 1; i < values.length; i++) {
    res.landmarks[0] = values[i].map(([x, y, z]) => ({ x, y, z }));
    const out = analyzer.analyze(res, i * 33, { aspect: 1 });
    assert.equal(out.hands.Left.extended.index, false, 'дрожание не должно включать бит');
  }
});

test('pipeline: короткое пропадание руки удерживается буфером', () => {
  const analyzer = new HandAnalyzer();
  const result = synthResult({ Left: { extension: { index: 1 }, wrist: [0.4, 0.85] } });
  const out = analyzer.analyze(result, 1000, { aspect: 1 });
  const buffer = new HandPresenceBuffer({ graceMs: 220 });
  const kept = buffer.update(out.hands, 1100);
  assert.ok(kept.Left, 'рука удержана');
  const dropped = buffer.update({ Left: null, Right: null }, 1400);
  assert.equal(dropped.Left, null, 'после grace рука пропадает');
});

// ---------- аккорды ----------

test('chord: кодирование/декодирование битов', () => {
  const bits = parseCode('L:01100|R:00010');
  assert.equal(bits.L.index, true);
  assert.equal(bits.L.middle, true);
  assert.equal(bits.R.ring, true);
  assert.equal(codeFromBits(bits), 'L:01100|R:00010');
  assert.equal(chordSize(bits), 3);
  assert.equal(codeFromBits(parseCode(NEUTRAL_CODE)), NEUTRAL_CODE);
});

test('chord: декодер требует удержания holdMs и нейтрали между аккордами', () => {
  const decoder = new ChordDecoder({ holdMs: 120, mode: 'neutral' });
  const code = 'L:01000|R:00000';
  const bits = parseCode(code);
  // 1 кадр — рано
  let r = decoder.push(bits, 0);
  assert.equal(r.events.length, 0);
  r = decoder.push(bits, 60);
  assert.equal(r.events.length, 0, '60 мс < 120 мс');
  r = decoder.push(bits, 130);
  assert.equal(r.events.length, 1, 'сработало после удержания');
  assert.equal(r.events[0].code, code);
  // тот же аккорд дальше — не повторяется
  r = decoder.push(bits, 200);
  assert.equal(r.events.length, 0);
  // без нейтрали другой аккорд не печатается
  r = decoder.push(parseCode('L:00100|R:00000'), 400);
  r = decoder.push(parseCode('L:00100|R:00000'), 600);
  assert.equal(r.events.length, 0, 'нужен отдых между аккордами');
  // нейтраль -> снова можно
  r = decoder.push(parseCode(NEUTRAL_CODE), 620);
  assert.equal(r.armed, true);
  r = decoder.push(parseCode('L:00100|R:00000'), 700);
  r = decoder.push(parseCode('L:00100|R:00000'), 830);
  assert.equal(r.events.length, 1, 'после отдыха печатает');
});

test('chord: direct-режим позволяет печатать без полного отдыха', () => {
  const decoder = new ChordDecoder({ holdMs: 100, mode: 'direct' });
  const a = parseCode('L:01000|R:00000');
  const b = parseCode('L:00100|R:00000');
  decoder.push(a, 0);
  assert.equal(decoder.push(a, 120).events.length, 1);
  decoder.push(b, 220);
  assert.equal(decoder.push(b, 330).events.length, 1, 'другой аккорд печатается без нейтрали');
});

test('chord: direct-режим не автоповторяет один и тот же удержанный аккорд', () => {
  const decoder = new ChordDecoder({ holdMs: 100, mode: 'direct' });
  const code = parseCode('L:01000|R:00000');
  decoder.push(code, 0);
  assert.equal(decoder.push(code, 120).events.length, 1, 'первое срабатывание');
  let repeats = 0;
  for (let t = 140; t <= 900; t += 33) repeats += decoder.push(code, t).events.length;
  assert.equal(repeats, 0, 'удержанный аккорд не должен повторяться в direct-режиме');
  // Отпустили и нажали снова — печатается ещё раз.
  decoder.push(parseCode(NEUTRAL_CODE), 1000);
  decoder.push(code, 1050);
  assert.equal(decoder.push(code, 1180).events.length, 1, 'после нейтрали печатается снова');
});

test('maps: обе раскладки валидны и уникальны', () => {
  for (const lang of ['ru', 'en']) {
    const map = LANG_MAPS[lang];
    const v = validateMap(map);
    assert.ok(v.ok, `${lang}: ${v.errors.join(', ')}`);
  }
  // все 33 буквы русского алфавита в раскладке ru
  const ruLetters = new Set(
    Object.values(LANG_MAPS.ru)
      .flat()
      .filter((t) => t.length === 1 && /[а-яё]/i.test(t))
      .map((t) => t.toLowerCase()),
  );
  const alphabet = 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя';
  for (const ch of alphabet) assert.ok(ruLetters.has(ch), `нет буквы ${ch}`);
  // все 26 букв английского
  const enLetters = new Set(
    Object.values(LANG_MAPS.en)
      .flat()
      .filter((t) => t.length === 1 && /[a-z]/i.test(t)),
  );
  for (const ch of 'abcdefghijklmnopqrstuvwxyz') assert.ok(enLetters.has(ch), `нет буквы ${ch}`);
});

test('maps: группировка по размеру аккорда', () => {
  const groups = groupMapBySize(activeMap('ru'));
  assert.ok(groups.length >= 4);
  assert.ok(groups.every(([, entries]) => entries.length > 0));
});

// ---------- текст ----------

test('text: вставка, пробел, удаление, макрос, переключение языка', () => {
  const t = new TextEngine();
  t.apply(['п', 'р', 'и']);
  t.apply(['space']);
  t.apply(['привет']);
  t.apply(['backspace']);
  let ev = t.apply(['lang']);
  assert.equal(ev.events[0].type, 'lang');
  assert.equal(t.text, 'при приве');
  t.apply(['clear']);
  assert.equal(t.text, '');
});

// ---------- интеграция: аккорды -> текст ----------

test('integration: синтетическая последовательность «привет» печатается аккордами', () => {
  const tokens = [...'привет'];
  const frames = synthChordSequence({ lang: 'ru', tokens, fps: 30, holdFrames: 7, neutralFrames: 4, aspect: 16 / 9 });
  const analyzer = new HandAnalyzer();
  const decoder = new ChordDecoder({ holdMs: 120, mode: 'neutral' });
  const text = new TextEngine();
  const map = activeMap('ru');

  for (const frame of frames) {
    const out = analyzer.analyze(frame.result, frame.t, { aspect: 16 / 9 });
    const bits = bitsFromHands(out.hands);
    const r = decoder.push(bits, frame.t);
    for (const ev of r.events) {
      const tk = map[ev.code];
      if (tk) text.apply(tk);
    }
  }
  assert.equal(text.text, 'привет');
});

test('integration: одиночные нажатия без удержания не печатают', () => {
  const frames = synthChordSequence({ lang: 'ru', tokens: ['е'], fps: 30, holdFrames: 1, neutralFrames: 2, aspect: 16 / 9 });
  const analyzer = new HandAnalyzer();
  const decoder = new ChordDecoder({ holdMs: 120, mode: 'neutral' });
  const map = activeMap('ru');
  let printed = 0;
  for (const frame of frames) {
    const out = analyzer.analyze(frame.result, frame.t, { aspect: 16 / 9 });
    const r = decoder.push(bitsFromHands(out.hands), frame.t);
    for (const ev of r.events) if (map[ev.code]) printed++;
  }
  assert.equal(printed, 0, 'слишком короткое удержание не должно печатать');
});

// ---------- tap / dwell / сетка ----------

// Прогон синтетических кадров через настоящий конвейер (анализ -> детектор).
function runTapFrames(frames) {
  const analyzer = new HandAnalyzer();
  const tap = new TapDetector();
  const events = [];
  for (const frame of frames) {
    const out = analyzer.analyze(frame.result, frame.t, { aspect: 16 / 9 });
    events.push(...tap.update(out.hands, frame.t));
  }
  return events;
}

// Имитация переноса всей кисти: сдвиг всех точек на dy каждый кадр.
function driftFrames(frames, dyPerFrame) {
  return frames.map((frame, i) => {
    const result = structuredClone(frame.result);
    for (const lms of result.landmarks) for (const p of lms) p.y += dyPerFrame * i;
    return { t: frame.t, result };
  });
}

// Фейковые руки для проверки автомата без геометрии: двигается один палец.
function fakeHands({ finger = 'index', speed = 0, vz = 0, vy = 0, dExt = 0 } = {}) {
  const fingers = {};
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    const moving = f === finger;
    fingers[f] = {
      ext: 1,
      dExt: moving ? dExt : 0,
      tipSpeed: moving ? speed : 0,
      speedRaw: moving ? speed : 0,
      vy: moving ? vy : 0,
      vyRaw: moving ? vy : 0,
      vz: moving ? vz : 0,
      vzRaw: moving ? vz : 0,
      displayTip: { x: 0.4, y: 0.5 },
    };
  }
  return { Left: { fingers }, Right: null };
}

test('dwell: срабатывает после удержания и не повторяется без ухода с клетки', () => {
  const dwell = new DwellSelector({ dwellMs: 300 });
  assert.equal(dwell.update('a', 0).fired, false);
  assert.equal(dwell.update('a', 150).fired, false);
  assert.equal(dwell.update('a', 320).fired, true);
  assert.equal(dwell.update('a', 400).fired, false, 'не повторяется');
  dwell.update(null, 410);
  dwell.update('a', 420);
  assert.equal(dwell.update('a', 800).fired, true, 'после ухода и возврата снова срабатывает');
});

test('tap v2: удар выпрямленным пальцем о стол детектируется ровно один раз', () => {
  const events = runTapFrames(synthStrikeSequence({ hand: 'Left', finger: 'index' }));
  assert.equal(events.length, 1, `событий: ${events.length}`);
  assert.equal(events[0].hand, 'Left');
  assert.equal(events[0].finger, 'index');
  // Позиция — в зеркальных координатах экрана: левая рука левее центра.
  assert.ok(events[0].x > 0 && events[0].x < 0.5, `x=${events[0].x}`);
  assert.ok(events[0].y > 0 && events[0].y < 1, `y=${events[0].y}`);
});

test('tap v2: покой (без движения) не даёт событий', () => {
  const frames = synthStrikeSequence({ dy: 0, dz: 0, leadFrames: 5, tailFrames: 20 });
  assert.equal(runTapFrames(frames).length, 0);
});

test('tap v2 (регрессия): быстрый перенос всей кисти не даёт ложных тапов', () => {
  const base = synthStrikeSequence({ dy: 0, dz: 0, leadFrames: 2, tailFrames: 10 });
  // 0.04 кадра за кадр при 30 к/с и кисти ~0.21 — это ~5.8 размера кисти/с,
  // выше порога удара. Без компенсации переноса сработали бы все пять пальцев.
  const events = runTapFrames(driftFrames(base, 0.04));
  assert.equal(events.length, 0, `событий: ${events.length}`);
});

test('tap v2 (регрессия): удар на фоне переноса кисти — только ударивший палец', () => {
  const strike = synthStrikeSequence({ hand: 'Left', finger: 'middle' });
  const events = runTapFrames(driftFrames(strike, 0.03));
  assert.equal(events.length, 1, `событий: ${events.length}`);
  assert.equal(events[0].finger, 'middle', 'соседние пальцы не срабатывают');
});

test('tap v2: рефрактерный период и отсутствие ложных на движении', () => {
  const tap = new TapDetector({ refractoryMs: 180, armTimeoutMs: 250 });
  const fire = (t, speed, vz, vy = 1.5) => tap.update(fakeHands({ speed, vz, vy }), t).length;
  assert.equal(fire(0, 8, 3), 0, 'разгон взводит палец');
  assert.equal(fire(33, 0.5, 0.1), 1, 'торможение -> событие');
  assert.equal(fire(100, 8, 3), 0, 'взвод повторно');
  assert.equal(fire(133, 0.5, 0.1), 0, 'рефрактерный период не даёт второго события');
  assert.equal(fire(200, 8, 3), 0);
  assert.equal(fire(233, 0.5, 0.1), 1, 'после рефрактерного снова можно');

  const moving = new TapDetector({ armTimeoutMs: 250 });
  const move = (t, speed, vz) => moving.update(fakeHands({ speed, vz, vy: 2 }), t).length;
  assert.equal(move(0, 8, 3), 0);
  assert.equal(move(150, 8, 3), 0);
  assert.equal(move(260, 8, 3), 0, 'непрерывное движение без торможения — не тап');
});

test('tap v3: автоподстройка порогов по собранным тапам', () => {
  const tap = new TapDetector();
  const before = tap.opts.strikeTh;
  const samples = Array.from({ length: 10 }, (_, i) => ({
    peak: 2.5 + i * 0.15,
    peakVy: 1.0 + i * 0.08,
    peakVz: 0.7 + i * 0.05,
    vy: 1.1,
    vz: 0.6,
  }));
  const tuned = tap.tuneFromSamples(samples);
  assert.ok(tuned, 'профиль подстройки получен');
  assert.ok(tap.opts.strikeTh < before, 'порог удара стал ниже (ловит слабые тапы)');
  assert.ok(tuned.strikeTh > 0.5);
  assert.equal(tap.zSign, 1);
  const snap = tap.snapshot();
  const other = new TapDetector();
  other.applyTuning(snap);
  assert.equal(other.opts.strikeTh, tap.opts.strikeTh);
});

test('tap v2: возврат руки после пропажи не даёт ложного тапа', () => {
  const frames = synthStrikeSequence({ dy: 0, dz: 0, leadFrames: 3, tailFrames: 0 });
  // Рука пропала на ~360 мс.
  for (let i = 1; i <= 11; i++) {
    frames.push({ t: 66 + i * 33, result: { landmarks: [], handedness: [] } });
  }
  // Вернулась ниже на 0.15 кадра — это перенос, а не удар; затем настоящий удар.
  const after = synthStrikeSequence({ leadFrames: 0, tailFrames: 4 });
  const t0 = 66 + 12 * 33;
  after.forEach((frame, i) => {
    const result = structuredClone(frame.result);
    for (const lms of result.landmarks) for (const p of lms) p.y += 0.15;
    frames.push({ t: t0 + i * 33, result });
  });
  const events = runTapFrames(frames);
  assert.equal(events.length, 1, `после пропажи только настоящий удар, событий: ${events.length}`);
});

test('layout: сетка 4×11, hitTest и авто-подгонка', () => {
  const grid = buildGrid(DEFAULT_GRID_RECT, 'ru');
  assert.equal(grid.cells.length, 44);
  const cell = grid.cells[0];
  const hit = hitTest(grid, { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 });
  assert.ok(hit);
  assert.equal(hit.id, 'r0c0');
  assert.equal(hit.token, 'space');
  assert.equal(hitTest(grid, { x: -1, y: -1 }), null);

  const hands = {
    Left: {
      tips: { index: { x: 0.2, y: 0.7 }, middle: { x: 0.3, y: 0.7 }, ring: { x: 0.4, y: 0.7 }, pinky: { x: 0.5, y: 0.7 } },
      displayLandmarks: [{ x: 0.25, y: 0.9 }, ...Array(20).fill({ x: 0.25, y: 0.9 })],
      palm: { x: 0.25, y: 0.85 },
    },
    Right: {
      tips: { index: { x: 0.6, y: 0.7 }, middle: { x: 0.7, y: 0.7 }, ring: { x: 0.8, y: 0.7 }, pinky: { x: 0.9, y: 0.7 } },
      displayLandmarks: [{ x: 0.75, y: 0.9 }, ...Array(20).fill({ x: 0.75, y: 0.9 })],
      palm: { x: 0.75, y: 0.85 },
    },
  };
  const rect = fitGridRectFromHands(hands);
  assert.ok(rect.w > 0 && rect.w <= 0.98);
  assert.ok(rect.h > 0 && rect.h <= 0.98);
  assert.ok(rect.x >= 0 && rect.y >= 0);
});
