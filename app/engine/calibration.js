/**
 * Мастер калибровки QWERTY под конкретные руки (v2, по схеме владельца):
 *
 *  1. rest   — руки свободно лежат на столе; по устойчивой позе подставляем
 *              домашний ряд под пальцы и строим остальные клавиши относительно
 *              него (углы — по пальцам, радиусы — по кончикам).
 *  2. verify — приложение называет клавишу, пользователь тапает. Проверяем,
 *              что нажалась именно она. Успешные тапы уточняют центры клавиш
 *              (r, θ) — сектора подстраиваются под реальную руку.
 *              Ошибки/пропуски складываются в диагностический отчёт, который
 *              можно скачать и разобрать офлайн.
 *
 * Профиль v4: rows (радиусы рядов по рукам), keys (r, θ по клавишам),
 * tuning (пороги тап-детектора), статистика проверки, диагностика.
 */

import { QWERTY_LAYOUT, THUMB_LAYOUT } from './qwerty.js';
import { SHEET } from './sheet.js';

const SIDES = ['L', 'R'];
const ROLE = { L: 'Left', R: 'Right' };
const SIDE_RU = { L: 'левая', R: 'правая' };
const FINGERS = ['index', 'middle', 'ring', 'pinky'];
const FINGER_RU = {
  thumb: 'большой',
  index: 'указательный',
  middle: 'средний',
  ring: 'безымянный',
  pinky: 'мизинец',
};
const ROW_RU = ['верхний', 'домашний', 'нижний'];
const THUMB_NAME = { space: 'пробел', backspace: '⌫', enter: '⏎', shift: 'shift', lang: 'ЯЗ' };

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

function tapSample(tap) {
  return {
    peak: tap.peak ?? tap.speed ?? 0,
    peakVy: tap.peakVy ?? 0,
    peakVz: tap.peakVz ?? 0,
    vy: tap.vy ?? 0,
    vz: tap.vz ?? 0,
  };
}

export class CalibrationWizard {
  constructor(kb, detector, opts = {}) {
    this.kb = kb;
    this.detector = detector;
    this.restHoldMs = opts.restHoldMs ?? 900;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.tapTimeoutMs = opts.tapTimeoutMs ?? 6000;
    // Печатный лист: тап маппится гомографией листа, а не геометрией кисти;
    // шаг свободных рук не нужен — сразу проверяем напечатанные клавиши.
    this.mapper = typeof opts.mapper === 'function' ? opts.mapper : (tap) => this.kb.cellFor(tap);
    this.positionOf = typeof opts.positionOf === 'function' ? opts.positionOf : null;
    this.skipHome = Boolean(opts.skipHome);
    this.sheetMode = Boolean(opts.sheetMode);
    this.captureMode = Boolean(opts.capture);
    this.settleMs = opts.settleMs ?? 0;
    this.templateOf = typeof opts.templateOf === 'function' ? opts.templateOf : null;
    this.captureReps = Math.max(1, opts.captureReps ?? 1);
    this.captureRepsHome = Math.max(1, opts.captureRepsHome ?? 2);
    this.reset();
  }

  reset() {
    this.phase = 'idle';
    this.targets = [];
    this.idx = 0;
    this.hold = 0;
    this.lastNow = 0;
    this.startedAt = 0;
    this.targetT0 = 0;
    this.attempts = 0;
    this.samples = [];
    this.diagnostics = [];
    this.learned = {};
    this.captureSamples = [];
    this.template = [];
    this.pending = null;
    this.history = [];
    this.ok = 0;
    this.skipped = 0;
    this.failed = 0;
    this.report = null;
  }

  get active() {
    return this.phase === 'settle' || this.phase === 'rest' || this.phase === 'verify';
  }

  start(nowMs = 0) {
    this.reset();
    this.startedAt = nowMs;
    this.lastNow = nowMs;
    this.targetT0 = nowMs;
    if (this.skipHome) {
      if (this.captureMode) {
        if (this.settleMs > 0) {
          this.phase = 'settle';
          this.targets = [];
        } else {
          this.phase = 'verify';
          this.targets = this.#buildTargets();
        }
      } else {
        this.phase = 'verify';
        this.targets = this.#buildTargets();
      }
    } else {
      this.phase = 'rest';
    }
  }

