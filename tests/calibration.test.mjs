/**
 * Тесты мастера калибровки: фазы «руки на столе → подняты → ряды → клавиши»,
 * сбор профиля, автоподстройка порогов и гейт «руки подняты».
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

function sectorCenter(sectors, target) {
  if (target.finger === 'thumb') {
    const th = sectors.thumbs.find((x) => x.side === target.side && x.slot === target.slot);
    return th.center;
  }
  const cell = sectors.columns.find((c) => c.id === target.ids[0]) || sectors.columns.find((c) => c.id === target.targetId);
  return cell ? cell.center : null;
}

test('калибровка: полный проход rest → raised → rows → keys, профиль и автоподстройка', () => {
  const kb = new SplitKeyboard({ relocateMs: 3000 });
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, {
    restHoldMs: 200,
    raisedHoldMs: 100,
    tapTimeoutMs: 5000,
  });
  wiz.start(0);

  const hands = makeHands();
  let now = 0;
  // 1) руки на столе
  for (let i = 0; i < 12 && wiz.phase === 'rest'; i++) {
    now += 50;
    wiz.update(hands, [], now);
  }
  assert.equal(wiz.phase, 'raised', 'после покоя — фаза «руки подняты»');
  assert.ok(kb.ready, 'поза зафиксирована');

  // 2) руки подняты
  const raised = makeHands({ dy: -0.14 });
  assert.ok(kb.isRaised(raised), 'гейт «руки подняты» срабатывает');
  for (let i = 0; i < 8 && wiz.phase === 'raised'; i++) {
    now += 50;
    wiz.update(raised, [], now);
  }
  assert.equal(wiz.phase, 'rows', 'после подъёма — фаза «ряды»');
  assert.ok(wiz.raisedDeltaNorm < 0, 'подъём измерен');

  // 3) тапаем по рядам
  let guard = 0;
  while (wiz.phase === 'rows' && guard++ < 100) {
    const target = wiz.target;
    const c = sectorCenter(kb.sectors(), target);
    assert.ok(c, `сектор для цели ${target.label}`);
    now += 60;
    wiz.update(hands, [tapAt(ROLE[target.side], target.finger, c.x, c.y, now)], now);
  }
  assert.equal(wiz.phase, 'keys', 'все ряды размечены');
  assert.equal(wiz.rows.length, 24, '24 тапа по рядам');

  // 4) тапаем по каждой клавише
  const recorded = [];
  guard = 0;
  let doneRes = null;
  while (wiz.phase === 'keys' && guard++ < 100) {
    const target = wiz.target;
    const c = sectorCenter(kb.sectors(), target);
    assert.ok(c, `сектор для клавиши ${target.label}`);
    recorded.push({ id: target.id, key: target.kind === 'thumb' ? null : target.label.match(/«(.)»/)?.[1], x: c.x, y: c.y, side: target.side, finger: target.finger });
    now += 60;
    const res = wiz.update(hands, [tapAt(ROLE[target.side], target.finger, c.x, c.y, now)], now);
    if (res.done) doneRes = res;
  }
  assert.ok(doneRes?.done, 'мастер завершён');
  const profile = doneRes.profile;
  assert.deepEqual(Object.keys(profile.rows).sort(), ['L', 'R'], 'ряды размечены по рукам');
  assert.equal(profile.rows.L.length, 3, 'три ряда слева');
  assert.equal(profile.rows.R.length, 3, 'три ряда справа');
  assert.equal(Object.keys(profile.keys).length, 42, '36 колонок + 6 thumb-клавиш');
  assert.equal(profile.taps, 66, 'собраны метрики всех тапов');
  assert.ok(profile.tuning, 'пороги автоподстроены');
  assert.ok(profile.raisedDeltaNorm < 0);

  // 5) профиль применяется и не ломает попадание в клавиши
  kb.setCalibration(profile);
  tap.applyTuning(profile.tuning);
  for (const r of recorded.slice(0, 10)) {
    const cell = kb.cellFor({ hand: ROLE[r.side], finger: r.finger, x: r.x, y: r.y });
    assert.ok(cell, 'клавиша находится после применения профиля');
  }
});

test('калибровка: пропуск цели и отмена', () => {
  const kb = new SplitKeyboard();
  const tap = new TapDetector();
  const wiz = new CalibrationWizard(kb, tap, { restHoldMs: 100, raisedHoldMs: 100 });
  wiz.start(0);
  const hands = makeHands();
  let now = 0;
  for (let i = 0; i < 12 && wiz.phase !== 'rows'; i++) {
    now += 50;
    wiz.update(i < 5 ? hands : makeHands({ dy: -0.14 }), [], now);
  }
  assert.equal(wiz.phase, 'rows');
  assert.ok(wiz.skip(now), 'пропуск цели');
  assert.equal(wiz.idx, 1);
  wiz.cancel();
  assert.equal(wiz.phase, 'idle');
  assert.equal(wiz.active, false);
});
