/**
 * Печатный калибровочный лист и привязка виртуальной клавиатуры к нему.
 *
 * Лист A4 landscape (297×210 мм) с двумя половинами QWERTY (6×3 клавиш
 * по 15 мм + 3 клавиши под большим пальцем) и четырьмя чёрными маркерами
 * по углам. Пользователь печатает лист на 100% без масштабирования,
 * кладёт на стол (верх листа — от себя) и нажимает 4 маркера в приложении.
 * По четырём точкам строится гомография «мм листа → экранные координаты»,
 * поэтому виртуальная клавиатура прибивается к листу и не зависит от
 * размера рук; тапы проецируются обратно в мм и попадают в клавиши.
 */

import { QWERTY_LAYOUT, THUMB_LAYOUT } from './qwerty.js';

export const SHEET = {
  widthMm: 297, // A4 landscape
  heightMm: 210,
  markerSizeMm: 20,
  // центры маркеров
  markers: [
    { id: 'TL', x: 20, y: 20 },
    { id: 'TR', x: 277, y: 20 },
    { id: 'BR', x: 277, y: 190 },
    { id: 'BL', x: 20, y: 190 },
  ],
  keySizeMm: 15,
  hands: {
    L: { x0: 46.5, y0: 70 },
    R: { x0: 160.5, y0: 70 },
  },
  thumbY0: 118,
  thumbSizeMm: 16,
  thumbSpacingMm: 18,
};

function handKeys(side) {
  const { x0, y0 } = SHEET.hands[side];
  const keys = [];
  QWERTY_LAYOUT[side].forEach((col, c) => {
    col.keys.forEach((key, row) => {
      const x = x0 + c * SHEET.keySizeMm;
      const y = y0 + row * SHEET.keySizeMm;
      keys.push({
        id: `${side}:${col.finger}:${col.extra}:${row}`,
        kind: 'key',
        side,
        finger: col.finger,
        extra: col.extra,
        row,
        key,
        label: key,
        x,
        y,
        w: SHEET.keySizeMm,
        h: SHEET.keySizeMm,
        cx: x + SHEET.keySizeMm / 2,
        cy: y + SHEET.keySizeMm / 2,
      });
    });
  });
  const x0t = SHEET.hands[side].x0 + (QWERTY_LAYOUT[side].length * SHEET.keySizeMm) / 2;
  for (const t of THUMB_LAYOUT[side]) {
    const cx = x0t + t.slot * SHEET.thumbSpacingMm;
    const size = SHEET.thumbSizeMm;
    keys.push({
      id: `${side}:thumb:${t.slot}`,
      kind: 'thumb',
      side,
      finger: 'thumb',
      slot: t.slot,
      token: t.token,
      key: t.token,
      label: t.label,
      x: cx - size / 2,
      y: SHEET.thumbY0 + (SHEET.keySizeMm * 3 - size) / 2,
      w: size,
      h: size,
      cx,
      cy: SHEET.thumbY0 + SHEET.keySizeMm * 1.5,
    });
  }
  return keys;
}

/** Все клавиши листа в мм (42 штуки). */
export const SHEET_KEYS = [...handKeys('L'), ...handKeys('R')];

/** Клавиша листа по координатам в мм; null, если тап слишком далеко от листа. */
export function sheetKeyAt(mm, maxDistanceMm = 22) {
  let best = null;
  let bestD = Infinity;
  for (const key of SHEET_KEYS) {
    const d = Math.hypot(mm.x - key.cx, mm.y - key.cy);
    if (d < bestD) {
      bestD = d;
      best = key;
    }
  }
  return bestD <= maxDistanceMm ? best : null;
}

// ---------- проективная геометрия ----------
/** Решить 8×8 систему (Гаусс) для гомографии по 4 точкам. */
function solve8(A, b) {
  const n = 8;
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(A[r][col]) > Math.abs(A[pivot][col])) pivot = r;
    }
    if (Math.abs(A[pivot][col]) < 1e-12) return null;
    [A[col], A[pivot]] = [A[pivot], A[col]];
    [b[col], b[pivot]] = [b[pivot], b[col]];
    const div = A[col][col];
    for (let c = col; c < n; c++) A[col][c] /= div;
    b[col] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col];
      if (!f) continue;
      for (let c = col; c < n; c++) A[r][c] -= f * A[col][c];
      b[r] -= f * b[col];
    }
  }
  return b;
}

/**
 * Гомография по 4 парам точек: src (мм листа) -> dst (экранные координаты).
 * @returns {number[]} 9 коэффициентов, h8 = 1
 */
