/**
 * Изолированные слова РЖЯ (Slovo): MediaPipe Hands → компактные centroids.
 * Модель обучается офлайн tools/train_slovo_landmarks.py на официальном train.
 */

import { FilesetResolver, HandLandmarker } from '/app/vendor/mediapipe/vision_bundle.mjs';

const MODEL_URL = '/signs/db/slovo-centroids.json';
const MVIT_URL = '/signs/db/models/slovo-mvit16-4.onnx';
const MODEL_SIZE = 224;
const MVIT_FRAMES = 16;
const LEN = 16;
const HAND_POINTS = 21;
const HAND_DIM = HAND_POINTS * 3;
const FRAME_DIM = HAND_DIM * 2 + 3;
const INFER_MS = 250;
const COOLDOWN_MS = 1500;

const state = {
  model: null,
  modelError: null,
  mvit: null,
  mvitReady: false,
  mvitClasses: [],
  ort: null,
  source: 'mvit',
  rgbQueue: [],
  mvitFrameCounter: 0,
  mvitBusy: false,
  mvitCanvas: null,
  mvitCtx: null,
  mvitLast: null,
  mvitStatus: '',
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
  words: [],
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

function classifyCentroids(feature) {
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

function softmax(logits) {
  const max = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - max));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((v) => v / sum);
}

function captureFrameFrom(source) {
  if (!state.mvitCanvas) {
    state.mvitCanvas = document.createElement('canvas');
    state.mvitCanvas.width = MODEL_SIZE;
    state.mvitCanvas.height = MODEL_SIZE;
    state.mvitCtx = state.mvitCanvas.getContext('2d', { willReadFrequently: true });
  }
  const w = source.videoWidth;
  const h = source.videoHeight;
  if (!w || !h) return null;
  const scale = Math.min(MODEL_SIZE / w, MODEL_SIZE / h);
  const dw = Math.round(w * scale), dh = Math.round(h * scale);
  const dx = Math.round((MODEL_SIZE - dw) / 2), dy = Math.round((MODEL_SIZE - dh) / 2);
  state.mvitCtx.fillStyle = 'rgb(114,114,114)';
  state.mvitCtx.fillRect(0, 0, MODEL_SIZE, MODEL_SIZE);
  state.mvitCtx.drawImage(source, dx, dy, dw, dh);
  return state.mvitCtx.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE).data;
}

function captureMViTFrame() {
  return captureFrameFrom(video);
}

async function runMViT() {
  if (!state.mvitReady || !state.mvit || state.mvitBusy || state.rgbQueue.length < MVIT_FRAMES) return;
  const frames = state.rgbQueue.splice(0, MVIT_FRAMES);
  state.mvitBusy = true;
  try {
    const result = await inferMViTFrames(frames);
    state.mvitLast = result;
    if (state.source === 'mvit') {
      state.result = result;
      renderResult(result);
      if ($('auto-commit').checked) autoCommit(result);
    }
  } catch (err) {
    console.error('[slovo] mvit infer', err);
    $('model-status').textContent = `MViT: ошибка инференса (${err.message})`;
  } finally {
    state.mvitBusy = false;
  }
}

async function inferMViTFrames(frames) {
  const plane = MODEL_SIZE * MODEL_SIZE;
  const input = new Float32Array(3 * MVIT_FRAMES * plane);
  const mean = [123.675, 116.28, 103.53];
  const std = [58.395, 57.12, 57.375];
  for (let t = 0; t < MVIT_FRAMES; t++) {
    const data = frames[t];
    for (let p = 0; p < plane; p++) {
      for (let c = 0; c < 3; c++) {
        input[(c * MVIT_FRAMES + t) * plane + p] = (data[p * 4 + c] - mean[c]) / std[c];
      }
    }
  }
  const tensor = new state.ort.Tensor('float32', input, [1, 1, 3, MVIT_FRAMES, MODEL_SIZE, MODEL_SIZE]);
  const out = await state.mvit.run({ input: tensor });
  const probs = softmax(Array.from(out.output.data));
  const ranking = probs.map((p, i) => ({ label: state.mvitClasses[i] || String(i), id: i, score: p }))
    .sort((a, b) => b.score - a.score).slice(0, 5);
  const top = ranking[0];
  const topSum = ranking.reduce((sum, x) => sum + x.score, 0) || 1;
  return { label: top.label, id: top.id, confidence: top.score / topSum, rawConfidence: top.score, top };
}

function waitVideoFrame(v) {
  return new Promise((resolve) => {
    if (typeof v.requestVideoFrameCallback === 'function') {
      const timer = setTimeout(resolve, 150);
      v.requestVideoFrameCallback(() => { clearTimeout(timer); resolve(); });
    } else setTimeout(resolve, 40);
  });
}

