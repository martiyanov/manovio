/**
 * TableType — клавиатура без клавиатуры.
 *
 * Главный модуль: камера -> MediaPipe HandLandmarker -> анализ рук ->
 * режимы ввода (аккорды / сетка) -> текст -> отрисовка.
 *
 * Всё считается локально в браузере, кадры никуда не отправляются.
 */

import { FilesetResolver, HandLandmarker } from './vendor/mediapipe/vision_bundle.mjs';
import { HandAnalyzer, HandPresenceBuffer } from './engine/pipeline.js';
import { ChordDecoder, bitsFromHands, codeFromBits, parseCode, NEUTRAL_CODE } from './engine/chord.js';
import { LANG_MAPS, validateMap, tokenLabel } from './engine/maps.js';
import { TextEngine } from './engine/text.js';
import { TapDetector, DwellSelector } from './engine/tap.js';
import { buildGrid, hitTest, fitGridRectFromHands, DEFAULT_GRID_RECT } from './engine/layout.js';
import { SplitKeyboard, QwertyResolver } from './engine/qwerty.js';
import { CalibrationWizard } from './engine/calibration.js';
import { MouseMode } from './engine/mouse.js';
import { MouseBridge } from './ui/mouse.js';
import { ClickSound } from './ui/sound.js';
import { normalizeOrientation, videoTransform, overlayTransform, ORIENTATION_LABELS } from './engine/orientation.js';
import { SHEET, homographyFromQuad, applyHomography, invertHomography, projectSheetKeys, sheetCellFor, sheetMetrics } from './engine/sheet.js';
import { personalCellFor, personalCells, personalCellsBySide } from './engine/personal.js';
import { detectSheetMarkers } from './engine/sheet-detect.js';
import { demoFrames } from './engine/synth.js';
import { drawOverlay, syncCanvas } from './ui/overlay.js';
import { Panels } from './ui/panels.js';
import { renderCheatSheet } from './ui/cheat.js';

const $ = (id) => document.getElementById(id);
const STORAGE_KEY = 'tabletype.settings.v1';

const DEFAULT_SETTINGS = {
  mode: 'qwerty',
  lang: 'ru',
  holdMs: 120,
  chordMode: 'neutral',
  enterThreshold: 0.62,
  exitThreshold: 0.45,
  swapHands: false,
  showSkeleton: true,
  gridDwellMs: 320,
  tapEnabled: true,
  tapSensitivity: 1.25,
  gridRect: { ...DEFAULT_GRID_RECT },
  // QWERTY: переезд клавиатуры только после стольких мс неподвижности кисти.
  qwertyRelocateMs: 3000,
  qwertyComboMs: 80,
  cameraId: '',
  qwertyProfile: null,
  sheetMap: null,
  personalLayout: null,
  tapCount: 0,
  lastTap: null,
  mouseEnabled: false,
  mouseSens: 400,
  mouseInvertX: false,
  mouseInvertY: false,
  soundEnabled: true,
  soundVolume: 0.6,
  soundPreset: 'typewriter',
  soundMiss: true,
  orientation: 'mirror',
  settingsVersion: 2,
};

const video = $('video');
const overlay = $('overlay');
const stage = $('stage');
const panels = new Panels(document);

const state = {
  settings: null,
  mode: 'chord',
  lang: 'ru',
  maps: null,
  text: new TextEngine(''),
  analyzer: null,
  presence: null,
  decoder: null,
  tap: new TapDetector(),
  dwell: new DwellSelector(),
  grid: buildGrid(DEFAULT_GRID_RECT, 'ru'),
  qwerty: null,
  qwertyResolver: null,
  qwertyStatus: null,
  lastResult: null,
  wizard: null,
  wizardView: null,
  wizardMessage: '',
  calibrationReport: null,
  sheetPicking: null,
  sheetMetrics: null,
  personalLayout: null,
  raisedNoticeAt: 0,
  cameraDevices: [],
  mouse: new MouseMode(),
  mouseBridge: new MouseBridge(),
  sound: new ClickSound(),
  hands: { Left: null, Right: null },
  pointer: null,
  hoverCell: null,
  dwellProgress: 0,
  chordCode: NEUTRAL_CODE,
  pendingCode: null,
  chordProgress: 0,
  armed: true,
  effects: [],
  lastTokens: [],
  pressedCellId: null,
  pressedAt: 0,
  gridLastFire: null,
  aspect: 16 / 9,
  fps: 0,
  fpsFrames: 0,
  fpsStart: performance.now(),
  lastPanelAt: 0,
  lastVideoTime: -1,
  lastDetectAt: 0,
  swapWarningShown: false,
  recording: null,
  lastRecording: null,
  demo: false,
  demoFrames: [],
  demoIdx: 0,
  demoStart: 0,
  demoDoneAt: 0,
  now: 0,
};

let landmarker = null;
let cameraReady = false;
let mediaStream = null;
let rafId = 0;

// ---------------------------------------------------------------------------
// настройки и раскладки
// ---------------------------------------------------------------------------

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function loadSettings() {
  let stored = {};
  try {
    stored = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    stored = {};
  }
  const merged = { ...DEFAULT_SETTINGS, ...stored, gridRect: { ...DEFAULT_GRID_RECT, ...(stored.gridRect || {}) } };
  const storedVersion = Number(stored.settingsVersion) || 1;
  if (!['qwerty', 'grid', 'chord'].includes(merged.mode)) merged.mode = 'qwerty';
  // Миграция: до v2 основным режимом был аккордный — переводим на QWERTY.
  if (storedVersion < 2) merged.mode = 'qwerty';
  merged.settingsVersion = 2;
  if (!['ru', 'en'].includes(merged.lang)) merged.lang = 'ru';
  if (!['neutral', 'direct'].includes(merged.chordMode)) merged.chordMode = 'neutral';
  merged.holdMs = clampNumber(merged.holdMs, 60, 300, 120);
  merged.enterThreshold = clampNumber(merged.enterThreshold, 0.45, 0.9, 0.62);
  merged.exitThreshold = clampNumber(merged.exitThreshold, 0.25, 0.75, 0.45);
  merged.gridDwellMs = clampNumber(merged.gridDwellMs, 120, 900, 320);
  merged.tapSensitivity = clampNumber(merged.tapSensitivity, 0.4, 2.5, 1);
  merged.qwertyRelocateMs = clampNumber(merged.qwertyRelocateMs, 1000, 6000, 3000);
  merged.qwertyComboMs = clampNumber(merged.qwertyComboMs, 40, 150, 80);
  merged.cameraId = typeof merged.cameraId === 'string' ? merged.cameraId : '';
  merged.qwertyProfile = merged.qwertyProfile && typeof merged.qwertyProfile === 'object' ? merged.qwertyProfile : null;
  if (merged.qwertyProfile && merged.qwertyProfile.version !== 4) merged.qwertyProfile = null;
  if (!Array.isArray(merged.sheetMap) || merged.sheetMap.length !== 9 || !merged.sheetMap.every(Number.isFinite)) {
    merged.sheetMap = null;
  }
  merged.personalLayout = merged.personalLayout && typeof merged.personalLayout === 'object' && merged.personalLayout.keys ? merged.personalLayout : null;
  merged.mouseEnabled = Boolean(merged.mouseEnabled);
  merged.mouseSens = clampNumber(merged.mouseSens, 100, 1500, 400);
  merged.mouseInvertX = Boolean(merged.mouseInvertX);
  merged.mouseInvertY = Boolean(merged.mouseInvertY);
  merged.soundEnabled = Boolean(merged.soundEnabled);
  merged.soundVolume = clampNumber(merged.soundVolume, 0, 1, 0.6);
  if (!['typewriter', 'mechanical', 'soft'].includes(merged.soundPreset)) merged.soundPreset = 'typewriter';
  merged.soundMiss = Boolean(merged.soundMiss);
  merged.orientation = normalizeOrientation(merged.orientation);
  merged.swapHands = Boolean(merged.swapHands);
  merged.showSkeleton = Boolean(merged.showSkeleton);
  merged.tapEnabled = Boolean(merged.tapEnabled);
  const r = merged.gridRect;
  merged.gridRect = {
    x: clampNumber(r.x, 0, 0.98, 0.06),
    y: clampNumber(r.y, 0, 0.98, 0.54),
    w: clampNumber(r.w, 0.2, 0.98, 0.88),
    h: clampNumber(r.h, 0.15, 0.98, 0.42),
  };
  return merged;
}

function saveSettings() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state.settings));
  } catch {
    /* приватный режим — не критично */
  }
}

function loadMaps() {
  const maps = { ru: LANG_MAPS.ru, en: LANG_MAPS.en };
  for (const lang of ['ru', 'en']) {
    try {
      const raw = localStorage.getItem(`tabletype.map.${lang}`);
      if (!raw) continue;
      const obj = JSON.parse(raw);
      if (validateMap(obj).ok) maps[lang] = obj;
    } catch {
      /* битый JSON — остаётся встроенная */
    }
  }
  return maps;
}

const getMap = () => state.maps[state.lang] || LANG_MAPS.ru;

function createEngine() {
  const s = state.settings;
  state.analyzer = new HandAnalyzer({
    swapHandedness: s.swapHands,
    enterThreshold: s.enterThreshold,
    exitThreshold: s.exitThreshold,
  });
  state.presence = new HandPresenceBuffer({ graceMs: 220 });
  state.decoder = new ChordDecoder({ holdMs: s.holdMs, mode: s.chordMode });
  state.tap.setSensitivity(s.tapSensitivity);
  state.dwell.setDwellMs(s.gridDwellMs);
  state.grid = buildGrid(s.gridRect, state.lang);
  state.qwerty = new SplitKeyboard({ relocateMs: s.qwertyRelocateMs });
  state.qwertyResolver = new QwertyResolver(state.qwerty, { windowMs: s.qwertyComboMs });
  state.qwertyStatus = state.qwerty.status();
  if (s.qwertyProfile) {
    state.qwerty.setCalibration(s.qwertyProfile);
    state.tap.applyTuning(s.qwertyProfile.tuning);
  }
  // Личная раскладка по сетке хранит свои пороги тапа; применяем их после
  // профиля кисти, иначе после перезагрузки настройки теряются.
  if (s.personalLayout?.tuning) state.tap.applyTuning(s.personalLayout.tuning);
  state.mouse.sens = s.mouseSens;
  state.mouse.invertX = s.mouseInvertX;
  state.mouse.invertY = s.mouseInvertY;
  state.sound.setEnabled(s.soundEnabled);
  state.sound.setVolume(s.soundVolume);
  state.sound.setPreset(s.soundPreset);
  state.sound.setMissEnabled(s.soundMiss);
}

