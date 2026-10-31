/**
 * Сглаживание landmark'ов: One Euro Filter.
 *
 * Обычный low-pass даёт либо дрожание, либо лаг. One Euro адаптирует
 * срез фильтра к скорости движения: медленно — сильно сглаживаем,
 * быстро — почти не фильтруем. Для 21 точки × 3 координаты это дёшево.
 */

class LowPass {
  constructor() {
    this.y = null;
  }
  reset() {
    this.y = null;
  }
  filter(x, alpha) {
    this.y = this.y === null ? x : alpha * x + (1 - alpha) * this.y;
    return this.y;
  }
}

const alphaFor = (cutoff, dtSec) => {
  const tau = 1 / (2 * Math.PI * Math.max(cutoff, 1e-3));
  return 1 / (1 + tau / Math.max(dtSec, 1e-4));
};

export class OneEuroFilter {
  constructor({ minCutoff = 2.0, beta = 0.5, dCutoff = 1.0 } = {}) {
    this.minCutoff = minCutoff;
    this.beta = beta;
    this.dCutoff = dCutoff;
    this.xF = new LowPass();
    this.dxF = new LowPass();
    this.prev = null;
    this.prevT = null;
  }

  reset() {
    this.xF.reset();
    this.dxF.reset();
    this.prev = null;
    this.prevT = null;
  }

  filter(x, tSec) {
    if (this.prev === null || this.prevT === null) {
      this.prev = x;
      this.prevT = tSec;
      this.xF.y = x;
      this.dxF.y = 0;
      return x;
    }
    const dt = Math.max(1e-4, tSec - this.prevT);
    const dx = (x - this.prev) / dt;
    const edx = this.dxF.filter(dx, alphaFor(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edx);
    const out = this.xF.filter(x, alphaFor(cutoff, dt));
    this.prev = x;
    this.prevT = tSec;
    return out;
  }
}

/** Сглаживатель для одной кисти: 21 landmark × (x,y,z). */
export class HandSmoother {
  constructor(opts = { minCutoff: 2.2, beta: 0.6, dCutoff: 1.0 }) {
    this.opts = opts;
    this.filters = Array.from({ length: 21 }, () => [0, 1, 2].map(() => new OneEuroFilter(opts)));
    this.initialized = false;
  }

  reset() {
    for (const finger of this.filters) for (const f of finger) f.reset();
    this.initialized = false;
  }

  /**
   * @param {number[][]} points 21 × [x,y,z] в "квадратном" пространстве
   * @param {number} tSec монотонное время в секундах
   */
  update(points, tSec) {
    if (!points || points.length < 21) return points;
    const out = new Array(21);
    for (let i = 0; i < 21; i++) {
      out[i] = [
        this.filters[i][0].filter(points[i][0], tSec),
        this.filters[i][1].filter(points[i][1], tSec),
        this.filters[i][2].filter(points[i][2], tSec),
      ];
    }
    this.initialized = true;
    return out;
  }
}
