/**
 * Синтетические landmarks кисти.
 *
 * Нужны для трёх вещей:
 *  1) юнит-тесты пайплайна без камеры и без MediaPipe;
 *  2) демо-режим "без камеры" в браузере (печатает заданную фразу);
 *  3) проверка декодера аккордов в headless-браузере.
 *
 * Синтетическая кисть — упрощённая кинематика: основание пальцев на ладони,
 * фаланги поворачиваются на угол, зависящий от extension (0 = согнут,
 * 1 = выпрямлен). Этого достаточно, чтобы метрики geometry.js давали
 * предсказуемые значения.
 */

import { FINGER_JOINTS, FINGER_NAMES, TIP_INDEX, vec } from './geometry.js';
import { codeFromBits, parseCode } from './chord.js';
import { findCodeForToken } from './maps.js';

const SEGMENTS = {
  index: [0.28, 0.19, 0.13],
  middle: [0.30, 0.21, 0.14],
  ring: [0.28, 0.19, 0.13],
  pinky: [0.24, 0.16, 0.12],
};
const MCP_LOCAL = {
  index: [-0.15, -0.52, 0],
  middle: [0.0, -0.52, 0],
  ring: [0.15, -0.52, 0],
  pinky: [0.30, -0.54, 0],
};

const THUMB_EXTENDED = [
  [-0.40, -0.26, 0], // CMC
  [-0.56, -0.32, 0], // MCP
  [-0.74, -0.39, 0], // IP
  [-0.90, -0.45, 0], // TIP
];
const THUMB_CURLED = [
  [-0.40, -0.26, 0],
  [-0.50, -0.40, 0],
  [-0.48, -0.52, 0],
  [-0.36, -0.54, 0],
];

const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);

/**
 * Синтетическая кисть в локальных координатах (ладонь вверх, пальцы вверх).
 * @param {object} extension {thumb:0..1,index:0..1,...}
 */
export function handLocalPoints(extension) {
  const e = (f) => Math.min(1, Math.max(0, extension?.[f] ?? 0));
  const points = new Array(21);

  points[0] = [0, 0, 0]; // запястье

  // Большой палец: линейная интерполяция между согнутым и выпрямленным.
  const te = e('thumb');
  const thumbJoints = THUMB_EXTENDED.map((p, i) => lerp(THUMB_CURLED[i], p, te));
  FINGER_JOINTS.thumb.forEach((idx, j) => {
    points[idx] = thumbJoints[j];
  });

  // Остальные пальцы: поворот фаланг на угол, зависящий от extension.
  for (const f of ['index', 'middle', 'ring', 'pinky']) {
    const [mcpIdx, pipIdx, dipIdx, tipIdx] = FINGER_JOINTS[f];
    const [L1, L2, L3] = SEGMENTS[f];
    const [mx, my, mz] = MCP_LOCAL[f];
    const ext = e(f);
    const bend1 = ((1 - ext) * 115 * Math.PI) / 180;
    const bend2 = ((1 - ext) * 85 * Math.PI) / 180;

    const mcp = [mx, my, mz];
    const dir0 = [0, -1, 0];
    const pip = vec.add(mcp, vec.mul(dir0, L1));
    const dir1 = vec.rot2(dir0, bend1);
    const dip = vec.add(pip, vec.mul(dir1, L2));
    const dir2 = vec.rot2(dir1, bend2);
    const tip = vec.add(dip, vec.mul(dir2, L3));

    points[mcpIdx] = mcp;
    points[pipIdx] = pip;
    points[dipIdx] = dip;
    points[tipIdx] = tip;
  }

  return points;
}

/**
 * Локальные точки -> нормализованные координаты кадра.
 *
 * Важно: normalized x в MediaPipe сжат по ширине кадра, а пайплайн потом
 * умножает x на aspect, чтобы вернуть пропорции. Поэтому здесь делим
 * x-смещения на aspect — тогда после коррекции кисть имеет нормальную форму.
 *
 * @param {number[]} localPoints 21 × [x,y,z] в локальной системе (единица ~ ладонь)
 * @param {{wrist:[x,y], handScale:number, rotation?:number, mirror?:boolean, aspect?:number}} place
 */