function syncSettingsUI() {
  const s = state.settings;
  $('set-hold').value = s.holdMs;
  $('out-hold').textContent = String(s.holdMs);
  $('set-chord-mode').value = s.chordMode;
  $('set-enter').value = s.enterThreshold;
  $('out-enter').textContent = s.enterThreshold.toFixed(2);
  $('set-exit').value = s.exitThreshold;
  $('out-exit').textContent = s.exitThreshold.toFixed(2);
  $('set-swap').checked = s.swapHands;
  $('set-skeleton').checked = s.showSkeleton;
  $('set-dwell').value = s.gridDwellMs;
  $('out-dwell').textContent = String(s.gridDwellMs);
  $('set-tap').checked = s.tapEnabled;
  $('set-tap-sens').value = s.tapSensitivity;
  $('out-tap').textContent = s.tapSensitivity.toFixed(1);
  $('set-mouse').checked = s.mouseEnabled;
  $('set-mouse-sens').value = s.mouseSens;
  $('out-mouse-sens').textContent = String(Math.round(s.mouseSens));
  $('set-mouse-invx').checked = s.mouseInvertX;
  $('set-mouse-invy').checked = s.mouseInvertY;
  $('set-sound').checked = s.soundEnabled;
  $('set-sound-preset').value = s.soundPreset;
  $('set-sound-vol').value = s.soundVolume;
  $('out-sound-vol').textContent = Number(s.soundVolume).toFixed(2);
  $('set-sound-miss').checked = s.soundMiss;
  $('orient-select').value = s.orientation;
  updateSheetUI();
  $('set-qwerty-relocate').value = s.qwertyRelocateMs / 1000;
  $('out-qwerty-relocate').textContent = (s.qwertyRelocateMs / 1000).toFixed(1);
  $('set-qwerty-combo').value = s.qwertyComboMs;
  $('out-qwerty-combo').textContent = String(s.qwertyComboMs);
  for (const dim of ['x', 'y', 'w', 'h']) $(`set-rect-${dim}`).value = s.gridRect[dim];
}

function syncRectSliders() {
  for (const dim of ['x', 'y', 'w', 'h']) $(`set-rect-${dim}`).value = state.settings.gridRect[dim];
}

// ---------------------------------------------------------------------------
// режимы и язык
// ---------------------------------------------------------------------------

function setMode(mode) {
  if (state.demo) stopDemo();
  state.mode = ['qwerty', 'grid', 'chord'].includes(mode) ? mode : 'qwerty';
  state.settings.mode = state.mode;
  state.decoder.reset();
  state.dwell.reset();
  state.tap.reset();
  state.qwertyResolver?.reset();
  state.pendingCode = null;
  state.chordProgress = 0;
  state.armed = true;
  state.hoverCell = null;
  state.dwellProgress = 0;
  state.pointer = null;
  state.pressedCellId = null;
  panels.setMode(state.mode);
  updateCalibrateButton();
  if (state.mode === 'grid') state.grid = buildGrid(state.settings.gridRect, state.lang);
  if (state.mode === 'qwerty') {
    panels.setLast(
      [],
      state.qwerty?.ready
        ? 'QWERTY: клавиши — сектора под пальцами. Тапнул — напечатал. Рывок рукой клавиатуру не двигает.'
        : 'QWERTY: положите руки ладонями к камере и нажмите «калибровать QWERTY».',
    );
  }
  saveSettings();
}

function setLang(lang) {
  state.lang = lang === 'en' ? 'en' : 'ru';
  state.settings.lang = state.lang;
  panels.setLang(state.lang);
  state.grid = buildGrid(state.settings.gridRect, state.lang);
  state.decoder.reset();
  saveSettings();
}

function toggleLang() {
  setLang(state.lang === 'ru' ? 'en' : 'ru');
}

// ---------------------------------------------------------------------------
// всплывающие эффекты и текст
// ---------------------------------------------------------------------------

function addEffect(label, x, y, kind = 'ok') {
  state.effects.push({ label, x, y, kind, t: state.now || performance.now() });
  if (state.effects.length > 16) state.effects.splice(0, state.effects.length - 16);
}

function fireTokens(tokens, tMs, meta = {}) {
  const plain = [];
  let switched = false;
  for (const token of tokens || []) {
    if (token === 'lang') {
      toggleLang();
      switched = true;
      continue;
    }
    plain.push(token);
  }
  const applied = state.text.apply(plain, { now: tMs });
  if (applied.changed) panels.setText(state.text.text, state.text.stats());

  state.lastTokens = tokens;
  panels.setLast(
    tokens,
    meta.code ? `код ${meta.code}` : meta.source === 'tap' ? 'тап' : meta.source === 'dwell' ? 'задержка' : 'кнопка',
  );
  panels.bumpFired();
  state.sound.play(meta.kind === 'combo' ? 'combo' : 'key');

  const label = (tokens || []).map((t) => tokenLabel(t)).join('');
  const point = meta.point || { x: 0.5, y: 0.3 };
  addEffect(label || '…', point.x, point.y, 'ok');

  if (state.recording) recordEvent(tMs, tokens, meta);
  if (switched) state.grid = buildGrid(state.settings.gridRect, state.lang);
}

function fireToken(token, tMs, meta = {}) {
  if (!token) return;
  fireTokens([token], tMs, meta);
}

function activateCode(code, tMs) {
  // Двурукий аккорд нельзя печатать, если вторая рука реально пропала:
  // иначе он выродится в другую (однорукую) букву. Короткие пропадания
  // уже сглажены HandPresenceBuffer, здесь ловим долгие.
  const bits = parseCode(code);
  if (bits) {
    const side = (s) => ['thumb', 'index', 'middle', 'ring', 'pinky'].some((f) => bits[s][f]);
    if ((side('L') && !state.hands.Left) || (side('R') && !state.hands.Right)) {
      addEffect('нет руки', 0.5, 0.3, 'error');
      return;
    }
  }
  const tokens = getMap()[code];
  if (!tokens) {
    addEffect('нет действия', 0.5, 0.3, 'error');
    return;
  }
  fireTokens(tokens, tMs, { source: 'chord', code, point: { x: 0.5, y: 0.3 } });
}

// ---------------------------------------------------------------------------
// обработка кадра: аккорды и сетка
// ---------------------------------------------------------------------------

function processDetection(result, tMs, aspect) {
  if (aspect > 0) state.aspect = aspect;
  state.fpsFrames++;
  const fpsDt = tMs - state.fpsStart;
  if (fpsDt >= 900) {
    state.fps = (state.fpsFrames * 1000) / fpsDt;
    state.fpsFrames = 0;
    state.fpsStart = tMs;
  }

  state.lastResult = result;
  const analyzed = state.analyzer.analyze(result, tMs, { aspect });
  const hands = state.presence.update(analyzed.hands, tMs);
  state.hands = hands;
  state.now = tMs;

  if (state.mode === 'chord') processChord(hands, tMs);
  else if (state.mode === 'qwerty') processQwerty(hands, tMs);
  else processGrid(hands, tMs);

  if (state.recording) recordFrame(tMs);
}

function processChord(hands, tMs) {
  const bits = bitsFromHands(hands);
  const res = state.decoder.push(bits, tMs);
  state.chordCode = codeFromBits(bits);
  state.pendingCode = res.pending;
  state.chordProgress = res.progress;
  state.armed = res.armed;
  for (const ev of res.events) activateCode(ev.code, ev.tMs);
}

// Насколько должен быть выпрямлен указательный/средний палец, чтобы
// считаться «указующим». Иначе лежащая на столе согнутая рука сама
// наводит курсор и печатает после dwell.
const POINTER_MIN_EXTENSION = 0.5;
// Одна и та же клетка не должна срабатывать дважды подряд (tap + dwell).
const GRID_DEDUPE_MS = 450;

function gridCanFire(cell, tMs) {
  const last = state.gridLastFire;
  return !(last && last.cellId === cell.id && tMs - last.t < GRID_DEDUPE_MS);
}

function processGrid(hands, tMs) {
  state.pointer = pickPointer(hands);
  const cell = state.pointer ? hitTest(state.grid, state.pointer) : null;
  state.hoverCell = cell;

  const dwellRes = state.dwell.update(cell ? cell.id : null, tMs);
  state.dwellProgress = dwellRes.progress;
  if (dwellRes.fired && cell && gridCanFire(cell, tMs)) {
    state.gridLastFire = { cellId: cell.id, t: tMs };
    fireToken(cell.token, tMs, { source: 'dwell', cell, point: cellCenter(cell) });
  }

  if (state.settings.tapEnabled) {
    const taps = state.tap.update(hands, tMs);
    for (const tap of taps) {
      const hit = hitTest(state.grid, { x: tap.x, y: tap.y });
      const hand = hands[tap.hand];
      const pointing = hand ? Math.max(hand.extension.index ?? 0, hand.extension.middle ?? 0) : 0;
      if (!hit) {
        addEffect('мимо', tap.x, tap.y, 'error');
        state.sound.play('miss');
        continue;
      }
      if (pointing < POINTER_MIN_EXTENSION) continue;
      if (!gridCanFire(hit, tMs)) continue;
      state.gridLastFire = { cellId: hit.id, t: tMs };
      fireToken(hit.token, tMs, { source: 'tap', cell: hit, point: { x: tap.x, y: tap.y } });
    }
  }
}

// ---------------------------------------------------------------------------
// QWERTY-режим: сектора под пальцами, тапы, комбо, 3-секундная стабильность
// ---------------------------------------------------------------------------

