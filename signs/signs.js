/**
 * Дактиль РЖЯ — страница обучения/распознавания.
 * Запись образцов → нормализованные landmarks → DTW/kNN → текст.
 */

import { FilesetResolver, HandLandmarker } from '/app/vendor/mediapipe/vision_bundle.mjs';
import {
  DACTYL_LETTERS,
  NO_SIGN,
  FEATURE_SIZE,
  normalizeLandmarks,
  classify,
  makeSample,
  serializeDataset,
  parseDataset,
  datasetStats,
  subsampleFrames,
} from './engine.js';

const STORAGE_KEY = 'tabletype.dactyl.v1';
const MAX_SAMPLES_PER_LETTER = 8;
const RECORD_MS = 1200;
const FRAME_MS = 33;
const BUFFER_FRAMES = 30;
const MODEL_SIZE = 224;
const MODEL_FRAMES = 8;
const MODEL_MEAN = [123.675, 116.28, 103.53];
const MODEL_STD = [58.395, 57.12, 57.375];

const HAND_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 4],
  [0, 5], [5, 6], [6, 7], [7, 8],
  [0, 9], [9, 10], [10, 11], [11, 12],
  [0, 13], [13, 14], [14, 15], [15, 16],
  [0, 17], [17, 18], [18, 19], [19, 20],
  [5, 9], [9, 13], [13, 17],
];

const state = {
  dataset: loadDataset(),
  selected: 'А',
  ready: false,
  camera: false,
  videoStream: null,
  landmarker: null,
  lastDetect: 0,
  detecting: false,
  hand: false,
  features: null,
  buffer: [],
  lastClassify: 0,
  stableLabel: null,
  stableCount: 0,
  lastResult: null,
  armed: true,
  lastCommitted: null,
  blockedUntil: 0,
  recording: null,
  importing: false,
  recognizing: true,
  source: 'auto',
  modelReady: false,
  modelStatus: '',
  ort: null,
  bukvaSession: null,
  dactylClasses: [],
  rgbQueue: [],
  modelFrameCounter: 0,
  modelBusy: false,
  modelStableLabel: null,
  modelStableCount: 0,
  modelArmed: true,
  lastModelCommitted: null,
  modelResult: null,
  modelCanvas: null,
  modelCtx: null,
  lastSeenAt: 0,
  missingFrames: 0,
};

const $ = (id) => document.getElementById(id);
const video = $('video');
const overlay = $('overlay');
const ctx = overlay.getContext('2d');
const statusEl = $('status');
const countdownEl = $('countdown');
const hintEl = $('hint');
const recognizedEl = $('recognized');
const candidatesEl = $('candidates');
const confidenceBar = $('confidence-bar');
const textEl = $('text');
const letterGrid = $('letter-grid');

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

function setStatus(text, kind = '') {
  statusEl.textContent = text;
  statusEl.className = `status ${kind}`.trim();
}

function loadDataset() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? parseDataset(raw) : { version: 1, samples: [] };
  } catch (err) {
    console.warn('[dactyl] dataset load', err);
    return { version: 1, samples: [] };
  }
}

function saveDataset() {
  try {
    localStorage.setItem(STORAGE_KEY, serializeDataset(state.dataset));
  } catch (err) {
    console.warn('[dactyl] dataset save', err);
    hintEl.textContent = 'Не удалось сохранить датасет (localStorage переполнен). Экспортируйте его.';
  }
}

function datasetCounts() {
  return datasetStats(state.dataset).counts;
}

function renderLetters() {
  const counts = datasetCounts();
  letterGrid.innerHTML = '';
  for (const letter of DACTYL_LETTERS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `letter${letter === state.selected ? ' active' : ''}`;
    btn.innerHTML = `${letter}<span class="count">${counts[letter] || 0}</span>`;
    btn.addEventListener('click', () => {
      state.selected = letter;
      renderLetters();
      updateTrainingUI();
    });
    letterGrid.appendChild(btn);
  }
}

