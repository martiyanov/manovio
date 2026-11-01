/** Личная раскладка: ячейки Вороного, попадание, запись по сетке. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { voronoiCells, personalBounds, personalKeyAt, personalCellFor, personalCellsBySide, captureKey } from '../app/engine/personal.js';
import { homographyFromQuad, SHEET } from '../app/engine/sheet.js';

test('personal: ячейки Вороного не накладываются, центры совпадают', () => {
  const pts = [
    { id: 'a', x: 80, y: 80 },
    { id: 'b', x: 120, y: 80 },
    { id: 'c', x: 80, y: 120 },
    { id: 'd', x: 120, y: 120 },
  ];
  const bounds = personalBounds(pts, 20);
  const cells = voronoiCells(pts, bounds);
  assert.equal(cells.length, 4);
  for (const cell of cells) {
    assert.ok(cell.points.length >= 3, `полигон ${cell.id}`);
    const cx = cell.points.reduce((s, p) => s + p.x, 0) / cell.points.length;
    const cy = cell.points.reduce((s, p) => s + p.y, 0) / cell.points.length;
    assert.ok(Math.hypot(cx - cell.x, cy - cell.y) < 8, 'центр ячейки у клавиши');
  }
  // попадание: каждая точка ближе к своей клавише
  for (const p of pts) {
    const hit = personalKeyAt({ keys: Object.fromEntries(pts.map((k) => [k.id, k])) }, p);
    assert.equal(hit.id, p.id);
  }
});

test('personal: обучение по сетке и маппинг тапа через гомографию', () => {
  const layout = { version: 1, keys: {} };
  const id = 'L:index:0:1';
  assert.equal(captureKey(layout, id, { x: 100, y: 90 }, { key: 'а' }).ok, true);
  assert.equal(captureKey(layout, 'L:index:0:0', { x: 102, y: 91 }, { key: 'к' }).ok, false, 'слишком близко');
  assert.equal(captureKey(layout, 'L:index:0:0', { x: 100, y: 70 }, { key: 'к' }).ok, true);

  const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
  const dst = [
    { x: 0.1, y: 0.1 },
    { x: 0.8, y: 0.12 },
    { x: 0.78, y: 0.8 },
    { x: 0.12, y: 0.78 },
  ];
  const map = homographyFromQuad(src, dst);
  // точка 100,90 мм -> экран -> обратно -> клавиша «а»
  const cx = 0.1 + ((100 - 20) / 257) * 0.7;
  const cy = 0.1 + ((90 - 20) / 170) * 0.7;
  const cell = personalCellFor(layout, map, { x: cx, y: cy, finger: 'index' });
  assert.ok(cell, 'клавиша найдена');
  assert.equal(cell.key, 'а');
});

test('personal: левая и правая клавиатуры раздельны, тап ограничен своей рукой', () => {
  const layout = {
    version: 1,
    keys: {
      'L:index:0:1': { x: 90, y: 90, side: 'L', key: 'а', finger: 'index' },
      'L:middle:0:1': { x: 120, y: 90, side: 'L', key: 'в', finger: 'middle' },
      'R:index:0:1': { x: 200, y: 90, side: 'R', key: 'о', finger: 'index' },
      'R:middle:0:1': { x: 230, y: 90, side: 'R', key: 'л', finger: 'middle' },
    },
  };
  const split = personalCellsBySide(layout);
  assert.equal(split.L.length, 2);
  assert.equal(split.R.length, 2);
  for (const cell of split.L) {
    assert.ok(cell.points.every((p) => p.x < 160), 'левые ячейки не заходят вправо');
  }
  for (const cell of split.R) {
    assert.ok(cell.points.every((p) => p.x > 160), 'правые ячейки не заходят влево');
  }
  assert.ok(split.L.every((c) => c.side === 'L') && split.R.every((c) => c.side === 'R'));
});
