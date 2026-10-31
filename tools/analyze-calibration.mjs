#!/usr/bin/env node
/**
 * Анализ диагностики калибровки TableType.
 *
 * Использование:
 *   node tools/analyze-calibration.mjs <report.json>
 *   node tools/analyze-calibration.mjs --latest        # самый новый в ~/Downloads
 *   node tools/analyze-calibration.mjs --latest --watch
 *
 * Показывает сводку, проваленные/пропущенные клавиши, характер ошибок
 * (большой палец, соседняя клавиша, низкая скорость тапа) и подсказки.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const THUMB_TOKENS = new Set(['space', 'backspace', 'enter', 'shift', 'lang']);
const THUMB_NAMES = { space: 'пробел', backspace: '⌫', enter: '⏎', shift: 'shift', lang: 'ЯЗ' };

function latestReport() {
  const dir = path.join(os.homedir(), 'Downloads');
  const files = readdirSync(dir)
    .filter((f) => /^tabletype-calibration-.*\.json$/.test(f))
    .map((f) => ({ f, p: path.join(dir, f), m: statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.m - a.m);
  return files[0]?.p || null;
}

function analyze(file) {
  const report = JSON.parse(readFileSync(file, 'utf8'));
  const profile = report.profile || {};
  const personal = Boolean(profile.personal);
  const diagnostics = report.diagnostics || [];
  const by = new Map();
  for (const e of diagnostics) {
    if (!by.has(e.id)) by.set(e.id, []);
    by.get(e.id).push(e);
  }
  const keys = [];
  for (const [id, entries] of by) {
    const last = entries[entries.length - 1];
    keys.push({
      id,
      expected: last.expected,
      got: last.got,
      status: last.status,
      attempts: entries.filter((e) => e.status === 'wrong').length + (last.status === 'failed' ? 1 : 0),
      entries,
      last,
    });
  }
  const failed = keys.filter((k) => k.status === 'failed' || k.status === 'wrong');
  const skipped = keys.filter((k) => k.status === 'skipped');
  const wrongThumb = keys.filter((k) => THUMB_TOKENS.has(k.last.got));
  const lowSpeed = keys.filter((k) => (k.last.tap?.speed ?? 0) < 1);
  const fingerMismatch = diagnostics.filter((e) => e.fingerMismatch);
  // соседняя клавиша: got — не thumb и не ожидаемая
  const neighbor = failed.filter((k) => k.got && !THUMB_TOKENS.has(k.got) && k.got !== k.expected);

  const lines = [];
  lines.push(`файл: ${file}`);
  lines.push(`создан: ${report.created || '?'}`);
  lines.push(`тип: ${personal ? 'личная раскладка по сетке' : `мастер v${profile.version || report.profileVersion || '?'} (геометрия кисти)`}`);
  const s = report.summary || profile.diagnostics || {};
  lines.push(`итог: ${s.ok ?? 0}/${s.total ?? 42} ок · пропущено ${s.skipped ?? 0} · ошибок ${s.failed ?? 0} · тапов ${s.taps ?? diagnostics.length}`);
  if (personal) {
    const pts = Object.entries(profile.keys || {});
    lines.push(`точек записано: ${pts.length}`);
    if (pts.length) {
      const xs = pts.map(([, p]) => p.x);
      const ys = pts.map(([, p]) => p.y);
      lines.push(`поле раскладки: x ${Math.min(...xs).toFixed(0)}…${Math.max(...xs).toFixed(0)} мм, y ${Math.min(...ys).toFixed(0)}…${Math.max(...ys).toFixed(0)} мм`);
    }
  }
  if (failed.length) {
    lines.push('');
    lines.push('не подтвердились:');
    for (const k of failed) {
      const tap = k.last.tap || {};
      const proj = k.last.projected || {};
      const where = proj.xMm != null ? `(${proj.xMm.toFixed(0)}, ${proj.yMm.toFixed(0)}) мм` : proj.r != null ? `(r=${proj.r.toFixed(1)}, θ=${proj.theta.toFixed(2)})` : '—';
      const finger = tap.hand || tap.finger ? `${tap.hand || ''}/${tap.finger || ''}` : '';
      lines.push(`  «${k.expected}» → «${k.got ?? '—'}» · ${k.attempts} попыток · точка ${where}${finger ? ` · ${finger}` : ''} · speed ${Number(tap.speed || 0).toFixed(1)}`);
    }
  }
  if (skipped.length) {
    lines.push('');
    lines.push('пропущены: ' + skipped.map((k) => `«${k.expected}»`).join(', '));
  }
  lines.push('');
  if (wrongThumb.length) {
    lines.push(`⚠ ${wrongThumb.length} промахов ушли в клавиши большого пальца (${[...new Set(wrongThumb.map((k) => THUMB_NAMES[k.got] || k.got))].join(', ')}): похоже, удар распознан не тем пальцем или зона большого перекрывает клавишу. Полезно проверить, каким пальцем вы тапали — в новых отчётах это поле есть.`);
  }
  if (neighbor.length) {
    lines.push(`⚠ ${neighbor.length} промахов ушли в соседнюю клавишу: «${neighbor.slice(0, 8).map((k) => `${k.expected}→${k.got}`).join('», «')}». Это признак смещения колонок/рядов относительно пальца или ошибки выбора пальца.`);
  }
  if (fingerMismatch.length) {
    lines.push(`⚠ ${fingerMismatch.length} нажатий сделаны не тем пальцем, который просило приложение (в отчёте есть hand/finger). Это частая причина промахов «в пробел»; в новом мастере подсказка называет палец.`);
  }
  if (lowSpeed.length) {
    lines.push(`⚠ ${lowSpeed.length} тапов со скоростью <1 — возможно, это не удар, а касание/движение; проверьте порог «чувствительность тапа».`);
  }
  if (!failed.length && !skipped.length) lines.push('✓ все клавиши подтверждены.');
  lines.push('');
  lines.push('что делать: если отчёт от старого мастера — пройдите новый (с листом: сетка → 42 точки; без листа: свободные руки → проверка). Новый отчёт содержит руку/палец и координаты, по нему можно точечно поправить центры.');
  return { report, personal, failed, skipped, summary: s, lines };
}

function main() {
  const args = process.argv.slice(2);
  const watch = args.includes('--watch');
  const latest = args.includes('--latest');
  const fileArg = args.find((a) => !a.startsWith('--'));
  const file = fileArg || (latest || watch ? latestReport() : null);
  if (!file) {
    console.error('Укажите файл отчёта или --latest (ищет в ~/Downloads).');
    process.exit(2);
  }
  const show = (f) => {
    try {
      const res = analyze(f);
      console.log(res.lines.join('\n'));
    } catch (err) {
      console.error(`Не удалось разобрать ${f}: ${err.message}`);
    }
  };
  show(file);
  if (!watch) return;
  console.log('\n--- слежу за новыми отчётами в ~/Downloads (Ctrl+C — выход) ---');
  let seen = new Set();
  const startedAt = Date.now();
  const dir = path.join(os.homedir(), 'Downloads');
  setInterval(() => {
    try {
      const fresh = readdirSync(dir)
        .filter((f) => /^tabletype-calibration-.*\.json$/.test(f))
        .map((f) => path.join(dir, f))
        .filter((p) => !seen.has(p) && statSync(p).mtimeMs > startedAt);
      for (const p of fresh) {
        seen.add(p);
        if (p === file) continue;
        console.log(`\n=== новый отчёт: ${p} ===`);
        show(p);
      }
    } catch {}
  }, 2000);
}

main();