async function inferVideo(url) {
  const v = document.createElement('video');
  v.src = url; v.muted = true; v.playsInline = true; v.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      v.onloadedmetadata = resolve;
      v.onerror = () => reject(new Error('video load failed'));
    });
    await v.play();
    const frames = [];
    const start = performance.now();
    const maxMs = Math.min(6000, (v.duration || 4) * 1000);
    while (!v.ended && performance.now() - start < maxMs) {
      await waitVideoFrame(v);
      const f = captureFrameFrom(v);
      if (f) frames.push(f);
    }
    v.pause();
    if (frames.length < MVIT_FRAMES) throw new Error(`only ${frames.length} frames`);
    const idx = [];
    for (let i = 0; i < MVIT_FRAMES; i++) idx.push(Math.round((i * (frames.length - 1)) / (MVIT_FRAMES - 1)));
    return await inferMViTFrames(idx.map((i) => frames[i]));
  } finally {
    v.pause(); v.removeAttribute('src'); v.load();
  }
}

function activeModelReady() {
  return state.source === 'mvit' ? state.mvitReady : Boolean(state.model);
}

function updateModelUI() {
  const bits = [];
  if (state.mvitReady) bits.push('MViT 1001 класс · test top-1 58.35%');
  if (state.model) bits.push(`centroids ${state.model.classes.length} классов`);
  if (bits.length) {
    $('model-status').textContent = `Модель: ${bits.join(' · ')}`;
  } else {
    $('model-status').innerHTML =
      'Модель жестов ещё не загружена.<br><span class="muted">MViT: 140 МБ; centroids: обучите <code>slovo-centroids.json</code>.</span>';
  }
  $('model-info').textContent = state.mvitReady ? 'MViT: ONNX Runtime Web, 16 кадров 224×224' : (state.model ? 'centroids: компактная landmark-модель' : 'Модель: нет');
  $('eval-info').textContent = state.model?.eval
    ? `Centroids: train ${(state.model.eval.trainTop1 * 100).toFixed(1)}% · test ${(state.model.eval.testTop1 * 100).toFixed(1)}% (${state.model.eval.testSamples} клипов)`
    : (state.mvitReady ? 'MViT: top-1 58.35% на официальном test Slovo' : '');
}

function renderResult(result) {
  if (!result) {
    wordEl.textContent = '—';
    candidatesEl.textContent = activeModelReady() ? 'пока нет уверенного распознавания' : 'Сначала загрузите MViT или обучите centroids';
    confidenceBar.style.width = '0%';
    $('btn-commit').disabled = true;
    return;
  }
  const skip = result.label === 'no_event' || result.label === '---';
  wordEl.textContent = skip ? 'нет жеста' : result.label;
  $('btn-commit').disabled = skip;
  confidenceBar.style.width = `${Math.max(2, Math.round(result.confidence * 100))}%`;
  const mvit = result.rawConfidence !== undefined;
  candidatesEl.textContent = result.top.map((x, i) => `${i + 1}. ${x.label} · ${mvit ? (x.score * 100).toFixed(2) + '%' : x.score.toFixed(2)}`).join('   ');
}

function commitWord(label) {
  if (!label || label === 'no_event' || label === '---') return;
  textEl.value += (textEl.value && !/\s$/.test(textEl.value) ? ' ' : '') + label;
  state.lastCommitted = label;
  state.stableCount = 0;
  state.blockedUntil = performance.now() + COOLDOWN_MS;
}

