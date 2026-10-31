/**
 * Мастер калибровки QWERTY под конкретные руки.
 *
 * Фазы (как просил владелец):
 *  1. rest   — руки лежат на столе: фиксируем позу (запястья/MCP/кончики).
 *  2. raised — кисти и пальцы подняты: фиксируем «руки не на столе»,
 *              чтобы не печатать при подъёме/переносе кисти.
 *  3. rows   — руки снова на столе: пользователь по очереди тапает верхний,
 *              домашний и нижний ряд каждого пальца. Строим границы секторов
 *              (у всех руки разные).
 *  4. keys   — пользователь тапает каждую клавишу: уточняем центры клавиш
 *              и собираем метрики тапов для автоподстройки детектора.
 *
 * Модуль чистый (без DOM): получает руки и события тапов, отдаёт профиль.
 * Профиль нормализован на размер кисти и сохраняется в настройках.
 */

import { QWERTY_LAYOUT, THUMB_LAYOUT } from './qwerty.js';

const SIDES = ['L', 'R'];
const ROLE = { L: 'Left', R: 'Right' };
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
const FINGER_RU = { index: 'указательный', middle: 'средний', ring: 'безымянный', pinky: 'мизинец' };
const ROW_RU = ['верхний', 'домашний', 'нижний'];
const DEFAULT_ROWS_NORM = [0.715, 0, -0.715];

function handCalm(hand) {
  if (!hand?.fingers) return true;
  let sum = 0;
  let n = 0;
  for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
    const m = hand.fingers[f];
    if (!m) continue;
    sum += m.tipSpeed ?? 0;
    n += 1;
  }
  return n ? sum / n < 1.2 : true;
}

export class CalibrationWizard {
  constructor(kb, detector, opts = {}) {
    this.kb = kb;
    this.detector = detector;
    this.restHoldMs = opts.restHoldMs ?? 1200;
    this.raisedHoldMs = opts.raisedHoldMs ?? 800;
    this.tapTimeoutMs = opts.tapTimeoutMs ?? 8000;
    this.raisedTimeoutMs = opts.raisedTimeoutMs ?? 15000;
    this.reset();
  }

  reset() {
    this.phase = 'idle';
    this.targets = [];
    this.idx = 0;
    this.phaseT = 0;
    this.hold = 0;
    this.lastNow = 0;
    this.startedAt = 0;
    this.restWristY = null;
    this.restSize = 1;
    this.raisedDeltaNorm = null;
    this.rows = [];
    this.keys = [];
    this.samples = [];
    this.skipped = 0;
    this.ticks = 0;
  }

  get active() {
    return ['rest', 'raised', 'rows', 'keys'].includes(this.phase);
  }

  start(nowMs = 0) {
    this.reset();
    this.phase = 'rest';
    this.phaseT = nowMs;
    this.startedAt = nowMs;
    this.lastNow = nowMs;
  }

  cancel() {
    this.reset();
  }

  get progress() {
    if (!['rows', 'keys'].includes(this.phase)) return { done: 0, total: 1 };
    return { done: this.idx, total: this.targets.length };
  }

  get target() {
    return this.targets[this.idx] || null;
  }

  /** Состояние для оверлея: заголовок, подсказка, что подсветить. */
  view(nowMs = this.lastNow) {
    if (!this.active) return null;
    const step = { rest: 1, raised: 2, rows: 3, keys: 4 }[this.phase];
    const names = { rest: 'Руки на столе', raised: 'Кисти подняты', rows: 'Ряды клавиш', keys: 'Клавиши' };
    const target = this.active && this.target;
    let hint;
    if (this.phase === 'rest') hint = 'Положите обе руки на стол ладонями к камере и не двигайте ~1,5 с.';
    else if (this.phase === 'raised') hint = 'Поднимите кисти и пальцы над столом и подержите — фиксируем «не на столе».';
    else if (this.phase === 'rows') hint = 'Верните руки и тапните по подсвеченному ряду нужным пальцем.';
    else if (this.phase === 'keys') hint = 'Тапните по подсвеченной клавише. Можно пропустить — клавиша останется на месте по умолчанию.';
    else hint = '';
    const targetLabel = target?.label || '';
    return {
      phase: this.phase,
      step: `${step}/4`,
      title: `Калибровка: ${names[this.phase] || ''}`,
      hint,
      targetLabel,
      progress: this.progress,
      targetIds: target?.ids || [],
      canSkip: this.phase === 'rows' || this.phase === 'keys',
      nowMs,
    };
  }