  cancel() {
    this.reset();
  }

  get progress() {
    if (this.phase !== 'verify') return { done: 0, total: 0 };
    return { done: this.idx, total: this.targets.length };
  }

  get capturePreview() {
    return this.captureSamples.map((p) => ({ ...p, label: this.target?.label || '' }));
  }

  get target() {
    return this.targets[this.idx] || null;
  }

  get capturePoints() {
    return Object.entries(this.learned).map(([id, k]) => ({ id, ...k }));
  }

  get summary() {
    const count = (status) => this.diagnostics.filter((d) => d.status === status).length;
    return {
      total: this.targets.length,
      ok: this.ok,
      skipped: this.skipped,
      failed: this.failed,
      wrongAttempts: count('wrong'),
      fingerMismatches: this.diagnostics.filter((d) => d.fingerMismatch).length,
      diagnostics: this.diagnostics.length,
      taps: this.samples.length,
    };
  }

  view(nowMs = this.lastNow) {
    if (!this.active) return null;
    const target = this.target;
    if (this.captureMode && this.pending) {
      return {
        phase: 'verify',
        step: '2/2',
        title: 'Калибровка: подтвердите область',
        hint: `Клавиша «${this.pending.target.label}»: проверьте область. Её можно перетащить мышкой или подвинуть стрелками; затем «Подтверждаю» или «Повторить».`,
        targetLabel: `область «${this.pending.target.label}»`,
        targetIds: this.pending.target.ids || [],
        progress: this.progress,
        canSkip: true,
        canBack: this.history.length > 0,
        confirm: true,
        nowMs,
      };
    }
    if (this.phase === 'settle') {
      return {
        phase: 'settle',
        step: '1/2',
        title: 'Калибровка: руки на сетке',
        hint: 'Положите руки свободно на сетку и не двигайте ~1,5 с. Сначала построим примерную карту клавиш по пальцам, потом попросим нажать их по несколько раз.',
        targetLabel: 'ждём неподвижные руки',
        targetIds: [],
        progress: { done: 0, total: 0 },
        canSkip: false,
        nowMs,
      };
    }
    if (this.phase === 'rest') {
      return {
        phase: 'rest',
        step: '1/2',
        title: 'Калибровка: руки на столе',
        hint: 'Положите обе руки свободно на стол и не двигайте ~1 с — подставим домашний ряд под пальцы, остальные клавиши построим относительно него.',
        targetLabel: 'домашний ряд по пальцам',
        targetIds: [],
        progress: { done: 0, total: 0 },
        canSkip: false,
        nowMs,
      };
    }
    const sideRu = target ? SIDE_RU[target.side] : '';
    const fingerRu = target ? FINGER_RU[target.finger] : '';
    const rowRu = target?.kind === 'key' ? `, ${ROW_RU[target.row]}` : '';
    const retry = this.attempts > 0 ? ` · повтор ${this.attempts}/${this.maxAttempts}` : '';
    if (this.captureMode) {
      const need = target ? Math.max(0, target.reps - this.captureSamples.length) : 0;
      const more = need > 0 ? ` · нажмите ещё ${need} ${need === 1 ? 'раз' : 'раза'}` : '';
      return {
        phase: 'verify',
        step: '2/2',
        title: 'Калибровка: уточните клавиши',
        hint: target
          ? `Примерная карта нарисована. Покажите «${target.label}» (${sideRu} рука, ${fingerRu}) — тапните в удобное место.${more}${retry}`
          : 'Раскладка записана.',
        targetLabel: target ? `покажите «${target.label}»` : '',
        targetIds: target?.ids || [],
        progress: this.progress,
        canSkip: true,
        canBack: this.history.length > 0,
        capture: true,
        nowMs,
      };
    }
    return {
      phase: 'verify',
      step: '2/2',
      title: 'Калибровка: проверка клавиш',
      hint: target
        ? `Нажмите «${target.label}» — ${sideRu} рука, ${fingerRu}${rowRu}. Если не сработало — повторите или пропустите.${retry}`
        : 'Проверка завершена.',
      targetLabel: target ? `нажмите «${target.label}»` : '',
      targetIds: target?.ids || [],
      progress: this.progress,
      canSkip: true,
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
    if (this.captureMode && this.pending) {
      out.message = 'проверьте область клавиши и нажмите «Подтверждаю» или «Повторить»';
      return out;
    }

    if (this.phase === 'settle') {
      const both = Boolean(hands?.Left && hands?.Right);
      const calm = both && handCalm(hands.Left) && handCalm(hands.Right);
      this.hold = both && calm ? this.hold + dt : 0;
      out.message = both
        ? `фиксирую положение рук… ${Math.round((this.hold / this.settleMs) * 100)}%`
        : 'положите обе руки на сетку';
      if (this.hold >= this.settleMs) {
        this.kb.calibrate(hands, nowMs);
        this.targets = this.#buildTargets();
        this.idx = 0;
        this.captureSamples = [];
        this.template = this.#buildTemplate(hands);
        this.phase = 'verify';
        this.targetT0 = nowMs;
        out.message = 'примерная карта построена — нажимайте названные клавиши, основные по 2 раза';
      }
      return out;
    }

    if (this.phase === 'rest') {
      const both = Boolean(hands?.Left && hands?.Right);
      const calm = both && handCalm(hands.Left) && handCalm(hands.Right);
      this.hold = both && calm ? this.hold + dt : 0;
      out.message = both
        ? `фиксирую свободное положение рук… ${Math.round((this.hold / this.restHoldMs) * 100)}%`
        : 'покажите обе руки в кадре';
      if (this.hold >= this.restHoldMs) {
        this.kb.calibrate(hands, nowMs);
        this.phase = 'verify';
        this.targets = this.#buildTargets();
        this.idx = 0;
        this.attempts = 0;
        this.targetT0 = nowMs;
        out.message = `домашний ряд подставлен — проверяем ${this.targets.length} клавиш`;
      }
      return out;
    }

    if (this.idx >= this.targets.length) return this.#finish(out);

    let tapped = false;
    for (const tap of taps) {
      if (this.idx >= this.targets.length) break;
      const res = this.#handleTap(tap, nowMs);
      out.message = res.message;
      tapped = true;
      if (res.advanced) break;
    }
    if (!tapped) out.message = this.#prompt();
    if (this.idx >= this.targets.length) return this.#finish(out);
    return out;
  }

  #prompt() {
    const target = this.target;
    if (!target) return 'проверка завершена';
    const waited = this.lastNow - this.targetT0;
    if (waited > this.tapTimeoutMs) {
      return `не вижу тапа по «${target.label}» — попробуйте ещё раз или пропустите клавишу`;
    }
    return this.attempts > 0
      ? `ожидалась «${target.label}» — повторите (${this.attempts}/${this.maxAttempts})`
      : '';
  }