export function placeHand(
  localPoints,
  { wrist = [0.5, 0.85], handScale = 0.25, rotation = 0, mirror = false, aspect = 1 } = {},
) {
  // В локальной модели dist(запястье, MCP среднего) = 0.52.
  const k = handScale / 0.52;
  return localPoints.map((p) => {
    let [x, y, z] = p;
    if (mirror) x = -x;
    const c = Math.cos(rotation);
    const s = Math.sin(rotation);
    const rx = x * c - y * s;
    const ry = x * s + y * c;
    return [wrist[0] + (rx * k) / aspect, wrist[1] + ry * k, (z * k) / aspect];
  });
}

/**
 * Синтетическая кисть в формате MediaPipe (normalized landmarks).
 */
export function synthHand({
  extension = {},
  wrist,
  handScale = 0.25,
  rotation = 0,
  mirror = false,
  aspect = 1,
} = {}) {
  const local = handLocalPoints(extension);
  const normalized = placeHand(local, { wrist, handScale, rotation, mirror, aspect });
  return normalized.map((p) => ({ x: p[0], y: p[1], z: p[2] }));
}

/** Метка handedness, которую надо отдать анализатору, чтобы роль получилась нужной. */
export function rawLabelForRole(role, swapHandedness = false) {
  if (!swapHandedness) return role;
  return role === 'Left' ? 'Right' : 'Left';
}

/**
 * Синтетический кадр результата HandLandmarker.
 * руки: {Left: {extension, wrist, handScale, rotation}, Right: {...}}
 */
export function synthResult(hands, { swapHandedness = false, aspect = 16 / 9 } = {}) {
  const landmarks = [];
  const handedness = [];
  for (const role of ['Left', 'Right']) {
    const cfg = hands[role];
    if (!cfg) continue;
    const pts = synthHand({ ...cfg, aspect });
    landmarks.push(pts.map((p) => ({ x: p.x, y: p.y, z: p.z })));
    handedness.push([{ categoryName: rawLabelForRole(role, swapHandedness), score: 0.99 }]);
  }
  return { landmarks, handedness };
}

const NEUTRAL = { thumb: 0, index: 0, middle: 0, ring: 0, pinky: 0 };

function extensionFromCode(code) {
  const bits = parseCode(code);
  const out = {
    Left: { ...NEUTRAL },
    Right: { ...NEUTRAL },
  };
  if (!bits) return out;
  for (const f of FINGER_NAMES) {
    out.Left[f] = bits.L[f] ? 1 : 0;
    out.Right[f] = bits.R[f] ? 1 : 0;
  }
  return out;
}

/**
 * Последовательность синтетических кадров для набора аккордов.
 * @param {object} opts {lang, tokens, fps, holdFrames, neutralFrames, wristL, wristR, handScale}
 * @returns {Array<{t:number, result:object, code?:string}>}
 */
export function synthChordSequence({
  lang = 'ru',
  tokens = [],
  fps = 30,
  holdFrames = 7,
  neutralFrames = 4,
  transitionFrames = 3,
  // Координаты "сырого" (незеркального) кадра: левая рука пользователя
  // справа в кадре, поэтому после зеркалирования она окажется слева.
  wristL = [0.63, 0.92],
  wristR = [0.37, 0.92],
  handScale = 0.21,
  aspect = 16 / 9,
  swapHandedness = false,
} = {}) {
  const frames = [];
  let t = 0;
  const step = 1000 / fps;
  const pushFrame = (code) => {
    const ext = extensionFromCode(code);
    const result = synthResult(
      {
        Left: { extension: ext.Left, wrist: wristL, handScale, mirror: false, rotation: 0.03 },
        Right: { extension: ext.Right, wrist: wristR, handScale, mirror: true, rotation: -0.03 },
      },
      { swapHandedness, aspect },
    );
    frames.push({ t, result, code });
    t += step;
  };

  const codes = tokens.map((token) => findCodeForToken(lang, token) || findCodeForToken(lang, 'space'));
  const neutralCode = codeFromBits(parseCode('L:00000|R:00000'));

  for (const code of codes) {
    if (!code) {
      // Если токен неизвестен — хотя бы пробел.
      for (let i = 0; i < neutralFrames; i++) pushFrame(neutralCode);
      continue;
    }
    for (let i = 0; i < neutralFrames; i++) pushFrame(neutralCode);
    for (let i = 0; i < holdFrames; i++) pushFrame(code);
  }
  for (let i = 0; i < neutralFrames; i++) pushFrame(neutralCode);

  return frames;
}

