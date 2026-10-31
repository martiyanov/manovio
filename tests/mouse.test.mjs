/** Тесты режима мыши (перенесено из «Буки»): щипок, курсор, клики, скролл. */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { MouseMode } from '../app/engine/mouse.js';

const SIZE = 0.2;

function hand(side, { cx = 0.5, cy = 0.5, pinch = false, middleDy = 0 } = {}) {
  const thumbX = cx + 0.02;
  const indexX = thumbX + (pinch ? 0.03 : 0.18);
  return {
    side,
    center: { x: cx, y: cy },
    size: SIZE,
    fingers: {
      thumb: { tip: { x: thumbX, y: cy }, tipSpeed: 0 },
      index: { tip: { x: indexX, y: cy }, tipSpeed: 0 },
      middle: { tip: { x: indexX + 0.04, y: cy + middleDy }, tipSpeed: 0 },
      ring: { tip: { x: indexX + 0.08, y: cy }, tipSpeed: 0 },
      pinky: { tip: { x: indexX + 0.12, y: cy }, tipSpeed: 0 },
    },
  };
}

function pinchOn(mouse, side, t0) {
  // Держим щипок > pinchHoldMs, чтобы режим включился.
  let now = t0;
  for (let i = 0; i < 8; i++) {
    now += 25;
    mouse.update(now, [hand(side, { pinch: true })], [], () => true);
  }
  return now;
}

test('мышь: щипок включает режим и делает мышью защипнувшую руку', () => {
  const mouse = new MouseMode();
  let now = pinchOn(mouse, 'R', 0);
  assert.equal(mouse.active, true);
  assert.equal(mouse.mouseSide, 'R');
  assert.equal(mouse.modifierSide, 'R');

  // Повторный щипок (после отпускания) выключает.
  for (let i = 0; i < 3; i++) {
    now += 30;
    mouse.update(now, [hand('R')], [], () => true);
  }
  const off = pinchOn(mouse, 'R', now + 500);
  assert.equal(mouse.active, false);
  void off;
});

test('мышь: курсор ведёт центр ладони, тап пальцем не двигает курсор', () => {
  const mouse = new MouseMode({ sens: 400 });
  let now = pinchOn(mouse, 'R', 0);
  // Отпустили щипок, сдвинули кисть вправо.
  const a = hand('R', { cx: 0.5, cy: 0.5 });
  mouse.update(now, [a], [], () => true);
  now += 33;
  const b = hand('R', { cx: 0.6, cy: 0.5 });
  const res = mouse.update(now, [b], [], () => true);
  assert.ok(res.move, 'есть смещение курсора');
  assert.ok(res.move.dx > 0, 'вправо — положительный dx');
  assert.ok(Math.abs(res.move.dy) < 1e-9, 'по вертикали не двигалось');

  // Тап указательным: курсор не должен дёргаться (движение берётся по ладони).
  now += 33;
  const c = hand('R', { cx: 0.6, cy: 0.5 });
  const tap = { hand: 'Right', finger: 'index', x: c.fingers.index.tip.x, y: c.fingers.index.tip.y, t: now };
  const res2 = mouse.update(now, [c], [tap], () => true);
  assert.equal(res2.paused, false);
  assert.equal(res2.move, null, 'на кадре тапа курсор заморожен');
});

test('мышь: левый/правый клик по тапам мыши-руки и скролл средним', () => {
  const mouse = new MouseMode({ scrollSens: 14 });
  let now = pinchOn(mouse, 'R', 0);
  const h = hand('R');
  mouse.update(now, [h], [], () => true);

  // Левый клик: тап указательным.
  now += 33;
  mouse.update(now, [hand('R')], [{ hand: 'Right', finger: 'index', x: 0.7, y: 0.5, t: now }], () => true);
  now += 120;
  const left = mouse.update(now, [hand('R')], [], () => true);
  assert.equal(left.click, 'left');

  // Правый клик: указательный + средний.
  now += 200;
  mouse.update(now, [hand('R')], [
    { hand: 'Right', finger: 'index', x: 0.7, y: 0.5, t: now },
    { hand: 'Right', finger: 'middle', x: 0.72, y: 0.5, t: now },
  ], () => true);
  now += 120;
  const right = mouse.update(now, [hand('R')], [], () => true);
  assert.equal(right.click, 'right');

  // Скролл: качание среднего вверх при спокойном указательном.
  now += 200;
  const up = hand('R', { cy: 0.5 });
  mouse.update(now, [up], [], () => true);
  now += 33;
  const moved = hand('R', { cy: 0.5, middleDy: -0.05 });
  const scroll = mouse.update(now, [moved], [], () => true);
  assert.ok(scroll.scrollLines > 0, 'скролл вверх — положительные строки');
});

test('мышь: поднятая рука ставит курсор на паузу', () => {
  const mouse = new MouseMode();
  let now = pinchOn(mouse, 'L', 0);
  const res = mouse.update(now, [hand('L', { cx: 0.5, cy: 0.4 })], [], () => false);
  assert.equal(res.paused, true);
  assert.equal(res.move, null);
  assert.equal(mouse.active, true);
});