  #handleTap(tap, nowMs) {
    const target = this.target;
    if (!target) return { advanced: false, message: 'проверка завершена' };
    if (this.captureMode) return this.#handleCapture(tap, nowMs, target);
    const cell = this.mapper(tap);
    const expected = target.token || target.key;
    const got = cell ? cell.token || cell.key : null;
    const proj = this.kb.project(tap);
    this.samples.push(tapSample(tap));
    const base = {
      id: target.ids[0],
      kind: target.kind,
      expected,
      got,
      attempt: this.attempts + 1,
      t: Math.round(nowMs),
      tap: {
        x: tap.x,
        y: tap.y,
        hand: tap.hand || null,
        finger: tap.finger || null,
        speed: tap.speed ?? 0,
        peak: tap.peak ?? 0,
        vy: tap.vy ?? 0,
        peakVy: tap.peakVy ?? 0,
        vz: tap.vz ?? 0,
      },
      projected: proj ? { r: proj.r, theta: proj.theta, side: proj.side } : null,
    };
    if (tap.finger && target.finger && tap.finger !== target.finger) base.fingerMismatch = true;

    if (got === expected) {
      base.status = 'ok';
      base.attempt = 1;
      this.attempts = 0;
      this.ok += 1;
      if (proj) this.learned[target.ids[0]] = { r: proj.r, theta: proj.theta };
      this.diagnostics.push(base);
      this.idx += 1;
      this.targetT0 = nowMs;
      return {
        advanced: true,
        message: `«${target.label}» — ок${base.fingerMismatch ? ' (другим пальцем)' : ''} (${this.idx}/${this.targets.length})`,
      };
    }

