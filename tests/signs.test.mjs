/** Дактиль: нормализация, DTW, классификация и датасет. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DACTYL_LETTERS,
  FEATURE_SIZE,
  normalizeLandmarks,
  dtwDistance,
  subsampleFrames,
  classify,
  makeSample,
  serializeDataset,
  parseDataset,
  datasetStats,
  NO_SIGN,
} from '../signs/engine.js';

function pose({ dx = 0, dy = 0, scale = 1, variant = 0 } = {}) {
  // 21 точка: запястье + основания/кончики пяти пальцев (геометрия условная).
  const pts = [];
  for (let i = 0; i < 21; i++) {
    const row = Math.floor(i / 4);
    const k = i % 4;
    pts.push({
      x: dx + scale * (0.5 + 0.02 * (i - 10) + 0.01 * variant * row),
      y: dy + scale * (0.8 - 0.03 * i - 0.01 * variant * k),
      z: scale * 0.001 * variant,
    });
  }
  // ось ладони: запястье -> основание среднего
  pts[0] = { x: dx + 0.5 * scale, y: dy + 0.8 * scale, z: 0 };
  pts[9] = { x: dx + 0.5 * scale, y: dy + 0.55 * scale, z: 0 };
  return pts;
}

test('дактиль: нормализация инвариантна к сдвигу и масштабу', () => {
  const a = normalizeLandmarks(pose(), 'Right');
  const b = normalizeLandmarks(pose({ dx: 0.2, dy: -0.1, scale: 1.7 }), 'Right');
  assert.equal(a.length, FEATURE_SIZE);
  assert.ok(dtwDistance([a], [b]) < 1e-6, 'одинаковая поза после нормализации');
});

test('дактиль: DTW различает последовательности', () => {
  const a = [normalizeLandmarks(pose({ variant: 0 }), 'Right'), normalizeLandmarks(pose({ variant: 0 }), 'Right')];
  const b = [normalizeLandmarks(pose({ variant: 0 }), 'Right'), normalizeLandmarks(pose({ variant: 0 }), 'Right')];
  const c = [normalizeLandmarks(pose({ variant: 4 }), 'Right'), normalizeLandmarks(pose({ variant: 4 }), 'Right')];
  assert.ok(dtwDistance(a, b) < 1e-9);
  assert.ok(dtwDistance(a, c) > dtwDistance(a, b));
});

test('дактиль: классификация выбирает букву по шаблонам', () => {
  const aFrame = normalizeLandmarks(pose({ variant: 0 }), 'Right');
  const bFrame = normalizeLandmarks(pose({ variant: 5 }), 'Right');
  const A = makeSample('А', [aFrame, aFrame, aFrame], {});
  const B = makeSample('Б', [bFrame, bFrame, bFrame], {});
  const query = [bFrame];
  const ds = { samples: [A, B] };
  const res = classify(ds, query);
  assert.equal(res.label, 'Б');
  assert.ok(res.confidence >= 0);
  assert.equal(res.ranking.length, 2);
  assert.deepEqual(Object.keys(datasetStats(ds).counts).length, DACTYL_LETTERS.length + 1);
});

test('дактиль: сериализация и импорт датасета', () => {
  const sample = makeSample('А', Array.from({ length: 5 }, () => normalizeLandmarks(pose(), 'Right')));
  const text = serializeDataset({ samples: [sample] });
  const parsed = parseDataset(text);
  assert.equal(parsed.samples.length, 1);
  assert.equal(parsed.samples[0].label, 'А');
  assert.equal(parsed.samples[0].frames.length, 5);
});

test('дактиль: класс «нет жеста» записывается и классифицируется', () => {
  const frame = normalizeLandmarks(pose({ variant: 9 }), 'Right');
  const ds = { samples: [
    makeSample('А', [frame, frame, frame]),
    makeSample(NO_SIGN, [frame, frame, frame]),
  ] };
  assert.equal(makeSample(NO_SIGN, [frame, frame, frame]).label, NO_SIGN);
  assert.equal(classify(ds, [frame]).label !== undefined, true);
  assert.equal(datasetStats(ds).counts[NO_SIGN], 1);
});