  /**
   * @param {{Left:object|null, Right:object|null}} hands
   * @param {Array} taps события TapDetector
   * @param {number} nowMs
   * @returns {{phase:string, done:boolean, profile:object|null, message:string|null}}
   */
  update(hands, taps = [], nowMs = 0) {
    const out = { phase: this.phase, done: false, profile: null, message: null };
    if (!this.active) return out;
    const dt = this.lastNow ? Math.min(120, Math.max(0, nowMs - this.lastNow)) : 0;
    this.lastNow = nowMs;
    this.ticks += 1;
    const left = hands?.Left;
    const right = hands?.Right;
    const both = Boolean(left && right);
    const calm = both && handCalm(left) && handCalm(right);

    if (this.phase === 'rest') {
      this.hold = both && calm ? this.hold + dt : 0;
      out.message = both
        ? `фиксирую положение рук… ${Math.round((this.hold / this.restHoldMs) * 100)}%`
        : 'покажите обе руки в кадре';
      if (this.hold >= this.restHoldMs) {
        this.kb.calibrate(hands, nowMs);
        this.restWristY = {
          L: this.kb.pose?.L ? this.kb.pose.L.wrist.y : null,
          R: this.kb.pose?.R ? this.kb.pose.R.wrist.y : null,
        };
        const sizes = [this.kb.pose?.L?.size, this.kb.pose?.R?.size].filter(Boolean);
        this.restSize = sizes.length ? sizes.reduce((s, v) => s + v, 0) / sizes.length : 1;
        this.phase = 'raised';
        this.phaseT = nowMs;
        this.hold = 0;
        out.message = 'поза зафиксирована — поднимите кисти (или «мастер: отмена», чтобы печатать сразу)';
      }
      return out;
    }

    if (this.phase === 'raised') {
      const raised = both && this.kb.isRaised(hands);
      this.hold = raised && calm ? this.hold + dt : 0;
      out.message = raised
        ? 'фиксирую «руки подняты»…'
        : 'поднимите кисти и пальцы над столом';
      if (this.hold >= this.raisedHoldMs) {
        const deltas = SIDES.map((side) => {
          const hand = hands?.[ROLE[side]];
          const restY = this.restWristY?.[side];
          const size = this.kb.pose?.[side]?.size || this.restSize;
          if (!hand || restY == null) return null;
          return (hand.displayLandmarks[0].y - restY) / size;
        }).filter((v) => v != null);
        this.raisedDeltaNorm = deltas.length ? Math.min(-0.2, deltas.reduce((s, v) => s + v, 0) / deltas.length) : -0.4;
        this.kb.raisedDeltaNorm = this.raisedDeltaNorm;
        this.phase = 'rows';
        this.phaseT = nowMs;
        this.targets = this.#buildRowTargets();
        this.idx = 0;
        out.message = 'опустите руки и начинайте тапать по рядам';
      } else if (nowMs - this.phaseT > this.raisedTimeoutMs) {
        // Пользователь не поднял руки — фиксируем безопасный дефолт.
        this.raisedDeltaNorm = -0.4;
        this.kb.raisedDeltaNorm = this.raisedDeltaNorm;
        this.phase = 'rows';
        this.phaseT = nowMs;
        this.targets = this.#buildRowTargets();
        this.idx = 0;
        out.message = 'подъём рук пропущен — переходим к рядам';
      }
      return out;
    }

    if (this.phase === 'rows') {
      this.#consumeTarget(taps, nowMs);
      out.message = this.#progressMessage();
      if (this.idx >= this.targets.length) {
        this.phase = 'keys';
        this.phaseT = nowMs;
        this.targets = this.#buildKeyTargets();
        this.idx = 0;
        out.message = 'ряды размечены — теперь по каждой клавише';
      }
      return out;
    }

    if (this.phase === 'keys') {
      this.#consumeTarget(taps, nowMs);
      out.message = this.#progressMessage();
      if (this.idx >= this.targets.length) {
        this.phase = 'done';
        out.done = true;
        out.profile = this.#finalizeProfile();
        out.message = 'калибровка сохранена';
      }
      return out;
    }
    return out;
  }

  /** Пропустить текущую цель (кнопка «пропустить»). */
  skip(nowMs = this.lastNow) {
    if (!['rows', 'keys'].includes(this.phase)) return false;
    this.idx += 1;
    this.phaseT = nowMs;
    this.skipped += 1;
    if (this.idx >= this.targets.length) {
      if (this.phase === 'rows') {
        this.phase = 'keys';
        this.targets = this.#buildKeyTargets();
        this.idx = 0;
        this.phaseT = nowMs;
      } else {
        this.phase = 'done';
      }
    }
    return true;
  }

