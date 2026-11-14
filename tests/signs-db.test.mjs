/** Проверка локальной базы жестов РЖЯ и скачанной модели Bukva. */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';

const db = 'signs/db';
const readJson = (name) => JSON.parse(readFileSync(`${db}/${name}`, 'utf8'));

test('база дактиля: 33 буквы, no_event и порядок классов Bukva', () => {
  const d = readJson('dactyl.json');
  assert.equal(d.letters.length, 33);
  assert.equal(d.classes.length, 34);
  assert.equal(d.classes[0].label, 'no_event');
  assert.equal(d.classes[1].label, 'Ё');
  assert.deepEqual(d.letters, ['А','Б','В','Г','Д','Е','Ё','Ж','З','И','Й','К','Л','М','Н','О','П','Р','С','Т','У','Ф','Х','Ц','Ч','Ш','Щ','Ъ','Ы','Ь','Э','Ю','Я']);
  assert.equal(d.classes[2].label, 'А');
  assert.equal(d.model.path, 'models/bukva-mobilenetv2-tsm.onnx');
  assert.ok(d.dataset.samples > 3000);
});

test('база жестов Slovo: 1000 классов, источники и модель на месте', () => {
  const signs = readJson('rsl-signs.json');
  assert.equal(signs.count, 1000);
  assert.equal(signs.signs.length, 1000);
  assert.equal(signs.dactylCount, 33);
  assert.equal(signs.signCount, 967);
  assert.equal(new Set(signs.signs.map((s) => s.id)).size, 1000);
  assert.ok(signs.signs.some((s) => s.text.toLowerCase().startsWith('привет')));
  const sources = readJson('sources.json');
  assert.ok(sources.datasets.some((d) => d.name === 'Bukva' && d.license.includes('CC BY-SA')));
  assert.ok(sources.datasets.some((d) => d.name === 'Slovo' && d.samples === 20400));
  const modelPath = `${db}/models/bukva-mobilenetv2-tsm.onnx`;
  assert.ok(existsSync(modelPath));
  assert.equal(statSync(modelPath).size, 9082357);
  const sha = createHash('sha256').update(readFileSync(modelPath)).digest('hex');
  assert.equal(sha, 'c8bff60a5da17f63d45a4d0fa348b402938d2fb5db8c672cf8b7ca04ec0c3dba');
  assert.ok(existsSync(`${db}/licenses/bukva-license.pdf`));
  assert.ok(existsSync(`${db}/licenses/slovo-license.pdf`));
});

test('Slovo: аннотации и официальный split на месте', () => {
  const text = readFileSync(`${db}/slovo-annotations.csv`, 'utf8');
  const lines = text.trim().split('\n');
  assert.equal(lines.length, 20401, '20 400 клипов + заголовок');
  assert.ok(lines[0].includes('attachment_id'));
  const summary = readJson('slovo-splits.json');
  assert.equal(summary.rows, 20400);
  assert.equal(summary.classes, 1001);
  assert.equal(summary.signClasses, 1000);
  assert.equal(summary.trainRows, 15300);
  assert.equal(summary.testRows, 5100);
  assert.equal(summary.signers, 194);
});