function updateTrainingUI() {
  const counts = datasetCounts();
  $('selected-letter').textContent = state.selected;
  $('sample-count').textContent = counts[state.selected] || 0;
  $('no-sign-count').textContent = counts[NO_SIGN] || 0;
  $('btn-delete').disabled = !(state.dataset.samples || []).some((s) => s.label === state.selected);
  renderDatasetStats();
}

function renderDatasetStats() {
  const stats = datasetStats(state.dataset);
  const nonEmpty = Object.entries(stats.counts).filter(([, n]) => n > 0);
  const letterCount = nonEmpty.filter(([l]) => l !== NO_SIGN).length;
  $('dataset-stats').innerHTML = nonEmpty.length
    ? `Всего образцов: <b>${stats.total}</b> · букв: <b>${letterCount}</b> / ${DACTYL_LETTERS.length} · «нет жеста»: <b>${stats.counts[NO_SIGN] || 0}</b><br>` +
      nonEmpty.map(([l, n]) => `${l === NO_SIGN ? 'нет жеста' : l}: ${n}`).join(' · ')
    : 'Датасет пуст. Запишите образцы во вкладке «Обучение».';
  $('btn-export').disabled = stats.total === 0;
  $('btn-clear-dataset').disabled = stats.total === 0;
}

async function initModel() {
  setStatus('модель…');
  const fileset = await FilesetResolver.forVisionTasks('/app/vendor/mediapipe/wasm');
  const options = {
    baseOptions: {
      modelAssetPath: '/app/vendor/models/hand_landmarker.task',
      delegate: 'GPU',
    },
    runningMode: 'VIDEO',
    numHands: 1,
  };
  try {
    state.landmarker = await HandLandmarker.createFromOptions(fileset, options);
  } catch (err) {
    console.warn('[dactyl] GPU delegate failed, CPU', err);
    options.baseOptions.delegate = 'CPU';
    state.landmarker = await HandLandmarker.createFromOptions(fileset, options);
  }
  state.ready = true;
  setStatus('модель готова', 'ok');
}

async function initCamera() {
  if (state.videoStream) return;
  $('cam-info').textContent = 'запрашиваю камеру…';
  try {
    state.videoStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
      audio: false,
    });
    video.srcObject = state.videoStream;
    await video.play();
    state.camera = true;
    $('cam-info').textContent = `${video.videoWidth}×${video.videoHeight}`;
    $('btn-camera').textContent = 'камера включена';
    hintEl.textContent = 'Покажите руку в кадре';
    setStatus('камера + модель', 'ok');
  } catch (err) {
    console.error('[dactyl] camera', err);
    $('cam-info').textContent = 'нет доступа к камере';
    setStatus('нет камеры', 'err');
    hintEl.textContent = 'Разрешите камеру в браузере (localhost) и нажмите «включить камеру»';
  }
}

function resizeCanvas() {
  overlay.width = video.videoWidth || 1280;
  overlay.height = video.videoHeight || 720;
}

function drawHand(landmarks) {
  ctx.clearRect(0, 0, overlay.width, overlay.height);
  if (!landmarks) return;
  const w = overlay.width;
  const h = overlay.height;
  const pts = landmarks.map((p) => [p.x * w, p.y * h]);
  ctx.lineWidth = Math.max(2, w / 500);
  ctx.strokeStyle = 'rgba(34, 211, 238, 0.9)';
  ctx.fillStyle = 'rgba(251, 191, 36, 0.95)';
  for (const [a, b] of HAND_CONNECTIONS) {
    ctx.beginPath();
    ctx.moveTo(pts[a][0], pts[a][1]);
    ctx.lineTo(pts[b][0], pts[b][1]);
    ctx.stroke();
  }
  for (const [x, y] of pts) {
    ctx.beginPath();
    ctx.arc(x, y, Math.max(2.5, w / 420), 0, Math.PI * 2);
    ctx.fill();
  }
}

function activeSource() {
  if (state.source === 'bukva') return 'bukva';
  if (state.source === 'dtw') return 'dtw';
  return state.dataset.samples.length ? 'dtw' : 'bukva';
}

function modelUsable() {
  return state.modelReady && Boolean(state.bukvaSession) && Boolean(state.ort);
}

