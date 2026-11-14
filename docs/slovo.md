# Слова РЖЯ (Slovo)

Страница `/slovo/` — распознавание **изолированных** жестов Slovo, а не фраз.
Модель компактная: центроиды landmark-признаков, без 140 МБ vision-модели.

## Данные

- `signs/db/slovo-annotations.csv` — 20 400 размеченных клипов;
  1 000 жестов + `no_event`, 194 подписывающих;
- `signs/db/slovo-splits.json` — официальный split: 15 300 train / 5 100 test;
- landmarks: `slovo_mediapipe.json` (~1.2 ГБ), скачивается отдельно;
- лицензия Slovo: CC BY-SA 4.0 (variant), см. `signs/db/NOTICE.md`.

## Тренер

```sh
python3 tools/train_slovo_landmarks.py \
  --landmarks signs/db/data/slovo_mediapipe.json \
  --annotations signs/db/slovo-annotations.csv \
  --out signs/db/slovo-centroids.json
```

Тренер использует **только train** для центроидов; test — отдельно. Выход:
`classes`, `mean`, `std`, `centroids`, `eval` (train/test top-1, число клипов).
Никаких тестовых клипов в обучении.

## Страница

`/slovo/` поднимает MediaPipe Hands (2 руки), строит те же признаки
(запястье/масштаб, две руки, mean/std/motion) и сравнивает с центроидами.
Показывает топ-5 и вставляет слово вручную; автоматическая вставка — опция.
Если `slovo-centroids.json` нет, страница честно пишет, что модель не обучена.

## Ограничения

- Только изолированные жесты, без грамматики и непрерывного перевода.
- 58–64% top-1 у больших Slovo-моделей; компактные centroids могут быть ниже.
- Нужен независимый тест на других подписывающих и живой фидбек.
- Не использовать test для обучения и не выдавать пилот за переводчик РЖЯ.
