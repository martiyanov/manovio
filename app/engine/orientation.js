/**
 * Ориентация кадра камеры. Пользователь смотрит на свои руки сверху —
 * а камера может смотреть иначе, поэтому вид можно перевернуть.
 *
 * Внутренняя геометрия (landmarks, сектора, попадания тапов) всегда в
 * «зеркальном» пространстве; меняется только ПРЕЗЕНТАЦИЯ:
 *  - video и overlay получают CSS-трансформации так, чтобы кадр и
 *    виртуальная клавиатура оставались совмещены;
 *  - подписи на оверлее контр-трансформируются, чтобы оставаться
 *    читаемыми (иначе в «нормальном» виде текст был бы зеркальным).
 */

export const ORIENTATIONS = ['mirror', 'normal', 'flipY', 'rot180'];

export const ORIENTATION_LABELS = {
  mirror: 'зеркало',
  normal: 'как камера',
  flipY: 'сверху-вниз',
  rot180: '180°',
};

const VIDEO = {
  mirror: 'scaleX(-1)',
  normal: 'none',
  flipY: 'scaleY(-1)',
  rot180: 'rotate(180deg)',
};

const OVERLAY = {
  mirror: 'none',
  normal: 'scaleX(-1)',
  flipY: 'rotate(180deg)',
  rot180: 'scaleY(-1)',
};

// Как компенсировать трансформацию оверлея для текста, чтобы он был прямым.
const LABEL_INVERSE = {
  mirror: 'none',
  normal: 'scaleX',
  flipY: 'rotate180',
  rot180: 'scaleY',
};

export function normalizeOrientation(value) {
  return ORIENTATIONS.includes(value) ? value : 'mirror';
}

export function videoTransform(value) {
  return VIDEO[normalizeOrientation(value)];
}

export function overlayTransform(value) {
  return OVERLAY[normalizeOrientation(value)];
}

export function labelInverse(value) {
  return LABEL_INVERSE[normalizeOrientation(value)];
}
