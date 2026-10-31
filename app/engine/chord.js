/**
 * Аккордный ввод («chorded keyboard»).
 *
 * Состояние = какие пальцы выпрямлены (1) / согнуты на столе (0).
 * Код аккорда: "L:01000|R:00000" — 5 бит левой + 5 бит правой руки,
 * порядок: thumb, index, middle, ring, pinky.
 *
 * Декодер превращает устойчивое (held holdMs) состояние в событие.
 * По умолчанию после события нужен "отдых" (все пальцы согнуты), чтобы
 * случайно не напечатать одну букву дважды. Режим "direct" разрешает
 * переходы между разными аккордами без полного отдыха — быстрее, но
 * чувствительнее к промежуточным состояниям.
 */

import { FINGER_NAMES } from './geometry.js';

export const BIT_ORDER = ['thumb', 'index', 'middle', 'ring', 'pinky'];

export const NEUTRAL_BITS = { L: {}, R: {} };
export const NEUTRAL_CODE = 'L:00000|R:00000';

export function emptyBits() {
  return {
    L: { thumb: false, index: false, middle: false, ring: false, pinky: false },
    R: { thumb: false, index: false, middle: false, ring: false, pinky: false },
  };
}

/** Состояние рук {Left: {extended}, Right: {extended}} -> биты L/R. */
export function bitsFromHands(hands) {
  const bits = emptyBits();
  for (const [role, state] of Object.entries(hands || {})) {
    const side = role === 'Left' || role === 'L' ? 'L' : role === 'Right' || role === 'R' ? 'R' : null;
    if (!side || !state || !state.extended) continue;
    for (const f of FINGER_NAMES) bits[side][f] = Boolean(state.extended[f]);
  }
  return bits;
}

/** Биты -> канонический код. */
export function codeFromBits(bits) {
  const chunk = (side) => BIT_ORDER.map((f) => (bits?.[side]?.[f] ? '1' : '0')).join('');
  return `L:${chunk('L')}|R:${chunk('R')}`;
}

/** Канонический код -> биты. Возвращает null для некорректного кода. */
export function parseCode(code) {
  const m = /^L:([01]{5})\|R:([01]{5})$/.exec(String(code || '').trim());
  if (!m) return null;
  const bits = emptyBits();
  for (const [side, digits] of [['L', m[1]], ['R', m[2]]]) {
    BIT_ORDER.forEach((f, i) => {
      bits[side][f] = digits[i] === '1';
    });
  }
  return bits;
}

export function codeEquals(a, b) {
  return a === b;
}

export function isNeutralCode(code) {
  return code === NEUTRAL_CODE;
}

/** Сколько пальцев задействовано в аккорде. */
export function chordSize(bits) {
  let n = 0;
  for (const side of ['L', 'R']) for (const f of BIT_ORDER) if (bits[side][f]) n++;
  return n;
}

/** Коды, упорядоченные от простых (1 палец) к сложным. */
export function compareCodes(a, b) {
  const pa = parseCode(a);
  const pb = parseCode(b);
  return chordSize(pa) - chordSize(pb) || a.localeCompare(b);
}

/**
 * Декодер аккордов.
 *
 * push(bits, tMs) -> {
 *   events: [{ code, tMs }],
 *   pending: код, который сейчас "набирается" (или null),
 *   progress: 0..1 готовность,
 *   neutral: bool,
 *   armed: bool — можно ли печатать (нужен отдых после события)
 * }
 */
export class ChordDecoder {
  constructor({
    holdMs = 120, // сколько держать аккорд, чтобы он "нажался"
    cooldownMs = 90, // пауза после нажатия
    mode = 'neutral', // 'neutral' | 'direct'
    minSize = 1, // минимальное число пальцев в аккорде
    maxSize = 10,
  } = {}) {
    this.holdMs = holdMs;
    this.cooldownMs = cooldownMs;
    this.mode = mode;
    this.minSize = minSize;
    this.maxSize = maxSize;
    this.reset();
  }

  reset() {
    this.pendingCode = null;
    this.pendingSince = 0;
    this.lastCode = null;
    this.lastEventAt = -Infinity;
    this.armed = true;
  }

  setOptions(opts = {}) {
    if (typeof opts.holdMs === 'number') this.holdMs = Math.max(30, opts.holdMs);
    if (typeof opts.cooldownMs === 'number') this.cooldownMs = Math.max(0, opts.cooldownMs);
    if (opts.mode === 'neutral' || opts.mode === 'direct') this.mode = opts.mode;
  }

  push(bits, tMs) {
    const code = codeFromBits(bits);
    const neutral = isNeutralCode(code);
    const events = [];

    if (neutral) {
      this.pendingCode = null;
      this.armed = true;
      this.lastCode = null;
      return { events, pending: null, progress: 0, neutral, armed: true };
    }

    const size = chordSize(bits);
    if (size < this.minSize || size > this.maxSize) {
      this.pendingCode = null;
      return { events, pending: null, progress: 0, neutral: false, armed: this.armed };
    }

    if (code !== this.pendingCode) {
      // Новый рисунок пальцев — начинаем отсчёт заново.
      this.pendingCode = code;
      this.pendingSince = tMs;
    }

    const held = tMs - this.pendingSince;
    const progress = Math.min(1, held / this.holdMs);
    const canFireByMode = this.armed || (this.mode === 'direct' && code !== this.lastCode);
    const inCooldown = tMs - this.lastEventAt < this.cooldownMs;

    if (progress >= 1 && canFireByMode && !inCooldown) {
      events.push({ code, tMs });
      this.lastCode = code;
      this.lastEventAt = tMs;
      this.armed = false;
      // В direct-режиме следующий ДРУГОЙ аккорд можно печатать без возврата
      // в нейтраль (canFireByMode ниже), но повторно тот же самый — нельзя:
      // иначе удержанный аккорд печатался бы бесконечно.
      this.pendingCode = null;
      this.pendingSince = tMs;
    }

    return { events, pending: this.pendingCode, progress, neutral: false, armed: this.armed };
  }
}
