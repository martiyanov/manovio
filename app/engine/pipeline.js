/**
 * Пайплайн: результат MediaPipe HandLandmarker -> состояния рук.
 *
 * Делает:
 *  - коррекцию пропорций кадра (x,z домножаются на aspect);
 *  - сглаживание One Euro;
 *  - назначение ролей Left/Right (с учётом зеркальности селфи-кадра);
 *  - гистерезис "палец выпрямлен / согнут";
 *  - непрерывные значения extension для отладки и будущих моделей;
 *  - координаты для оверлея (зеркальные, нормализованные);
 *  - метрики движения пальцев по СЫРЫМ точкам для детектора тапов v2:
 *    скорость кончика (медиана-3), мгновенная vz, dExt, компенсация
 *    переноса кисти (медианный сдвиг пяти пальцев).
 *
 * Модуль не зависит от DOM и MediaPipe — на вход идут простые объекты,
 * поэтому его можно гонять в Node на синтетических данных.
 *
 * Идея метрик и детектора тапов перенесена из проекта «Буки» (ZCode):
 * js/hands.js и js/tap.js — см. docs/buki-sync.md.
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

/** Медиана трёх значений: одиночный выброс отбрасывается, фронт удара не растягивается. */
function median3(values) {
  if (!values.length) return 0;
  if (values.length < 3) return values[values.length - 1];
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[1];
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
    // История сырых точек по каждому пальцу для скоростей и dExt.
    this.fingerState = { Left: {}, Right: {} };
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
        this.fingerState[role] = {};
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

      const fingers = this.fingerMetrics(
        role,
        det.pts,
        smooth,
        extension,
        handScale(smooth),
        aspect,
        tSec,
      );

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
        fingers,
        tips,
        lastSeen: tMs,
      };
    }

    return out;
  }

  /**
   * Метрики движения пальцев по сырым точкам — вход детектора тапов v2.
   *
   *  - скорость кончика: |Δ|/dt, нормированная на масштаб кисти; берётся
   *    медиана по 3 кадрам (антишум без размытия фронта удара);
   *  - vz — скорость по z (к столу/от стола); величина — медианная,
   *    направление в детекторе берётся мгновенное (vzRaw);
   *  - компенсация переноса кисти: из Δ каждого пальца вычитается медианный
   *    сдвиг всех пяти пальцев, поэтому удар одним пальцем не «зажигает»
   *    неподвижных соседей, а перенос всей руки не даёт ложных тапов;
   *  - dExt — скорость изменения выпрямленности (по сглаженной кисти).
   */
  fingerMetrics(role, rawPts, smoothPts, extension, scale, aspect, tSec) {
    const state = this.fingerState[role];
    const deltas = {};
    const raws = {};
    for (const f of FINGER_NAMES) {
      const idx = TIP_INDEX[f];
      const raw = rawPts[idx];
      raws[f] = raw;
      let st = state[f];
      if (!st || tSec - st.t > 0.4) {
        st = state[f] = { t: tSec, raw, spHist: [], vzHist: [], vyHist: [], ext: null };
      }
      deltas[f] = {
        dx: raw[0] - st.raw[0],
        dy: raw[1] - st.raw[1],
        dz: (raw[2] ?? 0) - (st.raw[2] ?? 0),
      };
    }

    // Медианный сдвиг всей кисти за кадр (компенсация переноса).
    const med5 = (key) => {
      const arr = FINGER_NAMES.map((f) => deltas[f][key]).sort((a, b) => a - b);
      return arr[Math.floor(arr.length / 2)];
    };
    const mx = med5('dx');
    const my = med5('dy');
    const mz = med5('dz');

    const safeScale = Math.max(scale, 1e-3);
    const out = {};
    for (const f of FINGER_NAMES) {
      const st = state[f];
      const raw = raws[f];
      const dt = Math.max(1e-3, tSec - st.t);
      const ext = extension[f];
      const d = deltas[f];
      const relX = d.dx - mx;
      const relY = d.dy - my;
      const relZ = d.dz - mz;
      const speedRaw = Math.hypot(relX, relY, relZ) / dt / safeScale;
      const vzRaw = relZ / dt / safeScale;
      // Вертикальная скорость: +y на экране = вниз, к столу. Не зависит от
      // знака/шумности MediaPipe z, поэтому это надёжный признак удара.
      const vyRaw = relY / dt / safeScale;
      st.spHist.push(speedRaw);
      if (st.spHist.length > 3) st.spHist.shift();
      st.vzHist.push(vzRaw);
      if (st.vzHist.length > 3) st.vzHist.shift();
      st.vyHist.push(vyRaw);
      if (st.vyHist.length > 3) st.vyHist.shift();
      const dExt = st.ext == null ? null : (ext - st.ext) / dt;
      out[f] = {
        ext,
        dExt,
        tipSpeed: median3(st.spHist),
        speedRaw,
        vz: median3(st.vzHist),
        vzRaw,
        vy: median3(st.vyHist),
        vyRaw,
        // Компенсированный сдвиг кадра: резервный детектор тапов считает
        // суммарный вертикальный ход пальца вниз/обратно.
        relX,
        relY,
        relZ,
        rawTip: raw,
        // Позиция для сетки/оверлея: зеркальная, как на экране.
        displayTip: { x: 1 - raw[0] / aspect, y: raw[1] },
      };
      st.t = tSec;
      st.raw = raw;
      st.ext = ext;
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
