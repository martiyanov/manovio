# Деплой пилота Bookie / Дактиль

Статическое приложение без серверной логики: камера обрабатывается в браузере,
наружу ничего не уходит. Для камеры **обязателен HTTPS** (или localhost).

## Сборка

```sh
node tools/build-site.mjs
# результат: dist/ (~79 МБ, включая MediaPipe, ONNX Runtime и модель Bukva)
tar -czf bookie-site.tar.gz -C dist .
```

В `dist/`:
- `/pilot/` — страница теста с согласием и инструкцией для глухих участников;
- `/signs/` — дактиль РЖЯ (обучение/распознавание);
- `/app/` — Bookie;
- `/signs/db/` — база, модель, лицензии.

## Варианты заливки

### VPS + nginx

1. Скопируйте содержимое `dist/` в `/var/www/bookie/`.
2. Возьмите `dist/nginx.conf.example`, подставьте домен и путь.
3. Выпустите TLS (Let's Encrypt/certbot). Без HTTPS камера не откроется.
4. Проверьте: `/pilot/`, `/signs/`, `/signs/db/models/bukva-mobilenetv2-tsm.onnx` → 200,
   `.wasm` отдаётся как `application/wasm`.

### Netlify / Cloudflare Pages / Vercel

- Build command: `node tools/build-site.mjs`
- Publish directory: `dist`
- `dist/_headers` уже задаёт MIME для `.wasm`/`.onnx`.
- Подключите домен и HTTPS в панели.

### GitHub Pages

Статическую сборку нужно положить в отдельную ветку/`gh-pages`; корень — `dist/`.
Проверьте, что относительные пути `/app/`, `/signs/` работают (сайт должен быть
в корне домена, не в подпапке).

## Проверка после заливки

- `/pilot/` открывается, ссылки ведут на `/signs/` и `/app/`.
- На `/signs/` запрашивается камера; после разрешения видна рука.
- `/signs/db/dactyl.json` → JSON; модель ONNX → 200.
- На iPhone/Android камера тоже требует HTTPS.

## Ограничение пилота

`/signs/` сейчас использует **DTW-обучение под конкретную руку**, а не
предобученную Bukva-модель. Это честный пилот интерфейса и обратной связи;
для обобщения на всех носителей РЖЯ нужна модель Bukva/Slovo и независимый
signer-independent тест. Не называйте пилот «полным переводчиком РЖЯ».
