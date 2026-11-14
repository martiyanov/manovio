/** Тренер компактной landmark-модели Slovo: synthetic end-to-end. */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('Slovo trainer: train/test split и centroids без утечки test', () => {
  const dir = mkdtempSync(join(tmpdir(), 'slovo-trainer-'));
  try {
    const labels = ['Ё', 'А', 'Р', 'Е', 'Ч'];
    const annotations = ['attachment_id\ttext\tuser_id\theight\twidth\tlength\ttrain'];
    const landmarks = {};
    let seed = 7;
    const rand = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
    for (let li = 0; li < labels.length; li++) {
      for (let j = 0; j < 4; j++) {
        const id = `clip_${li}_${j}`;
        annotations.push(`${id}\t${labels[li]}\tu${j % 2}\t720\t1280\t30\t${j < 3 ? 'True' : 'False'}`);
        const frames = [];
        for (let f = 0; f < 8; f++) {
          const hand = () => Array.from({ length: 21 }, () => ({ x: rand(), y: rand(), z: 0 }));
          frames.push({ 'hand 1': hand(), 'hand 2': hand() });
        }
        landmarks[id] = frames;
      }
    }
    const lp = join(dir, 'landmarks.json');
    const ap = join(dir, 'annotations.csv');
    const op = join(dir, 'model.json');
    writeFileSync(lp, JSON.stringify(landmarks));
    writeFileSync(ap, annotations.join('\n') + '\n');
    const run = spawnSync('python3', [
      'tools/train_slovo_landmarks.py',
      '--landmarks', lp,
      '--annotations', ap,
      '--out', op,
    ], { encoding: 'utf8' });
    assert.equal(run.status, 0, run.stderr);
    const model = JSON.parse(readFileSync(op, 'utf8'));
    assert.equal(model.type, 'slovo-landmark-centroids');
    assert.equal(model.classes.length, 5);
    assert.equal(model.eval.trainSamples, 15);
    assert.equal(model.eval.testSamples, 5);
    assert.ok(model.centroids.length === 5);
    assert.ok(model.eval.testTop1 >= 0 && model.eval.testTop1 <= 1);
    assert.ok(model.centroids[0].length > 100);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
