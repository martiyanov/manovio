/**
 * Детектор тапов v3: конечный автомат ARM -> PEAK -> EMIT на каждый палец.
 *
 * Отличия от v2 (источник идеи — «Буки» js/tap.js):
 *  - удар распознаётся по СКОРОСТИ ВНИЗ (vy, +y на экране) — это не зависит
 *    от знака и шумности MediaPipe z; z используется как дополнительный
 *    признак (направление можно откалибровать, zSign);
 *  - пороги по умолчанию ниже (реальные тапы на камере слабее синтетики);
 *  - любое резкое торможение или разворот вверх после разгона вниз
 *    эмитит событие (тап = вниз + остановка/возврат);
 *  - `tuneFromSamples()` — автоподстройка порогов и знаков по тапам,
 *    собранным в мастере калибровки;
 *  - событие contains метрики (peak, vy, vz) — нужны калибровке.
 *
 * Модуль чистый (без DOM), вход — метрики пальцев из pipeline.js.
 */

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

const DEFAULT_TAP = {
  dExtTh: 1.5, // порог сгиба, 1/с
  tipSpeedTh: 2.0, // скорость кончика для «сгиба»
  strikeTh: 2.6, // скорость удара вниз
  vyTh: 0.8, // скорость по y вниз (к столу)
  vzTh: 0.6, // скорость по z (если знак известен)
  zStrikeTh: 1.6, // пик вертикальной скорости для «удара на месте»
  emitPeakTh: 1.8, // минимальный пик для эмиссии
  armTimeoutMs: 300, // разгон без торможения — это движение, а не тап
  refractoryMs: 150, // один палец не печатает чаще ~6 раз/с
  missingResetMs: 220, // пропажа пальца дольше — старые скорости не в счёт
  // Резервный детектор мягких тапов: суммарный вертикальный ход вниз и
  // обратно (в долях кадра), не зависит от порога скорости.
  travelTh: 0.010,
  travelBackTh: 0.004,
  travelWindowMs: 420,
};

const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function percentile(values, p) {
  const arr = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!arr.length) return 0;
  const idx = clamp(Math.floor(arr.length * p), 0, arr.length - 1);
  return arr[idx];
}

export class TapDetector {
  constructor(opts = {}) {
    this.base = { ...DEFAULT_TAP, ...opts };
    this.sensitivity = 1;
    this.zSign = 1;
    this.vySign = 1;
    this.states = new Map();
    this.#applySensitivity();
  }

  reset() {
    this.states.clear();
  }

  /**
   * Чувствительность 1 — дефолт; >1 — ниже пороги (ловится легче),
   * <1 — строже. Направления (vy/z) не масштабируются.
   */
  setSensitivity(mult = 1) {
    const m = clamp(Number(mult) || 1, 0.4, 2.5);
    this.sensitivity = m;
    this.#applySensitivity();
  }

