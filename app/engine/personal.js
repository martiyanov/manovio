/**
 * Личная раскладка по координатной сетке.
 *
 * Пользователь кладёт руки на напечатанную сетку; приложение называет клавишу,
 * он тапает в удобное место. Тап переводится гомографией листа в мм и
 * запоминается как центр этой клавиши. Из набора центров строится **диаграмма
 * Вороного** — клавиши-области адаптируются под конкретную руку (получается
 * приблизительно веер, но по реальным точкам человека), без наложений.
 *
 * Всё хранится в координатах листа (мм), поэтому при перепривязке маркеров
 * раскладка остаётся на месте.
 */

import { invertHomography, applyHomography, SHEET } from './sheet.js';

/** Обрезка многоугольника полуплоскостью: ближе к p, чем к q. */
function clipHalfPlane(poly, p, q) {
  const nx = 2 * (q.x - p.x);
  const ny = 2 * (q.y - p.y);
  const c = q.x * q.x + q.y * q.y - (p.x * p.x + p.y * p.y);
  const inside = (pt) => nx * pt.x + ny * pt.y <= c + 1e-9;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % poly.length];
    const ia = inside(a);
    const ib = inside(b);
    if (ia) out.push(a);
    if (ia !== ib) {
      const den = nx * (b.x - a.x) + ny * (b.y - a.y);
      const t = den ? (c - (nx * a.x + ny * a.y)) / den : 0;
      out.push({ x: a.x + t * (b.x - a.x), y: a.y + t * (b.y - a.y) });
    }
  }
  return out;
}

/**
 * Ячейки Вороного для точек-клавиш, обрезанные прямоугольником bounds.
 * @param {Array<{id:string,x:number,y:number}>} points
 * @param {{x0:number,y0:number,x1:number,y1:number}} bounds
 */
export function voronoiCells(points, bounds) {
  const rect = [
    { x: bounds.x0, y: bounds.y0 },
    { x: bounds.x1, y: bounds.y0 },
    { x: bounds.x1, y: bounds.y1 },
    { x: bounds.x0, y: bounds.y1 },
  ];
  return points.map((p) => {
    let poly = rect;
    for (const q of points) {
      if (q === p) continue;
      poly = clipHalfPlane(poly, p, q);
      if (poly.length < 3) break;
    }
    return { ...p, points: poly };
  });
}

/** Прямоугольник вокруг клавиш с полями, обрезанный по листу. */
export function personalBounds(keys, padMm = 26) {
  const xs = keys.map((k) => k.x);
  const ys = keys.map((k) => k.y);
  return {
    x0: Math.max(0, Math.min(...xs) - padMm),
    y0: Math.max(0, Math.min(...ys) - padMm),
    x1: Math.min(SHEET.widthMm, Math.max(...xs) + padMm),
    y1: Math.min(SHEET.heightMm, Math.max(...ys) + padMm),
  };
}

/** Ключи личной раскладки в виде массива (метаданные + мм). */
export function personalKeys(layout) {
  if (!layout?.keys) return [];
  return Object.entries(layout.keys).map(([id, k]) => ({ id, ...k }));
}

/** Ближайшая выученная клавиша по координатам листа (мм). */
export function personalKeyAt(layout, mm, maxDistanceMm = 32) {
  const keys = personalKeys(layout);
  let best = null;
  let bestD = Infinity;
  for (const k of keys) {
    const d = Math.hypot(mm.x - k.x, mm.y - k.y);
    if (d < bestD) {
      bestD = d;
      best = k;
    }
  }
  return bestD <= maxDistanceMm ? best : null;
}

/** Клавиша под тапом (display coords) через гомографию листа. */
export function personalCellFor(layout, map, event, maxDistanceMm = 32) {
  const inv = invertHomography(map);
  if (!inv) return null;
  const mm = applyHomography(inv, { x: event.x, y: event.y });
  if (mm.x < -30 || mm.x > SHEET.widthMm + 30 || mm.y < -30 || mm.y > SHEET.heightMm + 30) return null;
  const key = personalKeyAt(layout, mm, maxDistanceMm);
  if (!key) return null;
  return {
    token: key.token,
    key: key.key,
    label: key.label || key.key,
    row: key.row ?? 1,
    side: key.side,
    finger: key.finger || event.finger,
    colId: key.id,
    kind: key.kind || 'key',
  };
}

/** Ячейки личной раскладки в мм для отрисовки/печати. */
export function personalCells(layout) {
  const keys = personalKeys(layout);
  if (!keys.length) return [];
  return voronoiCells(keys, personalBounds(keys));
}

/**
 * Запись одной клавиши при обучении. Проверяет, что точка в пределах листа
 * и не совпадает с уже записанной другой клавишей.
 */
export function captureKey(layout, id, mm, meta = {}) {
  if (!mm || mm.x < 0 || mm.x > SHEET.widthMm || mm.y < 0 || mm.y > SHEET.heightMm) {
    return { ok: false, reason: 'вне листа' };
  }
  for (const [otherId, k] of Object.entries(layout.keys || {})) {
    if (otherId === id) continue;
    if (Math.hypot(mm.x - k.x, mm.y - k.y) < 5) {
      return { ok: false, reason: 'слишком близко к уже записанной клавише' };
    }
  }
  layout.keys[id] = {
    x: Math.round(mm.x * 10) / 10,
    y: Math.round(mm.y * 10) / 10,
    ...meta,
  };
  return { ok: true };
}