  #consumeTarget(taps, nowMs) {
    const target = this.target;
    if (!target) return;
    const timedOut = nowMs - this.phaseT > this.tapTimeoutMs;
    for (const tap of taps) {
      if (tap.finger !== target.finger) continue;
      if (tap.hand !== ROLE[target.side]) continue;
      const proj = this.kb.project(tap);
      if (!proj) continue;
      const size = Math.max(1e-4, proj.size);
      if (target.kind === 'row') {
        this.rows.push({ side: target.side, finger: target.finger, row: target.row, aNorm: proj.a / size });
      } else if (target.kind === 'key') {
        this.keys.push({ id: target.id, aNorm: proj.a / size, b: proj.b });
      } else {
        this.keys.push({ id: target.id, aNorm: 0, b: proj.b });
      }
      this.samples.push({
        peak: tap.peak ?? tap.speed ?? 0,
        peakVy: tap.peakVy ?? 0,
        peakVz: tap.peakVz ?? 0,
        vy: tap.vy ?? 0,
        vz: tap.vz ?? 0,
      });
      this.idx += 1;
      this.phaseT = nowMs;
      return;
    }
    if (timedOut) {
      this.idx += 1;
      this.phaseT = nowMs;
      this.skipped += 1;
    }
  }

  #progressMessage() {
    const { done, total } = this.progress;
    const t = this.target;
    const label = t?.label ? ` · ${t.label}` : '';
    return `${done}/${total}${label}`;
  }

  #idsForRow(side, finger, row) {
    return QWERTY_LAYOUT[side]
      .filter((c) => c.finger === finger)
      .map((c) => `${side}:${finger}:${c.extra}:${row}`);
  }

  #buildRowTargets() {
    const targets = [];
    for (const side of SIDES) {
      for (const finger of FINGERS) {
        for (let row = 0; row < 3; row++) {
          targets.push({
            kind: 'row',
            side,
            finger,
            row,
            ids: this.#idsForRow(side, finger, row),
            label: `${side === 'L' ? 'левая' : 'правая'}: ${FINGER_RU[finger]}, ${ROW_RU[row]} ряд`,
          });
        }
      }
    }
    return targets;
  }

  #buildKeyTargets() {
    const targets = [];
    for (const side of SIDES) {
      for (const col of QWERTY_LAYOUT[side]) {
        for (let row = 0; row < 3; row++) {
          const id = `${side}:${col.finger}:${col.extra}:${row}`;
          targets.push({
            kind: 'key',
            side,
            finger: col.finger,
            row,
            id,
            ids: [id],
            label: `${side === 'L' ? 'левая' : 'правая'}: «${col.keys[row]}»`,
          });
        }
      }
      for (const t of THUMB_LAYOUT[side]) {
        const id = `${side}:thumb:${t.slot}`;
        targets.push({
          kind: 'thumb',
          side,
          finger: 'thumb',
          slot: t.slot,
          id,
          ids: [id],
          label: `${side === 'L' ? 'левая' : 'правая'}: ${t.label}`,
        });
      }
    }
    return targets;
  }

  #finalizeProfile() {
    // Центры рядов: средние по записанным тапам, недостающие — дефолт.
    const byFinger = new Map();
    for (const r of this.rows) {
      const key = `${r.side}:${r.finger}`;
      if (!byFinger.has(key)) byFinger.set(key, { side: r.side, finger: r.finger, sums: {} });
      const bucket = byFinger.get(key).sums[r.row] || (byFinger.get(key).sums[r.row] = []);
      bucket.push(r.aNorm);
    }
    const rows = [];
    for (const { side, finger, sums } of byFinger.values()) {
      const centersNorm = [0, 1, 2].map((row) => {
        const arr = sums[row];
        if (!arr || !arr.length) return DEFAULT_ROWS_NORM[row];
        return arr.reduce((s, v) => s + v, 0) / arr.length;
      });
      rows.push({ side, finger, centersNorm });
    }

    // Центры клавиш: усредняем тапы по каждой клавише.
    const keyAgg = new Map();
    for (const k of this.keys) {
      if (!keyAgg.has(k.id)) keyAgg.set(k.id, { a: [], b: [] });
      keyAgg.get(k.id).a.push(k.aNorm);
      keyAgg.get(k.id).b.push(k.b);
    }
    const keys = {};
    for (const [id, { a, b }] of keyAgg) {
      keys[id] = {
        aNorm: a.reduce((s, v) => s + v, 0) / a.length,
        b: b.reduce((s, v) => s + v, 0) / b.length,
      };
    }

    const tuning = this.detector?.tuneFromSamples(this.samples) || null;
    return {
      version: 1,
      rows,
      keys,
      tuning,
      raisedDeltaNorm: this.raisedDeltaNorm,
      taps: this.samples.length,
      keysCalibrated: Object.keys(keys).length,
      skipped: this.skipped,
      createdAt: new Date().toISOString(),
    };
  }
}