  #applySensitivity() {
    const m = this.sensitivity;
    this.opts = {
      ...this.base,
      dExtTh: this.base.dExtTh / m,
      tipSpeedTh: this.base.tipSpeedTh / m,
      strikeTh: this.base.strikeTh / m,
      vyTh: this.base.vyTh / m,
      vzTh: this.base.vzTh / m,
      zStrikeTh: this.base.zStrikeTh / m,
      emitPeakTh: this.base.emitPeakTh / m,
    };
  }

  /** Снимок настроек — сохраняется в профиль калибровки. */
  snapshot() {
    return {
      ...this.base,
      sensitivity: this.sensitivity,
      zSign: this.zSign,
      vySign: this.vySign,
    };
  }

  applyTuning(tuning) {
    if (!tuning) return false;
    const keys = ['dExtTh', 'tipSpeedTh', 'strikeTh', 'vyTh', 'vzTh', 'zStrikeTh', 'emitPeakTh', 'armTimeoutMs', 'refractoryMs'];
    for (const key of keys) {
      if (Number.isFinite(tuning[key])) this.base[key] = tuning[key];
    }
    this.zSign = tuning.zSign === -1 ? -1 : 1;
    this.vySign = tuning.vySign === -1 ? -1 : 1;
    if (Number.isFinite(tuning.sensitivity)) this.sensitivity = clamp(tuning.sensitivity, 0.4, 2.5);
    this.#applySensitivity();
    return true;
  }

  /**
   * Автоподстройка по реальным тапам из калибровки.
   * samples: [{peak, peakVy, peakVz, vy, vz}] — метрики событий.
   * Берём нижний процентиль, чтобы ловить и слабые тапы пользователя.
   */
  tuneFromSamples(samples = []) {
    const arr = samples.filter((s) => Number.isFinite(s?.peak));
    if (arr.length < 4) return null;
    const peaks = arr.map((s) => s.peak);
    const peakVy = arr.map((s) => s.peakVy ?? Math.max(0, s.vy ?? 0));
    const peakVz = arr.map((s) => Math.abs(s.peakVz ?? s.vz ?? 0));
    const vyMed = percentile(arr.map((s) => s.vy ?? 0), 0.5);
    const vzMed = percentile(arr.map((s) => s.vz ?? 0), 0.5);

    if (vyMed < -0.2) this.vySign = -1;
    if (Math.abs(vzMed) > 0.25) this.zSign = vzMed < 0 ? -1 : 1;

    const p30 = percentile(peaks, 0.3);
    this.base.strikeTh = clamp(p30 * 0.7, 1.1, 4.2);
    this.base.emitPeakTh = clamp(p30 * 0.55, 0.9, 3.2);
    this.base.vyTh = clamp(Math.max(0.35, percentile(peakVy, 0.3) * 0.5), 0.35, 2.6);
    this.base.vzTh = clamp(Math.max(0.3, percentile(peakVz, 0.3) * 0.5), 0.3, 2.6);
    this.base.zStrikeTh = clamp(this.base.vzTh * 1.8, 1.0, 3.5);
    this.base.tipSpeedTh = clamp(this.base.strikeTh * 0.7, 1.0, 3.5);
    this.#applySensitivity();
    return this.snapshot();
  }

  /**
   * @param {{Left: object|null, Right: object|null}} hands руки после HandAnalyzer
   * @param {number} tMs монотонное время
   * @returns {Array<object>} события тапов с позицией и метриками
   */
  update(hands, tMs) {
    const events = [];
    for (const role of ['Left', 'Right']) {
      const hand = hands?.[role];
      if (!hand || hand.stale || !hand.fingers) continue;
      for (const finger of FINGERS) {
        const m = hand.fingers[finger];
        if (!m) continue;

        const key = `${role}:${finger}`;
        let st = this.states.get(key);
        if (!st) {
          st = {
            arm: false, armT: 0, peak: 0, peakVy: 0, peakVz: 0, lastFire: -Infinity, lastT: -Infinity, lastSpeed: 0,
            fall: { arm: false, down: 0, up: 0, t0: 0, armT: 0 },
          };
          this.states.set(key, st);
        }
        if (tMs - st.lastT > this.opts.missingResetMs) {
          st.arm = false;
          st.peak = 0;
          st.peakVy = 0;
          st.peakVz = 0;
          st.lastSpeed = 0;
          st.fall = { arm: false, down: 0, up: 0, t0: 0, armT: 0 };
        }
        st.lastT = tMs;

        const speed = m.tipSpeed ?? 0;
        const speedRaw = m.speedRaw ?? speed;
        const vy = (m.vy ?? 0) * this.vySign;
        const vyRaw = (m.vyRaw ?? vy) * this.vySign;
        const vz = (m.vz ?? 0) * this.zSign;
        const vzRaw = (m.vzRaw ?? vz) * this.zSign;

        const relY = m.relY ?? 0;
        const calmPrev = st.lastSpeed < 1.0;
        st.lastSpeed = speedRaw;
        // Сгиб (для аккордного режима/соседних пальцев) — только из покоя.
        const curlArm =
          calmPrev && vz >= -0.8 && m.dExt != null && m.dExt <= -this.opts.dExtTh && speed >= this.opts.tipSpeedTh;
        // Основной признак: быстрое движение ВНИЗ (или по z к столу).
        const downArm = speed >= this.opts.strikeTh && vy >= this.opts.vyTh;
        const zArm = speed >= this.opts.strikeTh && vz >= this.opts.vzTh;
        const stillArm = Math.max(vy, vz) >= this.opts.zStrikeTh;

        if (curlArm || downArm || zArm || stillArm) {
          st.arm = true;
          st.armT = tMs;
        }

        const inRefractory = tMs - st.lastFire < this.opts.refractoryMs;

        if (st.arm) {
        st.peak = Math.max(st.peak, speed);
        st.peakVy = Math.max(st.peakVy, vy);
        st.peakVz = Math.max(st.peakVz, vz);

        const stopped = speedRaw <= st.peak * 0.6 || speed <= st.peak * 0.5 || vyRaw < -0.3;
        if (tMs - st.armT > this.opts.armTimeoutMs) {
          st.arm = false;
          st.peak = 0;
          st.peakVy = 0;
          st.peakVz = 0;
        } else if (
          !inRefractory &&
          (st.peak >= this.opts.emitPeakTh || st.peakVy >= this.opts.zStrikeTh || st.peakVz >= this.opts.zStrikeTh) &&
          stopped
        ) {
          const peak = st.peak;
          const peakVy = st.peakVy;
          const peakVz = st.peakVz;
          st.arm = false;
          st.peak = 0;
          st.peakVy = 0;
          st.peakVz = 0;
          st.lastFire = tMs;
          st.fall = { arm: false, down: 0, up: 0, t0: 0, armT: 0 };
          const pos = m.displayTip ?? m.rawTip ?? m.tip;
          events.push({
            hand: role,
            finger,
            x: pos.x,
            y: pos.y,
            t: tMs,
            speed,
            vy,
            vz,
            peak,
            peakVy,
            peakVz,
          });
        }
        }

        // Резервный путь: мягкий тап с ходом вниз и возвратом.
        if (!inRefractory) {
          const f = st.fall;
          if (f.arm && tMs - f.armT > this.opts.travelWindowMs) {
            st.fall = { arm: false, down: 0, up: 0, t0: 0, armT: 0 };
          } else if (!f.arm) {
            if (relY > 0) {
              if (!f.down) f.t0 = tMs;
              f.down += relY;
              if (f.down >= this.opts.travelTh) {
                // Мягкий тап должен быть движением ИМЕННО этого пальца,
                // а не поворотом всей кисти (тогда двигаются все пальцы).
                const others = FINGERS.filter((o) => o !== finger);
                const otherMax = Math.max(0, ...others.map((o) => hand.fingers[o]?.tipSpeed ?? 0));
                const otherRelMax = Math.max(0, ...others.map((o) => Math.abs(hand.fingers[o]?.relY ?? 0)));
                // При повороте/переносе кисти соседние пальцы тоже едут;
                // у настоящего тапа соседи почти неподвижны.
                const dominant =
                  speed >= Math.max(0.35, otherMax * 1.15) && otherRelMax <= Math.max(0.0015, this.opts.travelTh * 0.15);
                if (dominant) {
                  f.arm = true;
                  f.armT = tMs;
                  f.up = 0;
                } else {
                  f.down = 0;
                  f.t0 = 0;
                }
              }
            } else if (relY < 0) {
              f.down = 0;
              f.t0 = 0;
            }
          } else if (relY < 0) {
            f.up += -relY;
            const others = FINGERS.filter((o) => o !== finger);
            const otherRelMax = Math.max(0, ...others.map((o) => Math.abs(hand.fingers[o]?.relY ?? 0)));
            const stoppedAtBottom = speed <= 0.5 && tMs - f.armT >= 30 && Math.abs(relY) <= 0.0025;
            if (
              (f.up >= Math.max(this.opts.travelBackTh, f.down * 0.25) || stoppedAtBottom) &&
              otherRelMax <= Math.max(0.0015, this.opts.travelTh * 0.15)
            ) {
              const travel = f.down;
              st.arm = false;
              st.peak = 0;
              st.peakVy = 0;
              st.peakVz = 0;
              st.lastFire = tMs;
              st.fall = { arm: false, down: 0, up: 0, t0: 0, armT: 0 };
              const pos = m.displayTip ?? m.rawTip ?? m.tip;
              events.push({
                hand: role,
                finger,
                x: pos.x,
                y: pos.y,
                t: tMs,
                speed,
                vy,
                vz,
                peak: Math.max(st.peak, speed),
                peakVy: Math.max(st.peakVy, vy),
                peakVz: Math.max(st.peakVz, vz),
                fallback: true,
                travel,
              });
            } else if (otherRelMax > Math.max(0.0015, this.opts.travelTh * 0.15)) {
              st.fall = { arm: false, down: 0, up: 0, t0: 0, armT: 0 };
            }
          }
        }
      }
    }
    return events;
  }
}

