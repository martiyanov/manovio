/**
 * QWERTY-режим «по руке»: раздельные клавиатуры под левую и правую руку.
 *
 * Идея и базовый алгоритм осей — из проекта «Буки» (ZCode, js/qwerty.js):
 * клавиши идут ВДОЛЬ оси каждого пальца (mcp→tip), поэтому раскладка
 * повторяет QWERTY-привычку: колонка пальца = колонка физической
 * клавиатуры, дальше от запястья — верхний ряд.
 *
 * Отличия от «Буки» (эргономика и стабильность):
 *  - клавиши рисуются как ВЕЕРНЫЕ СЕКТОРА, а не прямоугольные кнопки;
 *  - под каждым большим пальцем ТРИ клавиши (пробел/⌫/shift слева,
 *    пробел/⏎/язык справа), а не один пробел;
 *  - мизинец разгружен: 3 клавиши вместо 9. Частые служебные клавиши ушли
 *    на большие пальцы, редкие буквы (х, э, ъ) — на дополнительную колонку
 *    среднего пальца (он сильный);
 *  - позиция клавиатуры ПЕРЕЕЗЖАЕТ только после ~3 с неподвижности кисти;
 *    рывок/сдвиг/растопыривание пальцев её не двигают;
 *  - комбо в духе QMK/Vial: несколько пальцев, тапнутых почти одновременно,
 *    дают одну клавишу (например, правые указательный+средний = backspace).
 *
 * Модуль чистый (без DOM), координаты — ЗЕРКАЛЬНЫЕ как на экране
 * (x=0 — левый край для пользователя), как в displayLandmarks пайплайна.
 */

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const SIDES = ['L', 'R'];
const ROLE_SIDE = { Left: 'L', Right: 'R' };
const SIDE_ROLE = { L: 'Left', R: 'Right' };
const MCP_INDEX = { thumb: 2, index: 5, middle: 9, ring: 13, pinky: 17 };

/**
 * Раскладка (данные, а не код): 6 колонок на руку × 3 ряда (0 — дальше от
 * запястья, 2 — ближе) = 18 клавиш на руку. Base-колонки повторяют QWERTY:
 *   L: pinky й/ф/я, ring ц/ы/ч, middle у/в/с, index к/а/м + е/п/и;
 *   R: index н/р/т + г/о/ь, middle ш/л/б, ring щ/д/ю, pinky з/ж/ё.
 * Extra-колонки (ближе к центру, сильные пальцы): справа х/э/ъ (редкие),
 * слева ./,/? (частая пунктуация — под сильным средним, а не под мизинцем).
 * Всего: 33 буквы + 3 знака; ё тоже есть (правая рука).
 */
export const QWERTY_LAYOUT = {
  L: [
    { finger: 'pinky', extra: 0, keys: ['й', 'ф', 'я'] },
    { finger: 'pinky', extra: -1, keys: ['х', 'э', 'ъ'] },
    { finger: 'ring', extra: 0, keys: ['ц', 'ы', 'ч'] },
    { finger: 'middle', extra: 0, keys: ['у', 'в', 'с'] },
    { finger: 'index', extra: 0, keys: ['к', 'а', 'м'] },
    { finger: 'index', extra: 1, keys: ['е', 'п', 'и'] },
  ],
  R: [
    { finger: 'index', extra: 1, keys: ['н', 'р', 'т'] },
    { finger: 'index', extra: 0, keys: ['г', 'о', 'ь'] },
    { finger: 'middle', extra: 0, keys: ['ш', 'л', 'б'] },
    { finger: 'ring', extra: 0, keys: ['щ', 'д', 'ю'] },
    { finger: 'pinky', extra: 0, keys: ['з', 'ж', 'ё'] },
    { finger: 'pinky', extra: -1, keys: ['.', ',', '?'] },
  ],
};

/** Три клавиши под каждым большим пальцем. slot: -1 — наружу, +1 — к центру. */
export const THUMB_LAYOUT = {
  L: [
    { slot: -1, token: 'shift', label: '⇧' },
    { slot: 0, token: 'space', label: '␣' },
    { slot: 1, token: 'backspace', label: '⌫' },
  ],
  R: [
    { slot: -1, token: 'lang', label: 'ЯЗ' },
    { slot: 0, token: 'space', label: '␣' },
    { slot: 1, token: 'enter', label: '⏎' },
  ],
};

