/**
 * Генерация docs/cheat-sheet.md из раскладок app/engine/maps.js.
 * Запуск: npm run cheatsheet
 */

import { writeFileSync } from 'node:fs';
import { LANG_MAPS, groupMapBySize, tokenLabel, SYSTEM_TOKENS } from '../app/engine/maps.js';
import { parseCode, BIT_ORDER } from '../app/engine/chord.js';

const BIT_ORDER_RU = ['большой', 'указательный', 'средний', 'безымянный', 'мизинец'];
const SIZE_TITLES = {
  1: 'Один палец',
  2: 'Два пальца',
  3: 'Три пальца',
  4: 'Четыре пальца',
  5: 'Пять пальцев',
};

function diagram(code) {
  const bits = parseCode(code);
  if (!bits) return code;
  const row = (side) =>
    BIT_ORDER.map((f) => (bits[side][f] ? '[x]' : '[ ]')).join(' ');
  return `Л ${row('L')}  П ${row('R')}`;
}

function tokenText(tokens) {
  if (tokens.length === 1 && SYSTEM_TOKENS[tokens[0]]) {
    const sys = SYSTEM_TOKENS[tokens[0]];
    return `\`${tokens[0]}\` («${sys.description}»)`;
  }
  return tokens.map((t) => (t.length === 1 ? t : `«${t}»`)).join(' + ');
}

function languageSection(lang, map) {
  const lines = [];
  lines.push(`## Раскладка ${lang === 'ru' ? 'РУС' : 'ENG'}`);
  lines.push('');
  lines.push(`Всего аккордов: **${Object.keys(map).length}**. Порядок точек: ${BIT_ORDER_RU.join(', ')}.`);
  lines.push('');
  for (const [size, entries] of groupMapBySize(map)) {
    lines.push(`### ${SIZE_TITLES[size] || size + ' пальцев'} (${entries.length})`);
    lines.push('');
    lines.push('| Аккорд (Л / П) | Что печатает |');
    lines.push('| --- | --- |');
    const sorted = [...entries].sort((a, b) => {
      const la = tokenLabel(a.tokens[0]);
      const lb = tokenLabel(b.tokens[0]);
      return la.localeCompare(lb, 'ru');
    });
    for (const entry of sorted) {
      lines.push(`| \`${diagram(entry.code)}\` | ${tokenText(entry.tokens)} |`);
    }
    lines.push('');
  }
  return lines;
}

const header = [
  '# TableType: шпаргалка по аккордам',
  '',
  '> Режим «Аккорды»: пальцы согнуты и лежат на столе. Выпрями нужные пальцы,',
  '> удержи ~0,12 с — напечатается буква/слово. Затем верни руку в «отдых»',
  '> (все пальцы согнуты). Служебные аккорды — большими пальцами и их сочетаниями.',
  '',
  'Обозначение: `[x]` — палец выпрямлен (бит 1), `[ ]` — согнут (бит 0).',
  'Л — левая рука, П — правая. Порядок пальцев: большой, указательный, средний,',
  'безымянный, мизинец.',
  '',
  'Файл сгенерирован из `app/engine/maps.js` командой `npm run cheatsheet`.',
  'Раскладку можно переопределить в приложении: «Настройки → JSON раскладки».',
  '',
  '## С чего начать (порядок обучения)',
  '',
  '1. **8 базовых букв** одиночными пальцами: `е о а и т н с р`.',
  '2. **Пробел** — оба указательных пальца. **⌫** — большой палец левой руки. **⏎** — большой правой.',
  '3. **Язык** — оба больших пальца.',
  '4. Пары пальцев одной руки (ещё 12 букв).',
  '5. Редкие буквы парами «левая+правая».',
  '6. Макросы (4+ пальца): целые слова — `не`, `то`, `что`, `это`, `привет`.',
  '',
  '## Ориентир по скорости',
  '',
  'Первая сессия: 8–15 WPM (с подсказками). После недели регулярных тренировок:',
  '20–30 WPM. Это согласуется с исследованиями аккордного и «воздушного» ввода',
  '(ASETNIOP, TapType, стенотипия) — подробности в `docs/research.md`.',
  '',
];

const out = [...header];
for (const lang of ['ru', 'en']) {
  out.push(...languageSection(lang, LANG_MAPS[lang]));
}
out.push('## Служебные токены');
out.push('');
out.push('| Токен | Значение |');
out.push('| --- | --- |');
for (const [token, meta] of Object.entries(SYSTEM_TOKENS)) {
  out.push(`| \`${token}\` | ${meta.description} |`);
}
out.push('');
out.push('## Макросы');
out.push('');
out.push('Любой аккорд может печатать не одну букву, а целое слово (макрос):');
out.push('значение раскладки — массив токенов, поэтому в JSON можно писать');
out.push('`"L:01111|R:00000": ["не"]` или даже `["ч", "т", "о"]`.');
out.push('');

writeFileSync(new URL('../docs/cheat-sheet.md', import.meta.url), out.join('\n'), 'utf8');
console.log('docs/cheat-sheet.md обновлён');
