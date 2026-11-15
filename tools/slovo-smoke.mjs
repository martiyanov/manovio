#!/usr/bin/env node
/** Headless-проверка страницы «Слова РЖЯ»: камера, MediaPipe, MViT 1001 класс. */
import puppeteer from 'puppeteer-core';
const CHROME = process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.TT_URL || 'http://127.0.0.1:8765/slovo/';
const browser = await puppeteer.launch({
  executablePath: CHROME, headless: true,
  args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(URL, { waitUntil: 'networkidle2' });
await page.waitForFunction(() => window.__slovo?.ready === true, { timeout: 20000 });
await page.waitForFunction(() => window.__slovo?.mvitReady === true, { timeout: 60000 });
await page.waitForFunction(() => window.__slovo?.camera === true, { timeout: 20000 });
const result = await page.evaluate(async () => ({
  title: document.title,
  ready: window.__slovo.ready,
  camera: window.__slovo.camera,
  model: Boolean(window.__slovo.model),
  status: document.querySelector('#model-status')?.textContent || '',
  candidates: document.querySelector('#candidates')?.textContent || '',
  words: document.querySelector('#text')?.value || '',
  mvit: await window.__slovo.testMViT(),
  dictionary: document.querySelectorAll('.dict-item').length,
  videoImport: Boolean(document.querySelector('#import-video')),
}));
console.log(result);
console.log('errors:', errors.length ? errors.slice(0, 5) : 'нет');
await browser.close();
if (!result.ready || !result.camera || !result.status.includes('MViT') || JSON.stringify(result.mvit?.shape) !== JSON.stringify([1,1001]) || result.dictionary < 10 || !result.videoImport || errors.length) process.exitCode = 1;