/**
 * Комбо: набор пальцев (обе руки) -> один токен. Подход QMK/Vial:
 * клавиши нажаты почти одновременно (окно ~80 мс) — срабатывает комбо,
 * одиночные тапы подавляются. Примеры осмысленные и запоминаемые.
 */
export const DEFAULT_COMBOS = [
  { keys: ['R:index', 'R:middle'], token: 'backspace', label: '⌫' },
  { keys: ['L:index', 'L:middle'], token: 'enter', label: '⏎' },
  { keys: ['L:index', 'R:index'], token: 'space', label: 'пробел' },
  { keys: ['L:thumb', 'R:thumb'], token: 'shift', label: 'shift' },
  { keys: ['L:ring', 'L:pinky'], token: '!', label: '!' },
  { keys: ['R:ring', 'R:pinky'], token: '?', label: '?' },
];

// ---------- векторная математика (локально, без зависимостей) ----------
const sub = (a, b) => ({ x: a.x - b.x, y: a.y - b.y });
const add = (a, b) => ({ x: a.x + b.x, y: a.y + b.y });
const mul = (a, k) => ({ x: a.x * k, y: a.y * k });
const dot = (a, b) => a.x * b.x + a.y * b.y;
const len = (a) => Math.hypot(a.x, a.y);
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const norm = (a) => {
  const l = len(a) || 1;
  return { x: a.x / l, y: a.y / l };
};
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const isLetter = (ch) => typeof ch === 'string' && ch.length === 1 && ch.toLowerCase() !== ch.toUpperCase();
const upper = (ch) => (ch === 'ё' ? 'Ё' : ch.toUpperCase());

function poseFromHand(hand, aspect) {
  // displayLandmarks в координатах экрана: x — доля ШИРИНЫ, y — доля ВЫСОТЫ.
  // Переводим в «квадратное» пространство (X = x*aspect, Y = y), иначе
  // расстояния и веер клавиш искажаются пропорциями кадра.
  const pts = hand.displayLandmarks;
  const tips = hand.tips;
  const sq = (p) => ({ x: p.x * aspect, y: p.y });
  const mcps = {};
  for (const f of FINGERS) mcps[f] = sq(pts[MCP_INDEX[f]]);
  const wrist = sq(pts[0]);
  const fingerTips = {};
  for (const f of FINGERS) fingerTips[f] = sq(tips[f]);
  const plen = {};
  for (const f of FINGERS) plen[f] = Math.max(1e-4, dist(fingerTips[f], mcps[f]));
  const size = Math.max(1e-4, dist(wrist, mcps.middle));
  return { wrist, mcps, tips: fingerTips, plen, size };
}

function copyPose(pose) {
  const out = { wrist: { ...pose.wrist }, mcps: {}, tips: {}, plen: { ...pose.plen }, size: pose.size };
  for (const f of FINGERS) {
    out.mcps[f] = { ...pose.mcps[f] };
    out.tips[f] = { ...pose.tips[f] };
  }
  return out;
}

function poseDistance(a, b, unit) {
  let max = dist(a.wrist, b.wrist);
  for (const f of FINGERS) {
    max = Math.max(max, dist(a.mcps[f], b.mcps[f]), dist(a.tips[f], b.tips[f]));
  }
  return max / Math.max(1e-4, unit);
}

/** Средняя скорость кончиков (для «кисть спокойна»). */
function handSpeed(hand) {
  if (!hand?.fingers) return 0;
  let sum = 0;
  let n = 0;
  for (const f of FINGERS) {
    const m = hand.fingers[f];
    if (!m) continue;
    sum += m.tipSpeed ?? 0;
    n += 1;
  }
  return n ? sum / n : 0;
}

export class SplitKeyboard {
  /**
   * @param {object} opts
   * @param {number} [opts.pitch] масштаб клавиши относительно кисти
   * @param {number} [opts.relocateMs] сколько держать кисть неподвижно, мс
   * @param {number} [opts.freezeMs] заморозка позиции после тапа, мс
   * @param {number} [opts.calmSpeed] порог «кисть спокойна», размеров кисти/с
   * @param {number} [opts.poseTol] допуск позы в единицах клавиши
   * @param {number} [opts.driftGate] смещение, при котором тапы игнорируются
   */
  constructor(opts = {}) {
    this.aspect = opts.aspect ?? 16 / 9;
    this.pitch = opts.pitch ?? 1.1;
    this.relocateMs = opts.relocateMs ?? 3000;
    this.freezeMs = opts.freezeMs ?? 260;
    this.calmSpeed = opts.calmSpeed ?? 1.2;
    this.poseTol = opts.poseTol ?? 0.25;
    this.driftGate = opts.driftGate ?? 1.2;
    this.reset();
  }

