/**
 * Тесты QWERTY-режима: раскладка, веерные сектора, стабильность позиции
 * (3 секунды), thumb-зоны и комбо. Без камеры: синтетические руки проходят
 * настоящий HandAnalyzer и превращаются в зеркальные displayLandmarks.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult } from '../app/engine/synth.js';
import { HandAnalyzer } from '../app/engine/pipeline.js';
import { TIP_INDEX } from '../app/engine/geometry.js';
import { SplitKeyboard, QwertyResolver, layoutKeys, QWERTY_LAYOUT, THUMB_LAYOUT } from '../app/engine/qwerty.js';

const ASPECT = 16 / 9;
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const ROLE = { L: 'Left', R: 'Right' };

/** Синтетические руки в зеркальных координатах экрана (как из pipeline). */
function makeHands({ dx = 0, dy = 0, scale = 0.24 } = {}) {
  const result = synthResult(
    {
      Left: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.63, 0.92],
        handScale: scale,
        mirror: false,
        rotation: 0.02,
      },
      Right: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.37, 0.92],
        handScale: scale,
        mirror: true,
        rotation: -0.02,
      },
    },
    { aspect: ASPECT },
  );
  const out = new HandAnalyzer().analyze(result, 0, { aspect: ASPECT });
  for (const role of ['Left', 'Right']) {
    const hand = out.hands[role];
    if (!hand) continue;
    for (const p of hand.displayLandmarks) {
      p.x += dx;
      p.y += dy;
    }
    hand.palm.x += dx;
    hand.palm.y += dy;
    // displayLandmarks и tips делят объекты, поэтому tips пересобираем.
    hand.tips = {};
    for (const f of FINGERS) {
      hand.tips[f] = { x: hand.displayLandmarks[TIP_INDEX[f]].x, y: hand.displayLandmarks[TIP_INDEX[f]].y };
    }
  }
  return out.hands;
}

function cellOf(sectors, side, finger, extra, row) {
  return sectors.columns.find((c) => c.side === side && c.finger === finger && c.extra === extra && c.row === row);
}

function keyAt(kb, sectors, side, finger, extra, row) {
  const c = cellOf(sectors, side, finger, extra, row);
  assert.ok(c, `нет сектора ${side}:${finger}:${extra}:${row}`);
  return kb.cellFor({ hand: ROLE[side], finger, x: c.center.x, y: c.center.y });
}

function tapEvent(kb, sectors, side, finger, extra, row, t = 0, speed = 5) {
  const c = cellOf(sectors, side, finger, extra, row);
  return { hand: ROLE[side], finger, x: c.center.x, y: c.center.y, t, speed };
}

function thumbEvent(sectors, side, slot, t = 0) {
  const c = sectors.thumbs.find((th) => th.side === side && th.slot === slot);
  return { hand: ROLE[side], finger: 'thumb', x: c.center.x, y: c.center.y, t, speed: 5 };
}

test('qwerty layout: 33 буквы + 3 знака, без дублей; мизинец разгружен', () => {
  const keys = [...layoutKeys('L'), ...layoutKeys('R')].map((k) => k.key);
  assert.equal(keys.length, 36, 'по 18 клавиш на руку');
  assert.equal(new Set(keys).size, keys.length, 'клавиши не дублируются');
  for (const ch of 'абвгдеёжзийклмнопрстуфхцчшщъыьэюя') assert.ok(keys.includes(ch), `нет буквы ${ch}`);
  for (const p of ['.', ',', '?']) assert.ok(keys.includes(p), `нет знака ${p}`);

  const PINKY_KEYS = 'йфяхэъзжё.,?';
  for (const side of ['L', 'R']) {
    const pinky = QWERTY_LAYOUT[side].filter((c) => c.finger === 'pinky');
    const pinkyKeys = pinky.flatMap((c) => c.keys);
    assert.equal(pinkyKeys.length, 6, 'на мизинец — две колонки (6 клавиш)');
    assert.ok(pinkyKeys.every((k) => PINKY_KEYS.includes(k)), 'на мизинце только редкие буквы и знаки');
    const thumb = THUMB_LAYOUT[side];
    assert.equal(thumb.length, 3, 'под большим пальцем три клавиши');
  }
});