function captureModelFrame() {
  if (!state.modelCanvas) {
    state.modelCanvas = document.createElement('canvas');
    state.modelCanvas.width = MODEL_SIZE;
    state.modelCanvas.height = MODEL_SIZE;
    state.modelCtx = state.modelCanvas.getContext('2d', { willReadFrequently: true });
  }
  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) return null;
  const scale = Math.min(MODEL_SIZE / w, MODEL_SIZE / h);
  const dw = Math.round(w * scale);
  const dh = Math.round(h * scale);
  const dx = Math.round((MODEL_SIZE - dw) / 2);
  const dy = Math.round((MODEL_SIZE - dh) / 2);
  state.modelCtx.fillStyle = 'rgb(114,114,114)';
  state.modelCtx.fillRect(0, 0, MODEL_SIZE, MODEL_SIZE);
  state.modelCtx.drawImage(video, dx, dy, dw, dh);
  return state.modelCtx.getImageData(0, 0, MODEL_SIZE, MODEL_SIZE).data;
}

function softmax(logits) {
  const max = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(v - max));
  const sum = exps.reduce((a, b) => a + b, 0) || 1;
  return exps.map((v) => v / sum);
}

async function runBukvaModel() {
  if (!modelUsable() || state.modelBusy || state.rgbQueue.length < MODEL_FRAMES) return;
  const frames = state.rgbQueue.splice(0, MODEL_FRAMES);
  state.modelBusy = true;
  try {
    const plane = MODEL_SIZE * MODEL_SIZE;
    const input = new Float32Array(MODEL_FRAMES * 3 * plane);
    for (let t = 0; t < MODEL_FRAMES; t++) {
      const data = frames[t];
      for (let p = 0; p < plane; p++) {
        const o = p * 4;
        for (let c = 0; c < 3; c++) {
          input[t * 3 * plane + c * plane + p] = (data[o + c] - MODEL_MEAN[c]) / MODEL_STD[c];
        }
      }
    }
    const tensor = new state.ort.Tensor('float32', input, [1, MODEL_FRAMES, 3, MODEL_SIZE, MODEL_SIZE]);
    const out = await state.bukvaSession.run({ input: tensor });
    const logits = Array.from(out.output.data);
    const probs = softmax(logits);
    const classes = state.dactylClasses.length ? state.dactylClasses : [];
    const ranking = probs
      .map((p, i) => ({ label: classes[i]?.label || String(i), probability: p }))
      .sort((a, b) => b.probability - a.probability);
    const best = ranking[0];
    state.modelResult = {
      label: best.label,
      confidence: best.probability,
      ranking: ranking.slice(0, 3),
      at: performance.now(),
    };
    renderModelResult();
    if (activeSource() === 'bukva') maybeAutoCommitModel();
  } catch (err) {
    console.error('[dactyl] bukva infer', err);
    state.modelStatus = `Bukva: ошибка инференса`;
    $('pretrained').textContent = state.modelStatus;
  } finally {
    state.modelBusy = false;
  }
}

function maybeAutoCommitModel() {
  const res = state.modelResult;
  if (!res || !res.label || res.label === NO_SIGN || res.confidence < 0.3) return;
  if (state.lastModelCommitted && res.label !== state.lastModelCommitted) state.modelArmed = true;
  if (!state.modelArmed) return;
  if (res.label === state.modelStableLabel) state.modelStableCount += 1;
  else {
    state.modelStableLabel = res.label;
    state.modelStableCount = 1;
  }
  const now = performance.now();
  if (state.modelStableCount >= 2 && now >= state.blockedUntil) {
    commitLetter(res.label);
    state.lastModelCommitted = res.label;
    state.modelArmed = false;
    state.modelStableCount = 0;
    state.modelStableLabel = null;
    state.rgbQueue = [];
  }
}