  reset() {
    this.pose = { L: null, R: null };
    this.candidate = { L: null, R: null };
    this.stableSince = { L: 0, R: 0 };
    this.misaligned = { L: false, R: false };
    this.lastCommit = { L: -Infinity, R: -Infinity };
    this.freezeUntil = 0;
    this.now = 0;
    // Профиль калибровки (сохраняется между сессиями): центры рядов и клавиш,
    // выученные по реальным нажатиям; порог «руки подняты».
    this.profile = null;
    this.restWristY = null;
    this.raisedDeltaNorm = null;
  }

  get ready() {
    return Boolean(this.pose.L || this.pose.R);
  }

  readySides() {
    return { L: Boolean(this.pose.L), R: Boolean(this.pose.R) };
  }

  unit(side) {
    const pose = this.pose[side];
    if (!pose) return 0.1;
    return Math.max(1e-3, pose.size * this.pitch * 0.65);
  }

  /** Мгновенная фиксация клавиатуры по текущему положению рук. */
  calibrate(hands, _nowMs = 0) {
    const done = { L: false, R: false };
    for (const side of SIDES) {
      const hand = hands?.[SIDE_ROLE[side]];
      if (!hand || hand.stale) continue;
      this.#commit(side, poseFromHand(hand, this.aspect), _nowMs);
      done[side] = true;
    }
    return done;
  }

  freeze(nowMs) {
    this.freezeUntil = Math.max(this.freezeUntil, nowMs + this.freezeMs);
  }

  /**
   * Обновляет кандидата позы и переезжает только после relocateMs
   * неподвижности. Рывок/смена позы сбрасывают таймер — клавиатура стоит.
   */
  track(hands, nowMs) {
    this.now = nowMs;
    if (nowMs < this.freezeUntil) return;
    for (const side of SIDES) {
      const hand = hands?.[SIDE_ROLE[side]];
      if (!hand || hand.stale) {
        this.candidate[side] = null;
        this.misaligned[side] = false;
        continue;
      }
      const pose = poseFromHand(hand, this.aspect);
      const unit = this.pose[side] ? this.unit(side) : Math.max(1e-3, pose.size * this.pitch * 0.65);
      const calm = handSpeed(hand) < this.calmSpeed;

      if (this.pose[side]) {
        const drift = dist(pose.wrist, this.pose[side].wrist) / unit;
        this.misaligned[side] = drift > this.driftGate;
      }

      if (!this.pose[side]) {
        // Первичная фиксация: кисть спокойна и не меняется relocateMs.
        if (!calm) {
          this.candidate[side] = null;
          continue;
        }
        this.#advance(side, pose, nowMs);
        if (this.candidate[side] && nowMs - this.stableSince[side] >= this.relocateMs) {
          this.#commit(side, this.candidate[side], nowMs);
        }
        continue;
      }

      if (!calm) {
        this.candidate[side] = null;
        continue;
      }
      this.#advance(side, pose, nowMs);
      if (this.candidate[side] && nowMs - this.stableSince[side] >= this.relocateMs) {
        this.#commit(side, this.candidate[side], nowMs);
      }
    }
  }

