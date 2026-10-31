#!/usr/bin/env node
/**
 * Печатный калибровочный лист TableType: **координатная сетка** (без клавиш).
 * Пользователь кладёт руки как удобно; приложение по сетке/маркерам запоминает,
 * куда он тапает каждую клавишу (личная раскладка).
 *
 * Запуск: node tools/gen-sheet.mjs
 * Результат: docs/print/tabletype-sheet.html/.pdf + превью PNG.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { SHEET } from '../app/engine/sheet.js';

const CHROME_PATH = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const OUT_DIR = path.resolve('docs/print');
mkdirSync(OUT_DIR, { recursive: true });

const markersSvg = SHEET.markers
  .map(
    (m, i) =>
      `<rect x="${m.x - 10}" y="${m.y - 10}" width="20" height="20" fill="#000"/>` +
      `<text x="${m.x}" y="${m.y + 2.2}" fill="#fff" font-size="6" font-weight="800" text-anchor="middle">${i + 1}</text>`,
  )
  .join('\n');

const g = SHEET.grid;
const gridLines = [];
for (let i = 0; i <= g.cols; i++) {
  const x = g.x0 + i * g.stepMm;
  gridLines.push(`<line x1="${x}" y1="${g.y0}" x2="${x}" y2="${g.y0 + g.rows * g.stepMm}" stroke="${i % 5 === 0 ? '#333' : '#aaa'}" stroke-width="${i % 5 === 0 ? 0.35 : 0.18}"/>`);
}
for (let j = 0; j <= g.rows; j++) {
  const y = g.y0 + j * g.stepMm;
  gridLines.push(`<line x1="${g.x0}" y1="${y}" x2="${g.x0 + g.cols * g.stepMm}" y2="${y}" stroke="${j % 5 === 0 ? '#333' : '#aaa'}" stroke-width="${j % 5 === 0 ? 0.35 : 0.18}"/>`);
}
// подписи осей в мм
const axisLabels = [];
for (let i = 0; i <= g.cols; i += 5) {
  axisLabels.push(`<text x="${g.x0 + i * g.stepMm}" y="${g.y0 - 2}" font-size="2.4" text-anchor="middle" fill="#555">${i * g.stepMm}</text>`);
}
for (let j = 0; j <= g.rows; j += 3) {
  axisLabels.push(`<text x="${g.x0 - 2}" y="${g.y0 + j * g.stepMm + 0.8}" font-size="2.4" text-anchor="end" fill="#555">${j * g.stepMm}</text>`);
}

const html = `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8" />
<title>TableType — координатная сетка A4</title>
<style>
  @page { size: A4 landscape; margin: 0; }
  html, body { margin: 0; padding: 0; background: #fff; }
  .page { width: 297mm; height: 210mm; overflow: hidden; }
  svg { display: block; font-family: -apple-system, "Helvetica Neue", Arial, sans-serif; }
</style>
</head>
<body>
<section class="page">
  <svg xmlns="http://www.w3.org/2000/svg" width="297mm" height="210mm" viewBox="0 0 297 210">
    <rect width="297" height="210" fill="#fff"/>
    ${markersSvg}
    ${gridLines.join('\n')}
    ${axisLabels.join('\n')}
    <text x="40" y="8" font-size="5.2" font-weight="800">TableType · координатная сетка для раскладки</text>
    <text x="40" y="14" font-size="3">Печать 100% (Actual size), A4 landscape. Верх листа — ОТ СЕБЯ (к монитору).</text>
    <text x="4" y="42" font-size="2.7">Положите лист на стол.</text>
    <text x="4" y="48" font-size="2.7">Руки — как удобно,</text>
    <text x="4" y="54" font-size="2.7">прямо на сетку.</text>
    <text x="4" y="64" font-size="2.7">В приложении:</text>
    <text x="4" y="70" font-size="2.7">«лист» → маркеры,</text>
    <text x="4" y="76" font-size="2.7">затем «мастер</text>
    <text x="4" y="82" font-size="2.7">калибровки».</text>
    <text x="4" y="92" font-size="2.7">Приложение назовёт</text>
    <text x="4" y="98" font-size="2.7">клавишу — тапните</text>
    <text x="4" y="104" font-size="2.7">пальцем в удобное</text>
    <text x="4" y="110" font-size="2.7">место на сетке.</text>
    <text x="4" y="120" font-size="2.7">Клавиши будут</text>
    <text x="4" y="126" font-size="2.7">построены по вашим</text>
    <text x="4" y="132" font-size="2.7">точкам.</text>
    <text x="${g.x0}" y="204" font-size="2.6">100 мм — проверка масштаба</text>
    <line x1="${g.x0}" y1="200" x2="${g.x0 + 100}" y2="200" stroke="#000" stroke-width="0.6"/>
    <line x1="${g.x0}" y1="198" x2="${g.x0}" y2="202" stroke="#000" stroke-width="0.4"/>
    <line x1="${g.x0 + 100}" y1="198" x2="${g.x0 + 100}" y2="202" stroke="#000" stroke-width="0.4"/>
  </svg>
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