function renderModelResult() {
  const el = $('pretrained');
  if (!el) return;
  if (!state.modelResult) {
    el.textContent = state.modelStatus || (modelUsable() ? 'Bukva: готова' : 'Bukva: загрузка…');
    return;
  }
  const r = state.modelResult;
  const pct = (r.confidence * 100).toFixed(0);
  el.innerHTML = `Bukva: <b>${r.label}</b> · ${pct}%` +
    (r.ranking.length > 1
      ? ` <span class="muted">(${r.ranking.slice(1).map((x) => `${x.label} ${(x.probability * 100).toFixed(0)}%`).join(' · ')})</span>`
      : '');
  if (activeSource() === 'bukva') {
    recognizedEl.textContent = r.label === NO_SIGN ? 'нет жеста' : r.label;
    const p = Math.round(r.confidence * 100);
    confidenceBar.style.width = `${Math.max(2, Math.min(100, p))}%`;
    $('btn-commit').disabled = !r.label || r.label === NO_SIGN;
    candidatesEl.textContent = r.ranking.map((x, i) => `${i + 1}. ${x.label} · ${(x.probability * 100).toFixed(0)}%`).join('   ');
  }
}

function handleResult(result, now) {
  const hasHand = Boolean(result?.landmarks?.length);
  state.hand = hasHand;
  state.missingFrames = hasHand ? 0 : state.missingFrames + 1;
  if (!hasHand) {
    state.features = null;
    drawHand(null);
    if (state.missingFrames > 6) {
      state.buffer = [];
      state.stableCount = 0;
      state.stableLabel = null;
      state.armed = true;
      state.modelStableCount = 0;
      state.modelStableLabel = null;
      state.modelArmed = true;
    }
    return;
  }
  const landmarks = result.landmarks[0];
  const handedness = result.handednesses?.[0]?.[0]?.categoryName || 'Right';
  const features = normalizeLandmarks(landmarks, handedness);
  state.features = features;
  state.lastSeenAt = now;
  drawHand(landmarks);

  if (state.recording?.phase === 'capture' && features) {
    state.recording.frames.push(features);
    const wrist = landmarks[0];
    const mcp = landmarks[9];
    const scale = Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y);
    state.recording.quality.push({
      scale,
      cx: (wrist.x + mcp.x) / 2,
      cy: (wrist.y + mcp.y) / 2,
    });
    if (now - state.recording.startedAt >= RECORD_MS) finishRecording();
    return;
  }

  if (!state.recognizing || !state.dataset.samples.length || state.recording || activeSource() !== 'dtw') return;
  state.buffer.push(features);
  if (state.buffer.length > BUFFER_FRAMES) state.buffer.shift();
  if (now - state.lastClassify < 220) return;
  state.lastClassify = now;
  const res = classify(state.dataset, state.buffer, { maxFrames: 16, maxPerLabel: 6 });
  state.lastResult = res;
  renderRecognition(res);
  if (!res.label) return;
  if (res.label === state.stableLabel) state.stableCount += 1;
  else { state.stableLabel = res.label; state.stableCount = 1; }
  if (state.lastCommitted && res.label !== state.lastCommitted) state.armed = true;
  if (!state.armed || now < state.blockedUntil) return;
  if (res.label !== NO_SIGN && state.stableCount >= 3 && res.confidence >= 0.18) {
    commitLetter(res.label, res.confidence);
  }
}

function renderRecognition(res) {
  if (!res.label || res.label === NO_SIGN) {
    recognizedEl.textContent = res.label === NO_SIGN ? 'нет жеста' : '—';
    $('btn-commit').disabled = true;
    candidatesEl.textContent = res.label === NO_SIGN ? 'распознан класс «нет жеста»' : 'пока нет уверенного распознавания';
    confidenceBar.style.width = '0%';
    return;
  }
  recognizedEl.textContent = res.label;
  $('btn-commit').disabled = !res.label;
  const pct = Math.round(res.confidence * 100);
  confidenceBar.style.width = `${Math.max(2, pct)}%`;
  candidatesEl.textContent = res.ranking
    .map((r, i) => `${i + 1}. ${r.label} · ${r.distance.toFixed(2)}`)
    .join('   ');
}