function mouseHands(hands) {
  const out = [];
  for (const role of ['Left', 'Right']) {
    const hand = hands?.[role];
    if (!hand) continue;
    const fingers = {};
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
      const tip = hand.tips?.[f];
      if (!tip) continue;
      const m = hand.fingers?.[f];
      fingers[f] = { tip, tipSpeed: m?.tipSpeed ?? 0, speed: m?.tipSpeed ?? 0 };
    }
    out.push({
      side: role === 'Left' ? 'L' : 'R',
      center: { x: hand.palm.x, y: hand.palm.y },
      size: Math.max(1e-3, hand.handScale),
      fingers,
    });
  }
  return out;
}

function updateMouseBadge() {
  const badge = $('mouse-badge');
  if (badge) badge.hidden = !state.mouse.active;
  const status = $('mouse-status');
  if (status) {
    status.textContent = state.mouseBridge.status + (state.mouse.active ? ' · мышь включена' : '');
  }
}

function sheetActive() {
  return Array.isArray(state.settings.sheetMap) && state.settings.sheetMap.length === 9;
}

/** Экранные координаты (0..1) -> внутренние display-координаты оверлея. */
function screenToDisplay(x, y) {
  switch (state.settings.orientation) {
    case 'normal': return { x: 1 - x, y };
    case 'flipY': return { x: 1 - x, y: 1 - y };
    case 'rot180': return { x, y: 1 - y };
    default: return { x, y };
  }
}

function personalActive() {
  return sheetActive() && Boolean(state.personalLayout?.keys && Object.keys(state.personalLayout.keys).length);
}

function personalKb() {
  const map = state.settings.sheetMap;
  const layout = state.personalLayout;
  if (!map || !layout) return null;
  return { cellFor: (ev) => personalCellFor(layout, map, ev) };
}

function sheetTemplateFromHands() {
  const kb = state.qwerty;
  const map = state.settings.sheetMap;
  if (!kb || !kb.ready || !map) return null;
  const inv = invertHomography(map);
  if (!inv) return null;
  const out = {};
  const sectors = kb.sectors();
  for (const c of sectors.columns) {
    const mm = applyHomography(inv, c.center);
    out[c.id] = { x: mm.x, y: mm.y };
  }
  for (const t of sectors.thumbs) {
    const mm = applyHomography(inv, t.center);
    out[`${t.side}:thumb:${t.slot}`] = { x: mm.x, y: mm.y };
  }
  return out;
}

function sheetPointOf(tap) {
  const map = state.settings.sheetMap;
  if (!map) return null;
  const inv = invertHomography(map);
  if (!inv) return null;
  return applyHomography(inv, { x: tap.x, y: tap.y });
}

function updateSheetUI() {
  const status = $('sheet-status');
  if (status) {
    if (sheetActive()) {
      const m = state.sheetMetrics || sheetMetrics(state.settings.sheetMap);
      const pxmm = ((m.pxPerMmX + m.pxPerMmY) / 2) * (overlay.width || 1280);
      const n = state.personalLayout?.keys ? Object.keys(state.personalLayout.keys).length : 0;
      status.textContent = n
        ? `лист привязан · раскладка: ${n} клавиш · ${pxmm.toFixed(1)} px/мм · наклон ${m.skewDeg.toFixed(1)}°`
        : `лист привязан · раскладка не обучена · ${pxmm.toFixed(1)} px/мм · наклон ${m.skewDeg.toFixed(1)}°`;
    } else {
      status.textContent = 'лист не привязан';
    }
  }
  const detect = $('btn-sheet-detect');
  if (detect) detect.hidden = !state.sheetPicking;
  const sheetBtn = $('btn-sheet');
  if (sheetBtn) sheetBtn.textContent = state.sheetPicking ? 'лист: отмена' : 'лист';
}

function applySheet(map, source = 'вручную') {
  if (!Array.isArray(map) || map.length !== 9 || !map.every(Number.isFinite)) return false;
  state.settings.sheetMap = map;
  state.sheetMetrics = sheetMetrics(map);
  state.sheetPicking = null;
  saveSettings();
  updateSheetUI();
  const m = state.sheetMetrics;
  const n = state.personalLayout?.keys ? Object.keys(state.personalLayout.keys).length : 0;
  panels.setLast([], n
    ? `лист привязан (${source}): раскладка ${n} клавиш, ${((m.pxPerMmX + m.pxPerMmY) / 2 * (overlay.width || 1280)).toFixed(1)} px/мм`
    : `лист привязан (${source}): нажмите «мастер калибровки», чтобы показать клавиши на сетке`);
  addEffect('ЛИСТ', 0.5, 0.22, 'ok');
  return true;
}

function detectSheetFromVideo() {
  const v = $('video');
  if (!v || !v.videoWidth) return false;
  try {
    const w = 320;
    const h = Math.max(180, Math.round((320 * v.videoHeight) / v.videoWidth));
    const cv = document.createElement('canvas');
    cv.width = w;
    cv.height = h;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(v, 0, 0, w, h);
    const data = ctx.getImageData(0, 0, w, h).data;
    const gray = new Uint8Array(w * h);
    for (let i = 0; i < gray.length; i++) {
      gray[i] = (data[i * 4] * 0.299 + data[i * 4 + 1] * 0.587 + data[i * 4 + 2] * 0.114) | 0;
    }
    const found = detectSheetMarkers(gray, w, h);
    if (!found || found.length !== 4) return false;
    // сырой кадр -> display (x зеркалится)
    const display = found.map((p) => ({ x: 1 - p.x, y: p.y }));
    const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
    const map = homographyFromQuad(src, display);
    if (!map) return false;
    // остаточная ошибка: предсказанные маркеры должны совпасть с найденными
    let err = 0;
    for (let i = 0; i < 4; i++) {
      const p = applyHomography(map, src[i]);
      err += Math.hypot(p.x - display[i].x, p.y - display[i].y);
    }
    if (err / 4 > 0.04) return false;
    return applySheet(map, 'авто');
  } catch (err) {
    console.warn('[TableType] sheet detect', err);
    return false;
  }
}

function startSheetPicking() {
  if (state.demo) stopDemo();
  if (state.mode !== 'qwerty') setMode('qwerty');
  if (state.wizard) {
    state.wizard.cancel();
    state.wizard = null;
    state.wizardView = null;
  }
  state.sheetPicking = { points: [] };
  updateSheetUI();
  panels.hideBanner();
  panels.setLast([], 'привязка листа: нажмите 4 чёрных маркера по углам (1→2→3→4) или «найти маркеры»');
  detectSheetFromVideo();
}

function cancelSheetPicking() {
  state.sheetPicking = null;
  updateSheetUI();
  panels.setLast([], 'привязка листа отменена');
}

function pickSheetPoint(point) {
  if (!state.sheetPicking) return;
  state.sheetPicking.points.push(point);
  addEffect(String(state.sheetPicking.points.length), point.x, point.y, 'ok');
  if (state.sheetPicking.points.length < 4) {
    panels.setLast([], `маркер ${state.sheetPicking.points.length}/4 — нажмите следующий`);
    return;
  }
  const src = SHEET.markers.map((m) => ({ x: m.x, y: m.y }));
  const map = homographyFromQuad(src, state.sheetPicking.points);
  if (!map || !applySheet(map, 'по кликам')) {
    state.sheetPicking = null;
    updateSheetUI();
    panels.showBanner('Не удалось привязать лист', 'Проверьте порядок маркеров: 1 — верхний левый, 2 — верхний правый, 3 — нижний правый, 4 — нижний левый.');
  }
}

function sheetView() {
  if (!sheetActive()) return null;
  const map = state.settings.sheetMap;
  const metrics = state.sheetMetrics || sheetMetrics(map);
  const hot = new Set();

  if (personalActive() && !state.wizard?.captureMode) {
    const split = personalCellsBySide(state.personalLayout);
    const cells = [...split.L, ...split.R];
    const keys = cells.map((cell) => ({
      ...cell,
      corners: cell.points.map((p) => applyHomography(map, p)),
      center: applyHomography(map, { x: cell.x, y: cell.y }),
    }));
    for (const role of ['Left', 'Right']) {
      const hand = state.hands?.[role];
      if (!hand) continue;
      for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
        const tip = hand.tips?.[finger];
        if (!tip) continue;
        const cell = personalCellFor(state.personalLayout, map, { x: tip.x, y: tip.y, finger, hand: role });
        if (cell) hot.add(cell.colId);
      }
    }
    return { personal: true, keys, hot, metrics };
  }

  // Пока раскладка не обучена — рисуем координатную сетку и уже показанные точки.
  const g = SHEET.grid;
  const lines = [];
  for (let i = 0; i <= g.cols; i++) {
    lines.push([
      applyHomography(map, { x: g.x0 + i * g.stepMm, y: g.y0 }),
      applyHomography(map, { x: g.x0 + i * g.stepMm, y: g.y0 + g.rows * g.stepMm }),
    ]);
  }
  for (let i = 0; i <= g.rows; i++) {
    lines.push([
      applyHomography(map, { x: g.x0, y: g.y0 + i * g.stepMm }),
      applyHomography(map, { x: g.x0 + g.cols * g.stepMm, y: g.y0 + i * g.stepMm }),
    ]);
  }
  const points = (state.wizard?.capturePoints || []).map((p) => ({
    ...p,
    display: applyHomography(map, { x: p.x, y: p.y }),
  }));
  const preview = (state.wizard?.capturePreview || []).map((p) => ({
    ...p,
    display: applyHomography(map, { x: p.x, y: p.y }),
  }));
  let template = [];
  if (state.wizard?.template?.length) {
    const layout = { keys: Object.fromEntries(state.wizard.template.map((t) => [t.id, t])) };
    const split = personalCellsBySide(layout);
    template = [...split.L, ...split.R].map((cell) => ({
      ...cell,
      corners: cell.points.map((p) => applyHomography(map, p)),
      center: applyHomography(map, { x: cell.x, y: cell.y }),
    }));
  }
  let pendingArea = null;
  const pending = state.wizard?.pending;
  if (pending) {
    const radius = Math.max(10, (pending.spread || 0) + 7);
    const pts = [];
    for (let i = 0; i < 40; i++) {
      const a = (i / 40) * Math.PI * 2;
      pts.push(applyHomography(map, { x: pending.x + Math.cos(a) * radius, y: pending.y + Math.sin(a) * radius }));
    }
    pendingArea = {
      points: pts,
      center: applyHomography(map, { x: pending.x, y: pending.y }),
      label: pending.target.label,
    };
  }
  return { grid: true, lines, points, preview, template, pendingArea, hot, metrics };
}

