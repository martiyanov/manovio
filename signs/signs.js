/**
 * Дактиль РЖЯ — страница обучения/распознавания.
 * Запись образцов → нормализованные landmarks → DTW/kNN → текст.
 */

import { FilesetResolver, HandLandmarker } from '/app/vendor/mediapipe/vision_bundle.mjs';
import {
  DACTYL_LETTERS,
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
  recognizing: true,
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
  $('btn-delete').disabled = !(state.dataset.samples || []).some((s) => s.label === state.selected);
  renderDatasetStats();
}

function renderDatasetStats() {
  const stats = datasetStats(state.dataset);
  const nonEmpty = Object.entries(stats.counts).filter(([, n]) => n > 0);
  $('dataset-stats').innerHTML = nonEmpty.length
    ? `Всего образцов: <b>${stats.total}</b><br>Букв с образцами: <b>${nonEmpty.length}</b> / ${DACTYL_LETTERS.length}<br>` +
      nonEmpty.map(([l, n]) => `${l}: ${n}`).join(' · ')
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
    if (now - state.recording.startedAt >= RECORD_MS) finishRecording();
    return;
  }

  if (!state.recognizing || !state.dataset.samples.length || state.recording) return;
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
  if (state.stableCount >= 3 && res.confidence >= 0.18) {
    commitLetter(res.label, res.confidence);
  }
}

function renderRecognition(res) {
  if (!res.label) {
    recognizedEl.textContent = '—';
    $('btn-commit').disabled = true;
    candidatesEl.textContent = 'пока нет уверенного распознавания';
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

async function startRecording() {
  if (!state.ready || !state.camera) {
    hintEl.textContent = 'Сначала дождитесь камеры и модели';
    return;
  }
  if (state.recording) return;
  const label = state.selected;
  const btn = $('btn-record');
  btn.disabled = true;
  state.recording = { label, phase: 'countdown', frames: [], startedAt: 0 };
  countdownEl.hidden = false;
  for (let n = 3; n >= 1; n--) {
    countdownEl.textContent = n;
    await sleep(650);
  }
  countdownEl.hidden = true;
  hintEl.textContent = 'показывайте букву…';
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
  const frames = rec.frames.filter(Boolean);
  if (frames.length < 5) {
    hintEl.textContent = `«${rec.label}»: рука почти не видна, образец не записан`;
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
  hintEl.textContent = `«${rec.label}» записана (${frames.length} кадров). Образцов: ${datasetCounts()[rec.label]}`;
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

function setTab(name) {
  for (const tab of document.querySelectorAll('.tab')) tab.classList.toggle('active', tab.dataset.tab === name);
  for (const panel of document.querySelectorAll('.tab-panel')) panel.hidden = panel.id !== `tab-${name}`;
}

function bindUi() {
  $('btn-camera').addEventListener('click', initCamera);
  $('btn-record').addEventListener('click', startRecording);
  $('btn-delete').addEventListener('click', removeLastSample);
  $('btn-commit').addEventListener('click', () => {
    if (state.lastResult?.label) commitLetter(state.lastResult.label);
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
  if (!state.ready || !state.camera || state.detecting || video.readyState < 2) return;
  if (now - state.lastDetect < FRAME_MS) return;
  state.lastDetect = now;
  state.detecting = true;
  try {
    if (overlay.width !== video.videoWidth || overlay.height !== video.videoHeight) resizeCanvas();
    const result = state.landmarker.detectForVideo(video, now);
    handleResult(result, now);
  } catch (err) {
    console.error('[dactyl] detect', err);
  } finally {
    state.detecting = false;
  }
}

async function loadDbInfo() {
  try {
    const [sources, dactyl, signs] = await Promise.all([
      fetch('/signs/db/sources.json').then((r) => r.json()),
      fetch('/signs/db/dactyl.json').then((r) => r.json()),
      fetch('/signs/db/rsl-signs.json').then((r) => r.json()),
    ]);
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
  updateTrainingUI();
  bindUi();
  setTab('train');
  try {
    await initModel();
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
  classify: (frames) => classify(state.dataset, frames, { maxFrames: 16, maxPerLabel: 6 }),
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