function commitLetter(label) {
  if (!label || label === NO_SIGN) return;
  const t = performance.now();
  textEl.value += label;
  state.lastCommitted = label;
  state.armed = false;
  state.blockedUntil = t + 1200;
  state.buffer = [];
  state.stableCount = 0;
  state.stableLabel = null;
  hintEl.textContent = `введено: ${label}`;
}

async function startRecording(labelArg = null) {
  if (!state.ready || !state.camera) {
    hintEl.textContent = 'Сначала дождитесь камеры и модели';
    return;
  }
  if (state.recording) return;
  const label = labelArg || state.selected;
  $('btn-record').disabled = true;
  $('btn-record-none').disabled = true;
  state.recording = { label, phase: 'countdown', frames: [], quality: [], startedAt: 0 };
  countdownEl.hidden = false;
  for (let n = 3; n >= 1; n--) {
    countdownEl.textContent = n;
    await sleep(650);
  }
  countdownEl.hidden = true;
  hintEl.textContent = label === NO_SIGN ? 'показывайте «нет жеста»…' : 'показывайте букву…';
  state.recording.phase = 'capture';
  state.recording.startedAt = performance.now();
  state.recording.frames = [];
  state.buffer = [];
  state.stableCount = 0;
}

function finishRecording() {
  const rec = state.recording;
  if (!rec) return;
  state.recording = null;
  $('btn-record').disabled = false;
  $('btn-record-none').disabled = false;
  const frames = rec.frames.filter(Boolean);
  const labelText = rec.label === NO_SIGN ? 'нет жеста' : `«${rec.label}»`;
  if (frames.length < 5) {
    hintEl.textContent = `${labelText}: рука почти не видна, образец не записан`;
    return;
  }
  const q = rec.quality || [];
  const med = (arr) => {
    const a = [...arr].sort((x, y) => x - y);
    return a[Math.floor(a.length / 2)] || 0;
  };
  const scale = med(q.map((x) => x.scale));
  const cx = q.reduce((s, x) => s + x.cx, 0) / Math.max(1, q.length);
  const cy = q.reduce((s, x) => s + x.cy, 0) / Math.max(1, q.length);
  if (scale < 0.045) {
    hintEl.textContent = `${labelText}: рука слишком далеко от камеры — поднесите ближе`;
    return;
  }
  if (cx < 0.08 || cx > 0.92 || cy < 0.08 || cy > 0.92) {
    hintEl.textContent = `${labelText}: рука у края кадра — сдвиньте к центру`;
    return;
  }
  const sample = makeSample(rec.label, frames, { maxFrames: 16 });
  const same = state.dataset.samples.filter((s) => s.label === rec.label);
  if (same.length >= MAX_SAMPLES_PER_LETTER) {
    const oldest = state.dataset.samples.indexOf(same[0]);
    state.dataset.samples.splice(oldest, 1);
  }
  state.dataset.samples.push(sample);
  saveDataset();
  renderLetters();
  updateTrainingUI();
  const doneWord = rec.label === NO_SIGN ? 'записан' : 'записана';
  hintEl.textContent = `${labelText} ${doneWord} (${frames.length} кадров, масштаб ${scale.toFixed(2)}). Образцов: ${datasetCounts()[rec.label]}`;
}

