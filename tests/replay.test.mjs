/** Replay записи: синтетический «виртуальный палец» через JSONL-формат. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { synthResult } from '../app/engine/synth.js';
import { HandAnalyzer } from '../app/engine/pipeline.js';
import { SplitKeyboard } from '../app/engine/qwerty.js';
import { replayRecording } from '../app/engine/replay.js';

const ASPECT = 16 / 9;

function makeHands() {
  const result = synthResult(
    {
      Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
      Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
    },
    { aspect: ASPECT },
  );
  return new HandAnalyzer().analyze(result, 0, { aspect: ASPECT }).hands;
}

function baseResult() {
  return synthResult(
    {
      Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
      Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
    },
    { aspect: ASPECT },
  );
}

test('replay: запись с landmark-кадрами печатает «а»', () => {
  const kb = new SplitKeyboard();
  kb.calibrate(makeHands());
  const sectors = kb.sectors();
  const cell = sectors.columns.find(
    (c) => c.side === 'L' && c.finger === 'index' && c.extra === 0 && c.row === 1,
  );
  assert.ok(cell, 'сектор «а»');

  const dy = 0.07;
  const PROFILE_Y = [0, 0.2, 0.6, 0.92, 1.0, 0.92, 0.6, 0.3, 0.1, 0];
  const frames = [];
  let t = 0;
  const push = (progY) => {
    const res = baseResult();
    const tip = res.landmarks[0][8]; // Left index TIP
    tip.x = 1 - cell.center.x;
    tip.y = cell.center.y - dy * 0.9 + dy * progY;
    tip.z = 0.02 * progY;
    frames.push({
      t,
      aspect: ASPECT,
      raw: {
        landmarks: res.landmarks.map((pts) => pts.map((p) => [p.x, p.y, p.z])),
        handedness: res.handedness.map((h) => h[0]?.categoryName).filter(Boolean),
      },
    });
    t += 33;
  };
  for (let i = 0; i < 4; i++) push(0);
  for (const p of PROFILE_Y) push(p);
  for (let i = 0; i < 4; i++) push(0);

  const report = replayRecording({ aspect: ASPECT, settings: {} }, frames);
  assert.ok(report.calibrated, 'поза зафиксирована');
  assert.ok(report.taps >= 1, 'тап распознан');
  assert.equal(report.text, 'а', 'напечатана верная буква');
});