function saveCalibrationReport(report) {
  state.calibrationReport = report || null;
  try {
    if (report) localStorage.setItem('tabletype.calibrationReport', JSON.stringify(report));
  } catch (err) {
    console.warn('[TableType] calibration report save', err);
  }
  updateCalibrationReportUI();
}

function loadCalibrationReport() {
  try {
    const raw = localStorage.getItem('tabletype.calibrationReport');
    if (raw) state.calibrationReport = JSON.parse(raw);
  } catch (err) {
    state.calibrationReport = null;
  }
  updateCalibrationReportUI();
}

function updateCalibrationReportUI() {
  const btn = $('btn-calib-report');
  if (btn) btn.hidden = !state.calibrationReport;
  const status = $('calib-report-status');
  if (status) {
    const s = state.calibrationReport?.summary;
    status.textContent = s
      ? `диагностика: ${s.ok}/${s.total} ок, пропущено ${s.skipped}, ошибок ${s.failed}`
      : 'диагностики пока нет';
  }
}

function downloadCalibrationReport() {
  const report = state.calibrationReport;
  if (!report) return;
  const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tabletype-calibration-${Date.now()}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 6000);
}

function handleWizardDone(profile) {
  const report = state.wizard?.report || null;
  if (profile.personal) {
    state.personalLayout = profile;
    state.settings.personalLayout = profile;
    state.tap.applyTuning(profile.tuning);
    saveSettings();
    if (report) saveCalibrationReport(report);
    state.wizard = null;
    state.wizardView = null;
    state.wizardMessage = '';
    state.qwertyResolver.reset();
    state.tap.reset();
    updateWizardButtons();
    updateCalibrateButton();
    updateSheetUI();
    const s = profile.diagnostics || {};
    panels.setLast([], `раскладка по сетке сохранена: ${profile.verified ?? 0}/${s.total ?? 0} клавиш, пропущено ${profile.skipped ?? 0}, ошибок ${profile.failed ?? 0}`);
    addEffect('РАСКЛАДКА OK', 0.5, 0.22, 'ok');
    return;
  }
  if (profile.sheetMode) {
    // Проверка печатного листа: геометрию клавиш не трогаем (она задана
    // гомографией листа), применяем только пороги тап-детектора.
    state.tap.applyTuning(profile.tuning);
    if (report) saveCalibrationReport(report);
    state.wizard = null;
    state.wizardView = null;
    state.wizardMessage = '';
    state.qwertyResolver.reset();
    state.tap.reset();
    updateWizardButtons();
    updateCalibrateButton();
    const s = profile.diagnostics || {};
    panels.setLast([], `проверка листа: ${profile.verified ?? 0}/${s.total ?? 0} клавиш, пропущено ${profile.skipped ?? 0}, ошибок ${profile.failed ?? 0}`);
    addEffect('ЛИСТ OK', 0.5, 0.22, 'ok');
    return;
  }
  state.qwerty.setCalibration(profile);
  state.tap.applyTuning(profile.tuning);
  state.settings.qwertyProfile = profile;
  saveSettings();
  if (report) saveCalibrationReport(report);
  state.wizard = null;
  state.wizardView = null;
  state.wizardMessage = '';
  state.qwertyResolver.reset();
  state.tap.reset();
  updateWizardButtons();
  updateCalibrateButton();
  const tuned = profile.tuning ? 'пороги подстроены' : 'пороги базовые';
  const s = profile.diagnostics || {};
  panels.setLast([], `калибровка сохранена: ${profile.verified ?? 0}/${s.total ?? 0} клавиш, пропущено ${profile.skipped ?? 0}, ошибок ${profile.failed ?? 0}, ${tuned}`);
  addEffect('CAL OK', 0.5, 0.22, 'ok');
}

function processQwerty(hands, tMs) {
  const kb = state.qwerty;
  kb.aspect = state.aspect;
  const sheet = sheetActive();
  const personal = personalActive();
  if (sheet) state.qwertyResolver.kb = personal ? personalKb() : null;

  // Мастер калибровки: в это время тапы идут в мастер, а не в текст.
  if (state.wizard) {
    const taps = state.tap.update(hands, tMs);
    const res = state.wizard.update(hands, taps, tMs);
    state.wizardMessage = res.message || '';
    state.wizardView = res.done ? null : state.wizard.view(tMs);
    updateWizardButtons();
    updateCalibrateButton();
    if (res.done) handleWizardDone(res.profile);
    return;
  }

  kb.track(hands, tMs);
  state.qwertyStatus = kb.status(tMs);

  // Руки подняты (как в фазе 2 калибровки) — тапы не печатаем.
  if (kb.isRaised(hands)) {
    if (tMs - state.raisedNoticeAt > 1500) {
      state.raisedNoticeAt = tMs;
      addEffect('руки подняты', 0.5, 0.22, 'error');
      panels.setLast([], 'руки подняты над столом — положите их на стол, чтобы печатать');
    }
    state.qwertyResolver.dropStale(tMs);
    return;
  }

  const taps = state.tap.update(hands, tMs);
  if (taps.length) {
    state.tapCount += taps.length;
    const last = taps[taps.length - 1];
    state.lastTap = { hand: last.hand, finger: last.finger, speed: last.speed, vy: last.vy, t: tMs };
    const chip = $('chip-taps');
    if (chip) {
      chip.textContent = `тапов: ${state.tapCount}`;
      chip.title = `последний: ${last.hand}/${last.finger}, скорость ${(last.speed ?? 0).toFixed(1)}`;
    }
  }
  let printTaps = taps;

  // Мышь: если включена и сервер доступен, тапы мыши-руки — клики,
  // движение кисти — курсор. Пока мышь активна, печать приостановлена.
  if (state.settings.mouseEnabled && state.mouseBridge.connected) {
    const mres = state.mouse.update(tMs, mouseHands(hands), taps, (side) => {
      const role = side === 'L' ? 'Left' : 'Right';
      return !kb.isSideRaised(side, hands?.[role]);
    });
    if (mres.toggled) {
      addEffect(mres.active ? 'МЫШЬ ВКЛ' : 'МЫШЬ ВЫКЛ', 0.5, 0.2, 'ok');
      updateMouseBadge();
    }
    if (mres.active) {
      if (!mres.paused) {
        if (mres.move) state.mouseBridge.send({ type: 'move', dx: mres.move.dx, dy: mres.move.dy });
        if (mres.scrollLines) state.mouseBridge.send({ type: 'scroll', dy: mres.scrollLines });
        if (mres.click) state.mouseBridge.send({ type: 'click', button: mres.click });
      }
      printTaps = [];
    }
  } else if (state.mouse.active) {
    state.mouse.deactivate();
    updateMouseBadge();
  }

  if (taps.length) {
    // Любой тап замораживает позу клавиатуры: во время удара пальцы
    // смещаются, и клавиши не должны ехать за ними.
    kb.freeze(tMs);
    for (const tap of printTaps) {
      if (!sheet) {
        const side = tap.hand === 'Right' ? 'R' : 'L';
        const st = state.qwertyStatus.sides[side];
        if (!st?.ready || st.misaligned) {
          addEffect('клавиатура не на месте', tap.x, tap.y, 'error');
          state.sound.play('miss');
          continue;
        }
      } else if (!personal) {
        addEffect('сначала раскладка', tap.x, tap.y, 'error');
        state.sound.play('miss');
        continue;
      } else if (!personalCellFor(state.personalLayout, state.settings.sheetMap, tap)) {
        addEffect('мимо листа', tap.x, tap.y, 'error');
        state.sound.play('miss');
        continue;
      }
      state.qwertyResolver.push(tap);
    }
  }

  const res = state.qwertyResolver.flush(tMs);
  if (res) applyQwertyResult(res, tMs);
  state.qwertyResolver.dropStale(tMs);
}

function applyQwertyResult(res, tMs) {
  if (res.kind === 'combo' && res.tokens.length === 0) {
    addEffect('SHIFT', res.point.x, res.point.y, 'ok');
    panels.setLast([], 'shift: следующая буква — заглавная');
    return;
  }
  if (res.kind === 'miss') {
    state.sound.play('miss');
    return;
  }
  if (!res.tokens.length) return;
  fireTokens(res.tokens, tMs, {
    source: 'qwerty',
    point: res.point,
    code: res.kind === 'combo' ? (res.ids || []).join('+') : undefined,
  });
}

/** Геометрия и подсветка клавиш под текущими пальцами — для оверлея. */
function qwertyView() {
  if (state.mode !== 'qwerty' || !state.qwerty || sheetActive()) return null;
  const kb = state.qwerty;
  kb.aspect = state.aspect;
  const sectors = kb.sectors();
  const hot = new Set();
  for (const role of ['Left', 'Right']) {
    const hand = state.hands[role];
    if (!hand || hand.stale) continue;
    for (const finger of ['thumb', 'index', 'middle', 'ring', 'pinky']) {
      const tip = hand.tips?.[finger];
      if (!tip) continue;
      const cell = kb.cellFor({ hand: role, finger, x: tip.x, y: tip.y });
      if (!cell) continue;
      hot.add(cell.kind === 'thumb' ? cell.colId : `${cell.colId}:${cell.row}`);
    }
  }
  return {
    sectors,
    hot,
    status: state.qwertyStatus || kb.status(state.now),
    shift: Boolean(state.qwertyResolver?.shift),
    ready: kb.ready,
  };
}

