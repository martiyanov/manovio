#!/usr/bin/env node
/** Собирает on-prem релиз: dist + LICENSE/NOTICE + tar/zip + SHA256. */
import { cpSync, mkdirSync, writeFileSync, readFileSync, statSync, createReadStream } from 'node:fs';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const version = process.env.VERSION || JSON.parse(readFileSync('package.json', 'utf8')).version;
const name = `ladon-rsl-${version}`;
const releases = path.resolve('releases');
mkdirSync(releases, { recursive: true });

execFileSync('node', ['tools/build-site.mjs'], { stdio: 'inherit' });
for (const f of ['LICENSE', 'NOTICE']) cpSync(f, path.join('dist', f));

const tar = path.join(releases, `${name}.tar.gz`);
const zip = path.join(releases, `${name}.zip`);
execFileSync('tar', ['-czf', tar, '-C', 'dist', '.']);
execFileSync('zip', ['-qr', zip, '.'], { cwd: 'dist' });

const sha = (file) => new Promise((resolve, reject) => {
  const h = createHash('sha256');
  createReadStream(file).on('data', (chunk) => h.update(chunk)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
});
const files = [tar, zip];
const sums = [];
for (const f of files) sums.push(`${await sha(f)}  ${path.basename(f)}  ${statSync(f).size} bytes`);
writeFileSync(path.join(releases, 'SHA256SUMS'), sums.join('\n') + '\n');
writeFileSync(path.join(releases, `${name}.json`), JSON.stringify({
  name, version, builtAt: new Date().toISOString(),
  files: files.map((f) => ({ file: path.basename(f), bytes: statSync(f).size })),
  note: 'On-prem package. Models/annotations keep their own CC BY-SA licenses; see NOTICE.',
}, null, 2));
console.log(`release: ${tar} (${(statSync(tar).size / 1048576).toFixed(1)} MB)`);
console.log(`release: ${zip} (${(statSync(zip).size / 1048576).toFixed(1)} MB)`);
console.log(`checksums: ${path.join(releases, 'SHA256SUMS')}`);
