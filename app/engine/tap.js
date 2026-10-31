/**
 * Детектор тапов v2: конечный автомат ARM -> PEAK -> EMIT на каждый палец.
 *
 * Физика (перенесено из проекта «Буки» js/tap.js): палец бьёт по столу —
 * кончик разгоняется вниз (по z к столу) и резко тормозит. Любой паттерн
 * лишь «взводит» палец (ARM), эмиссия всегда одна — в момент торможения
 * (EMIT), позиция события берётся по СЫРОЙ точке в этот момент.
 *
 * Взвод возможен тремя способами:
 *  - сгиб: dExt <= -порога при заметной скорости (аккордный режим);
 *  - удар с ходом: скорость кончика >= strikeTh и движение вниз по z (vzRaw);
 *  - вертикальный удар на месте: пик скорости по z >= zStrikeTh.
 *
 * Почему так, а не «горб по y», как в v1: удар по столу — это прежде всего
 * резкое торможение и движение по глубине, а перенос руки даёт похожий по y
 * паттерн. Скорости считаются по сырым точкам с медианой-3 (pipeline.js),
 * а перенос кисти компенсируется медианным сдвигом пяти пальцев — поэтому
 * неподвижные соседи и движение всей руки не дают ложных тапов.
 *
 * Настройки порогов выведены в UI («чувствительность»); значения выверены
 * e2e-симулятором (tests/engine.test.mjs).
 */

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

const DEFAULT_TAP = {
  dExtTh: 1.5, // порог сгиба, 1/с
  tipSpeedTh: 2.5, // скорость кончика для «сгиба», размеров кисти/с
  strikeTh: 4.0, // скорость удара с ходом, размеров кисти/с
  vzTh: 1.0, // скорость по z к столу, размеров кисти/с
  zStrikeTh: 2.0, // пик вертикальной скорости, размеров кисти/с
  emitPeakTh: 2.8, // минимальный пик для эмиссии
  armTimeoutMs: 250, // разогнались, но удара не вышло — это движение
  refractoryMs: 180, // один палец не печатает чаще ~5 раз/с
  missingResetMs: 200, // пропажа пальца дольше — старые скорости не в счёт
};

export class TapDetector {
  constructor(opts = {}) {
    this.base = { ...DEFAULT_TAP, ...opts };
    this.sensitivity = 1;
    this.states = new Map();
    this.#applySensitivity();
  }

  reset() {
    this.states.clear();
  }

  /**
   * Чувствительность 1 — дефолт; >1 — ниже пороги (тапы ловятся легче),
   * <1 — строже. Направление удара (vzTh) не масштабируется, чтобы не
   * ловить возврат пальца.
   */
  setSensitivity(mult = 1) {
    const m = Math.max(0.4, Math.min(2.5, Number(mult) || 1));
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
      emitPeakTh: this.base.emitPeakTh / m,
      zStrikeTh: this.base.zStrikeTh / m,
    };
  }

  /**
   * @param {{Left: object|null, Right: object|null}} hands руки после HandAnalyzer
   *   (нужен hand.fingers из pipeline.js; stale-руки пропускаем)
   * @param {number} tMs монотонное время
   * @returns {Array<{hand:string, finger:string, x:number, y:number, t:number, speed:number, vz:number}>}
   *   x,y — в зеркальном (экранном) пространстве.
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
          st = { arm: false, armT: 0, peak: 0, vzPeak: 0, lastFire: -Infinity, lastT: -Infinity, lastSpeed: 0 };
          this.states.set(key, st);
        }

        // Палец пропадал дольше 200 мс: скорость на возврате ничего не
        // говорит о тапе, поэтому сбрасываем взвод и накопленный пик.
        if (tMs - st.lastT > this.opts.missingResetMs) {
          st.arm = false;
          st.peak = 0;
          st.vzPeak = 0;
          st.lastSpeed = 0;
        }
        st.lastT = tMs;

        const speed = m.tipSpeed ?? 0;
        const speedRaw = m.speedRaw ?? speed;
        const vz = m.vz ?? 0;
        const vzRaw = m.vzRaw ?? vz;

        // Величины — медианные (антишум), направление удара — мгновенное:
        // медиана по z запаздывает и «пропускает» возврат пальца.
        const calmPrev = st.lastSpeed < 1.2;
        st.lastSpeed = speedRaw;
        const curlArm =
          calmPrev &&
          vz >= -0.8 &&
          m.dExt != null &&
          m.dExt <= -this.opts.dExtTh &&
          speed >= this.opts.tipSpeedTh;
        const strikeArm = speed >= this.opts.strikeTh && vzRaw >= this.opts.vzTh;
        const zArm = vz >= this.opts.zStrikeTh;

        if (curlArm || strikeArm || zArm) {
          st.arm = true;
          st.armT = tMs;
        }

        const inRefractory = tMs - st.lastFire < this.opts.refractoryMs;
        if (!st.arm) continue;

        st.peak = Math.max(st.peak, speed);
        st.vzPeak = Math.max(st.vzPeak, vz);

        if (tMs - st.armT > this.opts.armTimeoutMs) {
          // Разгон без торможения — перенос/движение, а не удар.
          st.arm = false;
          st.peak = 0;
          st.vzPeak = 0;
        } else if (
          !inRefractory &&
          (st.peak >= this.opts.emitPeakTh || st.vzPeak >= this.opts.zStrikeTh) &&
          (speedRaw <= st.peak * 0.45 || speed <= st.peak * 0.4)
        ) {
          st.arm = false;
          st.peak = 0;
          st.vzPeak = 0;
          st.lastFire = tMs;
          const pos = m.displayTip ?? m.rawTip ?? m.tip;
          events.push({
            hand: role,
            finger,
            x: pos.x,
            y: pos.y,
            t: tMs,
            speed,
            vz,
          });
        }
      }
    }
    return events;
  }
}

/**
 * Селектор с задержкой (dwell): навёл палец на клавишу и подержал —
 * сработало. Не требует тапов, работает почти всегда, но медленнее.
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

  /**
   * @param {string|null} cellId ячейка под курсором
   * @returns {{progress:number, fired:boolean}}
   */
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