function quickCalibrate() {
  // Быстрая фиксация позы (debug/тесты/smoke): профиль, если есть, уже в памяти.
  state.qwerty.aspect = state.aspect;
  const done = state.qwerty.calibrate(state.hands, state.now);
  if (done.L || done.R) {
    state.qwertyResolver.reset();
    state.tap.reset();
    state.qwertyStatus = state.qwerty.status(state.now);
  }
  return done;
}

function updateWizardButtons() {
  const wiz = state.wizard;
  const bar = $('wizard-confirm');
  const pending = Boolean(wiz?.pending);
  if (bar) bar.hidden = !pending;
  if (pending) {
    const key = $('wizard-confirm-key');
    if (key) key.textContent = `«${wiz.pending.target.label}»`;
  }
  const back = $('btn-wizard-back');
  if (back) back.hidden = !(wiz && wiz.captureMode && wiz.history && wiz.history.length > 0);
}

function updateCalibrateButton() {
  const btn = $('btn-calibrate');
  if (btn) {
    btn.textContent = state.wizard ? 'мастер: отмена' : state.mode === 'qwerty' ? 'мастер калибровки' : 'калибровать';
  }
  const skip = $('btn-wizard-skip');
  if (skip) skip.hidden = !state.wizard || !state.wizard.view(state.now || performance.now())?.canSkip;
}

function onCalibrate() {
  if (state.mode !== 'qwerty') setMode('qwerty');
  if (state.wizard) {
    state.wizard.cancel();
    state.wizard = null;
    state.wizardView = null;
    state.wizardMessage = '';
    updateWizardButtons();
    updateCalibrateButton();
    panels.setLast([], state.qwerty.ready ? 'калибровка отменена — клавиатура зафиксирована по текущей позе' : 'калибровка отменена');
    return;
  }
  const sheetMode = sheetActive();
  state.wizard = new CalibrationWizard(
    state.qwerty,
    state.tap,
    sheetMode
      ? {
          skipHome: true,
          capture: true,
          sheetMode: true,
          settleMs: 1200,
          templateOf: () => sheetTemplateFromHands(),
          captureRepsHome: 3,
          captureReps: 3,
          positionOf: (tap) => sheetPointOf(tap),
        }
      : {},
  );
  state.wizard.start(state.now || performance.now());
  state.wizardView = state.wizard.view(state.now || performance.now());
  updateWizardButtons();
  state.wizardMessage = sheetMode
    ? 'положите руки на сетку и не двигайте — строим примерную карту'
    : 'положите руки свободно на стол';
  state.tap.reset();
  state.qwertyResolver.reset();
  state.raisedNoticeAt = 0;
  updateCalibrateButton();
  panels.hideBanner();
  panels.setLast([], sheetMode
    ? 'положите руки на сетку и не двигайте: сначала примерная карта, затем уточнение нажатиями'
    : 'мастер калибровки: положите обе руки свободно на стол');
}

function pickPointer(hands) {
  let best = null;
  for (const role of ['Left', 'Right']) {
    const hand = hands[role];
    if (!hand) continue;
    let finger = 'index';
    let score = hand.extension.index ?? 0;
    if ((hand.extension.middle ?? 0) > score) {
      finger = 'middle';
      score = hand.extension.middle;
    }
    // Согнутая/лежащая рука не должна управлять курсором.
    if (score < POINTER_MIN_EXTENSION) continue;
    if (!best || score > best.score) {
      const tip = hand.tips[finger];
      best = { hand: role, finger, score, x: tip.x, y: tip.y };
    }
  }
  return best;
}

function cellCenter(cell) {
  return { x: cell.x + cell.w / 2, y: cell.y + cell.h / 2 };
}

// ---------------------------------------------------------------------------
// калибровка сетки
// ---------------------------------------------------------------------------

function calibrateGrid() {
  if (state.mode !== 'grid') setMode('grid');
  if (!state.hands.Left && !state.hands.Right) {
    panels.showBanner('Пока нет рук в кадре', 'Покажите обе руки и нажмите «калибровать сетку» ещё раз — сетка подстроится под их положение.');
    return;
  }
  panels.hideBanner();
  state.settings.gridRect = fitGridRectFromHands(state.hands);
  state.grid = buildGrid(state.settings.gridRect, state.lang);
  syncRectSliders();
  saveSettings();
  panels.setLast(state.lastTokens, 'сетка подогнана под руки');
  addEffect('сетка', 0.5, 0.3, 'ok');
}

// ---------------------------------------------------------------------------
// запись данных для обучения
// ---------------------------------------------------------------------------

function startRecording() {
  state.recording = { startedAt: Date.now(), events: [], frames: [] };
  state.lastRecording = null;
  $('btn-record').classList.add('recording');
  $('btn-export').disabled = true;
  panels.setLast(state.lastTokens, 'запись пошла: набери текст, затем нажми «⬇ данные»');
}

function stopRecording() {
  if (!state.recording) return;
  const rec = state.recording;
  state.recording = null;
  state.lastRecording = rec;
  $('btn-record').classList.remove('recording');
  if (rec.events.length || rec.frames.length) $('btn-export').disabled = false;
  panels.setLast(state.lastTokens, `запись: ${rec.events.length} событий, ${rec.frames.length} кадров — можно скачать`);
}

function recordEvent(tMs, tokens, meta) {
  if (!state.recording) return;
  state.recording.events.push({
    t: Math.round(tMs),
    tokens: tokens || [],
    code: meta?.code || null,
    source: meta?.source || 'button',
  });
}

function recordFrame(tMs) {
  const rec = state.recording;
  if (!rec || rec.frames.length >= 40000) return;
  const round = (v) => Math.round(v * 100) / 100;
  const round4 = (v) => Math.round(v * 10000) / 10000;
  const ext = (hand) => {
    if (!hand) return null;
    const out = {};
    for (const f of ['thumb', 'index', 'middle', 'ring', 'pinky']) out[f] = round(hand.extension[f]);
    return out;
  };
  // Сырые landmark'ы кадра — нужны replay-инструменту (tools/replay.mjs),
  // чтобы прогнать реальную печать через тот же движок офлайн.
  const raw = state.lastResult;
  const landmarks = Array.isArray(raw?.landmarks)
    ? raw.landmarks.map((pts) => pts.map((p) => [round4(p.x), round4(p.y ?? 0), round4(p.z ?? 0)]))
    : null;
  const handedness = Array.isArray(raw?.handedness)
    ? raw.handedness.map((h) => h?.[0]?.categoryName || null)
    : null;
  rec.frames.push({
    t: Math.round(tMs),
    l: ext(state.hands.Left),
    r: ext(state.hands.Right),
    code: state.mode === 'chord' ? state.chordCode : null,
    hover: state.hoverCell ? state.hoverCell.id : null,
    aspect: round(state.aspect * 1000) / 1000,
    raw: landmarks ? { landmarks, handedness } : null,
  });
}

function toggleRecording() {
  if (state.recording) stopRecording();
  else startRecording();
}

