#!/usr/bin/env node
/**
 * Генерирует печатный калибровочный лист TableType (A4 landscape, 100%):
 *  - страница 1: две половины QWERTY (клавиши 15 мм) + 4 чёрных маркера;
 *  - страница 2: сетка 20 мм для проверки масштаба/наклона.
 * Результат: docs/print/tabletype-sheet.html и .pdf, плюс превью-скриншот.
 *
 * Запуск: node tools/gen-sheet.mjs
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SHEET, SHEET_KEYS } from '../app/engine/sheet.js';

const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_DIR = path.resolve('docs/print');
mkdirSync(OUT_DIR, { recursive: true });

const PRINT_LABELS = { space: 'пробел', backspace: '⌫', enter: '⏎', shift: 'shift', lang: 'ЯЗ' };
const label = (key) => PRINT_LABELS[key.label] || key.label;

function keyHtml(key) {
  const cls = key.kind === 'thumb' ? 'key thumb' : 'key';
  return `<div class="${cls}" style="left:${key.x}mm;top:${key.y}mm;width:${key.w}mm;height:${key.h}mm">${label(key)}</div>`;
}

function markerHtml(m, index) {
  return `<div class="marker" style="left:${m.x - 10}mm;top:${m.y - 10}mm"><span>${index + 1}</span></div>`;
}

const keys = SHEET_KEYS.map(keyHtml).join('\n');
const markers = SHEET.markers.map(markerHtml).join('\n');
const halfLabel = (side, x) =>
  `<div class="half-label" style="left:${x}mm">${side === 'L' ? 'левая рука' : 'правая рука'}</div>`;

const gridLines = [];
const GX = 48.5;
const GY = 5;
for (let i = 0; i <= 10; i++) {
  gridLines.push(`<div class="gline" style="left:${GX + i * 20}mm;top:${GY}mm;width:0.2mm;height:200mm"></div>`);
  gridLines.push(`<div class="gline" style="left:${GX}mm;top:${GY + i * 20}mm;width:200mm;height:0.2mm"></div>`);
}

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>TableType — печатный лист калибровки A4</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; background: #fff; color: #111; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; }
  .page { position: relative; width: 297mm; height: 210mm; page-break-after: always; overflow: hidden; background: #fff; }
  .page:last-child { page-break-after: auto; }
  .title { position: absolute; left: 40mm; top: 7mm; font-size: 6mm; font-weight: 800; letter-spacing: 0.2mm; }
  .subtitle { position: absolute; left: 40mm; top: 15mm; font-size: 3.1mm; color: #333; }
  .arrow { position: absolute; left: 210mm; top: 8mm; font-size: 4mm; font-weight: 700; }
  .marker { position: absolute; width: 20mm; height: 20mm; background: #000; display: flex; align-items: center; justify-content: center; }
  .marker span { color: #fff; font-size: 6mm; font-weight: 800; }
  .key { position: absolute; border: 0.25mm solid #222; font-size: 4.2mm; display: flex; align-items: center; justify-content: center; }
  .key.thumb { font-size: 2.6mm; }
  .half-label { position: absolute; top: 64mm; font-size: 3mm; color: #555; }
  .ruler { position: absolute; left: 46.5mm; top: 195mm; width: 100mm; height: 0.6mm; background: #000; }
  .ruler::after { content: "100 мм — проверка масштаба"; position: absolute; left: 0; top: 1.5mm; font-size: 2.6mm; }
  .ruler-tick { position: absolute; top: 193mm; width: 0.3mm; height: 4mm; background: #000; }
  .note { position: absolute; left: 46.5mm; top: 185mm; font-size: 2.8mm; color: #444; }
  .gline { position: absolute; background: #999; }
  .grid-title { position: absolute; left: 20mm; top: 100mm; font-size: 5mm; font-weight: 800; }
  .grid-note { position: absolute; left: 20mm; top: 110mm; font-size: 3mm; color: #333; }
</style>
</head>
<body>
<section class="page">
  <div class="title">TableType · печатный лист калибровки</div>
  <div class="subtitle">Печать 100% (Actual size), A4 landscape, без полей. Верх листа — ОТ СЕБЯ (к монитору).</div>
  <div class="arrow">↑ этот край — от себя</div>
  ${markers}
  ${halfLabel('L', 46.5)}
  ${halfLabel('R', 160.5)}
  ${keys}
  <div class="ruler"></div>
  <div class="ruler-tick" style="left:46.5mm"></div>
  <div class="ruler-tick" style="left:96.5mm"></div>
  <div class="ruler-tick" style="left:146.5mm"></div>
  <div class="note">Положите лист на стол, накройте руками. В приложении нажмите «привязать лист» и укажите маркеры 1–4 (или нажмите «найти маркеры»).</div>
</section>
<section class="page">
  <div class="title">TableType · калибровочная сетка 20 мм</div>
  <div class="subtitle">Для проверки масштаба и наклона стола. Печать 100%, A4 landscape.</div>
  ${markers}
  ${gridLines.join('\n')}
  <div class="grid-title" style="left:48.5mm;top:1mm;font-size:3mm">10 × 10 клеток по 20 мм</div>
  <div class="ruler" style="left:48.5mm;top:208mm;width:100mm;height:0.5mm"></div>
</section>
</body>
</html>`;

const htmlPath = path.join(OUT_DIR, 'tabletype-sheet.html');
writeFileSync(htmlPath, html, 'utf8');
console.log(`HTML: ${htmlPath}`);

try {
  const { default: puppeteer } = await import('puppeteer-core');
  const browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page = await browser.newPage();
  await page.setViewport({ width: 1123, height: 794, deviceScaleFactor: 1 });
  await page.goto('file://' + htmlPath, { waitUntil: 'domcontentloaded' });
  const pdfPath = path.join(OUT_DIR, 'tabletype-sheet-a4.pdf');
  await page.pdf({
    path: pdfPath,
    format: 'A4',
    landscape: true,
    printBackground: true,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    preferCSSPageSize: true,
  });
  await page.screenshot({ path: path.join(OUT_DIR, 'sheet-preview.png') });
  await browser.close();
  console.log(`PDF: ${pdfPath}`);
  console.log(`PNG: ${path.join(OUT_DIR, 'sheet-preview.png')}`);
} catch (err) {
  console.warn('PDF не сгенерирован (есть HTML для печати из браузера):', err.message);
}
