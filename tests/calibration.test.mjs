/**
 * Мастер калибровки v2: руки свободно → домашний ряд под пальцами →
 * проверка каждой клавиши → профиль v4 и диагностический отчёт.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult } from '../app/engine/synth.js';
import { HandAnalyzer } from '../app/engine/pipeline.js';
import { TIP_INDEX } from '../app/engine/geometry.js';
import { SplitKeyboard } from '../app/engine/qwerty.js';
import { TapDetector } from '../app/engine/tap.js';
import { CalibrationWizard } from '../app/engine/calibration.js';

const ASPECT = 16 / 9;
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const ROLE = { L: 'Left', R: 'Right' };

function makeHands({ dx = 0, dy = 0 } = {}) {
  const result = synthResult(
    {
      Left: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.63, 0.92],
        handScale: 0.24,
        mirror: false,
        rotation: 0.02,
      },
      Right: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.37, 0.92],
        handScale: 0.24,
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
    hand.tips = {};
    for (const f of FINGERS) {
      hand.tips[f] = { x: hand.displayLandmarks[TIP_INDEX[f]].x, y: hand.displayLandmarks[TIP_INDEX[f]].y };
    }
  }
  return out.hands;
}

function tapAt(hand, finger, x, y, t) {
  return { hand, finger, x, y, t, speed: 3.2, vy: 1.4, vz: 0.8, peak: 3.6, peakVy: 1.8, peakVz: 1.1 };
}

function centerFor(sectors, target) {
  if (target.kind === 'thumb') {
    const th = sectors.thumbs.find((x) => x.side === target.side && x.slot === target.slot);
    return th?.center || null;
  }
  const cell = sectors.columns.find((c) => c.id === target.ids[0]);
  return cell?.center || null;
}

function advanceToVerify(wiz, hands, nowRef) {
  let guard = 0;
  while (wiz.phase === 'rest' && guard++ < 50) {
    nowRef.now += 50;
    wiz.update(hands, [], nowRef.now);
  }
}

test('калибровка: свободные руки → проверка всех клавиш, профиль v4 и диагностика', () => {
  const kb = new SplitKeyboard({ relocateMs: 3000 });
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, { restHoldMs: 200 });
  wiz.start(0);
  const nowRef = { now: 0 };
  const hands = makeHands();

  advanceToVerify(wiz, hands, nowRef);
  assert.equal(wiz.phase, 'verify', 'домашний ряд зафиксирован');
  assert.ok(kb.ready, 'поза зафиксирована');
  assert.equal(wiz.targets.length, 42, '36 клавиш + 6 больших');
  assert.ok(wiz.targets.slice(0, 6).every((t) => t.row === 1), 'сначала домашний ряд');

  const mismatchId = wiz.targets[8].id;
  const skipId = wiz.targets[20].id;
  let didMismatch = false;
  let guard = 0;
  let res = null;
  let learned = [];

  while (wiz.active && guard++ < 200) {
    if (wiz.idx >= wiz.targets.length) {
      nowRef.now += 50;
      res = wiz.update(hands, [], nowRef.now);
      break;
    }
    const target = wiz.target;
    const sectors = kb.sectors();
    const center = centerFor(sectors, target);
    assert.ok(center, `центр для ${target.label}`);

    if (target.id === mismatchId && !didMismatch) {
      const wrong = sectors.columns.find((c) => c.key !== target.key);
      assert.ok(wrong, 'есть другая клавиша');
      nowRef.now += 50;
      const rWrong = wiz.update(
        hands,
        [tapAt(ROLE[target.side], target.finger, wrong.center.x, wrong.center.y, nowRef.now)],
        nowRef.now,
      );
      assert.equal(wiz.idx, wiz.targets.indexOf(target), 'ошибка не сдвигает проверку');
      assert.match(rWrong.message || '', /ожидалась/);
      assert.equal(wiz.diagnostics.at(-1).status, 'wrong');
      didMismatch = true;
      continue;
    }

    if (target.id === skipId) {
      wiz.skip(nowRef.now);
      nowRef.now += 50;
      wiz.update(hands, [], nowRef.now);
      continue;
    }

    nowRef.now += 50;
    res = wiz.update(
      hands,
      [tapAt(ROLE[target.side], target.finger, center.x, center.y, nowRef.now)],
      nowRef.now,
    );
    if (wiz.diagnostics.at(-1)?.status === 'ok') {
      learned.push({ id: target.ids[0], expected: target.token || target.key, side: target.side, finger: target.finger });
    }
    if (res.done) break;
  }

  assert.ok(res?.done, 'мастер завершён');
  const profile = res.profile;
  assert.equal(profile.version, 4);
  assert.deepEqual(Object.keys(profile.rows).sort(), ['L', 'R']);
  assert.equal(profile.rows.L.length, 3);
  assert.equal(profile.rows.R.length, 3);
  assert.equal(profile.skipped, 1, 'одна клавиша пропущена');
  assert.equal(profile.failed, 0, 'ошибок после повтора нет');
  assert.equal(profile.verified, 41, '41 клавиша подтверждена');
  assert.equal(Object.keys(profile.keys).length, 41);
  assert.ok(profile.tuning, 'пороги тап-детектора подстроены');
  assert.ok(wiz.report, 'диагностический отчёт собран');
  assert.equal(wiz.report.summary.total, 42);
  assert.ok(wiz.report.diagnostics.some((d) => d.status === 'wrong'));
  assert.ok(wiz.report.diagnostics.some((d) => d.status === 'skipped'));

  // профиль применяется: центры выученных клавиш попадают в себя
  kb.setCalibration(profile);
  for (const item of learned.slice(0, 12)) {
    const learnedKey = profile.keys[item.id];
    assert.ok(learnedKey, `центр ${item.id} выучен`);
    const p = kb.pointForPolar(item.side, learnedKey.r, learnedKey.theta);
    const cell = kb.cellFor({ hand: ROLE[item.side], finger: item.finger, x: p.x, y: p.y });
    assert.ok(cell, 'клавиша находится');
    assert.equal(cell.token || cell.key, item.expected, 'попадание в выученную клавишу');
  }
});

test('калибровка: пропуск и отмена', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, { restHoldMs: 100 });
  wiz.start(0);
  assert.equal(wiz.skip(0), false, 'до проверки пропускать нечего');
  const hands = makeHands();
  const nowRef = { now: 0 };
  advanceToVerify(wiz, hands, nowRef);
  assert.equal(wiz.phase, 'verify');
  const first = wiz.target;
  assert.ok(wiz.skip(nowRef.now), 'пропуск текущей клавиши');
  assert.equal(wiz.idx, 1);
  assert.equal(wiz.diagnostics.at(-1).status, 'skipped');
  assert.equal(wiz.diagnostics.at(-1).id, first.ids[0]);
  wiz.cancel();
  assert.equal(wiz.phase, 'idle');
  assert.equal(wiz.active, false);
});

test('калибровка по сетке: клавиши записываются как точки личной раскладки', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, {
    skipHome: true,
    capture: true,
    sheetMode: true,
    captureRepsHome: 1,
    captureReps: 1,
    positionOf: (event) => ({ x: event.mmX, y: event.mmY }),
  });
  wiz.start(0);
  assert.equal(wiz.phase, 'verify', 'сетка: сразу обучение');
  assert.equal(wiz.targets.length, 42);
  const target = wiz.target;
  const res = wiz.update(
    {},
    [{
      x: 0.5,
      y: 0.5,
      hand: 'Left',
      finger: target.finger,
      t: 100,
      mmX: 120,
      mmY: 80,
    }],
    100,
  );
  assert.equal(res.done, false);
  assert.equal(wiz.idx, 0, 'после нажатия ждём подтверждения области');
  assert.ok(wiz.pending, 'область подготовлена');
  assert.equal(wiz.learned[target.ids[0]], undefined, 'до подтверждения не сохраняется');
  assert.ok(wiz.confirm(120), 'подтверждаем область');
  assert.equal(wiz.idx, 1, 'клавиша записана');
  const captured = wiz.capturePoints.find((p) => p.id === target.ids[0]);
  assert.ok(captured, 'точка клавиши сохранена');
  assert.equal(captured.x, 120);
  assert.equal(captured.y, 80);
  // повторное слишком близкое место не записывается
  const next = wiz.target;
  const dup = wiz.update(
    {},
    [{ x: 0.5, y: 0.5, hand: 'Left', finger: next.finger, t: 200, mmX: 121, mmY: 81 }],
    200,
  );
  assert.equal(wiz.idx, 1, 'близкая точка отклонена');
  assert.equal(wiz.diagnostics.at(-1).status, 'wrong');
  assert.match(dup.message || '', /слишком близко/);
  wiz.cancel();
});

test('калибровка по сетке: ждём неподвижные руки, строим примерную карту и повторяем нажатия', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const hands = makeHands();
  const wiz = new CalibrationWizard(kb, tap, {
    skipHome: true,
    capture: true,
    sheetMode: true,
    settleMs: 200,
    captureRepsHome: 2,
    captureReps: 1,
    positionOf: (event) => ({ x: event.mmX, y: event.mmY }),
    templateOf: () => {
      const out = {};
      for (const c of kb.sectors().columns) out[c.id] = { x: c.center.x, y: c.center.y };
      for (const t of kb.sectors().thumbs) out[`${t.side}:thumb:${t.slot}`] = { x: t.center.x, y: t.center.y };
      return out;
    },
  });
  wiz.start(0);
  assert.equal(wiz.phase, 'settle', 'сначала ждём неподвижные руки');
  let now = 0;
  for (let i = 0; i < 10 && wiz.phase === 'settle'; i++) {
    now += 50;
    wiz.update(hands, [], now);
  }
  assert.equal(wiz.phase, 'verify', 'после покоя начинаем показывать клавиши');
  assert.equal(wiz.template.length, 42, 'примерная карта построена');
  const target = wiz.target;
  assert.equal(target.reps, 2, 'домашняя клавиша — 2 нажатия');
  now += 50;
  let res = wiz.update({}, [{ x: 0.5, y: 0.5, hand: 'Left', finger: target.finger, t: now, mmX: 100, mmY: 100 }], now);
  assert.equal(wiz.idx, 0, 'после первого нажатия ждём второе');
  assert.match(res.message || '', /нажмите ещё/);
  now += 50;
  res = wiz.update({}, [{ x: 0.5, y: 0.5, hand: 'Left', finger: target.finger, t: now, mmX: 102, mmY: 101 }], now);
  assert.equal(wiz.idx, 0, 'после двух нажатий ждём подтверждения');
  assert.ok(wiz.pending, 'область для подтверждения готова');
  assert.equal(wiz.pending.samples.length, 2);
  assert.ok(wiz.confirm(now + 50), 'подтверждаем область');
  assert.equal(wiz.idx, 1, 'после подтверждения клавиша записана');
  assert.ok(wiz.learned[target.ids[0]], 'точка сохранена');
  assert.equal(wiz.learned[target.ids[0]].reps, 2);
  assert.ok(wiz.learned[target.ids[0]].spreadMm >= 0);
  wiz.cancel();
});

test('калибровка по сетке: нажатие чужой рукой не записывается', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, {
    skipHome: true,
    capture: true,
    sheetMode: true,
    captureRepsHome: 1,
    captureReps: 1,
    positionOf: (event) => ({ x: event.mmX, y: event.mmY }),
  });
  wiz.start(0);
  const target = wiz.target;
  assert.equal(target.side, 'L');
  const res = wiz.update(
    {},
    [{ x: 0.5, y: 0.5, hand: 'Right', finger: target.finger, t: 100, mmX: 100, mmY: 100 }],
    100,
  );
  assert.equal(wiz.idx, 0, 'чужая рука не продвигает калибровку');
  assert.match(res.message || '', /не та рука/);
  assert.equal(wiz.diagnostics.at(-1).status, 'wrong');
  wiz.cancel();
});

test('калибровка по сетке: откат назад и подтверждение предыдущей клавиши', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, {
    skipHome: true,
    capture: true,
    sheetMode: true,
    captureRepsHome: 1,
    captureReps: 1,
    positionOf: (event) => ({ x: event.mmX, y: event.mmY }),
  });
  wiz.start(0);
  const first = wiz.target;
  wiz.update({}, [{ x: 0.5, y: 0.5, hand: 'Left', finger: first.finger, t: 10, mmX: 100, mmY: 100 }], 10);
  assert.ok(wiz.confirm(20));
  const second = wiz.target;
  wiz.update({}, [{ x: 0.5, y: 0.5, hand: 'Left', finger: second.finger, t: 30, mmX: 115, mmY: 100 }], 30);
  assert.ok(wiz.confirm(40));
  assert.equal(wiz.idx, 2);
  assert.ok(wiz.back(50), 'откат назад');
  assert.equal(wiz.idx, 1, 'вернулись к предыдущей');
  assert.equal(wiz.pending.target.ids[0], second.ids[0], 'показываем предыдущую область');
  assert.equal(wiz.learned[second.ids[0]], undefined, 'неподтверждённая точка убрана');
  wiz.cancel();
});
