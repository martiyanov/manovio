#!/usr/bin/env node
/**
 * Прогон записи TableType (JSONL) через движок.
 *
 * Запись включается в приложении кнопкой «запись»; нажмите «⬇ данные»,
 * наберите известную фразу — получите JSONL с landmark-кадрами.
 *
 * Использование:
 *   node tools/replay.mjs recording.jsonl
 *   node tools/replay.mjs recording.jsonl --expect "привет мир" [--verbose]
 */

import { readFileSync } from 'node:fs';
import { replayRecording } from '../app/engine/replay.js';

const args = process.argv.slice(2);
const expectIdx = args.indexOf('--expect');
const expected = expectIdx >= 0 ? args[expectIdx + 1] : null;
const verbose = args.includes('--verbose');
const positional = args.filter((a, i) => !a.startsWith('--') && !(expectIdx >= 0 && i === expectIdx + 1));
const file = positional[0];

if (!file) {
  console.error('Использование: node tools/replay.mjs <recording.jsonl> [--expect "текст"] [--verbose]');
  process.exit(2);
}

let lines;
try {
  lines = readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
} catch (err) {
  console.error(`Не удалось прочитать запись: ${err.message}`);
  process.exit(2);
}

const meta = lines.find((l) => l.type === 'meta') || null;
const frames = lines.filter((l) => l.type === 'frame');
const report = replayRecording(meta, frames);

console.log(`файл: ${file}`);
if (meta) console.log(`режим: ${meta.mode || '?'}, aspect: ${report.aspect.toFixed(3)}, профиль калибровки: ${report.hasProfile ? 'v2' : 'нет'}`);
console.log(`кадров с landmarks: ${report.frames}, длительность: ${(report.durationMs / 1000).toFixed(1)} с, поза зафиксирована: ${report.calibrated ? 'да' : 'НЕТ'}`);
console.log(`тапов распознано: ${report.taps}${report.raisedFrames ? `, кадров «руки подняты»: ${report.raisedFrames}` : ''}`);
if (report.taps) {
  console.log('по пальцам:');
  for (const [finger, count] of Object.entries(report.perFinger)) console.log(`  ${finger}: ${count}`);
}
console.log(`нажатий: ${report.presses.length}`);
for (const p of report.presses.slice(0, verbose ? 100 : 25)) {
  console.log(`  t=${Math.round(p.t)} ${p.kind}: ${(p.tokens || []).map((t) => (t === 'space' ? '␣' : t)).join('')}`);
}
console.log(`текст: «${report.text}»`);
if (expected != null) {
  const got = report.text.trim();
  const want = expected.trim();
  const ok = got === want;
  console.log(`ожидалось: «${want}» → ${ok ? 'СОВПАЛО' : 'НЕ СОВПАЛО'}`);
  if (!ok) process.exitCode = 1;
}