    this.attempts += 1;
    const giveUp = this.attempts >= this.maxAttempts;
    base.status = giveUp ? 'failed' : 'wrong';
    this.diagnostics.push(base);
    if (!giveUp) {
      return {
        advanced: false,
        message: `ожидалась «${target.label}», получена «${got ?? '—'}» — повторите (${this.attempts}/${this.maxAttempts})`,
      };
    }
    this.failed += 1;
    this.attempts = 0;
    this.idx += 1;
    this.targetT0 = nowMs;
    return {
      advanced: true,
      message: `«${target.label}» не подтвердилась (получена «${got ?? '—'}») — пропускаю, записал в диагностику`,
    };
  }

  #handleCapture(tap, nowMs, target) {
    this.samples.push(tapSample(tap));
    const pos = this.positionOf ? this.positionOf(tap) : null;
    const base = {
      id: target.ids[0],
      kind: target.kind,
      expected: target.token || target.key,
      got: pos ? `(${pos.x.toFixed(0)}, ${pos.y.toFixed(0)}) мм` : null,
      attempt: this.attempts + 1,
      t: Math.round(nowMs),
      tap: {
        x: tap.x,
        y: tap.y,
        hand: tap.hand || null,
        finger: tap.finger || null,
        speed: tap.speed ?? 0,
        peak: tap.peak ?? 0,
        vy: tap.vy ?? 0,
        vz: tap.vz ?? 0,
      },
      projected: pos ? { xMm: pos.x, yMm: pos.y } : null,
    };

    let problem = null;
    if (!pos) problem = 'тап вне листа / нет привязки';
    else if (pos.x < 0 || pos.x > SHEET.widthMm || pos.y < 0 || pos.y > SHEET.heightMm) {
      problem = 'тап вне листа';
    } else if (tap.hand && ROLE[target.side] !== tap.hand) {
      problem = 'нажата не та рука';
      base.fingerMismatch = true;
    }
    if (!problem) {
      for (const [otherId, k] of Object.entries(this.learned)) {
        if (otherId === target.ids[0]) continue;
        if (Math.hypot(pos.x - k.x, pos.y - k.y) < 5) {
          problem = 'слишком близко к уже записанной клавише';
          break;
        }
      }
    }
    if (pos && tap.finger && target.finger && tap.finger !== target.finger) {
      base.fingerMismatch = true;
    }

    if (problem) {
      this.attempts += 1;
      const giveUp = this.attempts >= this.maxAttempts;
      base.status = giveUp ? 'failed' : 'wrong';
      base.reason = problem;
      this.diagnostics.push(base);
      if (!giveUp) {
        return {
          advanced: false,
          message: `${problem} — повторите «${target.label}» (${this.attempts}/${this.maxAttempts})`,
        };
      }
      this.failed += 1;
      this.attempts = 0;
      this.idx += 1;
      this.captureSamples = [];
      this.targetT0 = nowMs;
      return {
        advanced: true,
        message: `«${target.label}» не записана (${problem}) — пропускаю`,
      };
    }

    // Валидный тап: копим повторы и берём среднее — так обе стороны уверены,
    // что клавиша действительно удобна, а не случайная точка.
    this.captureSamples.push({ x: pos.x, y: pos.y, finger: tap.finger || null, hand: tap.hand || null });
    const reps = Math.max(1, target.reps || 1);
    if (this.captureSamples.length < reps) {
      return {
        advanced: false,
        message: `«${target.label}»: ${this.captureSamples.length}/${reps} — нажмите ещё раз`,
      };
    }
    const meanX = this.captureSamples.reduce((sum, p) => sum + p.x, 0) / this.captureSamples.length;
    const meanY = this.captureSamples.reduce((sum, p) => sum + p.y, 0) / this.captureSamples.length;
    const spread = Math.max(...this.captureSamples.map((p) => Math.hypot(p.x - meanX, p.y - meanY)));
    if (spread > 12 && this.captureSamples.length < reps + 1) {
      return {
        advanced: false,
        message: `точки разошлись на ${spread.toFixed(0)} мм — нажмите «${target.label}» ещё раз`,
      };
    }

    this.pending = {
      target,
      x: meanX,
      y: meanY,
      spread,
      samples: this.captureSamples.slice(),
      fingerMismatch: Boolean(base.fingerMismatch),
      t: nowMs,
    };
    this.captureSamples = [];
    return {
      advanced: false,
      message: `область «${target.label}» готова — подтвердите (${Math.round(meanX)}, ${Math.round(meanY)} мм)`,
    };
  }

  #buildTemplate(hands) {
    if (!this.templateOf) return [];
    let map = null;
    try {
      map = this.templateOf(hands);
    } catch (err) {
      map = null;
    }
    if (!map) return [];
    return this.targets
      .map((t) => {
        const p = map[t.ids[0]];
        if (!p) return null;
        return {
          id: t.ids[0],
          x: p.x,
          y: p.y,
          key: t.token || t.key,
          token: t.token || null,
          label: t.label,
          kind: t.kind,
          side: t.side,
          finger: t.finger,
          extra: t.extra ?? null,
          row: t.row ?? null,
          slot: t.slot ?? null,
          approximate: true,
        };
      })
      .filter(Boolean);
  }

  /** Подтвердить показанную область и перейти к следующей клавише. */
  confirm(nowMs = this.lastNow) {
    if (!this.pending) return false;
    const p = this.pending;
    this.history.push({
      idx: this.idx,
      ok: this.ok,
      failed: this.failed,
      skipped: this.skipped,
      diagnosticsLength: this.diagnostics.length,
      id: p.target.ids[0],
      pending: { ...p, target: p.target, samples: p.samples.slice() },
    });
    const spread = Math.round(p.spread * 10) / 10;
    this.learned[p.target.ids[0]] = {
      x: Math.round(p.x * 10) / 10,
      y: Math.round(p.y * 10) / 10,
      key: p.target.token || p.target.key,
      token: p.target.token || null,
      label: p.target.label,
      kind: p.target.kind,
      side: p.target.side,
      finger: p.target.finger,
      extra: p.target.extra ?? null,
      row: p.target.row ?? null,
      slot: p.target.slot ?? null,
      capturedFinger: p.samples[p.samples.length - 1]?.finger || null,
      capturedHand: p.samples[p.samples.length - 1]?.hand || null,
      reps: p.samples.length,
      spreadMm: spread,
    };
    this.diagnostics.push({
      id: p.target.ids[0],
      kind: p.target.kind,
      expected: p.target.token || p.target.key,
      got: `(${p.x.toFixed(0)}, ${p.y.toFixed(0)}) мм`,
      status: 'ok',
      attempt: 1,
      t: Math.round(nowMs),
      tap: null,
      projected: { xMm: p.x, yMm: p.y },
      reps: p.samples.length,
      spreadMm: spread,
      fingerMismatch: p.fingerMismatch,
    });
    this.ok += 1;
    this.idx += 1;
    this.attempts = 0;
    this.targetT0 = nowMs;
    this.pending = null;
    this.captureSamples = [];
    return true;
  }

  /** Не подтверждать область — показать клавишу заново. */
  retry(nowMs = this.lastNow) {
    if (!this.pending) return false;
    this.pending = null;
    this.captureSamples = [];
    this.attempts = 0;
    this.targetT0 = nowMs;
    return true;
  }

  /** Вернуться к предыдущей подтверждённой клавише (откат). */
  back(nowMs = this.lastNow) {
    if (this.phase !== 'verify' || !this.history.length) return false;
    const h = this.history.pop();
    delete this.learned[h.id];
    this.diagnostics.length = h.diagnosticsLength;
    this.ok = h.ok;
    this.failed = h.failed;
    this.skipped = h.skipped;
    this.idx = h.idx;
    this.pending = h.pending;
    this.captureSamples = [];
    this.attempts = 0;
    this.targetT0 = nowMs;
    return true;
  }

  /** Пропустить текущую клавишу (в диагностику попадёт как skipped). */
  skip(nowMs = this.lastNow) {
    if (this.phase !== 'verify') return false;
    const target = this.target;
    if (!target) return false;
    this.history.push({
      idx: this.idx,
      ok: this.ok,
      failed: this.failed,
      skipped: this.skipped,
      diagnosticsLength: this.diagnostics.length,
      id: target.ids[0],
      pending: null,
    });
    this.diagnostics.push({
      id: target.ids[0],
      kind: target.kind,
      expected: target.token || target.key,
      got: null,
      attempt: 0,
      status: 'skipped',
      t: Math.round(nowMs),
      tap: null,
      projected: null,
    });
    this.skipped += 1;
    this.idx += 1;
    this.attempts = 0;
    this.captureSamples = [];
    this.pending = null;
    this.targetT0 = nowMs;
    return true;
  }

  #buildTargets() {
    const targets = [];
    // Сначала основные пальцы (фыва/олдж), потом дополнительные колонки.
    const orderedCols = (side) => [
      ...QWERTY_LAYOUT[side].filter((c) => c.extra === 0),
      ...QWERTY_LAYOUT[side].filter((c) => c.extra !== 0),
    ];
    for (const side of SIDES) {
      const pushKey = (col, row) => {
        const id = `${side}:${col.finger}:${col.extra}:${row}`;
        targets.push({
          ids: [id],
          id,
          side,
          finger: col.finger,
          extra: col.extra,
          row,
          kind: 'key',
          key: col.keys[row],
          token: null,
          label: col.keys[row],
          reps: this.captureMode && row === 1 ? this.captureRepsHome : this.captureReps,
        });
      };
      // сначала домашний ряд под пальцами — «фыва/олдж»
      for (const col of orderedCols(side)) pushKey(col, 1);
      // большие пальцы — основное положение
      for (const t of THUMB_LAYOUT[side]) {
        const id = `${side}:thumb:${t.slot}`;
        targets.push({
          ids: [id],
          id,
          side,
          finger: 'thumb',
          slot: t.slot,
          kind: 'thumb',
          key: t.token,
          token: t.token,
          label: THUMB_NAME[t.token] || t.label,
          reps: this.captureMode ? this.captureRepsHome : 1,
        });
      }
      // остальные ряды
      for (const row of [0, 2]) {
        for (const col of orderedCols(side)) pushKey(col, row);
      }
    }
    return targets;
  }

  #finish(out) {
    const profile = this.#buildProfile();
    const summary = this.summary;
    this.phase = 'done';
    this.report = {
      version: 1,
      created: new Date().toISOString(),
      profileVersion: profile.version,
      summary,
      diagnostics: this.diagnostics,
      samples: this.samples,
      profile,
    };
    out.phase = 'done';
    out.done = true;
    out.profile = profile;
    out.message = `калибровка: проверено ${summary.ok}/${summary.total}, пропущено ${summary.skipped}, ошибок ${summary.failed}`;
    return out;
  }

  #buildProfile() {
    if (this.captureMode) {
      const tuning = this.detector?.tuneFromSamples(this.samples) || null;
      const summary = this.summary;
      // Пропущенные/неудачные клавиши добиваем примерной картой, чтобы
      // раскладка не оставалась «дырявой»; подтверждённые точки важнее.
      const approx = {};
      for (const t of this.template || []) {
        approx[t.id] = { ...t, approximate: true };
      }
      return {
        version: 1,
        personal: true,
        sheetMode: true,
        keys: { ...approx, ...this.learned },
        tuning,
        taps: this.samples.length,
        verified: summary.ok,
        skipped: summary.skipped,
        failed: summary.failed,
        diagnostics: summary,
        createdAt: new Date().toISOString(),
      };
    }
    const rows = { L: [], R: [] };
    for (const side of SIDES) {
      rows[side] = [...this.kb.defaultRows(side)].sort((a, b) => b - a);
    }
    const keys = { ...this.learned };
    const tuning = this.detector?.tuneFromSamples(this.samples) || null;
    const summary = this.summary;
    return {
      version: 4,
      rows,
      keys,
      tuning,
      raisedDeltaNorm: this.kb.raisedDeltaNorm ?? null,
      taps: this.samples.length,
      keysCalibrated: Object.keys(keys).length,
      verified: summary.ok,
      skipped: summary.skipped,
      failed: summary.failed,
      diagnostics: summary,
      sheetMode: this.sheetMode,
      createdAt: new Date().toISOString(),
    };
  }
}
