/**
 * Экранная сетка клавиш (grid mode).
 *
 * Клавиши живут в нормализованных ЗЕРКАЛЬНЫХ координатах кадра (как их
 * видит пользователь на экране). Пользователь наводит палец на клетку
 * и либо держит (dwell), либо тапает — см. tap.js.
 *
 * Раскладка — данные: 4 ряда по 11 клеток. Верхний ряд — системный
 * (пробел, удаление, язык, пунктуация), ниже — буквы.
 */

import { tokenLabel } from './maps.js';

export const GRID_COLS = 11;
export const GRID_ROWS = 4;

const SYSTEM_ROW = ['space', 'backspace', 'enter', ',', '.', '?', '!', '-', ':', 'lang', ''];

export const GRID_LAYOUTS = {
  ru: [
    SYSTEM_ROW,
    ['й', 'ц', 'у', 'к', 'е', 'н', 'г', 'ш', 'щ', 'з', 'х'],
    ['ф', 'ы', 'в', 'а', 'п', 'р', 'о', 'л', 'д', 'ж', 'э'],
    ['я', 'ч', 'с', 'м', 'и', 'т', 'ь', 'б', 'ю', 'ё', 'ъ'],
  ],
  en: [
    SYSTEM_ROW,
    ['q', 'w', 'e', 'r', 't', 'y', 'u', 'i', 'o', 'p', ''],
    ['a', 's', 'd', 'f', 'g', 'h', 'j', 'k', 'l', '', ''],
    ['z', 'x', 'c', 'v', 'b', 'n', 'm', '', '', '', ''],
  ],
};

export const DEFAULT_GRID_RECT = { x: 0.06, y: 0.54, w: 0.88, h: 0.42 };

const clampRect = (rect) => {
  const w = Math.min(Math.max(rect.w, 0.2), 0.98);
  const h = Math.min(Math.max(rect.h, 0.15), 0.98);
  return {
    x: Math.min(Math.max(rect.x, 0.01), 0.99 - w),
    y: Math.min(Math.max(rect.y, 0.01), 0.99 - h),
    w,
    h,
  };
};

/**
 * @param {{x,y,w,h}} rect нормализованный прямоугольник
 * @param {'ru'|'en'} lang
 * @param {{cols?:number, rows?:number}} opts
 */
export function buildGrid(rect, lang = 'ru', opts = {}) {
  const r = clampRect({ ...DEFAULT_GRID_RECT, ...rect });
  const rows = GRID_LAYOUTS[lang] || GRID_LAYOUTS.ru;
  const cols = opts.cols || GRID_COLS;
  const rowCount = opts.rows || GRID_ROWS;
  const cw = r.w / cols;
  const ch = r.h / rowCount;
  const cells = [];
  for (let row = 0; row < rowCount; row++) {
    for (let col = 0; col < cols; col++) {
      const token = rows[row]?.[col] || '';
      cells.push({
        id: `r${row}c${col}`,
        row,
        col,
        token,
        label: token ? tokenLabel(token) : '',
        system: row === 0,
        x: r.x + col * cw,
        y: r.y + row * ch,
        w: cw,
        h: ch,
      });
    }
  }
  return { rect: r, cells, cols, rows: rowCount };
}

/** Поиск клетки по нормализованной точке. */
export function hitTest(grid, point) {
  if (!point || !grid) return null;
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) return null;
  for (const cell of grid.cells) {
    if (
      point.x >= cell.x &&
      point.x < cell.x + cell.w &&
      point.y >= cell.y &&
      point.y < cell.y + cell.h
    ) {
      return cell.token ? cell : null;
    }
  }
  return null;
}

/**
 * Авто-подгонка сетки под руки: сетка ставится перед кончиками пальцев
 * (по направлению ладонь -> пальцы), чтобы до неё было удобно дотянуться.
 */
export function fitGridRectFromHands(hands) {
  const tips = [];
  let forwardY = 0;
  let forwardCount = 0;
  for (const role of ['Left', 'Right']) {
    const hand = hands?.[role];
    if (!hand) continue;
    for (const f of ['index', 'middle', 'ring', 'pinky']) {
      const p = hand.tips?.[f];
      if (p) tips.push(p);
    }
    const wrist = hand.displayLandmarks?.[0];
    const palm = hand.palm;
    if (wrist && palm) {
      forwardY += palm.y - wrist.y;
      forwardCount++;
    }
  }
  if (tips.length < 2) return { ...DEFAULT_GRID_RECT };

  const minX = Math.min(...tips.map((t) => t.x));
  const maxX = Math.max(...tips.map((t) => t.x));
  const minY = Math.min(...tips.map((t) => t.y));
  const maxY = Math.max(...tips.map((t) => t.y));

  const w = Math.min(0.94, maxX - minX + 0.10);
  const h = 0.40;
  const forwardUp = forwardY / Math.max(1, forwardCount) < 0;
  // freeSpace = куда есть место перед пальцами.
  const y = forwardUp ? Math.max(0.02, minY - h - 0.03) : Math.min(0.98 - h, maxY + 0.03);
  const x = Math.min(Math.max((minX + maxX) / 2 - w / 2, 0.02), 0.98 - w);
  return clampRect({ x, y, w, h });
}

export function cellLabelForToken(token) {
  return token ? tokenLabel(token) : '';
}
