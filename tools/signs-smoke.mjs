#!/usr/bin/env node
/** Headless-проверка страницы «Дактиль» и DTW-классификатора. */
import puppeteer from 'puppeteer-core';

const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.TT_URL || 'http://127.0.0.1:8765/signs/';
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(URL, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => window.__signs?.ready === true, { timeout: 20000 });
await page.waitForFunction(() => window.__signs?.modelReady === true, { timeout: 40000 });
const result = await page.evaluate(async () => {
  const modelCheck = await window.__signs.testModel();
  const { normalizeLandmarks } = window.__signs;
  const pose = (variant) => {
    const pts = [];
    for (let i = 0; i < 21; i++) {
      pts.push({ x: 0.5 + 0.02 * (i - 10) + 0.01 * variant, y: 0.8 - 0.03 * i, z: 0 });
    }
    pts[0] = { x: 0.5, y: 0.8, z: 0 };
    pts[9] = { x: 0.5 + 0.01 * variant, y: 0.55, z: 0 };
    return pts;
  };
  const a = normalizeLandmarks(pose(0), 'Right');
  const b = normalizeLandmarks(pose(5), 'Right');
  window.__signs.clear();
  window.__signs.addSyntheticSample('А', [a, a, a]);
  window.__signs.addSyntheticSample('Б', [b, b, b]);
  const res = window.__signs.classify([b]);
  return {
    title: document.title,
    letters: document.querySelectorAll('.letter').length,
    camera: window.__signs.camera,
    label: res.label,
    samples: window.__signs.dataset.samples.length,
    dbInfo: document.querySelector('#db-info')?.textContent || '',
    noSign: Boolean(document.querySelector('#btn-record-none')),
    evaluate: Boolean(document.querySelector('#btn-evaluate')),
    videoImport: Boolean(document.querySelector('#import-videos')),
    modelShape: modelCheck?.shape || null,
  };
});
console.log(result);
console.log('errors:', errors.length ? errors.slice(0, 5) : 'нет');
await browser.close();
if (result.letters !== 33 || !result.camera || result.label !== 'Б' || !result.dbInfo.includes('Bukva') || !result.dbInfo.includes('Slovo') || !result.noSign || !result.evaluate || !result.videoImport || JSON.stringify(result.modelShape) !== JSON.stringify([1,34]) || errors.length) process.exitCode = 1;
