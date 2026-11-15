#!/usr/bin/env node
/** Проверка формы метрик пилота: сохранение, сводка, экспорт. */
import puppeteer from 'puppeteer-core';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true, args: ['--no-sandbox'],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(process.env.TT_URL || 'http://127.0.0.1:8765/pilot/metrics.html', { waitUntil: 'networkidle2' });
await page.evaluate(() => localStorage.removeItem('tabletype.pilot.metrics.v1'));
await page.evaluate(() => {
  const f = document.querySelector('#form');
  const set = (n, v) => { f.elements[n].value = v; };
  set('organization', 'Тестовая школа'); set('city', 'Москва'); set('date', '2026-11-15');
  set('participants', '5'); set('dactylTotal', '10'); set('dactylCorrect', '7');
  set('wordsTotal', '10'); set('wordsCorrect', '6'); set('firstResultSec', '12');
  set('latencyMs', '250'); set('manualFixes', '3'); set('usability', '4'); set('trust', '3');
  set('willingness', 'скорее да'); f.requestSubmit();
});
const out = await page.evaluate(() => ({
  sessions: JSON.parse(localStorage.getItem('tabletype.pilot.metrics.v1') || '[]').length,
  summary: document.querySelector('#summary')?.textContent || '',
  list: document.querySelector('#list')?.textContent || '',
}));
console.log(out);
console.log('errors:', errors.length ? errors : 'нет');
await browser.close();
if (out.sessions !== 1 || !out.summary.includes('сессий: 1') || !out.list.includes('Тестовая школа') || errors.length) process.exitCode = 1;
