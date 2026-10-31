#!/usr/bin/env node
/**
 * Печатный калибровочный лист TableType (A4 landscape, 100%):
 *  - страница 1: веерная клавиатура (те же усечённые сектора, что на экране)
 *    + 4 чёрных маркера + крестики под запястья;
 *  - страница 2: сетка 20 мм с маркерами (можно печатать отдельно для привязки).
 * Результат: docs/print/tabletype-sheet.html/.pdf + превью PNG.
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
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const markersSvg = SHEET.markers
  .map(
    (m, i) =>
      `<rect x="${m.x - 10}" y="${m.y - 10}" width="20" height="20" fill="#000"/>` +
      `<text x="${m.x}" y="${m.y + 2.2}" fill="#fff" font-size="6" font-weight="800" text-anchor="middle">${i + 1}</text>`,
  )
  .join('\n');

const keysSvg = SHEET_KEYS.map((key) => {
  const pts = key.corners.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
  const fs = key.kind === 'thumb' ? 2.6 : 3.4;
  return (
    `<polygon points="${pts}" fill="#fff" stroke="#222" stroke-width="0.28"/>` +
    `<text x="${key.cx.toFixed(2)}" y="${(key.cy + 1.1).toFixed(2)}" font-size="${fs}" font-weight="600" text-anchor="middle">${esc(label(key))}</text>`
  );
}).join('\n');

const crossesSvg = ['L', 'R']
  .map((side) => {
    const o = SHEET.fan.origin[side];
    return (
      `<g stroke="#c026d3" stroke-width="0.5">` +
      `<line x1="${o.x - 5}" y1="${o.y}" x2="${o.x + 5}" y2="${o.y}"/>` +
      `<line x1="${o.x}" y1="${o.y - 5}" x2="${o.x}" y2="${o.y + 5}"/></g>` +
      `<text x="${o.x}" y="${o.y - 10}" fill="#a21caf" font-size="2.6" text-anchor="middle">запястье</text>`
    );
  })
  .join('\n');

const gridLines = [];
const GX = 48.5;
const GY = 5;
for (let i = 0; i <= 10; i++) {
  gridLines.push(`<line x1="${GX + i * 20}" y1="${GY}" x2="${GX + i * 20}" y2="${GY + 200}" stroke="#999" stroke-width="0.2"/>`);
  gridLines.push(`<line x1="${GX}" y1="${GY + i * 20}" x2="${GX + 200}" y2="${GY + i * 20}" stroke="#999" stroke-width="0.2"/>`);
}

const page1 = `
<section class="page">
  <svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">
    <rect width="297" height="210" fill="#fff"/>
    ${markersSvg}
    <text x="40" y="9" font-size="6" font-weight="800">TableType · печатный лист калибровки</text>
    <text x="40" y="15" font-size="3.1">Печать 100% (Actual size), A4 landscape, без полей. Верх листа — ОТ СЕБЯ (к монитору).</text>
    <text x="212" y="9" font-size="4" font-weight="700">↑ этот край — от себя</text>
    ${crossesSvg}
    ${keysSvg}
    <line x1="90" y1="48" x2="190" y2="48" stroke="#000" stroke-width="0.6"/>
    <text x="90" y="45" font-size="2.6">100 мм — проверка масштаба</text>
    <text x="90" y="57" font-size="2.8">Положите лист на стол, поставьте запястья на крестики, накройте руками.
В приложении: «лист» → «найти маркеры» (или кликните маркеры 1–4).</text>
    <text x="90" y="64" font-size="2.8">Клавиши — те же веерные сектора, что на экране; печатайте по ним пальцами.</text>
  </svg>
</section>`;

const page2 = `
<section class="page">
  <svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">
    <rect width="297" height="210" fill="#fff"/>
    ${markersSvg}
    ${gridLines.join('\n')}
    <text x="40" y="9" font-size="5" font-weight="800">TableType · калибровочная сетка 20 мм</text>
    <text x="40" y="15" font-size="3">Для привязки/проверки масштаба и наклона. Печать 100%, A4 landscape. Можно печатать эту страницу отдельно.</text>
  </svg>
</section>`;

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>TableType — печатный лист калибровки A4</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  .page { width: 297mm; height: 210mm; page-break-after: always; overflow: hidden; }
  .page:last-child { page-break-after: auto; }
  svg { display: block; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; fill: #111; }
</style>
</head>
<body>
${page1}
${page2}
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