function autoCommit(result) {
  if (!result || result.label === 'no_event' || result.confidence < (result.rawConfidence !== undefined ? 0.2 : 0.35)) return;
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
      hintEl.textContent = activeModelReady() ? 'жест виден · держите ~1 с' : 'камера работает, но модель не обучена';
      if (state.source === 'mvit' && state.mvitReady && hands.length) {
        state.mvitFrameCounter += 1;
        if (state.mvitFrameCounter % 4 === 0) {
          const frame = captureMViTFrame();
          if (frame) {
            state.rgbQueue.push(frame);
            if (state.rgbQueue.length >= MVIT_FRAMES && !state.mvitBusy) runMViT();
          }
        }
      } else if (state.source === 'centroids' && state.model && state.features.length >= LEN && now - state.lastInfer >= INFER_MS) {
        state.lastInfer = now;
        const feature = sequenceFeature(state.features.slice(-LEN));
        const res = classifyCentroids(feature);
        state.result = res;
        renderResult(res);
        if ($('auto-commit').checked) autoCommit(res);
      }
    } else {
      state.features = [];
      state.stableCount = 0;
      if (activeModelReady()) hintEl.textContent = 'покажите жест в кадре';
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

async function initCentroids() {
  try {
    const res = await fetch(MODEL_URL, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const model = await res.json();
    if (!model.centroids?.length || !model.mean || !model.std) throw new Error('неверный формат модели');
    state.model = model;
    updateModelUI();
    renderResult(null);
  } catch (err) {
    state.modelError = err;
    console.warn('[slovo] centroids', err.message);
    updateModelUI();
    renderResult(null);
  }
}

async function initMViT() {
  $('model-status').textContent = 'MViT: загрузка 140 МБ…';
  try {
    const ort = await import('/signs/vendor/onnx/ort.min.mjs');
    ort.env.wasm.wasmPaths = '/signs/vendor/onnx/';
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create(MVIT_URL, { executionProviders: ['wasm'] });
    const data = await fetch('/signs/db/rsl-signs.json').then((r) => r.json());
    state.ort = ort;
    state.mvit = session;
    state.mvitClasses = data.signs.map((s) => s.text).concat(['---']);
    state.mvitReady = true;
    updateModelUI();
    renderResult(null);
  } catch (err) {
    console.error('[slovo] mvit load', err);
    state.mvitStatus = err.message;
    updateModelUI();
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

async function initDictionary() {
  try {
    const data = await fetch('/signs/db/rsl-signs.json').then((r) => r.json());
    state.words = data.signs || [];
    $('dict-count').textContent = `(${state.words.length})`;
    renderDictionary('');
  } catch (err) {
    console.warn('[slovo] dictionary', err);
    $('dict-list').textContent = 'Словарь не загрузился';
  }
}

function renderDictionary(query) {
  const q = query.trim().toLowerCase();
  const list = state.words.filter((w) => !q || w.text.toLowerCase().includes(q)).slice(0, 120);
  $('dict-list').innerHTML = '';
  for (const w of list) {
    const b = document.createElement('button');
    b.className = 'dict-item';
    b.type = 'button';
    b.textContent = w.text;
    b.title = `класс ${w.id}`;
    b.addEventListener('click', () => {
      textEl.value += (textEl.value && !/\s$/.test(textEl.value) ? ' ' : '') + w.text;
    });
    $('dict-list').appendChild(b);
  }
  if (!list.length) $('dict-list').textContent = 'Ничего не найдено';
}

function bind() {
  $('btn-camera').addEventListener('click', initCamera);
  $('btn-commit').addEventListener('click', () => {
    if (state.result) commitWord(state.result.label);
  });
  $('btn-space').addEventListener('click', () => { textEl.value += ' '; });
  $('btn-backspace').addEventListener('click', () => { textEl.value = textEl.value.slice(0, -1); });
  $('btn-clear').addEventListener('click', () => { textEl.value = ''; });
  $('dict-search').addEventListener('input', (e) => renderDictionary(e.target.value));
  $('import-video').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const url = URL.createObjectURL(file);
    hintEl.textContent = 'проверяю видео…';
    try {
      const res = await inferVideo(url);
      state.result = res;
      renderResult(res);
      hintEl.textContent = `видео: ${res.label} · ${(res.confidence * 100).toFixed(0)}%`;
    } catch (err) {
      console.error('[slovo] import video', err);
      hintEl.textContent = `видео не обработалось: ${err.message}`;
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  $('model-select').addEventListener('change', (e) => {
    state.source = e.target.value;
    state.features = [];
    state.rgbQueue = [];
    state.result = null;
    state.stableCount = 0;
    renderResult(null);
    updateModelUI();
  });
}

async function boot() {
  bind();
  renderResult(null);
  await initDictionary();
  initCentroids();
  initMViT();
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
  get mvitReady() { return state.mvitReady; },
  inferVideo: (url) => inferVideo(url),
  testMViT: async () => {
    if (!state.mvit || !state.ort) return null;
    const n = 3 * MVIT_FRAMES * MODEL_SIZE * MODEL_SIZE;
    const out = await state.mvit.run({ input: new state.ort.Tensor('float32', new Float32Array(n), [1, 1, 3, MVIT_FRAMES, MODEL_SIZE, MODEL_SIZE]) });
    return { shape: out.output.dims, len: out.output.data.length };
  },
  get result() { return state.result; },
  get features() { return state.features.length; },
  classify: (frames) => {
    const f = sequenceFeature(frames.map((x) => x instanceof Float32Array ? x : frameFeature(x)));
    return f ? classify(f) : null;
  },
};

boot();
