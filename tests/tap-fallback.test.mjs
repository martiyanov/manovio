/** Резервный детектор мягких тапов по вертикальному ходу пальца. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult } from '../app/engine/synth.js';
import { HandAnalyzer } from '../app/engine/pipeline.js';
import { TapDetector } from '../app/engine/tap.js';

const ASPECT = 16 / 9;
const BASE = {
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
};

function tipFrame(dy = 0, dz = 0) {
  const result = synthResult(BASE, { aspect: ASPECT });
  const tip = result.landmarks[0][8];
  tip.y += dy;
  tip.z += dz;
  return result;
}

function runTap(dy, frameMs) {
  const an = new HandAnalyzer();
  const tap = new TapDetector();
  const events = [];
  let t = 0;
  const push = (y, z) => {
    const out = an.analyze(tipFrame(y, z), t, { aspect: ASPECT });
    events.push(...tap.update(out.hands, t));
    t += frameMs;
  };
  for (let i = 0; i < 4; i++) push(0, 0);
  const profile = [0, 0.2, 0.6, 0.92, 1, 0.92, 0.6, 0.3, 0.1, 0];
  for (const p of profile) push(dy * p, 0.02 * p);
  for (let i = 0; i < 4; i++) push(0, 0);
  return events;
}

test('tap: мягкий медленный тап ловится резервным детектором', () => {
  const events = runTap(0.02, 50);
  assert.equal(events.length, 1, 'один тап');
  assert.equal(events[0].fallback, true, 'сработал резервный путь');
  assert.ok(events[0].travel >= 0.01);
});

test('tap: обычный удар ловится один раз (без дубля)', () => {
  const events = runTap(0.07, 33);
  assert.equal(events.length, 1, 'ровно одно событие');
});

test('tap: перенос/поворот кисти не даёт резервных тапов', () => {
  const cases = [];
  for (let i = 0; i < 30; i++) {
    const s = Math.sin(i / 4) * 0.05;
    cases.push({
      ...BASE,
      Left: { ...BASE.Left, wrist: [0.63 + s, 0.92] },
    });
    cases.push({
      ...BASE,
      Left: { ...BASE.Left, wrist: [0.63, 0.92 + s] },
    });
    cases.push({
      ...BASE,
      Left: { ...BASE.Left, rotation: 0.02 + s * 3 },
    });
  }
  const an = new HandAnalyzer();
  const tap = new TapDetector();
  const events = [];
  let t = 0;
  for (const result of cases) {
    const out = an.analyze(synthResult(result, { aspect: ASPECT }), t, { aspect: ASPECT });
    events.push(...tap.update(out.hands, t));
    t += 33;
  }
  assert.equal(events.filter((e) => e.fallback).length, 0, 'резервных ложных нет');
});
