# On-prem релиз

```sh
VERSION=0.1.0-pilot node tools/package-release.mjs
```

Результат в `releases/` (не коммитится):

- `ladon-rsl-<version>.tar.gz` — ~155 МБ, включает Slovo MViT;
- `ladon-rsl-<version>.zip` — то же для Windows;
- `SHA256SUMS` — контрольные суммы;
- `<version>.json` — метаданные релиза.

Внутри: `dist/` (app/signs/slovo/pilot), `LICENSE`, `NOTICE`, модели
Bukva/Slovo, лицензии. Slovo 140 МБ включён в пакет, но не в Git.
Проверка после распаковки — `docs/pilot/onprem-checklist.md`.
