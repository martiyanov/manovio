/**
 * Детектор "тапа" (нажатия пальцем по столу) по одной RGB-камере.
 *
 * Физика: палец приподнимается и опускается на стол. В кадре это выглядит
 * как быстрый "горб" по вертикали (y сначала уменьшается при подъёме,
 * затем быстро растёт при опускании). Глубины у одной камеры нет, поэтому
 * работаем с движением кончика пальца:
 *
 *   refY = минимум y за последние windowMs (самая высокая точка)
 *   tap  = (y - refY) >= minDisplacement  И  скорость >= minSpeed
 *          И прошло не больше maxTapMs с момента refY
 *
 * После срабатывания нужно вернуться к верхней точке (гистерезис), чтобы
 * один тап не сработал дважды. Порог регулируется ползунком чувствительности.
 *
 * Это эвристика, а не измерение глубины: в меню есть режим "задержка
 * взгляда/пальца" (dwell), который работает без тапов.
 */

const DEFAULT = {
  minDisplacement: 0.055, // доля высоты кадра
  maxTapMs: 420, // тап длиннее — это уже перенос руки
  minSpeed: 0.9, // доля кадра в секунду
  windowMs: 520,
  cooldownMs: 180,
  rearmRatio: 0.45, // вернуться ближе, чем на 45% от порога — снова готов
};

export class TapDetector {
  constructor(opts = {}) {
    this.opts = { ...DEFAULT, ...opts };
    this.tracks = new Map(); // key -> {samples:[{t,y,x}], armed, lastFire, refT, refY}
  }

  reset() {
    this.tracks.clear();
  }

  setSensitivity(mult = 1) {
    // Больше чувствительность -> меньше порог.
    const m = Math.max(0.25, Math.min(3, mult));
    this.opts.minDisplacement = DEFAULT.minDisplacement / m;
    this.opts.minSpeed = DEFAULT.minSpeed / m;
  }

  /**
   * @param {Array<{key:string, hand:string, finger:string, x:number, y:number, scale:number}>} samples
   * @param {number} tMs
   * @returns {Array<{hand:string, finger:string, x:number, y:number, strength:number, t:number}>}
   */
  update(samples, tMs) {
    const events = [];
    const seen = new Set();
    for (const s of samples || []) {
      seen.add(s.key);
      const track = this.tracks.get(s.key) || {
        samples: [],
        armed: true,
        lastFire: -Infinity,
        refT: -Infinity,
        refY: Infinity,
        lastUpdate: -Infinity,
      };
      const buf = track.samples;
      // Палец пропадал дольше 200 мс: старые точки ничего не говорят о
      // текущей высоте, иначе возвращение руки ниже даст ложный тап.
      if (buf.length && tMs - track.lastUpdate > 200) {
        buf.length = 0;
        track.armed = true;
        track.refY = Infinity;
        track.refT = -Infinity;
      }
      track.lastUpdate = tMs;
      buf.push({ t: tMs, y: s.y, x: s.x });
      while (buf.length && tMs - buf[0].t > this.opts.windowMs) buf.shift();

      // Самая высокая точка за окно (минимальный y).
      let ref = buf[0];
      for (const p of buf) if (p.y < ref.y) ref = p;
      track.refY = ref.y;
      track.refT = ref.t;

      const dy = s.y - ref.y;
      const dtSec = Math.max(0.03, (tMs - ref.t) / 1000);
      const speed = dy / dtSec;
      const inCooldown = tMs - track.lastFire < this.opts.cooldownMs;

      if (!track.armed) {
        if (dy < this.opts.minDisplacement * this.opts.rearmRatio) track.armed = true;
      }

      const recent = tMs - ref.t <= this.opts.maxTapMs;
      if (track.armed && !inCooldown && recent && dy >= this.opts.minDisplacement && speed >= this.opts.minSpeed) {
        track.armed = false;
        track.lastFire = tMs;
        events.push({
          hand: s.hand,
          finger: s.finger,
          x: s.x,
          y: s.y,
          strength: Math.min(2, dy / this.opts.minDisplacement),
          t: tMs,
        });
      }

      this.tracks.set(s.key, track);
    }
    // Пальцы, которых нет в этом кадре, не должны копить старые точки.
    for (const [key, track] of this.tracks) {
      if (!seen.has(key) && tMs - track.lastUpdate > 200) {
        track.samples.length = 0;
        track.armed = true;
        track.refY = Infinity;
        track.refT = -Infinity;
      }
    }
    return events;
  }

  /** Отладочная "заполненность" каждого пальца 0..1 для индикатора. */
  scores() {
    const out = {};
    for (const [key, track] of this.tracks) {
      if (!track.samples.length) continue;
      const last = track.samples[track.samples.length - 1];
      out[key] = Math.max(0, Math.min(1, (last.y - track.refY) / this.opts.minDisplacement));
    }
    return out;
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
