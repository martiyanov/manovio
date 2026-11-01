/**
 * Отрисовка оверлея на canvas: скелет рук, биты пальцев, сетка клавиш,
 * индикатор аккорда и всплывающие эффекты нажатий.
 *
 * Координаты внутри — нормализованные ЗЕРКАЛЬНЫЕ (как на экране):
 * x=0 — левый край для пользователя. Поэтому canvas не зеркалится CSS,
 * а video зеркалится: оверлей рисуется поверх в тех же координатах.
 */

import { HAND_EDGES } from '../engine/geometry.js';
import { labelInverse } from '../engine/orientation.js';

const COLORS = {
  left: '#38bdf8',
  right: '#fb923c',
  accent: '#22d3ee',
  accentSoft: 'rgba(34, 211, 238, 0.22)',
  card: 'rgba(3, 8, 16, 0.78)',
  cardBorder: 'rgba(34, 211, 238, 0.35)',
  gridFill: 'rgba(13, 23, 38, 0.55)',
  gridBorder: 'rgba(148, 163, 184, 0.32)',
  gridSystem: 'rgba(34, 211, 238, 0.07)',
  gridHover: 'rgba(34, 211, 238, 0.24)',
  text: '#e8f0fa',
  muted: 'rgba(232, 240, 250, 0.55)',
};

const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const ROLES = ['Left', 'Right'];
const BIT_LABELS = ['большой', 'указательный', 'средний', 'безымянный', 'мизинец'];

let ORIENTATION = 'mirror';

