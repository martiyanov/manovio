/**
 * Пайплайн: результат MediaPipe HandLandmarker -> состояния рук.
 *
 * Делает:
 *  - коррекцию пропорций кадра (x,z домножаются на aspect);
 *  - сглаживание One Euro;
 *  - назначение ролей Left/Right (с учётом зеркальности селфи-кадра);
 *  - гистерезис "палец выпрямлен / согнут";
 *  - непрерывные значения extension для отладки и будущих моделей;
 *  - координаты для оверлея (зеркальные, нормализованные).
 *
 * Модуль не зависит от DOM и MediaPipe — на вход идут простые объекты,
 * поэтому его можно гонять в Node на синтетических данных.
 */

import {
  FINGER_NAMES,
  TIP_INDEX,
  allExtensions,
  handScale,
  palmCenter,
} from './geometry.js';
import { HandSmoother } from './filter.js';

const swap = (label) => (label === 'Left' ? 'Right' : label === 'Right' ? 'Left' : label);

function emptyBits() {
  const side = () => ({ thumb: false, index: false, middle: false, ring: false, pinky: false });
  return { Left: side(), Right: side() };
}

export class HandAnalyzer {
  constructor(opts = {}) {
    this.opts = {
      // С MediaPipe >= 0.10.5 для НЕзеркального входа (а getUserMedia отдаёт
      // именно незеркальный кадр) Left/Right — это реальные руки пользователя
      // (issue google-ai-edge/mediapipe#6376). Поэтому по умолчанию НЕ меняем
      // метки; переключатель в UI нужен для камер, которые сами зеркалят кадр.
      swapHandedness: false,
      enterThreshold: 0.62,
      exitThreshold: 0.45,
      missingResetMs: 350,
      smoothing: { minCutoff: 2.2, beta: 0.6, dCutoff: 1.0 },
      ...opts,
    };
    this.reset();
  }

  reset() {
    this.smoothers = {
      Left: new HandSmoother(this.opts.smoothing),
      Right: new HandSmoother(this.opts.smoothing),
    };
    this.bits = emptyBits();
    this.lastSeen = { Left: -Infinity, Right: -Infinity };
    this.lastRole = { Left: null, Right: null };
  }

  /**
   * @param {{landmarks: Array, handedness?: Array}} result результат MediaPipe
   * @param {number} tMs монотонное время
   * @param {{aspect?: number}} ctx
   */
  analyze(result, tMs, ctx = {}) {
    const aspect = ctx.aspect > 0 ? ctx.aspect : 1;
    const out = { hands: { Left: null, Right: null }, raw: [] };
    const landmarksList = result?.landmarks || [];
    const handednessList = result?.handedness || result?.handednesses || [];

    const detections = [];
    for (let i = 0; i < landmarksList.length; i++) {
      const lms = landmarksList[i];
      if (!lms || lms.length < 21) continue;
      const category = handednessList[i]?.[0];
      const rawLabel = category?.categoryName || 'Unknown';
      const score = category?.score ?? 0;
      const candidate = rawLabel === 'Left' || rawLabel === 'Right' ? rawLabel : null;
      const role = candidate ? (this.opts.swapHandedness ? swap(candidate) : candidate) : null;

      const pts = lms.map((p) => [p.x * aspect, p.y, (p.z ?? 0) * aspect]);
      const palm = palmCenter(pts);
      // Позиция в зеркальном (как на экране) кадре: левее — левая рука.
      const mirroredPalmX = 1 - palm[0] / aspect;
      detections.push({ rawLabel, score, role, pts, mirroredPalmX, palm });
    }

    // Обе руки получили одинаковую роль (или роль неизвестна) —
    // разруливаем по горизонтали в зеркальном кадре.
    if (detections.length === 2 && detections[0].role === detections[1].role) {
      detections.sort((a, b) => a.mirroredPalmX - b.mirroredPalmX);
      detections[0].role = 'Left';
      detections[1].role = 'Right';
    }

    for (const det of detections) {
      out.raw.push({ rawLabel: det.rawLabel, score: det.score, role: det.role });
      const role = det.role;
      if (role !== 'Left' && role !== 'Right') continue;

      // Если рука пропадала надолго — сбрасываем сглаживание и биты.
      const gap = tMs - this.lastSeen[role];
      if (gap > this.opts.missingResetMs) {
        this.smoothers[role].reset();
        this.bits[role] = emptyBits()[role];
      }
      this.lastSeen[role] = tMs;
      this.lastRole[role] = det.rawLabel;

      const tSec = tMs / 1000;
      const smooth = this.smoothers[role].update(det.pts, tSec);
      const extension = allExtensions(smooth);
      const extended = {};
      for (const f of FINGER_NAMES) {
        const was = this.bits[role][f];
        let now = was;
        const enter = Math.max(this.opts.enterThreshold, this.opts.exitThreshold + 0.02);
        if (!was && extension[f] >= enter) now = true;
        else if (was && extension[f] <= this.opts.exitThreshold) now = false;
        this.bits[role][f] = now;
        extended[f] = now;
      }

      const palm = palmCenter(smooth);
      const displayLandmarks = smooth.map((p) => ({
        x: 1 - p[0] / aspect,
        y: p[1],
        z: p[2] / aspect,
      }));
      const tips = {};
      for (const f of FINGER_NAMES) tips[f] = displayLandmarks[TIP_INDEX[f]];

      out.hands[role] = {
        role,
        rawLabel: det.rawLabel,
        score: det.score,
        landmarks: smooth,
        displayLandmarks,
        palm: { x: 1 - palm[0] / aspect, y: palm[1], z: palm[2] / aspect },
        handScale: handScale(smooth),
        extension,
        extended,
        tips,
        lastSeen: tMs,
      };
    }

    return out;
  }
}

/**
 * Держит последнее состояние руки при коротких пропаданиях детекции.
 * Без этого декодер аккордов дёргается от каждого моргания модели.
 */
export class HandPresenceBuffer {
  constructor({ graceMs = 220 } = {}) {
    this.graceMs = graceMs;
    this.last = { Left: null, Right: null };
  }

  reset() {
    this.last = { Left: null, Right: null };
  }

  update(hands, tMs) {
    const out = { Left: null, Right: null };
    for (const role of ['Left', 'Right']) {
      if (hands[role]) {
        this.last[role] = hands[role];
        out[role] = hands[role];
      } else if (this.last[role] && tMs - this.last[role].lastSeen <= this.graceMs) {
        out[role] = { ...this.last[role], stale: true };
      } else {
        this.last[role] = null;
      }
    }
    return out;
  }
}
