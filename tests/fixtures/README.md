# Тестовые изображения

- `palm-open.jpg` — открытая ладонь, Wikimedia Commons, файл «Left-palm.jpg»,
  автор 些細な日常 (nagahitoyuki.com), лицензия **CC BY-SA 4.0**,
  https://commons.wikimedia.org/wiki/File:Left-palm.jpg
- `palm-open-mirrored.jpg` — горизонтальное зеркало `palm-open.jpg` (для проверки
  инвариантности handedness при зеркалировании).

Используются в `tools/smoke.mjs` и для ручной проверки через
`window.__tabletype.detectImage('/tests/fixtures/palm-open.jpg')`:
настоящая фотография проходит через MediaPipe и анализатор, проверяются
extension пальцев и зеркалирование handedness.
