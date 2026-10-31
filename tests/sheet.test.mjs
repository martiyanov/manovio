/** Печатный лист: гомография, клавиши, метрики и автопоиск маркеров. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHEET,
  SHEET_KEYS,
  homographyFromQuad,
  applyHomography,
  invertHomography,
  projectSheetKeys,
  sheetKeyAt,
  sheetCellFor,
  sheetMetrics,
} from '../app/engine/sheet.js';
import { detectSheetMarkers } from '../app/engine/sheet-detect.js';

test('sheet: 42 клавиши, гомография и обратное проецирование', () => {
  assert.equal(SHEET_KEYS.length, 42);
  const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
  const dst = [
    { x: 0.1, y: 0.12 },
    { x: 0.74, y: 0.08 },
    { x: 0.8, y: 0.62 },
    { x: 0.06, y: 0.58 },
  ];
  const h = homographyFromQuad(src, dst);
  assert.ok(h, 'гомография построена');
  const inv = invertHomography(h);
  for (const { x, y } of src) {
    const p = applyHomography(h, { x, y });
    const back = applyHomography(inv, p);
    assert.ok(Math.abs(back.x - x) < 1e-6 && Math.abs(back.y - y) < 1e-6, 'round-trip');
  }
  // все клавиши листа проецируются и находятся обратно
  const projected = projectSheetKeys(h);
  for (const key of projected) {
    const cell = sheetCellFor(h, { x: key.center.x, y: key.center.y, finger: key.finger });
    assert.ok(cell, `клавиша ${key.id}`);
    assert.equal(cell.key, key.key);
  }
  assert.ok(sheetKeyAt({ x: -100, y: -100 }) === null, 'далеко от листа — null');
});

test('sheet: метрики масштаба и наклона положительны', () => {
  const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
  const dst = [
    { x: 0.1, y: 0.1 },
    { x: 0.7, y: 0.1 },
    { x: 0.7, y: 0.6 },
    { x: 0.1, y: 0.6 },
  ];
  const h = homographyFromQuad(src, dst);
  const m = sheetMetrics(h);
  assert.ok(m.pxPerMmX > 0 && m.pxPerMmY > 0);
  assert.ok(Math.abs(m.skewDeg) < 2, `skew ${m.skewDeg}`);
  assert.ok(Math.abs(m.perspectiveX - 1) < 0.05 && Math.abs(m.perspectiveY - 1) < 0.05, 'для прямоугольника перспектива ~1');
});

test('sheet: автопоиск четырёх маркеров на синтетическом кадре', () => {
  const W = 320;
  const H = 180;
  const gray = new Uint8Array(W * H).fill(220);
  const squares = [
    [22, 18],
    [250, 16],
    [252, 120],
    [20, 118],
  ];
  for (const [sx, sy] of squares) {
    for (let y = sy; y < sy + 34; y++) {
      for (let x = sx; x < sx + 34; x++) gray[y * W + x] = 10;
    }
  }
  const found = detectSheetMarkers(gray, W, H);
  assert.ok(found, 'маркеры найдены');
  assert.equal(found.length, 4);
  // порядок TL, TR, BR, BL
  assert.ok(found[0].x < found[1].x && found[0].y < found[3].y);
  assert.ok(found[2].x > found[3].x && found[2].y > found[1].y);
  // без квадратов — null
  assert.equal(detectSheetMarkers(new Uint8Array(W * H).fill(220), W, H), null);
});
