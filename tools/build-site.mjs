#!/usr/bin/env node
/** Сборка статического сайта для деплоя: app + signs + pilot в dist/. */
import { cpSync, mkdirSync, rmSync, writeFileSync, statSync, readdirSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const dist = path.join(root, 'dist');
rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
for (const dir of ['app', 'signs', 'slovo', 'pilot']) {
  cpSync(path.join(root, dir), path.join(dist, dir), {
    recursive: true,
    filter: (src) =>
      !src.includes(`${path.sep}signs${path.sep}db${path.sep}data`) &&
      !src.endsWith('.part'),
  });
}
writeFileSync(path.join(dist, 'index.html'), `<!doctype html><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=/pilot/"><title>Bookie</title><a href="/pilot/">Bookie / Дактиль</a>\n`);
writeFileSync(path.join(dist, '_headers'), `/*\n  X-Content-Type-Options: nosniff\n/*.wasm\n  Content-Type: application/wasm\n/*.onnx\n  Content-Type: application/octet-stream\n`);
writeFileSync(path.join(dist, 'nginx.conf.example'), `server {\n  listen 443 ssl http2;\n  server_name example.com;\n  root /var/www/bookie;\n  index index.html;\n  location / { try_files $uri $uri/ =404; }\n  location ~* \\\\.wasm$ { default_type application/wasm; }\n  location ~* \\\\.onnx$ { default_type application/octet-stream; }\n  # HTTPS обязателен для getUserMedia.\n}\n`);
function dirSize(p) { let n = 0; for (const f of readdirSync(p)) { const q = path.join(p, f); const st = statSync(q); n += st.isDirectory() ? dirSize(q) : st.size; } return n; }
console.log(`dist готов: ${(dirSize(dist) / 1048576).toFixed(1)} МБ`);
console.log('Залейте содержимое dist/ в корень домена; HTTPS обязателен.');