test('qwerty: калибровка, сектора и попадание в каждую клавишу', () => {
  const kb = new SplitKeyboard();
  const hands = makeHands();
  const done = kb.calibrate(hands);
  assert.deepEqual(done, { L: true, R: true });
  assert.ok(kb.ready);

  const sectors = kb.sectors();
  assert.equal(sectors.columns.length, 36, '2 руки × 6 колонок × 3 ряда');
  assert.equal(sectors.thumbs.length, 6);

  // Сектора отрисовки — замкнутые четырёхугольники, расширяющиеся от запястья.
  for (const c of sectors.columns) {
    assert.equal(c.points.length, 4);
    const w0 = Math.hypot(c.points[0].x - c.points[1].x, c.points[0].y - c.points[1].y);
    const w1 = Math.hypot(c.points[3].x - c.points[2].x, c.points[3].y - c.points[2].y);
    assert.ok(w0 > 0 && w1 > 0);
  }

  // Попадание в центр каждого сектора даёт его клавишу.
  for (const c of sectors.columns) {
    const cell = kb.cellFor({ hand: ROLE[c.side], finger: c.finger, x: c.center.x, y: c.center.y });
    assert.ok(cell, `нет попадания ${c.id}`);
    assert.equal(cell.key, c.key, `сектор ${c.id}`);
  }
  for (const th of sectors.thumbs) {
    const cell = kb.cellFor({ hand: ROLE[th.side], finger: 'thumb', x: th.center.x, y: th.center.y });
    assert.equal(cell.token, th.token, `thumb ${th.side}:${th.slot}`);
  }
});

test('qwerty: раскладка повторяет QWERTY-колонки', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const s = kb.sectors();
  assert.equal(keyAt(kb, s, 'L', 'pinky', 0, 1).key, 'ф');
  assert.equal(keyAt(kb, s, 'L', 'ring', 0, 0).key, 'ц');
  assert.equal(keyAt(kb, s, 'L', 'middle', 0, 1).key, 'в');
  assert.equal(keyAt(kb, s, 'L', 'index', 0, 1).key, 'а');
  assert.equal(keyAt(kb, s, 'L', 'index', 1, 1).key, 'п'); // внутренняя колонка указательного
  assert.equal(keyAt(kb, s, 'R', 'index', 1, 0).key, 'н');
  assert.equal(keyAt(kb, s, 'R', 'index', 0, 1).key, 'о');
  assert.equal(keyAt(kb, s, 'R', 'middle', 0, 1).key, 'л');
  assert.equal(keyAt(kb, s, 'R', 'ring', 0, 1).key, 'д');
  assert.equal(keyAt(kb, s, 'R', 'pinky', 0, 1).key, 'ж');
  // Extra-колонки: у указательных — к центру, у мизинцев — наружу.
  assert.equal(keyAt(kb, s, 'L', 'pinky', -1, 0).key, 'х');
  assert.equal(keyAt(kb, s, 'R', 'pinky', -1, 1).key, ',');
});

test('qwerty: большие пальцы дают три клавиши каждый', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const s = kb.sectors();
  const thumb = (side, slot) => {
    const c = s.thumbs.find((th) => th.side === side && th.slot === slot);
    return kb.cellFor({ hand: ROLE[side], finger: 'thumb', x: c.center.x, y: c.center.y }).token;
  };
  assert.equal(thumb('L', -1), 'shift');
  assert.equal(thumb('L', 0), 'space');
  assert.equal(thumb('L', 1), 'backspace');
  assert.equal(thumb('R', -1), 'lang');
  assert.equal(thumb('R', 0), 'space');
  assert.equal(thumb('R', 1), 'enter');
});

