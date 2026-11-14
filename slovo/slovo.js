/**
 * Изолированные слова РЖЯ (Slovo): MediaPipe Hands → компактные centroids.
 * Модель обучается офлайн tools/train_slovo_landmarks.py на официальном train.
 */

import { FilesetResolver, HandLandmarker } from '/app/vendor/mediapipe/vision_bundle.mjs';

const MODEL_URL = '/signs/db/slovo-centroids.json';
const LEN = 16;
const HAND_POINTS = 21;
const HAND_DIM = HAND_POINTS * 3;
const FRAME_DIM = HAND_DIM * 2 + 3;
const INFER_MS = 250;
const COOLDOWN_MS = 1500;

const state = {
  model: null,
  modelError: null,
  ready: false,
  camera: false,
  stream: null,
  landmarker: null,
  detecting: false,
  features: [],
  lastInfer: 0,
  result: null,
  stableLabel: null,
  stableCount: 0,
  lastCommitted: null,
  blockedUntil: 0,
  raf: 0,
};

const $ = (id) => document.getElementById(id);
const video = $('video');
const overlay = $('overlay');
const ctx = overlay.getContext('2d');
const statusEl = $('status');
const hintEl = $('hint');
const wordEl = $('word');
const candidatesEl = $('candidates');
const confidenceBar = $('confidence-bar');
const textEl = $('text');

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`;
}

function handFeature(points, ref = null) {
  const out = new Float32Array(HAND_DIM);
  if (!points || points.length < HAND_POINTS) return [out, null];
  const wrist = points[0];
  const mcp = points[9];
  let scale = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y, (mcp.z || 0) - (wrist.z || 0));
  if (!Number.isFinite(scale) || scale < 1e-5) scale = 0.1;
  const center = ref || wrist;
  for (let i = 0; i < HAND_POINTS; i++) {
    const p = points[i];
    out[i * 3] = (p.x - center.x) / scale;
    out[i * 3 + 1] = (p.y - center.y) / scale;
    out[i * 3 + 2] = ((p.z || 0) - (center.z || 0)) / scale;
  }
  return [out, { wrist, scale }];
}

function frameFeature(landmarks) {
  const out = new Float32Array(FRAME_DIM);
  const [h1, m1] = handFeature(landmarks[0]);
  out.set(h1, 0);
  if (landmarks[1]) {
    const [h2, m2] = handFeature(landmarks[1], m1 ? m1.wrist : null);
    out.set(h2, HAND_DIM);
    if (m1 && m2 && m1.scale > 1e-5) {
      out[HAND_DIM * 2] = (m2.wrist.x - m1.wrist.x) / m1.scale;
      out[HAND_DIM * 2 + 1] = (m2.wrist.y - m1.wrist.y) / m1.scale;
      out[HAND_DIM * 2 + 2] = ((m2.wrist.z || 0) - (m1.wrist.z || 0)) / m1.scale;
    }
  }
  return out;
}

function sequenceFeature(frames) {
  if (!frames.length) return null;
  const idx = [];
  for (let i = 0; i < LEN; i++) idx.push(Math.round((i * (frames.length - 1)) / Math.max(1, LEN - 1)));
  const arr = idx.map((i) => frames[Math.min(i, frames.length - 1)]);
  const mean = new Float32Array(FRAME_DIM);
  const std = new Float32Array(FRAME_DIM);
  const motion = new Float32Array(FRAME_DIM);
  for (let t = 0; t < arr.length; t++) for (let d = 0; d < FRAME_DIM; d++) mean[d] += arr[t][d];
  for (let d = 0; d < FRAME_DIM; d++) mean[d] /= arr.length;
  for (let t = 0; t < arr.length; t++) for (let d = 0; d < FRAME_DIM; d++) std[d] += (arr[t][d] - mean[d]) ** 2;
  for (let d = 0; d < FRAME_DIM; d++) std[d] = Math.sqrt(std[d] / arr.length);
  if (arr.length > 1) {
    for (let t = 1; t < arr.length; t++) for (let d = 0; d < FRAME_DIM; d++) motion[d] += Math.abs(arr[t][d] - arr[t - 1][d]);
    for (let d = 0; d < FRAME_DIM; d++) motion[d] /= arr.length - 1;
  }
  const out = new Float32Array(FRAME_DIM * 3);
  out.set(mean, 0); out.set(std, FRAME_DIM); out.set(motion, FRAME_DIM * 2);
  return out;
}

function standardize(feature) {
  const mean = state.model.mean;
  const std = state.model.std;
  const out = new Float32Array(feature.length);
  for (let i = 0; i < feature.length; i++) out[i] = (feature[i] - mean[i]) / (std[i] || 1);
  let norm = 0;
  for (let i = 0; i < out.length; i++) norm += out[i] * out[i];
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= norm;
  return out;
}

function classify(feature) {
  if (!state.model || !state.model.centroids?.length) return null;
  const q = standardize(feature);
  const scores = state.model.centroids.map((row) => {
    let s = 0;
    for (let i = 0; i < q.length; i++) s += q[i] * row[i];
    return s;
  });
  const order = scores.map((s, i) => ({ i, s })).sort((a, b) => b.s - a.s);
  const top = order.slice(0, 5).map(({ i, s }) => ({
    label: state.model.classes[i]?.text || String(i),
    id: state.model.classes[i]?.id,
    score: s,
  }));
  const max = order[0].s;
  const exps = order.slice(0, 20).map(({ s }) => Math.exp((s - max) * 8));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return { label: top[0].label, id: top[0].id, confidence: exps[0] / sum, top };
}

function renderResult(result) {
  if (!result) {
    wordEl.textContent = '—';
    candidatesEl.textContent = state.model ? 'пока нет уверенного распознавания' : 'Сначала обучите модель: signs/db/slovo-centroids.json';
    confidenceBar.style.width = '0%';
    $('btn-commit').disabled = true;
    return;
  }
  const skip = result.label === 'no_event' || result.label === '---';
  wordEl.textContent = skip ? 'нет жеста' : result.label;
  $('btn-commit').disabled = skip;
  confidenceBar.style.width = `${Math.max(2, Math.round(result.confidence * 100))}%`;
  candidatesEl.textContent = result.top.map((x, i) => `${i + 1}. ${x.label} · ${(x.confidence ? '' : '')}${x.score.toFixed(2)}`).join('   ');
}

function commitWord(label) {
  if (!label || label === 'no_event' || label === '---') return;
  textEl.value += (textEl.value && !/\s$/.test(textEl.value) ? ' ' : '') + label;
  state.lastCommitted = label;
  state.stableCount = 0;
  state.blockedUntil = performance.now() + COOLDOWN_MS;
}

function autoCommit(result) {
  if (!result || result.label === 'no_event' || result.confidence < 0.35) return;
  if (result.label === state.stableLabel) state.stableCount += 1;
  else { state.stableLabel = result.label; state.stableCount = 1; }
  if (state.stableCount < 3 || performance.now() < state.blockedUntil) return;
  if (state.lastCommitted === result.label) return;
  commitWord(result.label);
}

function drawHands(landmarks) {
  const w = overlay.width;
  const h = overlay.height;
  ctx.clearRect(0, 0, w, h);
  for (const points of landmarks || []) {
    ctx.strokeStyle = 'rgba(34,211,238,.85)';
    ctx.fillStyle = 'rgba(52,211,153,.9)';
    ctx.lineWidth = 2;
    for (const [a, b] of HAND_CONNECTIONS) {
      const pa = points[a];
      const pb = points[b];
      if (!pa || !pb) continue;
      ctx.beginPath();
      ctx.moveTo((1 - pa.x) * w, pa.y * h);
      ctx.lineTo((1 - pb.x) * w, pb.y * h);
      ctx.stroke();
    }
    for (const p of points) {
      ctx.beginPath();
      ctx.arc((1 - p.x) * w, p.y * h, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function resizeOverlay() {
  if (!overlay.width || !overlay.height) {
    overlay.width = video.videoWidth || 640;
    overlay.height = video.videoHeight || 480;
  }
}

function loop(now) {
  state.raf = requestAnimationFrame(loop);
  if (!state.ready || !state.camera || state.detecting || video.readyState < 2) return;
  if (now - (state.lastDetect || 0) < 33) return;
  state.lastDetect = now;
  state.detecting = true;
  try {
    resizeOverlay();
    const result = state.landmarker.detectForVideo(video, now);
    const hands = result?.landmarks || [];
    drawHands(hands);
    if (hands.length) {
      state.features.push(frameFeature(hands));
      if (state.features.length > 32) state.features.shift();
      hintEl.textContent = state.model ? 'жест виден · держите ~1 с' : 'камера работает, но модель не обучена';
      if (state.model && state.features.length >= LEN && now - state.lastInfer >= INFER_MS) {
        state.lastInfer = now;
        const feature = sequenceFeature(state.features.slice(-LEN));
        const res = classify(feature);
        state.result = res;
        renderResult(res);
        if ($('auto-commit').checked) autoCommit(res);
      }
    } else {
      state.features = [];
      state.stableCount = 0;
      if (state.model) hintEl.textContent = 'покажите жест в кадре';
    }
  } catch (err) {
    console.warn('[slovo] detect', err);
  } finally {
    state.detecting = false;
  }
}

async function initLandmarker() {
  setStatus('модель рук…');
  const fileset = await FilesetResolver.forVisionTasks('/app/vendor/mediapipe/wasm');
  const options = {
    baseOptions: { modelAssetPath: '/app/vendor/models/hand_landmarker.task', delegate: 'GPU' },
    runningMode: 'VIDEO',
    numHands: 2,
  };
  try {
    state.landmarker = await HandLandmarker.createFromOptions(fileset, options);
  } catch (err) {
    console.warn('[slovo] GPU failed, CPU', err);
    options.baseOptions.delegate = 'CPU';
    state.landmarker = await HandLandmarker.createFromOptions(fileset, options);
  }
  state.ready = true;
  setStatus('руки готовы', 'ok');
}

async function initModel() {
  try {
    const res = await fetch(MODEL_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const model = await res.json();
    if (!model.centroids?.length || !model.mean || !model.std) throw new Error('неверный формат модели');
    state.model = model;
    $('model-status').textContent =
      `Модель Slovo: ${model.classes.length} классов · test top-1 ${(model.eval?.testTop1 * 100 || 0).toFixed(1)}%`;
    $('model-info').textContent = `Модель: ${model.classes.length} классов · ${model.feature?.dim || model.mean.length} признаков`;
    $('eval-info').textContent = model.eval
      ? `Оценка: train ${(model.eval.trainTop1 * 100).toFixed(1)}% · test ${(model.eval.testTop1 * 100).toFixed(1)}% (${model.eval.testSamples} клипов)`
      : '';
    renderResult(null);
  } catch (err) {
    state.modelError = err;
    $('model-status').innerHTML =
      'Модель жестов ещё не обучена.<br><span class="muted">Нужен файл <code>signs/db/slovo-centroids.json</code>; тренер: <code>tools/train_slovo_landmarks.py</code>.</span>';
    $('model-info').textContent = 'Модель: не найдена';
    $('eval-info').textContent = '';
    console.warn('[slovo] model', err.message);
    renderResult(null);
  }
}

async function initCamera() {
  if (state.stream) return;
  $('cam-info').textContent = 'запрашиваю камеру…';
  try {
    state.stream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' },
      audio: false,
    });
    video.srcObject = state.stream;
    await video.play();
    state.camera = true;
    $('cam-info').textContent = 'камера включена';
    $('btn-camera').textContent = 'камера включена';
    hintEl.textContent = 'покажите жест в кадре';
  } catch (err) {
    console.error('[slovo] camera', err);
    $('cam-info').textContent = `камера: ${err.message}`;
    setStatus('нет камеры', 'err');
  }
}

function bind() {
  $('btn-camera').addEventListener('click', initCamera);
  $('btn-commit').addEventListener('click', () => {
    if (state.result) commitWord(state.result.label);
  });
  $('btn-space').addEventListener('click', () => { textEl.value += ' '; });
  $('btn-backspace').addEventListener('click', () => { textEl.value = textEl.value.slice(0, -1); });
  $('btn-clear').addEventListener('click', () => { textEl.value = ''; });
}

async function boot() {
  bind();
  renderResult(null);
  await initModel();
  try {
    await initLandmarker();
    await initCamera();
  } catch (err) {
    console.error('[slovo] boot', err);
    setStatus('ошибка загрузки', 'err');
    hintEl.textContent = `Не удалось загрузить MediaPipe: ${err.message}`;
  }
  requestAnimationFrame(loop);
}

window.__slovo = {
  get ready() { return state.ready; },
  get camera() { return state.camera; },
  get model() { return state.model; },
  get result() { return state.result; },
  get features() { return state.features.length; },
  classify: (frames) => {
    const f = sequenceFeature(frames.map((x) => x instanceof Float32Array ? x : frameFeature(x)));
    return f ? classify(f) : null;
  },
};

boot();