/** Готовый демо-сценарий: фраза по буквам. */
export function demoFrames({ lang = 'ru', text = 'привет', ...rest } = {}) {
  const tokens = [...text].map((ch) => (ch === ' ' ? 'space' : ch));
  return synthChordSequence({ lang, tokens, ...rest });
}

const EXTENDED_ALL = { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 };

// Профиль удара: разгон вниз -> касание стола (1.0) -> резкое торможение ->
// возврат. Значения — доли от dy/dz, поэтому профиль годится для разной
// глубины удара и разной частоты кадров.
const STRIKE_Y = [0, 0.2, 0.6, 0.9, 1.0, 0.9, 0.6, 0.3, 0.1, 0];
const STRIKE_Z = [0, 0.3, 0.7, 1.0, 0.9, 0.7, 0.4, 0.15, 0.03, 0];

/**
 * Синтетическая серия кадров с ударом одного пальца о стол (детектор тапов v2).
 *
 * Все пальцы выпрямлены (рука лежит на столе), ударный палец быстро уходит
 * кончиком вниз по y и «к столу» по z, затем резко тормозит и возвращается.
 * Используется в tests/engine.test.mjs вместо камеры.
 *
 * @param {object} opts
 * @param {'Left'|'Right'} [opts.hand] рука, которой бьют
 * @param {string} [opts.finger] палец удара (index по умолчанию)
 * @param {number} [opts.dy] ход кончика вниз (доля высоты кадра)
 * @param {number} [opts.dz] ход по глубине (доля)
 * @param {number} [opts.leadFrames] кадров покоя до удара
 * @param {number} [opts.tailFrames] кадров покоя после удара
 * @returns {Array<{t:number, result:object}>}
 */
export function synthStrikeSequence({
  hand = 'Left',
  finger = 'index',
  fps = 30,
  dy = 0.09,
  dz = 0.02,
  leadFrames = 3,
  tailFrames = 5,
  wristL = [0.63, 0.92],
  wristR = [0.37, 0.92],
  handScale = 0.21,
  aspect = 16 / 9,
  swapHandedness = false,
} = {}) {
  const base = {
    Left: { extension: { ...EXTENDED_ALL }, wrist: wristL, handScale, mirror: false, rotation: 0.03 },
    Right: { extension: { ...EXTENDED_ALL }, wrist: wristR, handScale, mirror: true, rotation: -0.03 },
  };
  const handIndex = hand === 'Left' ? 0 : 1;
  const frames = [];
  let t = 0;
  const step = 1000 / fps;

  const push = (progY, progZ) => {
    const result = synthResult(base, { swapHandedness, aspect });
    const lm = result.landmarks[handIndex];
    if (lm && (progY !== 0 || progZ !== 0)) {
      const tip = lm[TIP_INDEX[finger]];
      tip.y += dy * progY;
      tip.z += dz * progZ;
    }
    frames.push({ t, result });
    t += step;
  };

  for (let i = 0; i < leadFrames; i++) push(0, 0);
  for (let i = 0; i < STRIKE_Y.length; i++) push(STRIKE_Y[i], STRIKE_Z[i]);
  for (let i = 0; i < tailFrames; i++) push(0, 0);
  return frames;
}