test('qwerty: клавиатура не едет за рукой и переезжает после 3 с покоя', () => {
  const kb = new SplitKeyboard({ relocateMs: 3000 });
  const hands = makeHands();
  kb.calibrate(hands);
  const start = { x: kb.pose.L.wrist.x, y: kb.pose.L.wrist.y };

  const moved = makeHands({ dx: 0.06, dy: 0.03 });
  for (let t = 0; t <= 2900; t += 100) kb.track(moved, t);
  assert.ok(Math.abs(kb.pose.L.wrist.x - start.x) < 1e-6, 'до 3 с клавиатура стоит');
  assert.ok(Math.abs(kb.pose.L.wrist.y - start.y) < 1e-6);
  assert.ok(kb.status(1500).sides.L.countdownMs > 0, 'видим обратный отсчёт');

  kb.track(moved, 3100);
  // Поза хранится в «квадратном» пространстве: X = x*aspect.
  assert.ok(Math.abs(kb.pose.L.wrist.x - (start.x + 0.06 * ASPECT)) < 1e-3, 'после 3 с переехала');
  assert.ok(Math.abs(kb.pose.L.wrist.y - (start.y + 0.03)) < 1e-3);
});

test('qwerty: пока рука не на месте — тапы игнорируются; заморозка держит позу', () => {
  const kb = new SplitKeyboard({ relocateMs: 3000 });
  const hands = makeHands();
  kb.calibrate(hands);
  const s = kb.sectors();
  const home = cellOf(s, 'L', 'index', 0, 1).center;

  // Сильный сдвиг: клавиатура осталась на месте, тап не должен печатать.
  const before = { x: kb.pose.L.wrist.x, y: kb.pose.L.wrist.y };
  const moved = makeHands({ dx: 0.45 });
  kb.track(moved, 100);
  assert.equal(kb.cellFor({ hand: 'Left', finger: 'index', x: home.x, y: home.y }), null, 'позиция уехала');

  // 3 секунды покоя — переезд, снова можно печатать.
  for (let t = 100; t <= 3300; t += 100) kb.track(moved, t);
  assert.ok(Math.abs(kb.pose.L.wrist.x - (before.x + 0.45 * ASPECT)) < 0.01, 'поза переехала вслед за рукой');
  const s2 = kb.sectors();
  assert.ok(kb.cellFor({ hand: 'Left', finger: 'index', x: cellOf(s2, 'L', 'index', 0, 1).center.x, y: cellOf(s2, 'L', 'index', 0, 1).center.y }));

  // Заморозка (тап): клавиатура не шевелится, даже если рука ушла.
  const frozenAt = { x: kb.pose.L.wrist.x, y: kb.pose.L.wrist.y };
  kb.freeze(4000);
  const again = makeHands({ dx: 0.7 });
  for (let t = 4100; t <= 7000; t += 100) kb.track(again, t);
  assert.ok(Math.abs(kb.pose.L.wrist.x - frozenAt.x) < 1e-6, 'заморозка держит позу');
  assert.ok(Math.abs(kb.pose.L.wrist.y - frozenAt.y) < 1e-6);
});

test('qwerty resolver: комбо правая рука указательный+средний = backspace', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const s = kb.sectors();
  const resolver = new QwertyResolver(kb, { windowMs: 60 });
  resolver.push(tapEvent(kb, s, 'R', 'index', 0, 1, 0));
  resolver.push(tapEvent(kb, s, 'R', 'middle', 0, 1, 10));
  assert.equal(resolver.flush(50), null, 'ждём окно комбо');
  const res = resolver.flush(100);
  assert.equal(res.kind, 'combo');
  assert.deepEqual(res.tokens, ['backspace']);
});

test('qwerty resolver: одиночный тап печатает букву, shift делает её заглавной', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const s = kb.sectors();
  const resolver = new QwertyResolver(kb, { windowMs: 60 });

  resolver.push(tapEvent(kb, s, 'L', 'index', 0, 1, 0));
  const single = resolver.flush(100);
  assert.equal(single.kind, 'key');
  assert.deepEqual(single.tokens, ['а']);

  // Оба больших пальца — комбо shift.
  resolver.push(thumbEvent(s, 'L', 0, 200));
  resolver.push(thumbEvent(s, 'R', 0, 210));
  const shift = resolver.flush(300);
  assert.equal(shift.kind, 'combo');
  assert.deepEqual(shift.tokens, []);

  resolver.push(tapEvent(kb, s, 'L', 'index', 0, 1, 400));
  const upper = resolver.flush(500);
  assert.deepEqual(upper.tokens, ['А'], 'первая буква после shift — заглавная');
});

