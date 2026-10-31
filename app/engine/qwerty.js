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
    { finger: 'pinky', extra: -1, keys: ['х', 'э', 'ъ'] },
    { finger: 'pinky', extra: 0, keys: ['й', 'ф', 'я'] },
    { finger: 'ring', extra: 0, keys: ['ц', 'ы', 'ч'] },
    { finger: 'middle', extra: 0, keys: ['у', 'в', 'с'] },
    { finger: 'index', extra: 0, keys: ['к', 'а', 'м'] },
    { finger: 'index', extra: 1, keys: ['е', 'п', 'и'] },
  ],
  R: [
    { finger: 'pinky', extra: -1, keys: ['.', ',', '?'] },
    { finger: 'pinky', extra: 0, keys: ['з', 'ж', 'ё'] },
    { finger: 'ring', extra: 0, keys: ['щ', 'д', 'ю'] },
    { finger: 'middle', extra: 0, keys: ['ш', 'л', 'б'] },
    { finger: 'index', extra: 0, keys: ['г', 'о', 'ь'] },
    { finger: 'index', extra: 1, keys: ['н', 'р', 'т'] },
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

  /** Обновляет кандидата позы; переезд — после relocateMs неподвижности. */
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
    this.restWristY = this.restWristY || {};
    this.restWristY[side] = this.pose[side].wrist.y;
    this.candidate[side] = null;
    this.stableSince[side] = nowMs;
    this.lastCommit[side] = nowMs;
    this.misaligned[side] = false;
  }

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

  /** Профиль калибровки v3: полярные радиусы рядов + центры клавиш (r, θ). */
  setCalibration(profile) {
    this.profile = profile && (profile.version === 3 || profile.version === 4) ? profile : null;
    if (profile?.raisedDeltaNorm != null) this.raisedDeltaNorm = profile.raisedDeltaNorm;
    return Boolean(this.profile);
  }

  getCalibration() {
    return this.profile;
  }

  #basis(side) {
    const pose = this.pose[side];
    const u = this.unit(side);
    const forward = norm(sub(pose.mcps.middle, pose.wrist));
    let lateral = sub(pose.mcps.index, pose.mcps.pinky);
    lateral = norm(sub(lateral, mul(forward, dot(lateral, forward))));
    return { forward, lateral, u };
  }

  /**
   * Веер клавиатуры в полярных координатах ладони:
   *  - θ — угол от направления «вперёд» (0) к указательному (положительный);
   *  - r — расстояние от запястья в единицах клавиши.
   * Углы колонок берутся из кончиков пальцев, поэтому клавиши расходятся
   * лучами, когда пальцы раздвигаются; радиусы рядов масштабируются с рукой.
   * Границы соседних секторов общие — наложений и щелей нет.
   */
  #fan(side) {
    const pose = this.pose[side];
    const { forward, lateral, u } = this.#basis(side);
    const local = (p) => ({
      x: dot(sub(p, pose.wrist), lateral) / u,
      y: dot(sub(p, pose.wrist), forward) / u,
    });
    const tips = {};
    for (const f of ['pinky', 'ring', 'middle', 'index']) tips[f] = local(pose.tips[f]);
    const order = ['pinky', 'ring', 'middle', 'index'];
    const angles = order.map((f) => Math.atan2(tips[f].x, tips[f].y));
    let base = angles.slice();
    const mean = base.reduce((s, v) => s + v, 0) / 4;
    const gaps = [];
    for (let i = 1; i < 4; i++) gaps.push(base[i] - base[i - 1]);
    const minGap = Math.max(1e-3, Math.min(...gaps));
    const MIN = 0.16;
    const scale = Math.max(1, MIN / minGap);
    base = base.map((a) => mean + (a - mean) * scale);
    for (let i = 1; i < 4; i++) base[i] = Math.max(base[i], base[i - 1] + MIN);
    const extra = Math.max(MIN, (base[3] - base[0]) / 4);
    const cols = [base[0] - extra, ...base, base[3] + extra];
    cols.sort((a, b) => a - b);

    // домашний ряд — среднее по кончикам четырёх пальцев: клавиши ложатся
    // под все пальцы, а не только под средний.
    const home =
      (Math.hypot(tips.pinky.x, tips.pinky.y) +
        Math.hypot(tips.ring.x, tips.ring.y) +
        Math.hypot(tips.middle.x, tips.middle.y) +
        Math.hypot(tips.index.x, tips.index.y)) /
      4;
    const rowGap = 0.6;
    let rowR = [home + rowGap, home, home - rowGap];
    const learned = this.profile?.rows?.[side];
    if (Array.isArray(learned) && learned.length === 3 && learned.every((v) => Number.isFinite(v))) {
      rowR = [...learned].sort((a, b) => b - a);
    }
    return { forward, lateral, u, cols, rowR, rowGap };
  }

  #rowR(side) {
    return this.#fan(side).rowR;
  }

  defaultRows(side) {
    if (!this.pose[side]) return [2.5, 1.9, 1.3];
    return [...this.#fan(side).rowR];
  }

  localToDisplay(side, lx, ly) {
    const { forward, lateral, u } = this.#basis(side);
    const pose = this.pose[side];
    const sq = add(pose.wrist, add(mul(lateral, lx * u), mul(forward, ly * u)));
    return { x: sq.x / this.aspect, y: sq.y };
  }

  pointForPolar(side, r, theta) {
    return this.localToDisplay(side, r * Math.sin(theta), r * Math.cos(theta));
  }

  #keyCenter(side, c, row, fan) {
    const col = QWERTY_LAYOUT[side][c];
    const id = `${side}:${col.finger}:${col.extra}:${row}`;
    const learned = this.profile?.keys?.[id];
    const r = Number.isFinite(learned?.r) ? learned.r : fan.rowR[row];
    const theta = Number.isFinite(learned?.theta) ? learned.theta : fan.cols[c];
    return { id, r, theta, x: r * Math.sin(theta), y: r * Math.cos(theta) };
  }

  #thumbCenters(side) {
    const fan = this.#fan(side);
    const pose = this.pose[side];
    const tipsLocal = {
      thumb: {
        x: dot(sub(pose.tips.thumb, pose.wrist), fan.lateral) / fan.u,
        y: dot(sub(pose.tips.thumb, pose.wrist), fan.forward) / fan.u,
      },
    };
    const gridBottom = fan.rowR[2] - fan.rowGap * 0.5;
    const f = Math.min(tipsLocal.thumb.y - 0.15 * fan.rowGap, gridBottom - 0.75 * fan.rowGap);
    const l = tipsLocal.thumb.x;
    return THUMB_LAYOUT[side].map((t) => {
      const learned = this.profile?.keys?.[`${side}:thumb:${t.slot}`];
      const lx = Number.isFinite(learned?.r) ? learned.r * Math.sin(learned.theta) : l + t.slot * 0.7 * fan.rowGap;
      const ly = Number.isFinite(learned?.r) ? learned.r * Math.cos(learned.theta) : f;
      return { ...t, lx, ly, r: Math.hypot(lx, ly), theta: Math.atan2(lx, ly) };
    });
  }

  project(event) {
    const side = ROLE_SIDE[event.hand];
    if (!side || !this.pose[side]) return null;
    const { forward, lateral, u } = this.#basis(side);
    const pose = this.pose[side];
    const v = sub({ x: event.x * this.aspect, y: event.y }, pose.wrist);
    const lx = dot(v, lateral) / u;
    const ly = dot(v, forward) / u;
    return {
      side,
      finger: event.finger,
      r: Math.hypot(lx, ly),
      theta: Math.atan2(lx, ly),
      size: pose.size,
      u,
    };
  }

  /**
   * Клавиша под тапом: ближайший центр клавиши этой руки в полярных
   * координатах (r, θ). Сектора смежные, поэтому промах не теряется.
   */
  cellFor(event) {
    const side = ROLE_SIDE[event.hand];
    if (!side || !this.pose[side] || this.misaligned[side]) return null;
    const pose = this.pose[side];
    const { forward, lateral, u } = this.#basis(side);
    const v = sub({ x: event.x * this.aspect, y: event.y }, pose.wrist);
    const lx = dot(v, lateral) / u;
    const ly = dot(v, forward) / u;

    if (event.finger === 'thumb') {
      const centers = this.#thumbCenters(side);
      let best = centers[0];
      let bestD = Infinity;
      for (const c of centers) {
        const d = Math.hypot(lx - c.lx, ly - c.ly);
        if (d < bestD) {
          bestD = d;
          best = c;
        }
      }
      return {
        token: best.token,
        label: best.label,
        slot: best.slot,
        row: 1,
        side,
        finger: 'thumb',
        colId: `${side}:thumb:${best.slot}`,
        kind: 'thumb',
      };
    }

    const fan = this.#fan(side);
    let best = null;
    let bestD = Infinity;
    for (let c = 0; c < 6; c++) {
      for (let row = 0; row < 3; row++) {
        const center = this.#keyCenter(side, c, row, fan);
        const d = Math.hypot(lx - center.x, ly - center.y);
        if (d < bestD) {
          bestD = d;
          const col = QWERTY_LAYOUT[side][c];
          best = {
            key: col.keys[row],
            row,
            side,
            finger: event.finger,
            colId: `${side}:${col.finger}:${col.extra}`,
            kind: 'key',
          };
        }
      }
    }
    return best;
  }

  /**
   * Геометрия для отрисовки: усечённые сектора веера. Углы и радиусы
   * берутся из #fan, границы общие — клетки не накладываются.
   */
  sectors() {
    const out = { columns: [], thumbs: [] };
    for (const side of SIDES) {
      if (!this.pose[side]) continue;
      const fan = this.#fan(side);
      const { rowR, rowGap, cols } = fan;
      const thetaEdges = [cols[0] - (cols[1] - cols[0]) / 2];
      for (let c = 1; c < cols.length; c++) thetaEdges.push((cols[c - 1] + cols[c]) / 2);
      thetaEdges.push(cols[cols.length - 1] + (cols[cols.length - 1] - cols[cols.length - 2]) / 2);
      const rEdges = [
        rowR[0] + rowGap / 2,
        (rowR[0] + rowR[1]) / 2,
        (rowR[1] + rowR[2]) / 2,
        Math.max(0.2, rowR[2] - rowGap / 2),
      ];
      for (let c = 0; c < 6; c++) {
        const col = QWERTY_LAYOUT[side][c];
        for (let row = 0; row < 3; row++) {
          const r0 = rEdges[row];
          const r1 = rEdges[row + 1];
          const t0 = thetaEdges[c];
          const t1 = thetaEdges[c + 1];
          const point = (r, theta) => this.pointForPolar(side, r, theta);
          const centerR = (r0 + r1) / 2;
          const centerT = (t0 + t1) / 2;
          out.columns.push({
            side,
            finger: col.finger,
            extra: col.extra,
            row,
            key: col.keys[row],
            id: `${side}:${col.finger}:${col.extra}:${row}`,
            angle: centerT,
            points: [
              point(r0, t0),
              point(r0, t1),
              point(r1, t1),
              point(r1, t0),
            ],
            center: point(centerR, centerT),
          });
        }
      }
      for (const t of this.#thumbCenters(side)) {
        out.thumbs.push({
          side,
          slot: t.slot,
          token: t.token,
          label: t.label,
          center: this.localToDisplay(side, t.lx, t.ly),
          radius: (0.3 * fan.rowGap * fan.u) / this.aspect,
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
