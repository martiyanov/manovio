/**
 * Геометрия кисти по 21 landmark'у MediaPipe Hands.
 *
 * Точки — массивы [x, y, z]. Чтобы расстояния и углы не зависели от
 * пропорций кадра, пайплайн переводит нормализованные координаты в
 * "квадратное" пространство: x' = x * aspect, y' = y, z' = z * aspect.
 *
 * Все функции чистые (без DOM), поэтому тестируются в Node.
 */

export const FINGER_NAMES = ['thumb', 'index', 'middle', 'ring', 'pinky'];

/** Индексы landmark'ов: [MCP, PIP, DIP, TIP] (для большого пальца: [CMC, MCP, IP, TIP]). */
export const FINGER_JOINTS = {
  thumb: [1, 2, 3, 4],
  index: [5, 6, 7, 8],
  middle: [9, 10, 11, 12],
  ring: [13, 14, 15, 16],
  pinky: [17, 18, 19, 20],
};

export const TIP_INDEX = { thumb: 4, index: 8, middle: 12, ring: 16, pinky: 20 };
export const MCP_INDEX = { thumb: 2, index: 5, middle: 9, ring: 13, pinky: 17 };

/** Скелет кисти для отрисовки. */
export const HAND_EDGES = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

// ---------- векторная математика ----------

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const clamp01 = (v) => clamp(v, 0, 1);

export const vec = {
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  mul: (a, k) => [a[0] * k, a[1] * k, a[2] * k],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  dist: (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]),
  norm: (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  },
  cosAt: (center, a, b) => {
    const u = vec.norm(vec.sub(a, center));
    const v = vec.norm(vec.sub(b, center));
    return clamp(vec.dot(u, v), -1, 1);
  },
  /** Поворот в плоскости XY (y вниз, как в изображении). */
  rot2: (a, angle) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return [a[0] * c - a[1] * s, a[0] * s + a[1] * c, a[2]];
  },
};

/** Масштаб кисти: расстояние запястье — основание среднего пальца. */
export function handScale(points) {
  if (!points || points.length < 21) return 0;
  return Math.max(1e-6, vec.dist(points[0], points[9]));
}

/** Центр ладони (среднее запястья и оснований пальцев). */
export function palmCenter(points) {
  const ids = [0, 5, 9, 13, 17];
  const out = [0, 0, 0];
  for (const i of ids) {
    out[0] += points[i][0] / ids.length;
    out[1] += points[i][1] / ids.length;
    out[2] += points[i][2] / ids.length;
  }
  return out;
}

/** Направление "от запястья к пальцам" в координатах кадра. */
export function handForward(points) {
  return vec.norm(vec.sub(palmCenter(points), points[0]));
}

/**
 * Непрерывная "выпрямленность" пальца 0..1.
 * Основа: отношение |кончик - основание| к сумме длин фаланг (инвариантно
 * к масштабу и повороту кисти) + угол в PIP-суставе.
 */
export function fingerExtension(points, finger) {
  if (!points || points.length < 21) return 0;
  if (finger === 'thumb') return thumbExtension(points);

  const [mcpI, pipI, dipI, tipI] = FINGER_JOINTS[finger];
  const mcp = points[mcpI];
  const pip = points[pipI];
  const dip = points[dipI];
  const tip = points[tipI];

  const segSum = vec.dist(mcp, pip) + vec.dist(pip, dip) + vec.dist(dip, tip);
  if (segSum < 1e-6) return 0;
  const reach = vec.dist(mcp, tip) / segSum;
  // Прямой палец: reach ~1.0; согнутый: ~0.2-0.5.
  const reachNorm = clamp01((reach - 0.46) / 0.46);

  // Угол в PIP: u = (MCP - PIP), v = (TIP - PIP).
  // Прямой палец: u и v противоположны, cos ~ -1.
  const cosPip = vec.cosAt(pip, mcp, tip);
  const straightPip = clamp01((1 - cosPip) / 2); // 1 прямой, 0 сложен
  const pipNorm = clamp01((straightPip - 0.25) / 0.75);

  return clamp01(0.6 * reachNorm + 0.4 * pipNorm);
}

/** Выпрямленность большого пальца: отведение от ладони сильнее всего заметно на камере. */
export function thumbExtension(points) {
  const [, mcp, ip, tip] = FINGER_JOINTS.thumb.map((i) => points[i]);
  const cosIp = vec.cosAt(ip, mcp, tip);
  const straightIp = clamp01((1 - cosIp) / 2);

  const scale = handScale(points);
  const spread = vec.dist(tip, points[MCP_INDEX.index]) / scale;
  // Отведённый большой палец: spread ~1.3-1.6, прижатый к ладони ~0.3-0.45.
  const spreadNorm = clamp01((spread - 0.3) / 0.5);

  return clamp01(0.65 * spreadNorm + 0.35 * straightIp);
}

/** Все пять значений extension для кисти. */
export function allExtensions(points) {
  const out = {};
  for (const f of FINGER_NAMES) out[f] = fingerExtension(points, f);
  return out;
}

/** Кончик пальца в координатах переданного пространства. */
export function tipPoint(points, finger) {
  return points[TIP_INDEX[finger]];
}

/** Точка приведения: проекция кончика на плоскость стола (для будущего tap-детектора). */
export function tipProjection(points, finger) {
  const tip = tipPoint(points, finger);
  return { x: tip[0], y: tip[1], z: tip[2] };
}

/** Нормализованная (по масштабу кисти) скорость точки между кадрами. */
export function normalizedSpeed(prev, curr, scale, dtSec) {
  if (!prev || !curr || dtSec <= 0) return 0;
  return vec.dist(prev, curr) / Math.max(scale, 1e-3) / dtSec;
}