async function waitVideoFrame(video) {
  if (typeof video.requestVideoFrameCallback === 'function') {
    await new Promise((resolve) => {
      const timer = setTimeout(resolve, 120);
      video.requestVideoFrameCallback(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  } else {
    await sleep(40);
  }
}

async function importOneVideo(file, label) {
  const url = URL.createObjectURL(file);
  const v = document.createElement('video');
  v.src = url;
  v.muted = true;
  v.playsInline = true;
  v.preload = 'auto';
  try {
    await new Promise((resolve, reject) => {
      v.onloadedmetadata = resolve;
      v.onerror = () => reject(new Error('не удалось прочитать видео'));
    });
    await v.play();
    const frames = [];
    const quality = [];
    const started = performance.now();
    const maxMs = Math.min(4000, (v.duration || 3) * 1000);
    while (!v.ended && performance.now() - started < maxMs) {
      await waitVideoFrame(v);
      const result = state.landmarker.detectForVideo(v, performance.now());
      if (result?.landmarks?.[0]) {
        const landmarks = result.landmarks[0];
        const handedness = result.handednesses?.[0]?.[0]?.categoryName || 'Right';
        const f = normalizeLandmarks(landmarks, handedness);
        if (f) {
          frames.push(f);
          const wrist = landmarks[0];
          const mcp = landmarks[9];
          quality.push({
            scale: Math.hypot(mcp.x - wrist.x, mcp.y - wrist.y),
            cx: (wrist.x + mcp.x) / 2,
            cy: (wrist.y + mcp.y) / 2,
          });
        }
      }
    }
    v.pause();
    if (frames.length < 5) throw new Error('рука почти не найдена в видео');
    const sample = makeSample(label, frames, { maxFrames: 16 });
    const same = state.dataset.samples.filter((s) => s.label === label);
    if (same.length >= MAX_SAMPLES_PER_LETTER) {
      state.dataset.samples.splice(state.dataset.samples.indexOf(same[0]), 1);
    }
    state.dataset.samples.push(sample);
    saveDataset();
    const scale = quality.length
      ? [...quality].sort((a, b) => a.scale - b.scale)[Math.floor(quality.length / 2)].scale
      : 0;
    return { frames: frames.length, scale };
  } finally {
    v.pause();
    v.removeAttribute('src');
    v.load();
    URL.revokeObjectURL(url);
  }
}

async function importVideos(files) {
  if (!state.landmarker) {
    hintEl.textContent = 'Модель ещё не загрузилась';
    return;
  }
  const label = state.selected;
  state.importing = true;
  $('btn-record').disabled = true;
  $('btn-record-none').disabled = true;
  let done = 0;
  let failed = 0;
  try {
    for (const file of files) {
      hintEl.textContent = `импорт видео ${done + failed + 1}/${files.length}: ${file.name}`;
      try {
        const r = await importOneVideo(file, label);
        done += 1;
        hintEl.textContent = `«${label}»: видео ${done}/${files.length}, кадров ${r.frames}`;
      } catch (err) {
        failed += 1;
        console.warn('[dactyl] import video', file.name, err);
      }
    }
    renderLetters();
    updateTrainingUI();
    hintEl.textContent = `импорт «${label}»: добавлено ${done}, не удалось ${failed}`;
  } finally {
    state.importing = false;
    $('btn-record').disabled = false;
    $('btn-record-none').disabled = false;
  }
}

function removeLastSample() {
  const label = state.selected;
  const idx = state.dataset.samples.map((s) => s.label).lastIndexOf(label);
  if (idx >= 0) {
    state.dataset.samples.splice(idx, 1);
    saveDataset();
    renderLetters();
    updateTrainingUI();
    hintEl.textContent = `последний образец «${label}» удалён`;
  }
}

function exportDataset() {
  const blob = new Blob([serializeDataset(state.dataset)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `rsl-dactyl-dataset-${Date.now()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 6000);
}

function importDataset(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const ds = parseDataset(String(reader.result));
      if (!ds.samples.length) throw new Error('нет образцов');
      if (!confirm(`Заменить текущий датасет? В файле образцов: ${ds.samples.length}.`)) return;
      state.dataset = ds;
      saveDataset();
      renderLetters();
      updateTrainingUI();
      hintEl.textContent = `импортировано образцов: ${ds.samples.length}`;
    } catch (err) {
      hintEl.textContent = `Не удалось импортировать: ${err.message}`;
    }
  };
  reader.readAsText(file);
}

function evaluateDataset() {
  const samples = state.dataset.samples || [];
  if (samples.length < 4) {
    $('eval-result').textContent = 'Для оценки нужно хотя бы 4 образца (лучше по 3–5 на букву).';
    return;
  }
  let ok = 0;
  const confusion = {};
  for (let i = 0; i < samples.length; i++) {
    const target = samples[i];
    const others = samples.filter((_, j) => j !== i);
    const res = classify({ samples: others }, target.frames, { maxFrames: 16, maxPerLabel: 6 });
    if (res.label === target.label) ok += 1;
    else {
      const key = `${target.label === NO_SIGN ? 'нет жеста' : target.label}→${res.label === NO_SIGN ? 'нет жеста' : res.label || '—'}`;
      confusion[key] = (confusion[key] || 0) + 1;
    }
  }
  const acc = (ok / samples.length) * 100;
  const top = Object.entries(confusion).sort((a, b) => b[1] - a[1]).slice(0, 6);
  $('eval-result').innerHTML =
    `LOO-точность базы: <b>${acc.toFixed(1)}%</b> (${ok}/${samples.length}).<br>` +
    (top.length ? `Частые путаницы: ${top.map(([k, n]) => `${k} ×${n}`).join(' · ')}` : 'Ошибок в LOO нет.');
}

function setTab(name) {
  for (const tab of document.querySelectorAll('.tab')) tab.classList.toggle('active', tab.dataset.tab === name);
  for (const panel of document.querySelectorAll('.tab-panel')) panel.hidden = panel.id !== `tab-${name}`;
}

function bindUi() {
  $('btn-camera').addEventListener('click', initCamera);
  $('btn-record').addEventListener('click', () => startRecording());
  $('import-videos').addEventListener('change', (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    if (files.length) importVideos(files);
  });
  $('btn-record-none').addEventListener('click', () => startRecording(NO_SIGN));
  $('btn-delete').addEventListener('click', removeLastSample);
  $('btn-commit').addEventListener('click', () => {
    const label = activeSource() === 'bukva' ? state.modelResult?.label : state.lastResult?.label;
    if (label) commitLetter(label);
  });
  $('btn-space').addEventListener('click', () => { textEl.value += ' '; });
  $('btn-backspace').addEventListener('click', () => { textEl.value = textEl.value.slice(0, -1); });
  $('btn-clear').addEventListener('click', () => { textEl.value = ''; });
  $('btn-toggle-rec').addEventListener('click', (e) => {
    state.recognizing = !state.recognizing;
    e.currentTarget.textContent = state.recognizing ? 'пауза распознавания' : 'продолжить распознавание';
    hintEl.textContent = state.recognizing ? 'распознавание включено' : 'распознавание на паузе';
  });
  $('btn-export').addEventListener('click', exportDataset);
  $('btn-evaluate').addEventListener('click', evaluateDataset);
  $('source-select').addEventListener('change', (e) => {
    state.source = e.target.value;
    state.buffer = [];
    state.rgbQueue = [];
    state.modelResult = null;
    state.modelStableCount = 0;
    state.modelStableLabel = null;
    state.modelArmed = true;
    recognizedEl.textContent = '—';
    confidenceBar.style.width = '0%';
    $('btn-commit').disabled = true;
    renderModelResult();
  });
  $('import-file').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) importDataset(file);
    e.target.value = '';
  });
  $('btn-clear-dataset').addEventListener('click', () => {
    if (!confirm('Удалить все образцы? Экспортируйте датасет, если он нужен.')) return;
    state.dataset = { version: 1, samples: [] };
    saveDataset();
    renderLetters();
    updateTrainingUI();
    hintEl.textContent = 'датасет очищен';
  });
  for (const tab of document.querySelectorAll('.tab')) {
    tab.addEventListener('click', () => setTab(tab.dataset.tab));
  }
}

async function frameLoop(now) {
  requestAnimationFrame(frameLoop);
  if (!state.ready || state.importing || !state.camera || state.detecting || video.readyState < 2) return;
  if (now - state.lastDetect < FRAME_MS) return;
  state.lastDetect = now;
  state.detecting = true;
  try {
    if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) resizeCanvas();
    const result = state.landmarker.detectForVideo(video, now);
    handleResult(result, now);
    if (state.hand && modelUsable() && !state.recording && !state.importing && activeSource() === 'bukva') {
      state.modelFrameCounter += 1;
      if (state.modelFrameCounter % 2 === 0) {
        const frame = captureModelFrame();
        if (frame) {
          state.rgbQueue.push(frame);
          if (state.rgbQueue.length >= MODEL_FRAMES && !state.modelBusy) runBukvaModel();
        }
      }
    }
  } catch (err) {
    console.error('[dactyl] detect', err);
  } finally {
    state.detecting = false;
  }
}

async function initBukva() {
  const el = $('pretrained');
  state.modelStatus = 'Bukva: загрузка…';
  if (el) el.textContent = state.modelStatus;
  try {
    const ort = await import('/signs/vendor/onnx/ort.min.mjs');
    ort.env.wasm.wasmPaths = '/signs/vendor/onnx/';
    ort.env.wasm.numThreads = 1;
    const session = await ort.InferenceSession.create('/signs/db/models/bukva-mobilenetv2-tsm.onnx', {
      executionProviders: ['wasm'],
    });
    state.ort = ort;
    state.bukvaSession = session;
    state.modelReady = true;
    state.modelStatus = 'Bukva: готова (33 буквы)';
    renderModelResult();
  } catch (err) {
    console.error('[dactyl] bukva load', err);
    state.modelStatus = `Bukva: не загрузилась (${err.message})`;
    if (el) el.textContent = state.modelStatus;
  }
}

async function loadDbInfo() {
  try {
    const [sources, dactyl, signs] = await Promise.all([
      fetch('/signs/db/sources.json').then((r) => r.json()),
      fetch('/signs/db/dactyl.json').then((r) => r.json()),
      fetch('/signs/db/rsl-signs.json').then((r) => r.json()),
    ]);
    state.dactylClasses = dactyl.classes || [];
    const model = dactyl.model;
    $('db-info').innerHTML =
      `База: <b>${dactyl.letters.length}</b> буквы дактиля (Bukva) · ` +
      `<b>${signs.count}</b> классов Slovo (${signs.dactylCount} буквы + ${signs.signCount} жестов) · ` +
      `модель Bukva: <b>${(model.top1 * 100).toFixed(1)}%</b> top-1, ${(model.sizeBytes ? (model.sizeBytes / 1048576).toFixed(1) : '9.1')} МБ ONNX` +
      `<br><span class="muted">лицензии: ${sources.datasets.map((d) => d.name + ' ' + d.license).join(' · ')}</span>`;
  } catch (err) {
    console.warn('[dactyl] db info', err);
    $('db-info').textContent = 'Локальная база: signs/db (не загрузилась)';
  }
}

async function boot() {
  renderLetters();
  loadDbInfo();
  renderModelResult();
  updateTrainingUI();
  bindUi();
  setTab('train');
  try {
    await initModel();
    initBukva();
    await initCamera();
  } catch (err) {
    console.error('[dactyl] boot', err);
    setStatus('ошибка загрузки', 'err');
    hintEl.textContent = `Не удалось загрузить модель: ${err.message}`;
  }
  requestAnimationFrame(frameLoop);
}

window.__signs = {
  get dataset() { return state.dataset; },
  get ready() { return state.ready; },
  get camera() { return state.camera; },
  get modelReady() { return state.modelReady; },
  get modelResult() { return state.modelResult; },
  testModel: async () => {
    if (!state.bukvaSession || !state.ort) return null;
    const n = MODEL_FRAMES * 3 * MODEL_SIZE * MODEL_SIZE;
    const input = new Float32Array(n);
    const out = await state.bukvaSession.run({ input: new state.ort.Tensor('float32', input, [1, MODEL_FRAMES, 3, MODEL_SIZE, MODEL_SIZE]) });
    return { shape: out.output.dims, len: out.output.data.length };
  },
  classify: (frames) => classify(state.dataset, frames, { maxFrames: 16, maxPerLabel: 6 }),
  evaluate: () => evaluateDataset(),
  normalizeLandmarks,
  addSyntheticSample: (label, frames) => {
    const sample = makeSample(label, frames, { maxFrames: 16 });
    state.dataset.samples.push(sample);
    saveDataset();
    renderLetters();
    updateTrainingUI();
    return sample;
  },
  clear: () => { state.dataset = { version: 1, samples: [] }; saveDataset(); renderLetters(); updateTrainingUI(); },
  engine: { DACTYL_LETTERS, FEATURE_SIZE, subsampleFrames },
};

boot();