  #advance(side, pose, nowMs) {
    const unit = this.unit(side);
    const prev = this.candidate[side];
    if (!prev || poseDistance(pose, prev, unit) > this.poseTol) {
      this.candidate[side] = pose;
      this.stableSince[side] = nowMs;
    }
  }

  #commit(side, pose, nowMs) {
    this.pose[side] = copyPose(pose);
    // Запоминаем «домашнюю» высоту запястья — по ней отличаем «руки на
    // столе» от поднятых (порог уточняется мастером калибровки).
    this.restWristY = this.restWristY || {};
    this.restWristY[side] = this.pose[side].wrist.y;
    this.candidate[side] = null;
    this.stableSince[side] = nowMs;
    this.lastCommit[side] = nowMs;
    this.misaligned[side] = false;
  }

  #inward(pose) {
    // Направление «к центру между руками» — от мизинца к указательному.
    return norm(sub(pose.mcps.index, pose.mcps.pinky));
  }

  #frame(side, finger) {
    const pose = this.pose[side];
    const mcp = pose.mcps[finger];
    const dir = norm(sub(pose.tips[finger], mcp));
    const inward = this.#inward(pose);
    let lateral = sub(inward, mul(dir, dot(inward, dir)));
    if (len(lateral) < 1e-4) lateral = { x: -dir.y, y: dir.x };
    return { mcp, dir, lateral: norm(lateral), plen: pose.plen[finger], u: this.unit(side) };
  }

  /**
   * Клавиша под точкой тапа.
   * @param {{hand:'Left'|'Right', finger:string, x:number, y:number}} event
   * @returns {{key?:string, token?:string, label?:string, row:number, side:string,
   *   finger:string, colId:string, kind:'key'|'thumb'}|null}
   */
  /**
   * Проекция тапа в систему пальца: a — вдоль (от кончика, 0 = кончик),
   * b — поперёк в единицах клавиши. Нужна мастеру калибровки.
   */
  project(event) {
    const side = ROLE_SIDE[event.hand];
    if (!side || !this.pose[side]) return null;
    const pose = this.pose[side];
    const ex = event.x * this.aspect;
    const ey = event.y;
    const u = this.unit(side);
    if (event.finger === 'thumb') {
      const inward = this.#inward(pose);
      const b = dot(sub({ x: ex, y: ey }, pose.tips.thumb), inward) / u;
      return { side, finger: 'thumb', a: 0, b, size: pose.size, u };
    }
    const frame = this.#frame(side, event.finger);
    const v = sub({ x: ex, y: ey }, frame.mcp);
    return {
      side,
      finger: event.finger,
      a: dot(v, frame.dir) - frame.plen,
      b: dot(v, frame.lateral) / frame.u,
      size: pose.size,
      u,
    };
  }

  /**
   * Клавиша под точкой тапа. Работает как «ближайшая клавиша пальца»:
   * в отличие от жёстких порогов, НЕ оставляет мёртвых зон между секторами.
   * Точные центры берутся из профиля калибровки, если он есть.
   */
  cellFor(event) {
    const side = ROLE_SIDE[event.hand];
    if (!side || !this.pose[side]) return null;
    if (this.misaligned[side]) return null;
    const pose = this.pose[side];
    const ex = event.x * this.aspect;
    const ey = event.y;
    if (event.finger === 'thumb') return this.#thumbCell(side, ex, ey);

    const frame = this.#frame(side, event.finger);
    const v = sub({ x: ex, y: ey }, frame.mcp);
    const a = dot(v, frame.dir) - frame.plen;
    const b = dot(v, frame.lateral) / frame.u;
    const cols = QWERTY_LAYOUT[side].filter((c) => c.finger === event.finger);
    if (!cols.length) return null;

    const rows = this.#rowCentersNorm(side, event.finger).map((n) => n * pose.size);
    let best = null;
    let bestD = Infinity;
    for (const col of cols) {
      for (let row = 0; row < 3; row++) {
        const colId = `${side}:${event.finger}:${col.extra}`;
        const id = `${colId}:${row}`;
        const learned = this.#keyCenterNorm(id);
        const ca = learned ? learned.aNorm * pose.size : rows[row];
        const cb = learned ? learned.b : col.extra * 0.8;
        // b — в единицах клавиши, a — в размерах кисти; для расстояния
        // приводим a к единицам: a/(u) = a/(0.715*size).
        const d = Math.hypot((a - ca) / (0.715 * pose.size), b - cb);
        if (d < bestD) {
          bestD = d;
          best = {
            key: col.keys[row],
            row,
            side,
            finger: event.finger,
            colId,
            kind: 'key',
            metric: d,
          };
        }
      }
    }
    return best;
  }

  /** Нормированные (на размер кисти) центры рядов пальца: дальний/домашний/ближний. */
  #rowCentersNorm(side, finger) {
    const key = `${side}:${finger}`;
    const learned = this.profile?.rows?.find((r) => `${r.side}:${r.finger}` === key);
    if (learned?.centersNorm?.length === 3) return learned.centersNorm;
    return [0.715, 0, -0.715];
  }

  #keyCenterNorm(id) {
    return this.profile?.keys?.[id] || null;
  }

  /** Применить профиль калибровки (сохранён между сессиями). */
  setCalibration(profile) {
    this.profile = profile && typeof profile === 'object' ? profile : null;
    if (profile?.raisedDeltaNorm != null) {
      this.raisedDeltaNorm = profile.raisedDeltaNorm;
    }
    return Boolean(this.profile);
  }

  getCalibration() {
    return this.profile;
  }

  /**
   * Руки подняты над столом (как в фазе калибровки): тапы не считаем —
   * иначе подъём кисти читается как удар. Порог можно уточнить профилем.
   */
  isSideRaised(side, hand) {
    if (!hand || hand.stale || !this.pose?.[side] || this.restWristY == null) return false;
    const y = hand.displayLandmarks[0].y;
    const thr = Math.max(0.22, Math.abs(this.raisedDeltaNorm || 0.35) * 0.55);
    return y < this.restWristY[side] - thr * this.pose[side].size;
  }

  isRaised(hands) {
    if (!this.pose) return false;
    for (const side of SIDES) {
      if (this.isSideRaised(side, hands?.[SIDE_ROLE[side]])) return true;
    }
    return false;
  }

  #thumbCell(side, x, y) {
    const pose = this.pose[side];
    const inward = this.#inward(pose);
    const b = dot(sub({ x, y }, pose.tips.thumb), inward) / this.unit(side);
    const slot = Math.max(-1, Math.min(1, Math.round(b / 0.8)));
    const entry = THUMB_LAYOUT[side].find((k) => k.slot === slot) || THUMB_LAYOUT[side][1];
    return {
      token: entry.token,
      label: entry.label,
      slot,
      row: 1,
      side,
      finger: 'thumb',
      colId: `${side}:thumb:${slot}`,
      kind: 'thumb',
    };
  }

  /**
   * Геометрия для отрисовки: широкие смежные сектора. Соседние ряды и
   * колонки делят общую границу, поэтому между клавишами нет «мёртвых»
   * промежутков; центры берутся из калибровки, если она есть.
   */
  sectors() {
    const out = { columns: [], thumbs: [] };
    const toDisplay = (p) => ({ x: p.x / this.aspect, y: p.y });
    for (const side of SIDES) {
      if (!this.pose[side]) continue;
      const pose = this.pose[side];
      const u = this.unit(side);
      const size = pose.size;
      const inward = this.#inward(pose);
      for (const finger of ['index', 'middle', 'ring', 'pinky']) {
        const cols = QWERTY_LAYOUT[side].filter((c) => c.finger === finger);
        if (!cols.length) continue;
        const frame = this.#frame(side, finger);
        const rowsNorm = this.#rowCentersNorm(side, finger);
        const rows = rowsNorm.map((n) => n * size);
        // Границы рядов — посередине между центрами, крайние продлеваются.
        const aEdges = [
          rows[0] + (rows[0] - rows[1]) / 2,
          (rows[0] + rows[1]) / 2,
          (rows[1] + rows[2]) / 2,
          rows[2] - (rows[1] - rows[2]) / 2,
        ];
        const hasInner = cols.some((c) => c.extra === 1);
        const hasOuter = cols.some((c) => c.extra === -1);
        const innerEdge = hasInner ? 1.2 : 0.62;
        const outerEdge = hasOuter ? -1.2 : -0.62;
        for (const col of cols) {
          let b0;
          let b1;
          if (col.extra === 1) {
            b0 = 0.4;
            b1 = 1.2;
          } else if (col.extra === -1) {
            b0 = -1.2;
            b1 = -0.4;
          } else {
            b0 = hasOuter ? -0.4 : outerEdge;
            b1 = hasInner ? 0.4 : innerEdge;
          }
          for (let row = 0; row < 3; row++) {
            const a0 = aEdges[row];
            const a1 = aEdges[row + 1];
            const point = (aVal, bVal) =>
              add(add(frame.mcp, mul(frame.dir, frame.plen + aVal)), mul(frame.lateral, bVal * u));
            const pts = [point(a0, b0), point(a0, b1), point(a1, b1), point(a1, b0)].map(toDisplay);
            const center = toDisplay(point((a0 + a1) / 2, (b0 + b1) / 2));
            out.columns.push({
              side,
              finger,
              extra: col.extra,
              row,
              key: col.keys[row],
              id: `${side}:${finger}:${col.extra}:${row}`,
              angle: Math.atan2(frame.dir.y, frame.dir.x),
              points: pts,
              center,
            });
          }
        }
      }
      for (const t of THUMB_LAYOUT[side]) {
        const center = add(pose.tips.thumb, mul(inward, t.slot * 0.8 * u));
        out.thumbs.push({
          side,
          slot: t.slot,
          token: t.token,
          label: t.label,
          center: toDisplay(center),
          radius: (0.34 * u) / this.aspect,
        });
      }
    }
    return out;
  }

  /** Состояние для UI: готовность, обратный отсчёт переезда, «уехала». */
  status(nowMs = this.now) {
    const sides = {};
    for (const side of SIDES) {
      sides[side] = {
        ready: Boolean(this.pose[side]),
        misaligned: this.misaligned[side],
        countdownMs: this.candidate[side]
          ? Math.max(0, this.relocateMs - (nowMs - this.stableSince[side]))
          : null,
      };
    }
    return { ready: this.ready, sides, relocateMs: this.relocateMs };
  }
}

