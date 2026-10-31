/** Ориентация кадра: согласованность трансформаций видео/оверлея/подписей. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ORIENTATIONS,
  normalizeOrientation,
  videoTransform,
  overlayTransform,
  labelInverse,
} from '../app/engine/orientation.js';

test('orientation: четыре режима, согласованные трансформации, фолбэк на зеркало', () => {
  assert.deepEqual(ORIENTATIONS, ['mirror', 'normal', 'flipY', 'rot180']);
  // mirror: видео зеркалится, оверлей уже нарисован в зеркальных координатах.
  assert.equal(videoTransform('mirror'), 'scaleX(-1)');
  assert.equal(overlayTransform('mirror'), 'none');
  assert.equal(labelInverse('mirror'), 'none');
  // normal (как видит камера): видео без зеркала, оверлей зеркалится.
  assert.equal(videoTransform('normal'), 'none');
  assert.equal(overlayTransform('normal'), 'scaleX(-1)');
  assert.equal(labelInverse('normal'), 'scaleX');
  // переворот сверху-вниз.
  assert.equal(videoTransform('flipY'), 'scaleY(-1)');
  assert.equal(overlayTransform('flipY'), 'rotate(180deg)');
  assert.equal(labelInverse('flipY'), 'rotate180');
  // поворот на 180.
  assert.equal(videoTransform('rot180'), 'rotate(180deg)');
  assert.equal(overlayTransform('rot180'), 'scaleY(-1)');
  assert.equal(labelInverse('rot180'), 'scaleY');
  // неизвестное значение не ломает приложение.
  assert.equal(normalizeOrientation('что-то'), 'mirror');
  assert.equal(videoTransform(undefined), 'scaleX(-1)');
});