test('qwerty resolver: без клавиатуры тап не печатает', () => {
  const kb = new SplitKeyboard();
  const resolver = new QwertyResolver(kb, { windowMs: 60 });
  resolver.push({ hand: 'Left', finger: 'index', x: 0.3, y: 0.6, t: 0, speed: 5 });
  const res = resolver.flush(100);
  assert.equal(res.kind, 'miss');
  assert.deepEqual(res.tokens, []);
});

test('qwerty: нет мёртвых зон — любая точка под пальцем даёт ближайшую клавишу', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  for (const side of ['L', 'R']) {
    for (const finger of ['index', 'middle', 'ring', 'pinky', 'thumb']) {
      for (let x = 0.02; x < 0.98; x += 0.12) {
        for (let y = 0.1; y < 0.98; y += 0.12) {
          const cell = kb.cellFor({ hand: ROLE[side], finger, x, y });
          assert.ok(cell, `нет клавиши ${side}:${finger} в (${x.toFixed(2)}, ${y.toFixed(2)})`);
        }
      }
    }
  }
});

test('qwerty: сектора широкие и смежные — соседние ряды делят границу', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const sectors = kb.sectors();
  const byId = new Map(sectors.columns.map((c) => [c.id, c]));
  const close = (p, q) => Math.hypot(p.x - q.x, p.y - q.y) < 1e-9;
  const same = (a, b) => (close(a[0], b[0]) && close(a[1], b[1])) || (close(a[0], b[1]) && close(a[1], b[0]));

  for (const side of ['L', 'R']) {
    for (const finger of ['index', 'middle', 'ring', 'pinky']) {
      const extras = [...new Set(sectors.columns.filter((c) => c.side === side && c.finger === finger).map((c) => c.extra))];
      for (const extra of extras) {
        for (let row = 0; row < 2; row++) {
          const far = byId.get(`${side}:${finger}:${extra}:${row}`);
          const near = byId.get(`${side}:${finger}:${extra}:${row + 1}`);
          assert.ok(same([far.points[2], far.points[3]], [near.points[0], near.points[1]]), `ряды ${side}:${finger}:${extra} ${row}-${row + 1} не смежные`);
        }
      }
      // base и extra-колонка делят боковую границу
      const base = sectors.columns.filter((c) => c.side === side && c.finger === finger && c.extra === 0);
      const inner = sectors.columns.filter((c) => c.side === side && c.finger === finger && c.extra === 1);
      const outer = sectors.columns.filter((c) => c.side === side && c.finger === finger && c.extra === -1);
      for (let row = 0; row < 3; row++) {
        if (inner.length) {
          const b = base.find((c) => c.row === row);
          const e = inner.find((c) => c.row === row);
          assert.ok(same([b.points[1], b.points[2]], [e.points[0], e.points[3]]), `inner-колонка ${side}:${finger}:${row} не смежная`);
        }
        if (outer.length) {
          const b = base.find((c) => c.row === row);
          const e = outer.find((c) => c.row === row);
          assert.ok(same([b.points[0], b.points[3]], [e.points[1], e.points[2]]), `outer-колонка ${side}:${finger}:${row} не смежная`);
        }
      }
    }
  }
});

test('qwerty: профиль калибровки сдвигает центры клавиш', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const s = kb.sectors();
  const home = cellOf(s, 'L', 'index', 0, 1);
  const id = 'L:index:0:1';
  // Сдвигаем центр «а» вверх на 0.2 размера кисти (как будто рука так нажимает).
  const size = kb.pose.L.size;
  kb.setCalibration({ rows: [], keys: { [id]: { aNorm: 0.2, b: 0.1 } } });
  const tap = { hand: 'Left', finger: 'index', x: (home.center.x + 0.05), y: home.center.y - 0.1 };
  const cell = kb.cellFor(tap);
  assert.ok(cell, 'клавиша найдена');
  // при сдвинутом центре «а» точка ближе к «а», а не к верхнему ряду
  assert.equal(cell.key, 'а');
  void size;
});