/**
 * Резолвер тапов QWERTY: собирает почти одновременные тапы в окно
 * (комбо), иначе печатает клавишу самого сильного тапа.
 */
export class QwertyResolver {
  constructor(kb, { windowMs = 80, combos = DEFAULT_COMBOS } = {}) {
    this.kb = kb;
    this.windowMs = windowMs;
    this.combos = combos;
    this.buf = [];
    this.lastPush = 0;
    this.shift = false;
  }

  reset() {
    this.buf = [];
    this.lastPush = 0;
    this.shift = false;
  }

  push(ev) {
    this.buf.push(ev);
    this.lastPush = ev.t;
  }

  dropStale(nowMs, maxAgeMs = 500) {
    if (this.buf.length && nowMs - this.lastPush > maxAgeMs) this.buf = [];
  }

  flush(nowMs) {
    if (!this.buf.length || nowMs - this.lastPush < this.windowMs) return null;
    const taps = this.buf;
    this.buf = [];
    const ids = taps.map((ev) => `${ROLE_SIDE[ev.hand]}:${ev.finger}`);
    const point = {
      x: taps.reduce((s, e) => s + e.x, 0) / taps.length,
      y: taps.reduce((s, e) => s + e.y, 0) / taps.length,
    };

    const combo = this.combos.find((c) => sameSet(c.keys, ids));
    if (combo) {
      if (combo.token === 'shift') {
        this.shift = true;
        return { kind: 'combo', tokens: [], ids, label: 'shift', point, note: 'следующая буква заглавная' };
      }
      let token = combo.token;
      if (this.shift && isLetter(token)) {
        token = upper(token);
        this.shift = false;
      }
      return { kind: 'combo', tokens: [token], ids, label: combo.label || token, point };
    }

    // Одиночный тап (если тапов несколько, но это не комбо — берём сильнейший,
    // чтобы случайные одновременные касания не печатали лишнее).
    const main = taps.reduce((a, b) => ((b.speed ?? 0) > (a.speed ?? 0) ? b : a));
    const cell = this.kb.cellFor(main);
    if (!cell) return { kind: 'miss', tokens: [], ids, point };
    if (cell.token === 'shift') {
      this.shift = true;
      return { kind: 'key', tokens: [], ids, label: 'shift', point, note: 'следующая буква заглавная' };
    }
    let token = cell.token ?? cell.key;
    if (this.shift && isLetter(token)) {
      token = upper(token);
      this.shift = false;
    }
    return { kind: 'key', tokens: [token], ids, label: token, point, known: true };
  }
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const as = [...a].sort();
  const bs = [...b].sort();
  return as.every((v, i) => v === bs[i]);
}

/** Справка для UI/шпаргалки: все клавиши справа/слева и их ряды. */
export function layoutKeys(side) {
  return QWERTY_LAYOUT[side].flatMap((col) =>
    col.keys.map((key, row) => ({ key, row, finger: col.finger, extra: Boolean(col.extra) })),
  );
}