export function homographyFromQuad(src, dst) {
  const A = [];
  const b = [];
  for (let i = 0; i < 4; i++) {
    const { x, y } = src[i];
    const { x: u, y: v } = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]);
    b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]);
    b.push(v);
  }
  const h = solve8(A, b);
  if (!h) return null;
  return [...h, 1];
}

export function applyHomography(h, p) {
  const w = h[6] * p.x + h[7] * p.y + h[8];
  return {
    x: (h[0] * p.x + h[1] * p.y + h[2]) / (w || 1e-9),
    y: (h[3] * p.x + h[4] * p.y + h[5]) / (w || 1e-9),
  };
}

/** Обратная гомография (3×3 inverse). */
export function invertHomography(h) {
  const [a, b, c, d, e, f, g, i, j] = h;
  const A = e * j - f * i;
  const B = -(d * j - f * g);
  const C = d * i - e * g;
  const det = a * A + b * B + c * C;
  if (Math.abs(det) < 1e-12) return null;
  const inv = [
    A / det,
    -(b * j - c * i) / det,
    (b * f - c * e) / det,
    B / det,
    (a * j - c * g) / det,
    -(a * f - c * d) / det,
    C / det,
    -(a * i - b * g) / det,
    (a * e - b * d) / det,
  ];
  // нормируем на h8, чтобы коэффициенты не теряли масштаб
  const k = inv[8] || 1;
  return inv.map((v) => v / k);
}

/** Проекция клавиш листа на экран. */
export function projectSheetKeys(h) {
  return SHEET_KEYS.map((key) => {
    const corners = [
      { x: key.x, y: key.y },
      { x: key.x + key.w, y: key.y },
      { x: key.x + key.w, y: key.y + key.h },
      { x: key.x, y: key.y + key.h },
    ].map((p) => applyHomography(h, p));
    return { ...key, corners, center: applyHomography(h, { x: key.cx, y: key.cy }) };
  });
}

/**
 * Метрики стола по гомографии: масштаб px/мм и наклон/перспектива.
 * Абсолютную дистанцию без калибровки фокуса не получить — только
 * относительные величины (и масштаб при известном размере листа).
 */
export function sheetMetrics(h) {
  const c = { x: SHEET.widthMm / 2, y: SHEET.heightMm / 2 };
  const p0 = applyHomography(h, c);
  const p1 = applyHomography(h, { x: c.x + 10, y: c.y });
  const p2 = applyHomography(h, { x: c.x, y: c.y + 10 });
  const sx = Math.hypot(p1.x - p0.x, p1.y - p0.y) / 10;
  const sy = Math.hypot(p2.x - p0.x, p2.y - p0.y) / 10;
  const angleX = Math.atan2(p1.y - p0.y, p1.x - p0.x);
  const angleY = Math.atan2(p2.y - p0.y, p2.x - p0.x);
  // у прямоугольного листа оси должны быть перпендикулярны
  const skewDeg = Math.abs((angleY - angleX) * 180 / Math.PI - 90);
  const tl = applyHomography(h, { x: 20, y: 20 });
  const tr = applyHomography(h, { x: 277, y: 20 });
  const bl = applyHomography(h, { x: 20, y: 190 });
  const br = applyHomography(h, { x: 277, y: 190 });
  const d = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  const perspectiveX = d(tl, tr) / Math.max(1e-6, d(bl, br)); // верх/низ
  const perspectiveY = d(tl, bl) / Math.max(1e-6, d(tr, br)); // лево/право
  return {
    pxPerMmX: sx,
    pxPerMmY: sy,
    skewDeg: Math.abs(skewDeg),
    perspectiveX,
    perspectiveY,
    perspective: Math.max(Math.abs(perspectiveX - 1), Math.abs(perspectiveY - 1)),
    // при известном размере листа px/мм — это масштаб; абсолютную дистанцию
    // без калибровки фокуса не получить (см. docs/calibration-sheets.md)
  };
}

/** Клавиша по экранной точке (display coords) через обратную гомографию. */
export function sheetCellFor(h, event, maxDistanceMm = 22) {
  const inv = invertHomography(h);
  if (!inv) return null;
  const mm = applyHomography(inv, { x: event.x, y: event.y });
  if (mm.x < -40 || mm.x > SHEET.widthMm + 40 || mm.y < -40 || mm.y > SHEET.heightMm + 40) return null;
  const key = sheetKeyAt(mm, maxDistanceMm);
  if (!key) return null;
  return {
    token: key.token,
    key: key.key,
    label: key.label,
    row: key.row ?? 1,
    side: key.side,
    finger: event.finger,
    colId: key.id,
    kind: key.kind,
  };
}
