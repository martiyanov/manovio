#!/usr/bin/env node
/**
 * Замер задержки компонентов на нашем стенде (headless Chrome):
 *  - создание MediaPipe HandLandmarker;
 *  - detect() на реальной фотографии руки (CPU-делегат);
 *  - стоимость HandAnalyzer + TapDetector на синтетическом кадре.
 *
 * Это НЕ задержка камеры: камеру нужно мерить на живом устройстве
 * (requestVideoFrameCallback → captureTime). Запуск: node tools/latency-probe.mjs
 */

import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.TT_URL || 'http://127.0.0.1:8765/app/';

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--use-fake-ui-for-media-stream'],
});
const page = await browser.newPage();
page.on('pageerror', (e) => console.error('pageerror', e.message));
await page.goto(URL, { waitUntil: 'networkidle2' });

const res = await page.evaluate(async () => {
  const t0 = performance.now();
  const { FilesetResolver, HandLandmarker } = await import('/app/vendor/mediapipe/vision_bundle.mjs');
  const fileset = await FilesetResolver.forVisionTasks('/app/vendor/mediapipe/wasm');
  const lm = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: '/app/vendor/models/hand_landmarker.task', delegate: 'CPU' },
    runningMode: 'IMAGE',
    numHands: 2,
  });
  const initMs = performance.now() - t0;
  const img = new Image();
  img.src = '/tests/fixtures/palm-open.jpg';
  await img.decode();
  const times = [];
  for (let i = 0; i < 12; i++) {
    const s = performance.now();
    lm.detect(img);
    times.push(performance.now() - s);
  }
  lm.close();

  // Стоимость нашего JS-конвейера (без MediaPipe).
  const { HandAnalyzer } = await import('/app/engine/pipeline.js');
  const { TapDetector } = await import('/app/engine/tap.js');
  const { synthResult } = await import('/app/engine/synth.js');
  const result = synthResult(
    {
      Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
      Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
    },
    { aspect: 16 / 9 },
  );
  const an = new HandAnalyzer();
  const tap = new TapDetector();
  const N = 500;
  const js = [];
  for (let i = 0; i < N; i++) {
    const s = performance.now();
    const out = an.analyze(result, i * 33, { aspect: 16 / 9 });
    tap.update(out.hands, i * 33);
    js.push(performance.now() - s);
  }
  return { initMs, detectTimes: times, jsTimes: js };
});

function stats(arr) {
  const a = [...arr].sort((x, y) => x - y);
  const q = (p) => a[Math.min(a.length - 1, Math.floor(p * a.length))];
  return { median: q(0.5), p95: q(0.95), min: a[0], max: a[a.length - 1] };
}

const det = stats(res.detectTimes.slice(2));
const js = stats(res.jsTimes.slice(20));
console.log(`MediaPipe init: ${res.initMs.toFixed(0)} ms`);
console.log(`MediaPipe detect: median ${det.median.toFixed(1)} ms, p95 ${det.p95.toFixed(1)} ms, min ${det.min.toFixed(1)}, max ${det.max.toFixed(1)}`);
console.log(`HandAnalyzer+TapDetector: median ${js.median.toFixed(2)} ms, p95 ${js.p95.toFixed(2)} ms`);

// Задержка распознавания удара в кадрах (синтетический тап через тот же JS).
const tapDelay = await page.evaluate(async () => {
  const { HandAnalyzer } = await import('/app/engine/pipeline.js');
  const { TapDetector } = await import('/app/engine/tap.js');
  const { synthResult } = await import('/app/engine/synth.js');
  const BASE = {
    Left: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.63, 0.92], handScale: 0.24, mirror: false, rotation: 0.02 },
    Right: { extension: { thumb: 1, index: 1, middle: 1, ring: 1, pinky: 1 }, wrist: [0.37, 0.92], handScale: 0.24, mirror: true, rotation: -0.02 },
  };
  const measure = (dy, ms) => {
    const an = new HandAnalyzer();
    const tap = new TapDetector();
    let t = 0;
    let start = 0;
    let event = null;
    const push = (y, z) => {
      const r = synthResult(BASE, { aspect: 16 / 9 });
      const tip = r.landmarks[0][8];
      tip.y += y;
      tip.z += z;
      const o = an.analyze(r, t, { aspect: 16 / 9 });
      const ev = tap.update(o.hands, t);
      if (!event && ev.length) event = { at: t, fallback: Boolean(ev[0].fallback) };
      t += ms;
    };
    for (let i = 0; i < 4; i++) push(0, 0);
    start = t;
    const profile = [0, 0.2, 0.6, 0.92, 1, 0.92, 0.6, 0.3, 0.1, 0];
    for (const p of profile) push(dy * p, 0.02 * p);
    for (let i = 0; i < 4; i++) push(0, 0);
    return { delay: event ? event.at - start : null, fallback: event?.fallback };
  };
  const out = {};
  for (const fps of [60, 30, 20]) {
    out[fps] = { strong: measure(0.07, 1000 / fps), soft: measure(0.02, 1000 / fps) };
  }
  return out;
});
for (const fps of [60, 30, 20]) {
  const s = tapDelay[fps];
  console.log(`Tap delay @${fps} FPS: strong ${s.strong.delay?.toFixed(0)} ms, soft ${s.soft.delay?.toFixed(0)} ms${s.soft.fallback ? ' (fallback)' : ''}`);
}
await browser.close();