function downloadRecording() {
  const rec = state.recording || state.lastRecording;
  if (!rec) return;
  const meta = {
    type: 'meta',
    app: 'TableType',
    version: 1,
    created: new Date().toISOString(),
    lang: state.lang,
    mode: state.mode,
    aspect: state.aspect,
    orientation: state.settings.orientation,
    settings: state.settings,
    map: getMap(),
  };
  const lines = [JSON.stringify(meta)];
  for (const ev of rec.events) lines.push(JSON.stringify({ type: 'event', ...ev }));
  for (const frame of rec.frames) lines.push(JSON.stringify({ type: 'frame', ...frame }));
  const blob = new Blob([lines.join('\n')], { type: 'application/x-ndjson' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tabletype-recording-${Date.now()}.jsonl`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 6000);
}

// ---------------------------------------------------------------------------
// демо без камеры
// ---------------------------------------------------------------------------

function demoText() {
  return state.lang === 'en' ? 'hello' : 'привет';
}

function startDemo() {
  if (state.demo) return;
  // Демо — аккордное: переключаемся до флага demo, иначе setMode его остановит.
  state.demoPrevMode = state.mode;
  if (state.mode !== 'chord') setMode('chord');
  state.demo = true;
  state.demoFrames = demoFrames({ lang: state.lang, text: demoText(), fps: 30 });
  state.demoIdx = 0;
  state.demoStart = performance.now();
  state.demoDoneAt = 0;
  state.hands = { Left: null, Right: null };
  state.analyzer.reset();
  state.presence.reset();
  state.decoder.reset();
  state.tap.reset();
  state.pendingCode = null;
  state.chordProgress = 0;
  state.armed = true;
  state.effects = [];
  state.text.setText('');
  panels.setText('', state.text.stats());
  panels.setFiredCount(0);
  panels.setDemo(true);
  panels.hideStageHint();
  $('btn-demo').textContent = '■ остановить демо';
  panels.setLast([], `демо: синтетические руки печатают «${demoText()}»`);
}

function stepDemo(now) {
  const elapsed = now - state.demoStart;
  while (state.demoIdx < state.demoFrames.length && state.demoFrames[state.demoIdx].t <= elapsed) {
    const frame = state.demoFrames[state.demoIdx++];
    processDetection(frame.result, state.demoStart + frame.t, 16 / 9);
  }
  if (state.demoIdx >= state.demoFrames.length) {
    if (!state.demoDoneAt) state.demoDoneAt = now;
    if (now - state.demoDoneAt > 900) stopDemo();
  }
}

function stopDemo() {
  if (!state.demo) return;
  state.demo = false;
  state.demoFrames = [];
  state.demoIdx = 0;
  state.demoDoneAt = 0;
  panels.setDemo(false);
  $('btn-demo').textContent = '▶ демо без камеры';
  state.hands = { Left: null, Right: null };
  state.analyzer.reset();
  state.presence.reset();
  state.decoder.reset();
  state.tap.reset();
  state.pendingCode = null;
  state.chordProgress = 0;
  state.pointer = null;
  panels.setHands(null, NEUTRAL_CODE);
  const prev = state.demoPrevMode && state.demoPrevMode !== 'chord' ? state.demoPrevMode : null;
  state.demoPrevMode = null;
  if (prev) {
    setMode(prev);
  } else if (state.text.text) {
    panels.setLast([], `демо завершено: «${state.text.text}»`);
  }
}

/**
 * Отладочный прогон реальной фотографии через MediaPipe (IMAGE-режим).
 * Нужен для проверки на живых руках без камеры: headless-браузер умеет
 * читать картинку, а не только фейковое видео.
 */
async function detectImage(url) {
  const wasmBase = new URL('./vendor/mediapipe/wasm', import.meta.url).href;
  const modelPath = new URL('./vendor/models/hand_landmarker.task', import.meta.url).href;
  const fileset = await FilesetResolver.forVisionTasks(wasmBase);
  const lm = await HandLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: modelPath, delegate: 'CPU' },
    runningMode: 'IMAGE',
    numHands: 2,
  });
  const img = new Image();
  img.src = new URL(url, location.origin).href;
  await img.decode();
  const result = lm.detect(img);
  lm.close();

  const analyzer = new HandAnalyzer({
    swapHandedness: state.settings.swapHands,
    enterThreshold: state.settings.enterThreshold,
    exitThreshold: state.settings.exitThreshold,
  });
  // Прогоняем 3 раза: сглаживатель и гистерезис должны стабилизироваться.
  let out = null;
  for (let i = 0; i < 3; i++) out = analyzer.analyze(result, 1000 + i * 33, { aspect: img.naturalWidth / img.naturalHeight });
  const hex = (v) => Math.round(v * 100) / 100;
  const serialize = (hand) =>
    hand && {
      role: hand.role,
      rawLabel: hand.rawLabel,
      score: hex(hand.score),
      handScale: hex(hand.handScale),
      palm: { x: hex(hand.palm.x), y: hex(hand.palm.y) },
      extension: Object.fromEntries(Object.entries(hand.extension).map(([f, v]) => [f, hex(v)])),
      extended: { ...hand.extended },
    };
  return {
    imageSize: [img.naturalWidth, img.naturalHeight],
    rawLabels: (result.handedness || []).map((h) => h[0]?.categoryName),
    left: serialize(out.hands.Left),
    right: serialize(out.hands.Right),
  };
}

/** Синхронный прогон демо — для автотестов и скриншотов без rAF. */
function runDemoInstant(text = demoText(), lang = state.lang) {
  const frames = demoFrames({ lang, text, fps: 30 });
  // Демо всегда аккордное: временно переключаем режим, чтобы кадры шли
  // через тот же конвейер, и возвращаем режим обратно.
  const prevMode = state.mode;
  const prevSetting = state.settings.mode;
  state.mode = 'chord';
  state.settings.mode = 'chord';
  state.analyzer.reset();
  state.presence.reset();
  state.decoder.reset();
  state.tap.reset();
  state.text.setText('');
  for (const frame of frames) processDetection(frame.result, frame.t, 16 / 9);
  panels.setText(state.text.text, state.text.stats());
  state.mode = prevMode;
  state.settings.mode = prevSetting;
  return state.text.text;
}

// ---------------------------------------------------------------------------
// камера и модель
// ---------------------------------------------------------------------------

function applyOrientation() {
  const value = normalizeOrientation(state.settings.orientation);
  const videoEl = $('video');
  const overlayEl = $('overlay');
  if (videoEl) {
    videoEl.style.transform = videoTransform(value);
    videoEl.style.transformOrigin = 'center center';
  }
  if (overlayEl) {
    overlayEl.style.transform = overlayTransform(value);
    overlayEl.style.transformOrigin = 'center center';
  }
}

function onVideoReady() {
  const w = video.videoWidth || 1280;
  const h = video.videoHeight || 720;
  state.aspect = w / h;
  stage.style.aspectRatio = `${w} / ${h}`;
  syncCanvas(overlay, state.aspect);
  panels.hideStageHint();
  updateSheetUI();
}

async function refreshCameraSelect() {
  const sel = $('cam-select');
  if (!sel) return;
  try {
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    state.cameraDevices = devices;
    const current = state.settings.cameraId || '';
    sel.innerHTML = '';
    const auto = document.createElement('option');
    auto.value = '';
    auto.textContent = devices.length ? 'камера по умолчанию' : 'камера…';
    sel.appendChild(auto);
    devices.forEach((d, i) => {
      const opt = document.createElement('option');
      opt.value = d.deviceId;
      opt.textContent = d.label || `камера ${i + 1}`;
      sel.appendChild(opt);
    });
    // Сохранённая камера могла отвалиться (внешнюю отключили) — сбрасываем.
    if (current && !devices.some((d) => d.deviceId === current)) {
      state.settings.cameraId = '';
      saveSettings();
    }
    sel.value = state.settings.cameraId || '';
  } catch (err) {
    console.warn('[TableType] enumerateDevices', err);
  }
}

function stopCamera() {
  try {
    mediaStream?.getTracks().forEach((track) => track.stop());
  } catch {
    /* ignore */
  }
  mediaStream = null;
  cameraReady = false;
  if (video) video.srcObject = null;
}

async function initCamera(deviceId = state.settings.cameraId || '') {
  panels.setCamera('loading');
  if (!navigator.mediaDevices?.getUserMedia) {
    panels.setCamera('error');
    panels.showBanner(
      'Браузер не даёт доступ к камере',
      'Откройте страницу по адресу http://127.0.0.1:8765/app/ (localhost считается безопасным). Файл file:// камеру не пустит.',
    );
    return;
  }
  stopCamera();
  try {
    const videoConstraints = {
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30, max: 60 },
    };
    if (deviceId) videoConstraints.deviceId = { exact: deviceId };
    else videoConstraints.facingMode = 'user';
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: videoConstraints });
    mediaStream = stream;
    video.srcObject = stream;
    await video.play();
    if (video.videoWidth) onVideoReady();
    else await new Promise((resolve) => video.addEventListener('loadedmetadata', () => { onVideoReady(); resolve(); }, { once: true }));
    cameraReady = true;
    panels.setCamera('ok');
    await refreshCameraSelect();
    panels.setFootStatus(landmarker ? 'камера и модель готовы' : 'камера готова, модель загружается…');
  } catch (err) {
    console.error('[TableType] camera error', err);
    // Сохранённая камера исчезла (отключили внешнюю) — включаем по умолчанию.
    if (deviceId && ['OverconstrainedError', 'NotFoundError', 'DevicesNotFoundError'].includes(err?.name)) {
      state.settings.cameraId = '';
      saveSettings();
      panels.showBanner('Камера не найдена', 'Выбранная камера пропала — включаю камеру по умолчанию.');
      return initCamera('');
    }
    const denied = ['NotAllowedError', 'SecurityError', 'PermissionDeniedError'].includes(err?.name);
    panels.setCamera(denied ? 'denied' : 'error');
    panels.showBanner(
      denied ? 'Доступ к камере запрещён' : 'Не удалось открыть камеру',
      denied
        ? 'Разрешите камеру: иконка замка в адресной строке → «Камера» → «Разрешить», затем нажмите на это сообщение, чтобы попробовать снова.'
        : String(err?.message || err),
    );
    panels.showStageHint('Камера недоступна', 'Можно посмотреть демо без камеры — кнопка под видео.');
  }
}

async function restartCamera(deviceId = '') {
  stopCamera();
  await initCamera(deviceId);
  await refreshCameraSelect();
}

async function initModel() {
  panels.setModel('loading');
  panels.setFootStatus('загрузка MediaPipe Hands…');
  try {
    const wasmBase = new URL('./vendor/mediapipe/wasm', import.meta.url).href;
    const modelPath = new URL('./vendor/models/hand_landmarker.task', import.meta.url).href;
    const fileset = await FilesetResolver.forVisionTasks(wasmBase);
    const base = { modelAssetPath: modelPath, delegate: 'GPU' };
    const options = {
      baseOptions: base,
      runningMode: 'VIDEO',
      numHands: 2,
      minHandDetectionConfidence: 0.5,
      minHandPresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    };
    try {
      landmarker = await HandLandmarker.createFromOptions(fileset, options);
    } catch (gpuErr) {
      console.warn('[TableType] GPU delegate недоступен, пробуем CPU', gpuErr);
      landmarker = await HandLandmarker.createFromOptions(fileset, {
        ...options,
        baseOptions: { ...base, delegate: 'CPU' },
      });
    }
    panels.setModel('ok');
    panels.setFootStatus(cameraReady ? 'камера и модель готовы' : 'модель готова, ждём камеру');
  } catch (err) {
    console.error('[TableType] model error', err);
    panels.setModel('error');
    panels.showBanner(
      'Не удалось загрузить MediaPipe Hands',
      'Проверьте, что папка app/vendor/ на месте и страница открыта через локальный сервер. ' + String(err?.message || err),
    );
    panels.setFootStatus('модель не загрузилась');
  }
}

// ---------------------------------------------------------------------------
// главный цикл
// ---------------------------------------------------------------------------

function loop(now) {
  rafId = requestAnimationFrame(loop);
  state.now = now;
  if (state.demo) {
    stepDemo(now);
  } else if (cameraReady && landmarker && video.readyState >= 2) {
    // Ограничиваем обработку ~30 к/с: MediaPipe на CPU иначе занимает
    // весь главный поток и интерфейс начинает дёргаться.
    if (video.currentTime !== state.lastVideoTime && now - state.lastDetectAt >= 33) {
      state.lastVideoTime = video.currentTime;
      state.lastDetectAt = now;
      let result = null;
      try {
        result = landmarker.detectForVideo(video, now);
      } catch (err) {
        console.warn('[TableType] detect error', err);
      }
      if (result) processDetection(result, now, video.videoWidth / video.videoHeight || 16 / 9);
    }
  }
  draw(now);
  updatePanels(now);
}

function draw(now) {
  syncCanvas(overlay, state.aspect);
  drawOverlay(overlay, {
    mode: state.mode,
    hands: state.hands,
    grid: state.grid,
    qwerty: qwertyView(),
    sheet: sheetView(),
    sheetPick: state.sheetPicking ? { points: state.sheetPicking.points.slice() } : null,
    orientation: state.settings.orientation,
    wizard: state.wizardView,
    mouse: state.mouse.active ? state.mouse : null,
    hoverCellId: state.hoverCell ? state.hoverCell.id : null,
    dwellProgress: state.dwellProgress,
    pressedCellId: state.pressedCellId,
    pressedAt: state.pressedAt,
    code: state.chordCode,
    pendingCode: state.pendingCode,
    progress: state.chordProgress,
    armed: state.armed,
    lastTokens: state.lastTokens,
    pointer: state.pointer,
    effects: state.effects,
    showSkeleton: state.settings.showSkeleton,
    now,
  });
  state.effects = state.effects.filter((e) => now - e.t < 950);
}

function updatePanels(now) {
  if (now - state.lastPanelAt < 100) return;
  state.lastPanelAt = now;
  panels.setFps(state.fps);
  updateMouseBadge();
  if (state.wizard) {
    panels.setLast([], state.wizardMessage || 'калибровка…');
    updateCalibrateButton();
  }
  const code = codeFromBits(bitsFromHands(state.hands));
  state.chordCode = code;
  panels.setHands(state.hands, code);
  checkHandOrder();
}

/**
 * Проверка: в зеркальном кадре левая рука должна быть левее правой.
 * Если MediaPipe отдал метки наоборот — подсказываем включить «поменять руки».
 */
function checkHandOrder() {
  if (state.swapWarningShown) return;
  const { Left, Right } = state.hands;
  if (!Left || !Right) return;
  if (Left.palm.x > Right.palm.x + 0.08) {
    state.swapWarningShown = true;
    panels.showBanner(
      'Похоже, руки перепутаны',
      'Аккорды левой руки срабатывают на правую. Нажмите кнопку «Л↔П» на панели под видео (или «Настройки» → «Поменять руки»).',
    );
    panels.setLast(state.lastTokens, 'если Л/П перепутаны — «Настройки → Поменять руки»');
  }
}

// ---------------------------------------------------------------------------
// модальные окна
// ---------------------------------------------------------------------------

let lastFocused = null;

function openModal(modal) {
  lastFocused = document.activeElement;
  modal.hidden = false;
}

function closeModal(modal) {
  modal.hidden = true;
  if (lastFocused && typeof lastFocused.focus === 'function') lastFocused.focus();
}

function renderCheat() {
  const map = getMap();
  $('cheat-count').textContent = `· ${Object.keys(map).length} аккордов · ${state.lang.toUpperCase()}`;
  renderCheatSheet($('cheat-content'), map);
  document.querySelectorAll('#cheat-lang button').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.lang === state.lang);
  });
}

function openCheat() {
  renderCheat();
  openModal($('modal-cheat'));
}

function setMapStatus(text, cls) {
  const el = $('map-status');
  el.textContent = text;
  el.className = cls || '';
}

function openSettings() {
  syncSettingsUI();
  $('map-json').value = JSON.stringify(getMap(), null, 2);
  setMapStatus('', '');
  openModal($('modal-settings'));
}

// ---------------------------------------------------------------------------
// обработчики UI
// ---------------------------------------------------------------------------

function bindRange(id, outId, { key, apply, fmt = String }) {
  const input = $(id);
  const out = outId ? $(outId) : null;
  const update = () => {
    const value = parseFloat(input.value);
    state.settings[key] = value;
    if (out) out.textContent = fmt(value);
    apply(value);
    saveSettings();
  };
  input.addEventListener('input', update);
}

function bindUI() {
  document.querySelectorAll('#mode-switch button').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });
  document.querySelectorAll('#cheat-lang button').forEach((btn) => {
    btn.addEventListener('click', () => {
      setLang(btn.dataset.lang);
      renderCheat();
    });
  });

  $('btn-demo').addEventListener('click', () => (state.demo ? stopDemo() : startDemo()));
  $('btn-calibrate').addEventListener('click', onCalibrate);
  $('btn-wizard-ok').addEventListener('click', () => {
    const wizard = state.wizard;
    if (!wizard?.pending) return;
    const now = state.now || performance.now();
    wizard.confirm(now);
    const res = wizard.update(state.hands, [], now);
    if (res.done) {
      handleWizardDone(res.profile);
      return;
    }
    state.wizardMessage = res.message || '';
    state.wizardView = wizard.view(now);
    updateWizardButtons();
    updateCalibrateButton();
  });
  $('btn-wizard-retry').addEventListener('click', () => {
    const wizard = state.wizard;
    if (!wizard?.pending) return;
    const now = state.now || performance.now();
    wizard.retry(now);
    state.wizardMessage = 'покажите клавишу заново';
    state.wizardView = wizard.view(now);
    updateWizardButtons();
  });
  $('btn-wizard-back').addEventListener('click', () => {
    const wizard = state.wizard;
    if (!wizard?.back) return;
    const now = state.now || performance.now();
    if (!wizard.back(now)) return;
    state.wizardMessage = 'вернулись к предыдущей клавише';
    state.wizardView = wizard.view(now);
    updateWizardButtons();
    updateCalibrateButton();
  });
  document.querySelectorAll('[data-nx]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const wizard = state.wizard;
      if (!wizard?.pending) return;
      const step = 1.5; // мм за клик
      const nx = Number(btn.dataset.nx) * step;
      const ny = Number(btn.dataset.ny) * step;
      wizard.pending.x = Math.max(0, Math.min(297, wizard.pending.x + nx));
      wizard.pending.y = Math.max(0, Math.min(210, wizard.pending.y + ny));
      state.wizardView = wizard.view(state.now || performance.now());
      state.wizardMessage = `область сдвинута: (${wizard.pending.x.toFixed(0)}, ${wizard.pending.y.toFixed(0)}) мм`;
      updateWizardButtons();
    });
  });
  let pendingDrag = null;
  stage.addEventListener('pointerdown', (event) => {
    const wizard = state.wizard;
    if (!wizard?.pending || !state.settings.sheetMap) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const display = screenToDisplay(
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    );
    const center = applyHomography(state.settings.sheetMap, { x: wizard.pending.x, y: wizard.pending.y });
    const distPx = Math.hypot(display.x - center.x, display.y - center.y) * rect.width;
    if (distPx > 70) return;
    pendingDrag = { pointerId: event.pointerId };
    stage.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  });
  stage.addEventListener('pointermove', (event) => {
    if (!pendingDrag) return;
    const wizard = state.wizard;
    if (!wizard?.pending) return;
    const rect = stage.getBoundingClientRect();
    const display = screenToDisplay(
      (event.clientX - rect.left) / rect.width,
      (event.clientY - rect.top) / rect.height,
    );
    const mm = sheetPointOf({ x: display.x, y: display.y });
    if (!mm) return;
    wizard.pending.x = Math.max(0, Math.min(297, mm.x));
    wizard.pending.y = Math.max(0, Math.min(210, mm.y));
    state.wizardView = wizard.view(state.now || performance.now());
  });
  const endDrag = () => { pendingDrag = null; };
  stage.addEventListener('pointerup', endDrag);
  stage.addEventListener('pointercancel', endDrag);
  $('btn-wizard-skip').addEventListener('click', () => {
    if (!state.wizard) return;
    const wizard = state.wizard;
    wizard.skip(state.now);
    const res = wizard.update(state.hands, [], state.now);
    if (res.done) {
      handleWizardDone(res.profile);
      return;
    }
    state.wizardMessage = res.message || '';
    state.wizardView = wizard.view(state.now);
    updateWizardButtons();
    updateCalibrateButton();
  });
  $('btn-calib-reset').addEventListener('click', () => {
    state.settings.qwertyProfile = null;
    saveSettings();
    location.reload();
  });
  $('cam-select').addEventListener('change', async (event) => {
    state.settings.cameraId = event.target.value || '';
    saveSettings();
    panels.hideBanner();
    await restartCamera(state.settings.cameraId);
    panels.setLast([], state.settings.cameraId ? 'камера переключена' : 'камера по умолчанию');
  });
  $('set-mouse').addEventListener('change', (event) => {
    state.settings.mouseEnabled = event.target.checked;
    saveSettings();
    if (event.target.checked) {
      state.mouseBridge.connect();
    } else {
      state.mouseBridge.close();
      state.mouse.deactivate();
    }
    updateMouseBadge();
  });
  bindRange('set-mouse-sens', 'out-mouse-sens', {
    key: 'mouseSens',
    fmt: (v) => String(Math.round(v)),
    apply: (v) => {
      state.mouse.sens = v;
    },
  });
  $('set-mouse-invx').addEventListener('change', (event) => {
    state.settings.mouseInvertX = event.target.checked;
    state.mouse.invertX = event.target.checked;
    saveSettings();
  });
  $('set-mouse-invy').addEventListener('change', (event) => {
    state.settings.mouseInvertY = event.target.checked;
    state.mouse.invertY = event.target.checked;
    saveSettings();
  });
  $('btn-calib-report').addEventListener('click', downloadCalibrationReport);
  $('btn-layout-reset').addEventListener('click', () => {
    state.personalLayout = null;
    state.settings.personalLayout = null;
    saveSettings();
    updateSheetUI();
    panels.setLast([], 'раскладка по сетке сброшена — нажмите «мастер калибровки», чтобы показать клавиши заново');
  });
  $('btn-sheet').addEventListener('click', () => (state.sheetPicking ? cancelSheetPicking() : startSheetPicking()));
  $('btn-sheet-detect').addEventListener('click', () => {
    if (!state.sheetPicking) return;
    if (!detectSheetFromVideo()) {
      panels.showBanner('Маркеры не найдены', 'Распечатайте лист на 100% и положите целиком в кадр. Можно указать маркеры 1–4 вручную.');
    }
  });
  $('btn-sheet-reset').addEventListener('click', () => {
    state.settings.sheetMap = null;
    state.sheetMetrics = null;
    state.sheetPicking = null;
    saveSettings();
    updateSheetUI();
    panels.setLast([], 'привязка листа сброшена — клавиатура снова «по руке»');
  });
  stage.addEventListener('click', (event) => {
    if (!state.sheetPicking) return;
    const rect = stage.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const p = screenToDisplay((event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height);
    pickSheetPoint(p);
  });
  $('orient-select').addEventListener('change', (event) => {
    state.settings.orientation = normalizeOrientation(event.target.value);
    saveSettings();
    applyOrientation();
    panels.setLast([], `вид кадра: ${ORIENTATION_LABELS[state.settings.orientation]}`);
  });
  $('set-sound').addEventListener('change', (event) => {
    state.settings.soundEnabled = event.target.checked;
    state.sound.setEnabled(event.target.checked);
    saveSettings();
  });
  $('set-sound-preset').addEventListener('change', (event) => {
    state.settings.soundPreset = event.target.value;
    state.sound.setPreset(event.target.value);
    saveSettings();
  });
  bindRange('set-sound-vol', 'out-sound-vol', {
    key: 'soundVolume',
    fmt: (v) => Number(v).toFixed(2),
    apply: (v) => state.sound.setVolume(v),
  });
  $('set-sound-miss').addEventListener('change', (event) => {
    state.settings.soundMiss = event.target.checked;
    state.sound.setMissEnabled(event.target.checked);
    saveSettings();
  });
  $('btn-sound-test').addEventListener('click', () => state.sound.test());
  document.addEventListener('pointerdown', () => state.sound.resume());

  if (navigator.mediaDevices?.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', () => {
      refreshCameraSelect().catch(() => {});
    });
  }
  $('btn-swap').addEventListener('click', () => {
    state.settings.swapHands = !state.settings.swapHands;
    state.analyzer.opts.swapHandedness = state.settings.swapHands;
    state.analyzer.reset();
    state.presence.reset();
    state.decoder.reset();
    state.swapWarningShown = false;
    $('set-swap').checked = state.settings.swapHands;
    panels.hideBanner();
    saveSettings();
    panels.setLast(state.lastTokens, 'руки поменялись местами — проверьте аккорд «е» (указательный левой)');
  });
  $('btn-record').addEventListener('click', toggleRecording);
  $('btn-export').addEventListener('click', downloadRecording);
  $('btn-cheat').addEventListener('click', openCheat);
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-lang').addEventListener('click', toggleLang);
  $('btn-fit-grid').addEventListener('click', calibrateGrid);
  $('btn-cheat-print').addEventListener('click', () => window.print());

  document.querySelectorAll('.key-row .key[data-token]').forEach((btn) => {
    btn.addEventListener('click', () => fireToken(btn.dataset.token, performance.now()));
  });
  // Если пользователь правит текст руками/мышью — движок должен это видеть,
  // иначе следующая буква затрёт правку.
  $('out').addEventListener('input', () => state.text.setText($('out').value));

  document.querySelectorAll('.modal').forEach((modal) => {
    modal.querySelectorAll('[data-close]').forEach((el) => el.addEventListener('click', () => closeModal(modal)));
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      document.querySelectorAll('.modal:not([hidden])').forEach((modal) => closeModal(modal));
    }
  });

  // Клик по баннеру ошибки камеры — попытка открыть камеру ещё раз
  // (например, пользователь только что разрешил доступ в настройках).
  $('banner').addEventListener('click', () => {
    if (!cameraReady) {
      panels.hideBanner();
      initCamera();
    }
  });

  bindRange('set-hold', 'out-hold', {
    key: 'holdMs',
    fmt: (v) => String(Math.round(v)),
    apply: (v) => state.decoder.setOptions({ holdMs: v }),
  });
  bindRange('set-enter', 'out-enter', {
    key: 'enterThreshold',
    fmt: (v) => v.toFixed(2),
    apply: (v) => {
      state.analyzer.opts.enterThreshold = v;
    },
  });
  bindRange('set-exit', 'out-exit', {
    key: 'exitThreshold',
    fmt: (v) => v.toFixed(2),
    apply: (v) => {
      state.analyzer.opts.exitThreshold = v;
    },
  });
  bindRange('set-dwell', 'out-dwell', {
    key: 'gridDwellMs',
    fmt: (v) => String(Math.round(v)),
    apply: (v) => state.dwell.setDwellMs(v),
  });
  bindRange('set-tap-sens', 'out-tap', {
    key: 'tapSensitivity',
    fmt: (v) => v.toFixed(1),
    apply: (v) => state.tap.setSensitivity(v),
  });
  $('set-qwerty-relocate').addEventListener('input', (event) => {
    const sec = parseFloat(event.target.value);
    state.settings.qwertyRelocateMs = Math.round(sec * 1000);
    state.qwerty.relocateMs = state.settings.qwertyRelocateMs;
    $('out-qwerty-relocate').textContent = sec.toFixed(1);
    saveSettings();
  });
  $('set-qwerty-combo').addEventListener('input', (event) => {
    const ms = Math.round(parseFloat(event.target.value));
    state.settings.qwertyComboMs = ms;
    state.qwertyResolver.windowMs = ms;
    $('out-qwerty-combo').textContent = String(ms);
    saveSettings();
  });

  $('set-chord-mode').addEventListener('change', (event) => {
    state.settings.chordMode = event.target.value;
    state.decoder.setOptions({ mode: state.settings.chordMode });
    state.decoder.reset();
    saveSettings();
  });
  $('set-swap').addEventListener('change', (event) => {
    state.settings.swapHands = event.target.checked;
    state.analyzer.opts.swapHandedness = state.settings.swapHands;
    state.analyzer.reset();
    state.presence.reset();
    state.decoder.reset();
    saveSettings();
  });
  $('set-skeleton').addEventListener('change', (event) => {
    state.settings.showSkeleton = event.target.checked;
    saveSettings();
  });
  $('set-tap').addEventListener('change', (event) => {
    state.settings.tapEnabled = event.target.checked;
    saveSettings();
  });

  for (const dim of ['x', 'y', 'w', 'h']) {
    $(`set-rect-${dim}`).addEventListener('input', (event) => {
      state.settings.gridRect[dim] = parseFloat(event.target.value);
      state.grid = buildGrid(state.settings.gridRect, state.lang);
      saveSettings();
    });
  }

  $('btn-map-apply').addEventListener('click', () => {
    let obj;
    try {
      obj = JSON.parse($('map-json').value);
    } catch (err) {
      setMapStatus('Ошибка JSON: ' + err.message, 'err');
      return;
    }
    const result = validateMap(obj);
    if (!result.ok) {
      setMapStatus(result.errors.slice(0, 4).join('; '), 'err');
      return;
    }
    state.maps[state.lang] = obj;
    try {
      localStorage.setItem(`tabletype.map.${state.lang}`, JSON.stringify(obj));
    } catch {
      /* ignore */
    }
    setMapStatus(`Сохранено для ${state.lang.toUpperCase()}: ${Object.keys(obj).length} аккордов`, 'ok');
    renderCheat();
  });

  $('btn-map-reset').addEventListener('click', () => {
    state.maps[state.lang] = LANG_MAPS[state.lang];
    try {
      localStorage.removeItem(`tabletype.map.${state.lang}`);
    } catch {
      /* ignore */
    }
    $('map-json').value = JSON.stringify(getMap(), null, 2);
    setMapStatus('Возвращена встроенная раскладка', 'ok');
    renderCheat();
  });

  $('btn-settings-reset').addEventListener('click', () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem('tabletype.map.ru');
      localStorage.removeItem('tabletype.map.en');
    } catch {
      /* ignore */
    }
    location.reload();
  });
}

// ---------------------------------------------------------------------------
// старт
// ---------------------------------------------------------------------------

function init() {
  state.settings = loadSettings();
  state.maps = loadMaps();
  state.mode = state.settings.mode;
  state.lang = state.settings.lang;
  createEngine();

  state.text.setText('');
  panels.setMode(state.mode);
  panels.setLang(state.lang);
  panels.setHands(null, NEUTRAL_CODE);
  panels.setText('', state.text.stats());
  panels.setLast(
    [],
    state.mode === 'qwerty'
      ? 'QWERTY: положите руки на стол и нажмите «калибровать QWERTY» — появятся сектора клавиш под пальцами.'
      : 'Старт: выпрями указательный палец левой руки — это «е». Все аккорды — в «шпаргалке».',
  );
  syncSettingsUI();
  bindUI();
  applyOrientation();

  if (state.mode === 'grid') panels.setMode('grid');

  state.mouseBridge.onStatus = () => updateMouseBadge();
  state.sheetMetrics = sheetActive() ? sheetMetrics(state.settings.sheetMap) : null;
  state.personalLayout = state.settings.personalLayout || null;
  loadCalibrationReport();
  updateSheetUI();
  if (state.settings.mouseEnabled) state.mouseBridge.connect();
  updateMouseBadge();

  startLoop();
  initCamera();
  initModel();

  // Отладочный API для автотестов (headless-проверка UI).
  window.__tabletype = {
    state,
    panels,
    getMap,
    getMaps: () => state.maps,
    setMode,
    setLang,
    processDetection,
    runDemoInstant,
    detectImage,
    startDemo,
    stopDemo,
    demoFrames,
    fireToken,
    downloadRecording,
    getText: () => state.text.text,
    getQwerty: () => state.qwerty,
    calibrate: quickCalibrate,
    startWizard: onCalibrate,
    getWizard: () => state.wizard,
    getCalibrationReport: () => state.calibrationReport,
    getMouse: () => state.mouse,
    getMouseBridge: () => state.mouseBridge,
    getSound: () => state.sound,
    getSheet: () => ({ map: state.settings.sheetMap, metrics: state.sheetMetrics }),
    getPersonalLayout: () => state.personalLayout,
    applySheet,
    startSheetPicking,
    refreshCameraSelect,
    restartCamera,
  };
}

function startLoop() {
  cancelAnimationFrame(rafId);
  state.lastVideoTime = -1;
  rafId = requestAnimationFrame(loop);
}

function releaseResources() {
  try {
    mediaStream?.getTracks().forEach((track) => track.stop());
    mediaStream = null;
  } catch {
    /* ignore */
  }
  try {
    landmarker?.close?.();
    landmarker = null;
  } catch {
    /* ignore */
  }
  cameraReady = false;
}

window.addEventListener('pagehide', () => {
  releaseResources();
  state.mouseBridge.close();
});

init();