/** Текст поверх перевёрнутого/зеркального оверлея — контр-трансформация. */
function drawSheet(ctx, s, w, h, k) {
  const sheet = s.sheet;
  if (!sheet) return;
  const hot = sheet.hot || new Set();
  const wizIds = new Set(s.wizard?.targetIds || []);

  // Пока личная раскладка не обучена — только координатная сетка и точки,
  // которые пользователь уже показал.
  if (sheet.grid) {
    ctx.save();
    ctx.lineWidth = 1 * k;
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.22)';
    for (const [a, b] of sheet.lines) {
      ctx.beginPath();
      ctx.moveTo(a.x * w, a.y * h);
      ctx.lineTo(b.x * w, b.y * h);
      ctx.stroke();
    }
    // Примерная карта, построенная по положению пальцев (пока не уточнена).
    for (const cell of sheet.template || []) {
      if (!cell.corners?.length) continue;
      ctx.beginPath();
      const pts = cell.corners.map((p) => [p.x * w, p.y * h]);
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.setLineDash([3 * k, 4 * k]);
      ctx.lineWidth = 1 * k;
      ctx.strokeStyle = cell.side === 'R' ? 'rgba(251, 146, 60, 0.32)' : 'rgba(34, 211, 238, 0.28)';
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = 'rgba(148, 163, 184, 0.55)';
      ctx.font = `600 ${Math.max(7, 8 * k)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawTextUpright(ctx, cell.label || cell.key || '', cell.center.x * w, cell.center.y * h);
    }
    // Область, которую нужно подтвердить для текущей клавиши.
    if (sheet.pendingArea) {
      const pts = sheet.pendingArea.points.map((p) => [p.x * w, p.y * h]);
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.closePath();
      ctx.fillStyle = 'rgba(250, 204, 21, 0.20)';
      ctx.fill();
      ctx.setLineDash([4 * k, 3 * k]);
      ctx.lineWidth = 2 * k;
      ctx.strokeStyle = '#fbbf24';
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = '#fbbf24';
      ctx.font = `700 ${Math.max(9, 11 * k)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawTextUpright(ctx, `«${sheet.pendingArea.label}»`, sheet.pendingArea.center.x * w, sheet.pendingArea.center.y * h);
    }
    // Уже подтверждённые точки и текущие повторы.
    for (const p of sheet.preview || []) {
      const x = p.display.x * w;
      const y = p.display.y * h;
      ctx.beginPath();
      ctx.arc(x, y, 4 * k, 0, Math.PI * 2);
      ctx.fillStyle = '#fbbf24';
      ctx.fill();
    }
    for (const p of sheet.points || []) {
      const x = p.display.x * w;
      const y = p.display.y * h;
      ctx.beginPath();
      ctx.arc(x, y, 5 * k, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.accent;
      ctx.fill();
      ctx.fillStyle = '#04121c';
      ctx.font = `700 ${Math.max(8, 9 * k)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawTextUpright(ctx, p.label || p.key || '', x, y - 11 * k);
    }
    ctx.restore();
    return;
  }

  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const key of sheet.keys) {
    const pts = key.corners.map((p) => [p.x * w, p.y * h]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    const targeted = wizIds.has(key.id);
    const active = hot.has(key.id) || targeted;
    const right = key.side === 'R';
    const baseFill = right ? 'rgba(251, 146, 60, 0.16)' : 'rgba(34, 211, 238, 0.16)';
    const baseStroke = right ? 'rgba(251, 146, 60, 0.55)' : 'rgba(34, 211, 238, 0.45)';
    const hotFill = right ? 'rgba(251, 146, 60, 0.34)' : 'rgba(34, 211, 238, 0.32)';
    ctx.fillStyle = targeted ? 'rgba(250, 204, 21, 0.42)' : active ? hotFill : baseFill;
    ctx.fill();
    ctx.lineWidth = (targeted ? 3.6 : active ? 2.4 : 1.1) * k;
    ctx.strokeStyle = targeted ? '#fbbf24' : active ? (right ? '#fb923c' : COLORS.accent) : baseStroke;
    ctx.stroke();
    const cx = key.center.x * w;
    const cy = key.center.y * h;
    const fontSize = Math.max(9, Math.min(26 * k, Math.hypot(pts[0][0] - pts[1][0], pts[0][1] - pts[1][1]) * 0.34));
    ctx.font = `600 ${fontSize}px ${FONT}`;
    ctx.fillStyle = active ? '#ffffff' : COLORS.text;
    drawTextUpright(ctx, key.label, cx, cy);
  }
}

function drawSheetPick(ctx, pick, w, h, k) {
  const cardW = Math.min(720 * k, w * 0.88);
  const cardH = 112 * k;
  const x = (w - cardW) / 2;
  const y = 14 * k;
  ctx.save();
  roundRect(ctx, x, y, cardW, cardH, 14 * k);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.lineWidth = 1.6 * k;
  ctx.strokeStyle = COLORS.accent;
  ctx.stroke();
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.accent;
  ctx.font = `800 ${Math.max(10, 13 * k)}px ${FONT}`;
  ctx.fillText(`Привязка листа · ${pick.points.length}/4`, x + 18 * k, y + 12 * k);
  ctx.fillStyle = COLORS.text;
  ctx.font = `500 ${Math.max(9, 11.5 * k)}px ${FONT}`;
  ctx.fillText('Нажмите 4 чёрных маркера: 1 — верхний левый, 2 — верхний правый, 3 — нижний правый, 4 — нижний левый.', x + 18 * k, y + 38 * k);
  ctx.fillStyle = COLORS.muted;
  ctx.font = `500 ${Math.max(9, 10.5 * k)}px ${FONT}`;
  ctx.fillText('Либо распечатайте лист, положите в кадр и нажмите «найти маркеры». Печать 100%, без масштабирования.', x + 18 * k, y + 58 * k);
  pick.points.forEach((p, i) => {
    ctx.beginPath();
    ctx.arc(p.x * w, p.y * h, 13 * k, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(34, 211, 238, 0.5)';
    ctx.fill();
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 2 * k;
    ctx.stroke();
    ctx.fillStyle = '#04121c';
    ctx.font = `800 ${Math.max(9, 11 * k)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawTextUpright(ctx, String(i + 1), p.x * w, p.y * h);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
  });
  ctx.restore();
}

function drawTextUpright(ctx, text, x, y) {
  const inverse = labelInverse(ORIENTATION);
  if (inverse === 'none') {
    ctx.fillText(text, x, y);
    return;
  }
  ctx.save();
  ctx.translate(x, y);
  if (inverse === 'scaleX') ctx.scale(-1, 1);
  else if (inverse === 'rotate180') ctx.rotate(Math.PI);
  else if (inverse === 'scaleY') ctx.scale(1, -1);
  ctx.translate(-x, -y);
  ctx.fillText(text, x, y);
  ctx.restore();
}

export function syncCanvas(canvas, aspect = 16 / 9) {
  const w = 1280;
  const h = Math.max(360, Math.round(w / Math.max(0.3, aspect)));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  return { w, h };
}

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function parseBits(code) {
  const m = /^L:([01]{5})\|R:([01]{5})$/.exec(String(code || ''));
  if (!m) return { L: '00000', R: '00000' };
  return { L: m[1], R: m[2] };
}

function drawGrid(ctx, s, w, h) {
  const { grid } = s;
  if (!grid) return;
  const k = w / 1280;
  for (const cell of grid.cells) {
    const x = cell.x * w;
    const y = cell.y * h;
    const cw = cell.w * w;
    const ch = cell.h * h;
    const isHover = s.hoverCellId === cell.id;
    const pressAge = s.pressedCellId === cell.id ? s.now - (s.pressedAt || 0) : Infinity;
    const isPressed = pressAge < 240;

    ctx.save();
    roundRect(ctx, x + 1, y + 1, cw - 2, ch - 2, 8 * k);
    if (isPressed) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
    } else if (isHover) {
      ctx.fillStyle = COLORS.gridHover;
    } else {
      ctx.fillStyle = cell.system ? COLORS.gridSystem : COLORS.gridFill;
    }
    ctx.fill();
    ctx.lineWidth = isHover ? 2.2 * k : 1 * k;
    ctx.strokeStyle = isHover ? COLORS.accent : COLORS.gridBorder;
    ctx.stroke();

    if (cell.token) {
      const big = cell.label.length <= 2;
      const fontSize = big
        ? Math.min(cw * 0.42, ch * 0.46, 34 * k)
        : Math.min(cw * 0.24, ch * 0.3, 17 * k);
      ctx.fillStyle = isPressed ? '#04121c' : cell.system ? COLORS.accent : COLORS.text;
      ctx.font = `${big ? 600 : 500} ${Math.max(9, fontSize)}px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      drawTextUpright(ctx, cell.label, x + cw / 2, y + ch / 2 + (big ? 1 : 0));

      if (big && cell.system) {
        ctx.font = `500 ${Math.max(7, 8.5 * k)}px ${FONT}`;
        ctx.fillStyle = isPressed ? 'rgba(4, 18, 28, 0.7)' : 'rgba(34, 211, 238, 0.55)';
        const desc = cell.token === 'space' ? 'пробел' : cell.token === 'backspace' ? 'удалить' : cell.token === 'enter' ? 'ввод' : cell.token === 'lang' ? 'язык' : '';
        if (desc) drawTextUpright(ctx, desc, x + cw / 2, y + ch - 12 * k);
      }
    }

    // Прогресс наведения (dwell): полоска внизу клетки.
    if (isHover && s.dwellProgress > 0.02) {
      ctx.fillStyle = COLORS.accent;
      const bw = (cw - 8 * k) * Math.min(1, s.dwellProgress);
      roundRect(ctx, x + 4 * k, y + ch - 5 * k, bw, 2.6 * k, 2 * k);
      ctx.fill();
    }
    ctx.restore();
  }
}

function drawHand(ctx, hand, showSkeleton, { w, h, k }) {
  const color = hand.role === 'Left' ? COLORS.left : COLORS.right;
  const pts = hand.displayLandmarks.map((p) => [p.x * w, p.y * h]);
  if (!pts.length) return;

  if (showSkeleton) {
    ctx.save();
    ctx.strokeStyle = color;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = Math.max(1.4, 2 * k);
    ctx.lineCap = 'round';
    for (const [a, b] of HAND_EDGES) {
      if (!pts[a] || !pts[b]) continue;
      ctx.beginPath();
      ctx.moveTo(pts[a][0], pts[a][1]);
      ctx.lineTo(pts[b][0], pts[b][1]);
      ctx.stroke();
    }
    ctx.globalAlpha = 0.95;
    for (let i = 0; i < pts.length; i++) {
      ctx.beginPath();
      ctx.arc(pts[i][0], pts[i][1], Math.max(1.6, 2.4 * k), 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.globalAlpha = 0.55;
      ctx.fill();
    }
    ctx.restore();
  }

  // Кончики пальцев: заполнены = палец выпрямлен (бит 1).
  const tips = ['thumb', 'index', 'middle', 'ring', 'pinky'].map((f) => ({
    f,
    p: hand.tips[f],
    on: hand.extended[f],
  }));
  for (const { f, p, on } of tips) {
    if (!p) continue;
    const x = p.x * w;
    const y = p.y * h;
    ctx.save();
    if (on) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 12 * k;
      ctx.fillStyle = color;
    } else {
      ctx.fillStyle = 'rgba(3, 8, 16, 0.55)';
      ctx.strokeStyle = color;
      ctx.lineWidth = Math.max(1.2, 1.6 * k);
    }
    ctx.beginPath();
    ctx.arc(x, y, Math.max(3.5, 5.2 * k), 0, Math.PI * 2);
    if (on) ctx.fill();
    else ctx.stroke();
    ctx.restore();
  }

  // Подпись у запястья.
  const wrist = pts[0];
  if (wrist) {
    const label = hand.role === 'Left' ? 'Л' : 'П';
    const badgeR = Math.max(9, 12 * k);
    ctx.save();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(wrist[0], wrist[1] + badgeR * 1.1, badgeR, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#04121c';
    ctx.font = `800 ${Math.max(9, 12 * k)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawTextUpright(ctx, label, wrist[0], wrist[1] + badgeR * 1.1 + 0.5);
    ctx.restore();
  }
}

function drawChordCard(ctx, s, w, h, k) {
  const code = s.pendingCode || s.code || 'L:00000|R:00000';
  const bits = parseBits(code);
  const cardW = Math.min(500 * k, w * 0.46);
  const cardH = 104 * k;
  const x = (w - cardW) / 2;
  const y = 16 * k;

  ctx.save();
  roundRect(ctx, x, y, cardW, cardH, 14 * k);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.lineWidth = 1.2 * k;
  ctx.strokeStyle = s.pendingCode ? COLORS.accent : COLORS.cardBorder;
  ctx.stroke();

  const rows = [
    { role: 'Left', digits: bits.L, color: COLORS.left, label: 'Л' },
    { role: 'Right', digits: bits.R, color: COLORS.right, label: 'П' },
  ];
  const startX = x + 24 * k;
  const dotStart = x + 58 * k;
  const gap = (cardW - 110 * k) / 5;

  ctx.font = `700 ${Math.max(10, 12 * k)}px ${MONO}`;
  ctx.textBaseline = 'middle';
  rows.forEach((row, ri) => {
    const ry = y + 34 * k + ri * 36 * k;
    ctx.fillStyle = row.color;
    ctx.textAlign = 'left';
    drawTextUpright(ctx, row.label, startX, ry);

    for (let i = 0; i < 5; i++) {
      const cx = dotStart + gap * i + gap / 2;
      const on = row.digits[i] === '1';
      ctx.beginPath();
      ctx.arc(cx, ry, 7.5 * k, 0, Math.PI * 2);
      if (on) {
        ctx.fillStyle = row.color;
        ctx.shadowColor = row.color;
        ctx.shadowBlur = 10 * k;
        ctx.fill();
        ctx.shadowBlur = 0;
      } else {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.45)';
        ctx.lineWidth = 1.2 * k;
        ctx.stroke();
      }
      if (on) {
        ctx.fillStyle = '#04121c';
        ctx.font = `800 ${Math.max(7, 9 * k)}px ${FONT}`;
        ctx.textAlign = 'center';
        drawTextUpright(ctx, row.label === 'Л' ? 'Л' : 'П', cx, ry + 0.5);
      }
    }
  });

  // Код справа.
  ctx.font = `500 ${Math.max(8, 10 * k)}px ${MONO}`;
  ctx.fillStyle = COLORS.muted;
  ctx.textAlign = 'right';
  drawTextUpright(ctx, code, x + cardW - 14 * k, y + 14 * k);

  // Строка состояния + прогресс удержания.
  ctx.textAlign = 'left';
  ctx.font = `500 ${Math.max(8, 10 * k)}px ${FONT}`;
  if (s.pendingCode) {
    ctx.fillStyle = COLORS.accent;
    drawTextUpright(ctx, 'печатаю…', startX, y + cardH - 13 * k);
  } else if (!s.armed) {
    ctx.fillStyle = COLORS.muted;
    drawTextUpright(ctx, 'отдых: согни все пальцы', startX, y + cardH - 13 * k);
  }

  const barY = y + cardH - 6 * k;
  ctx.fillStyle = 'rgba(148, 163, 184, 0.18)';
  roundRect(ctx, x + 10 * k, barY, cardW - 20 * k, 3 * k, 2 * k);
  ctx.fill();
  if (s.progress > 0 && s.pendingCode) {
    ctx.fillStyle = COLORS.accent;
    roundRect(ctx, x + 10 * k, barY, (cardW - 20 * k) * Math.min(1, s.progress), 3 * k, 2 * k);
    ctx.fill();
  }
  ctx.restore();
}

function wrapText(ctx, text, maxWidth) {
  const words = String(text || '').split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    const next = line ? `${line} ${word}` : word;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function drawWizardCard(ctx, wiz, w, h, k) {
  const cardW = Math.min(760 * k, w * 0.88);
  const cardH = 142 * k;
  const x = (w - cardW) / 2;
  const y = 14 * k;
  ctx.save();
  roundRect(ctx, x, y, cardW, cardH, 14 * k);
  ctx.fillStyle = COLORS.card;
  ctx.fill();
  ctx.lineWidth = 1.6 * k;
  ctx.strokeStyle = COLORS.accent;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = COLORS.accent;
  ctx.font = `800 ${Math.max(10, 13 * k)}px ${FONT}`;
  drawTextUpright(ctx, `${wiz.title} · шаг ${wiz.step}`, x + 18 * k, y + 12 * k);

  ctx.fillStyle = COLORS.text;
  ctx.font = `500 ${Math.max(9, 11.5 * k)}px ${FONT}`;
  const hintLines = wrapText(ctx, wiz.hint || '', cardW - 36 * k).slice(0, 2);
  hintLines.forEach((line, i) => {
    drawTextUpright(ctx, line, x + 18 * k, y + 34 * k + i * 15 * k);
  });

  if (wiz.targetLabel) {
    ctx.fillStyle = COLORS.accent;
    ctx.font = `800 ${Math.max(11, 15 * k)}px ${FONT}`;
    drawTextUpright(ctx, wiz.targetLabel, x + 18 * k, y + 74 * k);
  }

  const { done, total } = wiz.progress || { done: 0, total: 0 };
  if (total > 1) {
    const barW = cardW - 36 * k;
    const barY = y + cardH - 18 * k;
    ctx.fillStyle = 'rgba(148, 163, 184, 0.2)';
    roundRect(ctx, x + 18 * k, barY, barW, 5 * k, 3 * k);
    ctx.fill();
    ctx.fillStyle = COLORS.accent;
    roundRect(ctx, x + 18 * k, barY, (barW * Math.min(1, done / total)), 5 * k, 3 * k);
    ctx.fill();
    ctx.fillStyle = COLORS.muted;
    ctx.font = `600 ${Math.max(8, 10 * k)}px ${MONO}`;
    ctx.textAlign = 'right';
    drawTextUpright(ctx, `${done}/${total}`, x + cardW - 18 * k, y + cardH - 32 * k);
  }
  ctx.restore();
}

function drawQwerty(ctx, s, w, h, k) {
  const q = s.qwerty;
  if (!q) return;
  const hot = q.hot || new Set();
  const wizIds = new Set(s.wizard?.targetIds || []);
  const role = (side) => (side === 'L' ? 'Left' : 'Right');
  const fs = (px) => Math.max(9, Math.round(px));

  // Веерные сектора: трапеции, расширяющиеся от запястья.
  for (const c of q.sectors.columns) {
    const pts = c.points.map((p) => [p.x * w, p.y * h]);
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    const targeted = wizIds.has(c.id);
    const active = hot.has(c.id) || targeted;
    ctx.fillStyle = targeted ? 'rgba(250, 204, 21, 0.45)' : active ? 'rgba(34, 211, 238, 0.34)' : 'rgba(13, 23, 38, 0.62)';
    ctx.fill();
    ctx.lineWidth = (targeted ? 3.8 : active ? 2.2 : 1.1) * k;
    ctx.strokeStyle = targeted ? '#fbbf24' : active ? COLORS.accent : 'rgba(148, 163, 184, 0.38)';
    ctx.lineJoin = 'round';
    ctx.stroke();

    const cellH = Math.hypot(pts[0][0] - pts[3][0], pts[0][1] - pts[3][1]);
    ctx.font = `600 ${fs(Math.min(cellH * 0.52, 30 * k))}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = active ? '#ffffff' : COLORS.text;
    drawTextUpright(ctx, c.key, c.center.x * w, c.center.y * h);
  }

  // По три клавиши под каждым большим пальцем.
  for (const th of q.sectors.thumbs) {
    const cx = th.center.x * w;
    const cy = th.center.y * h;
    const r = Math.max(9, th.radius * w);
    const targeted = wizIds.has(`${th.side}:thumb:${th.slot}`);
    const active = hot.has(`${th.side}:thumb:${th.slot}`) || targeted;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fillStyle = targeted ? 'rgba(250, 204, 21, 0.5)' : active ? 'rgba(34, 211, 238, 0.4)' : 'rgba(13, 23, 38, 0.62)';
    ctx.fill();
    ctx.lineWidth = (targeted ? 3.2 : active ? 2.2 : 1.1) * k;
    ctx.strokeStyle = targeted ? '#fbbf24' : active ? COLORS.accent : 'rgba(148, 163, 184, 0.38)';
    ctx.stroke();
    ctx.font = `600 ${fs(Math.min(r * 0.95, 16 * k))}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = active ? '#ffffff' : COLORS.text;
    drawTextUpright(ctx, th.label, cx, cy);
  }

  // Статус: обратный отсчёт переезда и shift.
  const st = q.status;
  const sideStatus = st?.sides || {};
  const countdown = Math.max(
    sideStatus.L?.countdownMs ?? 0,
    sideStatus.R?.countdownMs ?? 0,
  );
  if (countdown > 0) {
    const text = `позиция изменилась · клавиатура переедет через ${(countdown / 1000).toFixed(1)} с`;
    ctx.font = `600 ${fs(13 * k)}px ${FONT}`;
    const tw = ctx.measureText(text).width;
    const pad = 12 * k;
    const boxX = (w - tw) / 2 - pad;
    const boxW = tw + pad * 2;
    roundRect(ctx, boxX, 14 * k, boxW, 30 * k, 9 * k);
    ctx.fillStyle = 'rgba(3, 8, 16, 0.78)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.5)';
    ctx.lineWidth = 1.2 * k;
    ctx.stroke();
    ctx.fillStyle = '#cffafe';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawTextUpright(ctx, text, w / 2, 29 * k);
  }

  if (q.shift) {
    const bw = 96 * k;
    const bx = w - bw - 16 * k;
    roundRect(ctx, bx, 14 * k, bw, 30 * k, 9 * k);
    ctx.fillStyle = 'rgba(34, 211, 238, 0.25)';
    ctx.fill();
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 1.5 * k;
    ctx.stroke();
    ctx.fillStyle = '#e8f0fa';
    ctx.font = `800 ${fs(13 * k)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    drawTextUpright(ctx, 'SHIFT', bx + bw / 2, 29 * k);
  }
}

function drawMousePointer(ctx, s, w, h, k) {
  const m = s.mouse;
  if (!m?.active) return;
  const role = m.mouseSide === 'L' ? 'Left' : 'Right';
  const hand = s.hands?.[role];
  if (!hand) return;
  const cx = hand.palm.x * w;
  const cy = hand.palm.y * h;
  const color = '#7fff9a';
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 3 * k;
  ctx.beginPath();
  ctx.moveTo(cx - 18 * k, cy);
  ctx.lineTo(cx - 6 * k, cy);
  ctx.moveTo(cx + 6 * k, cy);
  ctx.lineTo(cx + 18 * k, cy);
  ctx.moveTo(cx, cy - 18 * k);
  ctx.lineTo(cx, cy - 6 * k);
  ctx.moveTo(cx, cy + 6 * k);
  ctx.lineTo(cx, cy + 18 * k);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 13 * k, 0, Math.PI * 2);
  ctx.stroke();
  const ip = hand.tips?.index;
  if (ip) {
    ctx.fillStyle = 'rgba(127, 255, 154, 0.9)';
    ctx.beginPath();
    ctx.arc(ip.x * w, ip.y * h, 6 * k, 0, Math.PI * 2);
    ctx.fill();
  }
  const mp = hand.tips?.middle;
  if (mp) {
    ctx.strokeStyle = 'rgba(255, 180, 84, 0.85)';
    ctx.beginPath();
    ctx.arc(mp.x * w, mp.y * h, 9 * k, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.restore();
}

function drawPointer(ctx, s, w, h, k) {
  if (!s.pointer) return;
  const x = s.pointer.x * w;
  const y = s.pointer.y * h;
  ctx.save();
  ctx.strokeStyle = COLORS.accent;
  ctx.lineWidth = 2 * k;
  ctx.globalAlpha = 0.9;
  ctx.beginPath();
  ctx.arc(x, y, 18 * k, 0, Math.PI * 2);
  ctx.stroke();
  if (s.dwellProgress > 0) {
    ctx.beginPath();
    ctx.arc(x, y, 18 * k, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, s.dwellProgress));
    ctx.strokeStyle = COLORS.accent;
    ctx.lineWidth = 4 * k;
    ctx.stroke();
  }
  ctx.restore();
}

function drawEffects(ctx, s, w, h, k) {
  for (const e of s.effects || []) {
    const age = s.now - e.t;
    if (age < 0 || age > 900) continue;
    const p = Math.min(1, age / 900);
    const x = e.x * w;
    const y = e.y * h;
    const alpha = 1 - p;
    const color = e.kind === 'error' ? '#f87171' : COLORS.accent;
    ctx.save();
    ctx.globalAlpha = alpha * 0.85;
    ctx.strokeStyle = color;
    ctx.lineWidth = 2 * k;
    ctx.beginPath();
    ctx.arc(x, y, (12 + p * 46) * k, 0, Math.PI * 2);
    ctx.stroke();

    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.font = `700 ${Math.max(13, (e.kind === 'error' ? 15 : 22) * k)}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    drawTextUpright(ctx, e.label, x, y - (16 + p * 28) * k);
    ctx.restore();
  }
}

/**
 * Главная функция отрисовки. Вызывается каждый кадр.
 */
export function drawOverlay(canvas, s) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  ORIENTATION = s.orientation || 'mirror';
  const { w, h } = { w: canvas.width, h: canvas.height };
  const k = w / 1280;
  ctx.clearRect(0, 0, w, h);

  if (s.mode === 'grid') drawGrid(ctx, s, w, h);
  else if (s.mode === 'qwerty') {
    if (s.sheet) drawSheet(ctx, s, w, h, k);
    else drawQwerty(ctx, s, w, h, k);
  }
  for (const role of ROLES) {
    const hand = s.hands?.[role];
    if (hand) drawHand(ctx, hand, s.showSkeleton, { w, h, k });
  }
  if (s.mode === 'grid') drawPointer(ctx, s, w, h, k);
  else if (s.mode === 'chord') drawChordCard(ctx, s, w, h, k);
  if (s.mouse) drawMousePointer(ctx, s, w, h, k);
  if (s.sheetPick) drawSheetPick(ctx, s.sheetPick, w, h, k);
  if (s.wizard) drawWizardCard(ctx, s.wizard, w, h, k);
  drawEffects(ctx, s, w, h, k);
}
