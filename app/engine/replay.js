/**
 * Replay записи TableType (JSONL с landmark-кадрами) через тот же движок,
 * что работает в браузере: HandAnalyzer → TapDetector → SplitKeyboard →
 * QwertyResolver → текст.
 *
 * Нужен, чтобы прогнать реальную печать владельца офлайн и увидеть, какие
 * тапы распознались, в какие клавиши попали и какой текст получился.
 */

import { HandAnalyzer } from './pipeline.js';
import { TapDetector } from './tap.js';
import { SplitKeyboard, QwertyResolver } from './qwerty.js';
import { sheetCellFor } from './sheet.js';

const FINGERS = ['thumb', 'index', 'middle', 'ring', 'pinky'];

function rawToResult(raw) {
  return {
    landmarks: raw.landmarks.map((pts) =>
      pts.map(([x, y, z]) => ({ x, y, z: z ?? 0 })),
    ),
    handedness: (raw.handedness || []).map((name) => [{ categoryName: name }]),
  };
}

function applyTokens(text, tokens) {
  let out = text;
  for (const token of tokens || []) {
    if (token === 'space') out += ' ';
    else if (token === 'backspace') out = out.slice(0, -1);
    else if (token === 'enter') out += '\n';
    else if (token === 'clear') out = '';
    else if (token === 'lang') continue;
    else out += token;
  }
  return out;
}

/**
 * @param {object|null} meta запись meta (settings, aspect, mode…)
 * @param {Array} frames кадры {t, raw:{landmarks, handedness}, aspect}
 * @returns {object} отчёт: text, taps, presses, perFinger, calibrated…
 */
export function replayRecording(meta, frames, opts = {}) {
  const withRaw = frames.filter((f) => f?.raw?.landmarks?.length);
  const aspect = opts.aspect ?? meta?.aspect ?? withRaw[0]?.aspect ?? 16 / 9;
  const analyzer = new HandAnalyzer();
  const tap = new TapDetector();
  const kb = new SplitKeyboard({ aspect });
  const profile = meta?.settings?.qwertyProfile;
  if (profile?.version === 4 || profile?.version === 3) {
    kb.setCalibration(profile);
    tap.applyTuning(profile.tuning);
  }
  const sheetMap = Array.isArray(meta?.settings?.sheetMap) && meta.settings.sheetMap.length === 9
    ? meta.settings.sheetMap
    : null;
  const resolver = new QwertyResolver(
    sheetMap ? { cellFor: (ev) => sheetCellFor(sheetMap, ev) } : kb,
    { windowMs: meta?.settings?.qwertyComboMs ?? 80 },
  );

  let text = '';
  let taps = 0;
  const perFinger = {};
  const presses = [];
  let calibrated = false;
  let raisedFrames = 0;
  let prevT = null;
  let lastEvent = null;

  for (const frame of withRaw) {
    if (prevT != null && frame.t - prevT > 600) {
      analyzer.reset();
      tap.reset();
      resolver.reset();
    }
    prevT = frame.t;
    const out = analyzer.analyze(rawToResult(frame.raw), frame.t, { aspect });
    if (!calibrated && (out.hands.Left || out.hands.R)) {
      kb.calibrate(out.hands, frame.t);
      calibrated = true;
    }
    kb.track(out.hands, frame.t);
    if (kb.isRaised(out.hands)) {
      raisedFrames += 1;
      continue;
    }
    const events = tap.update(out.hands, frame.t);
    taps += events.length;
    for (const ev of events) {
      const key = `${ev.hand}:${ev.finger}`;
      perFinger[key] = (perFinger[key] || 0) + 1;
      resolver.push(ev);
      lastEvent = { t: frame.t, hand: ev.hand, finger: ev.finger, speed: ev.speed, vy: ev.vy };
    }
    let res;
    while ((res = resolver.flush(frame.t))) {
      if (res.kind === 'key' || res.kind === 'combo') {
        presses.push({
          t: frame.t,
          kind: res.kind,
          tokens: res.tokens,
          ids: res.ids,
        });
      }
      text = applyTokens(text, res.tokens);
    }
    resolver.dropStale(frame.t);
  }

  return {
    aspect,
    sheetMap: Boolean(sheetMap),
    frames: withRaw.length,
    durationMs: withRaw.length ? withRaw[withRaw.length - 1].t - withRaw[0].t : 0,
    calibrated,
    taps,
    perFinger,
    presses,
    text,
    raisedFrames,
    lastEvent,
    hasProfile: Boolean(profile?.version === 4 || profile?.version === 3),
  };
}
