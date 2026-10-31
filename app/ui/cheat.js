/**
 * Шпаргалка по аккордам: карточки с диаграммами пальцев.
 * Строится из текущей раскладки (встроенной или пользовательской).
 */

import { groupMapBySize, tokenLabel, SYSTEM_TOKENS } from '../engine/maps.js';
import { parseCode, BIT_ORDER } from '../engine/chord.js';

const SIZE_TITLES = {
  1: 'Один палец',
  2: 'Два пальца',
  3: 'Три пальца',
  4: 'Четыре пальца',
  5: 'Пять — системные',
};
const SIZE_NOTES = {
  1: 'частые буквы + ⌫/⏎',
  2: 'буквы второй волны, пробел, язык',
  3: 'пунктуация и редкие буквы',
  4: 'макросы: целые слова',
  5: 'макросы и системные',
};

function tokenInfo(tokens) {
  if (tokens.length === 1 && SYSTEM_TOKENS[tokens[0]]) {
    const sys = SYSTEM_TOKENS[tokens[0]];
    return { text: sys.label, desc: sys.description, cls: 'sys' };
  }
  const joined = tokens.map((t) => tokenLabel(t)).join('');
  const macro = tokens.some((t) => t.length > 1 && !SYSTEM_TOKENS[t]);
  return { text: joined, desc: macro ? 'макрос' : '', cls: macro ? 'macro' : '' };
}

function diagram(code) {
  const bits = parseCode(code);
  const wrap = document.createElement('div');
  wrap.className = 'cheat-diagram';
  for (const role of ['L', 'R']) {
    const row = document.createElement('div');
    row.className = 'cheat-hand';
    row.dataset.role = role === 'L' ? 'Left' : 'Right';
    const lbl = document.createElement('span');
    lbl.className = 'hand-lbl';
    lbl.textContent = role === 'L' ? 'Л' : 'П';
    row.appendChild(lbl);
    const dots = document.createElement('span');
    dots.className = 'cheat-dots';
    BIT_ORDER.forEach((finger, i) => {
      const dot = document.createElement('span');
      dot.className = 'cheat-dot' + (bits?.[role]?.[finger] ? ' on' : '');
      dot.title = finger;
      dots.appendChild(dot);
    });
    row.appendChild(dots);
    wrap.appendChild(row);
  }
  return wrap;
}

/**
 * @param {HTMLElement} container
 * @param {Record<string, string[]>} map
 */
export function renderCheatSheet(container, map) {
  container.replaceChildren();
  const groups = groupMapBySize(map);
  for (const [size, entries] of groups) {
    const section = document.createElement('section');
    section.className = 'cheat-group';

    const h3 = document.createElement('h3');
    h3.textContent = `${SIZE_TITLES[size] || `${size} пальцев`} · ${entries.length}${
      SIZE_NOTES[size] ? ` — ${SIZE_NOTES[size]}` : ''
    }`;
    section.appendChild(h3);

    const grid = document.createElement('div');
    grid.className = 'cheat-grid';

    const sorted = [...entries].sort((a, b) => {
      const ta = tokenInfo(a.tokens);
      const tb = tokenInfo(b.tokens);
      return ta.text.localeCompare(tb.text, 'ru');
    });

    for (const entry of sorted) {
      const card = document.createElement('div');
      card.className = 'cheat-card';
      card.title = entry.code;

      const info = tokenInfo(entry.tokens);
      const tokenEl = document.createElement('div');
      tokenEl.className = `cheat-token ${info.cls}`.trim();
      tokenEl.append(document.createTextNode(info.text));
      if (info.desc) {
        const desc = document.createElement('span');
        desc.className = 'token-desc';
        desc.textContent = info.desc;
        tokenEl.appendChild(desc);
      }
      card.appendChild(tokenEl);
      card.appendChild(diagram(entry.code));
      grid.appendChild(card);
    }
    section.appendChild(grid);
    container.appendChild(section);
  }
}
