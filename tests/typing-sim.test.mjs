/**
 * E2E-симулятор «виртуальных рук»:
 *  - печатает слова по видимым секторам и проверяет, что получаются верные буквы;
 *  - бьёт конкретным пальцем по клавише через настоящий конвейер
 *    (синтетические кадры → HandAnalyzer → TapDetector → cellFor), чтобы
 *    поймать ошибки геометрии/детектора без камеры.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult } from '../app/engine/synth.js';
import { HandAnalyzer } from '../app/engine/pipeline.js';
import { TIP_INDEX } from '../app/engine/geometry.js';
import { SplitKeyboard, QwertyResolver, QWERTY_LAYOUT } from '../app/engine/qwerty.js';
import { TapDetector } from '../app/engine/tap.js';

const ASPECT = 16 / 9;
const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const ROLE = { L: 'Left', R: 'Right' };

function makeHands({ dx = 0, dy = 0, scale = 0.24 } = {}) {
  const result = synthResult(
    {
      Left: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.63, 0.92], handScale: scale, mirror: false, rotation: 0.02,
      },
      Right: {
        extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 },
        wrist: [0.37, 0.92], handScale: scale, mirror: true, rotation: -0.02,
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
      hand.tips[f] = {
        x: hand.displayLandmarks[TIP_INDEX[f]].x,
        y: hand.displayLandmarks[TIP_INDEX[f]].y,
      };
    }
  }
  return out.hands;
}

const KEY_INDEX = new Map();
for (const side of ['L', 'R']) {
  for (const col of QWERTY_LAYOUT[side]) {
    col.keys.forEach((key, row) => {
      if (!KEY_INDEX.has(key)) KEY_INDEX.set(key, { side, finger: col.finger, extra: col.extra, row });
    });
  }
}

function findColumnCell(sectors, side, finger, extra, row) {
  return sectors.columns.find(
    (c) => c.side === side && c.finger === finger && c.extra === extra && c.row === row,
  );
}

function tapEventFromCell(cell, hand, finger, t) {
  return { hand: ROLE[hand] ?? hand, finger, x: cell.center.x, y: cell.center.y, t, speed: 4 };
}

/** Печатает слово по видимым центрам секторов (геометрия + резолвер). */
function typeWordOnSectors(kb, word) {
  const sectors = kb.sectors();
  const resolver = new QwertyResolver(kb, { windowMs: 20 });
  let out = '';
  let t = 0;
  for (const ch of word) {
    const key = ch === ' ' ? 'space' : ch;
    let event = null;
    if (key === 'space') {
      const th = sectors.thumbs.find((x) => x.side === 'L' && x.slot === 0);
      event = tapEventFromCell(th, 'L', 'thumb', t);
    } else {
      const info = KEY_INDEX.get(key);
      assert.ok(info, `нет клавиши «${key}»`);
      const cell = findColumnCell(sectors, info.side, info.finger, info.extra, info.row);
      assert.ok(cell, `нет сектора для «${key}»`);
      event = tapEventFromCell(cell, info.side, info.finger, t);
    }
    resolver.push(event);
    t += 40;
    let res = resolver.flush(t);
    while (res) {
      for (const token of res.tokens) {
        if (token === 'space') out += ' ';
        else if (token === 'backspace') out = out.slice(0, -1);
        else if (token === 'enter') out += '\n';
        else out += token;
      }
      t += 40;
      res = resolver.flush(t);
    }
  }
  return out;
}

test('виртуальные руки: слова по секторам печатаются верно', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  for (const word of ['привет', 'мир', 'наука', 'текст', 'ёж', 'с?т,']) {
    const typed = typeWordOnSectors(kb, word);
    assert.equal(typed, word, `«${word}» → «${typed}»`);
  }
});

/** Синтетические кадры: конкретный палец бьёт по клавише. */
function strikeFramesFor(kb, sectors, side, finger, cellLike) {
  const target = cellLike.center;
  const handIndex = side === 'L' ? 0 : 1;
  const tipIdx = TIP_INDEX[finger];
  const dy = 0.07;
  const dz = 0.02;
  const PROFILE_Y = [0, 0.2, 0.6, 0.92, 1.0, 0.92, 0.6, 0.3, 0.1, 0];
  const PROFILE_Z = [0, 0.3, 0.7, 1.0, 0.9, 0.7, 0.4, 0.15, 0.03, 0];
  const frames = [];
  let t = 0;
  const push = (progY, progZ) => {
    const result = synthResult(
      {
        Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
        Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
      },
      { aspect: ASPECT },
    );
    const tip = result.landmarks[handIndex][tipIdx];
    // display x = 1 - raw x; display y = raw y.
    tip.x = 1 - target.x;
    tip.y = target.y - dy * 0.9 + dy * progY;
    tip.z = dz * progZ;
    frames.push({ t, result });
    t += 33;
  };
  for (let i = 0; i < 4; i++) push(0, 0);
  for (let i = 0; i < PROFILE_Y.length; i++) push(PROFILE_Y[i], PROFILE_Z[i]);
  for (let i = 0; i < 4; i++) push(0, 0);
  return frames;
}

function runTapFrames(frames, kb) {
  const analyzer = new HandAnalyzer();
  const tap = new TapDetector();
  const events = [];
  for (const frame of frames) {
    const out = analyzer.analyze(frame.result, frame.t, { aspect: ASPECT });
    events.push(...tap.update(out.hands, frame.t));
  }
  return events;
}

test('виртуальный палец: удар по клавише ловится детектором и маппится в неё', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const sectors = kb.sectors();
  const cases = [
    { key: 'а', side: 'L', finger: 'index', extra: 0, row: 1 },
    { key: 'о', side: 'R', finger: 'index', extra: 0, row: 1 },
    { key: 'ф', side: 'L', finger: 'pinky', extra: 0, row: 1 },
    { key: 'п', side: 'L', finger: 'index', extra: 1, row: 1 },
    { key: 'ж', side: 'R', finger: 'pinky', extra: 0, row: 1 },
  ];
  for (const c of cases) {
    const cell = findColumnCell(sectors, c.side, c.finger, c.extra, c.row);
    assert.ok(cell, `сектор ${c.key}`);
    const events = runTapFrames(strikeFramesFor(kb, sectors, c.side, c.finger, cell), kb);
    const own = events.filter((e) => e.hand === ROLE[c.side] && e.finger === c.finger);
    assert.ok(own.length >= 1, `тап по «${c.key}» не распознан`);
    const mapped = kb.cellFor(own[0]);
    assert.ok(mapped, 'тап не смапился в клавишу');
    assert.equal(mapped.key, c.key, `тап по «${c.key}» ушёл в «${mapped.key}»`);
  }
});

test('виртуальный большой палец: удар по зоне «пробел»', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const sectors = kb.sectors();
  const th = sectors.thumbs.find((x) => x.side === 'L' && x.slot === 0);
  const events = runTapFrames(strikeFramesFor(kb, sectors, 'L', 'thumb', th), kb);
  const own = events.filter((e) => e.hand === 'Left' && e.finger === 'thumb');
  assert.ok(own.length >= 1, 'тап большим пальцем не распознан');
  const mapped = kb.cellFor(own[0]);
  assert.equal(mapped.token, 'space');
});
