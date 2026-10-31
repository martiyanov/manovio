/**
 * Режим мыши одной рукой (перенесено из проекта «Буки», js/mouse.js).
 *
 * Щипок (большой + указательный, подержать ~0.15 с) включает режим;
 * мышью становится защипнувшая рука. Курсор ведёт ЦЕНТР ЛАДОНИ (тап
 * пальцем не дёргает курсор), тап указательным — левый клик,
 * указательный + средний — правый, качание среднего — скролл.
 * Подняли руку — курсор замирает.
 *
 * Модуль без DOM: руки приходят как массив {side:'L'|'R', center, size,
 * fingers:{f:{tip,tipSpeed}}}, тапы — события TapDetector.
 */

export class MouseMode {
  constructor(cfg = {}) {
    this.sens = cfg.sens ?? 400; // px курсора на «размер кисти» смещения
    this.scrollSens = cfg.scrollSens ?? 14;
    this.invertX = false;
    this.invertY = false;
    this.pinchOn = cfg.pinchOn ?? 0.34;
    this.pinchOff = cfg.pinchOff ?? 0.52;
    this.pinchHoldMs = cfg.pinchHoldMs ?? 130;
    this.pinchBlock = cfg.pinchBlock ?? 0.55;
    this.active = false;
    this.mouseSide = null;
    this.modifierSide = null;
    this.pinched = {};
    this.pinchPending = null;
    this.lastToggle = -1e9;
    this.prev = {};
    this.prevMid = {};
    this.clickBuf = [];
    this.lastClickPush = 0;
    this.freezeUntil = 0;
  }

  deactivate() {
    this.active = false;
    this.prev = {};
    this.prevMid = {};
    this.clickBuf = [];
    this.freezeUntil = 0;
  }

  #toggle(nowMs) {
    this.lastToggle = nowMs;
    if (!this.active) {
      this.active = true;
      this.modifierSide = this.pinchPending.side;
      this.mouseSide = this.pinchPending.side;
    } else {
      this.deactivate();
    }
    this.pinchPending = null;
  }

  /** Мышью становится рука `side` (для UI/тестов). */
  activate(side) {
    this.active = true;
    this.mouseSide = side;
    this.modifierSide = side;
  }

  /**
   * @param {number} nowMs
   * @param {Array} hands [{side, center, size, fingers}]
   * @param {Array} taps события тапа
   * @param {(side:'L'|'R')=>boolean} handOn лежит ли рука на столе
   * @returns {{active:boolean, toggled:boolean, move:object|null, scrollLines:number, click:string|null, paused:boolean}}
   */
  update(nowMs, hands = [], taps = [], handOn = () => true) {
    const res = { active: this.active, toggled: false, move: null, scrollLines: 0, click: null, paused: false };

    for (const h of hands) {
      const th = h.fingers?.thumb?.tip;
      const ix = h.fingers?.index?.tip;
      if (!th || !ix) continue;
      const d = Math.hypot(th.x - ix.x, th.y - ix.y) / h.size;
      const was = this.pinched[h.side] ?? false;
      const now = was ? d < this.pinchOff : d < this.pinchOn;
      if (now && !was) this.pinchPending = { side: h.side, t: nowMs };
      if (!now && was && this.pinchPending?.side === h.side) this.pinchPending = null;
      if (
        now &&
        this.pinchPending?.side === h.side &&
        nowMs - this.pinchPending.t >= this.pinchHoldMs &&
        nowMs - this.lastToggle > 400
      ) {
        this.#toggle(nowMs);
        res.toggled = true;
      }
      this.pinched[h.side] = now;
    }
    res.active = this.active;
    if (!this.active) {
      this.clickBuf = [];
      return res;
    }

    const mh = hands.find((h) => h.side === this.mouseSide);
    if (!mh) {
      this.prev = {};
      this.prevMid = {};
      return res;
    }

    const mth = mh.fingers.thumb.tip;
    const mix = mh.fingers.index.tip;
    const pinchD = Math.hypot(mth.x - mix.x, mth.y - mix.y) / mh.size;
    const pinchBlock = pinchD < this.pinchBlock;
    if (!handOn(this.mouseSide) || pinchBlock) {
      res.paused = true;
      this.prev = {};
      this.prevMid = {};
      this.clickBuf = [];
      return res;
    }

    for (const t of taps) {
      if (t.hand !== (this.mouseSide === 'L' ? 'Left' : 'Right')) continue;
      this.clickBuf.push(t);
      this.lastClickPush = t.t;
      this.freezeUntil = t.t + 150;
    }
    if (this.clickBuf.length && nowMs - this.lastClickPush >= 100) {
      const names = new Set(this.clickBuf.map((c) => c.finger));
      this.clickBuf = [];
      if (names.has('index')) res.click = names.has('middle') ? 'right' : 'left';
    }

    const frozen = nowMs < this.freezeUntil;
    const pv = this.prev[this.mouseSide];
    if (pv && !frozen) {
      let dx = ((mh.center.x - pv.x) / mh.size) * this.sens;
      let dy = (-(mh.center.y - pv.y) / mh.size) * this.sens;
      if (this.invertX) dx = -dx;
      if (this.invertY) dy = -dy;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) res.move = { dx: Math.round(dx), dy: Math.round(dy) };
    }
    this.prev[this.mouseSide] = { x: mh.center.x, y: mh.center.y };

    const idx = mh.fingers.index;
    const mid = mh.fingers.middle;
    const pm = this.prevMid[this.mouseSide];
    if (pm && !frozen && (idx.tipSpeed ?? 0) < 1.2) {
      const lines = (-(mid.tip.y - pm.y) / mh.size) * this.scrollSens;
      if (Math.abs(lines) >= 1) res.scrollLines = Math.round(lines);
    }
    this.prevMid[this.mouseSide] = { x: mid.tip.x, y: mid.tip.y };
    return res;
  }
}