/**
 * Селектор с задержкой (dwell) — оставлен для сеточного режима.
 */
export class DwellSelector {
  constructor({ dwellMs = 320, cooldownMs = 160 } = {}) {
    this.dwellMs = dwellMs;
    this.cooldownMs = cooldownMs;
    this.cellId = null;
    this.since = 0;
    this.firedCell = null;
    this.lastFire = -Infinity;
  }

  reset() {
    this.cellId = null;
    this.since = 0;
    this.firedCell = null;
    this.lastFire = -Infinity;
  }

  setDwellMs(ms) {
    this.dwellMs = Math.max(80, ms);
  }

  update(cellId, tMs) {
    if (!cellId) {
      this.cellId = null;
      this.firedCell = null;
      return { progress: 0, fired: false };
    }
    if (cellId !== this.cellId) {
      this.cellId = cellId;
      this.since = tMs;
      this.firedCell = null;
      return { progress: 0, fired: false };
    }
    const inCooldown = tMs - this.lastFire < this.cooldownMs;
    const progress = Math.min(1, (tMs - this.since) / this.dwellMs);
    if (progress >= 1 && !this.firedCell && !inCooldown) {
      this.firedCell = cellId;
      this.lastFire = tMs;
      return { progress: 1, fired: true };
    }
    return { progress, fired: false };
  }
}
