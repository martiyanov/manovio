/**
 * Раскладки по умолчанию.
 *
 * Идея: самые частые буквы — одиночные пальцы (проще всего), менее частые —
 * пары пальцев одной руки, редкие — пары «левая+правая», служебные действия —
 * большие пальцы, слова-макросы — четыре пальца и больше.
 *
 * Код аккорда: "L:01000|R:00000" (L/R = левая/правая рука,
 * биты: большой, указательный, средний, безымянный, мизинец).
 * Порядок мышц/пальцев один и тот же для обеих раскладок, чтобы
 * переучиваться было дешевле.
 *
 * Все раскладки редактируются в UI (JSON) и проверяются validateMap().
 * Никаких скрытых магических кодов: словарь — это данные.
 */

export const SYSTEM_TOKENS = {
  space: { label: '␣', description: 'пробел' },
  backspace: { label: '⌫', description: 'удалить символ' },
  enter: { label: '⏎', description: 'перевод строки' },
  lang: { label: 'ЯЗ', description: 'переключить раскладку' },
};

export function tokenLabel(token) {
  if (SYSTEM_TOKENS[token]) return SYSTEM_TOKENS[token].label;
  return token;
}

/** code из массивов имён пальцев: C(['index','middle'], ['pinky']). */
export function C(left = [], right = []) {
  const toBits = (side, fingers) => {
    const bits = ['0', '0', '0', '0', '0'];
    const order = ['thumb', 'index', 'middle', 'ring', 'pinky'];
    for (const f of fingers) {
      const i = order.indexOf(f);
      if (i < 0) throw new Error(`Неизвестный палец: ${f}`);
      bits[i] = '1';
    }
    return bits.join('');
  };
  return `L:${toBits('L', left)}|R:${toBits('R', right)}`;
}

/** Превращает список [code, tokens] в объект с проверкой дубликатов. */
export function buildMap(entries, name = 'map') {
  const map = {};
  const errors = [];
  for (const [code, tokens] of entries) {
    if (!/^L:[01]{5}\|R:[01]{5}$/.test(code)) {
      errors.push(`${name}: плохой код ${code}`);
      continue;
    }
    if (map[code]) errors.push(`${name}: дубликат кода ${code} (${map[code]} и ${tokens})`);
    if (!Array.isArray(tokens) || tokens.length === 0) {
      errors.push(`${name}: пустые токены для ${code}`);
      continue;
    }
    map[code] = tokens.map(String);
  }
  if (errors.length) throw new Error(errors.join('\n'));
  return map;
}

// ---------- общие служебные аккорды (одинаковы для всех языков) ----------
export const COMMON_ENTRIES = [
  [C(['thumb']), ['backspace']], // большой палец левой руки
  [C([], ['thumb']), ['enter']], // большой палец правой руки
  [C(['thumb'], ['thumb']), ['lang']], // оба больших — переключить язык
  [C(['index'], ['index']), ['space']], // оба указательных — пробел
  [C(['index', 'middle', 'ring']), [',']],
  [C([], ['index', 'middle', 'ring']), ['.']],
  [C(['index', 'middle', 'pinky']), ['?']],
  [C([], ['index', 'middle', 'pinky']), ['!']],
  [C(['middle', 'ring', 'pinky']), ['-']],
  [C([], ['middle', 'ring', 'pinky']), [':']],
];

// ---------- русская раскладка ----------
export const RU_ENTRIES = [
  // 8 самых частых букв — один палец
  [C(['index']), ['е']],
  [C([], ['index']), ['о']],
  [C(['middle']), ['а']],
  [C([], ['middle']), ['и']],
  [C(['ring']), ['т']],
  [C([], ['ring']), ['н']],
  [C(['pinky']), ['с']],
  [C([], ['pinky']), ['р']],

  // пары пальцев одной руки — ещё 12 букв
  [C(['index', 'middle']), ['в']],
  [C(['middle', 'ring']), ['л']],
  [C(['ring', 'pinky']), ['к']],
  [C(['index', 'ring']), ['м']],
  [C(['index', 'pinky']), ['д']],
  [C(['middle', 'pinky']), ['п']],
  [C([], ['index', 'middle']), ['у']],
  [C([], ['middle', 'ring']), ['я']],
  [C([], ['ring', 'pinky']), ['ы']],
  [C([], ['index', 'ring']), ['ь']],
  [C([], ['index', 'pinky']), ['г']],
  [C([], ['middle', 'pinky']), ['з']],

  // пары «левая + правая рука» — 13 редких букв
  [C(['index'], ['middle']), ['ц']],
  [C(['index'], ['ring']), ['ш']],
  [C(['index'], ['pinky']), ['й']],
  [C(['middle'], ['index']), ['ч']],
  [C(['middle'], ['middle']), ['б']],
  [C(['middle'], ['ring']), ['ъ']],
  [C(['middle'], ['pinky']), ['ё']],
  [C(['ring'], ['index']), ['щ']],
  [C(['ring'], ['middle']), ['э']],
  [C(['ring'], ['ring']), ['ж']],
  [C(['ring'], ['pinky']), ['ф']],
  [C(['pinky'], ['ring']), ['ю']],
  [C(['pinky'], ['pinky']), ['х']],

  // макросы: сочетания четырёх и более пальцев
  [C(['index', 'middle', 'ring', 'pinky']), ['не']],
  [C([], ['index', 'middle', 'ring', 'pinky']), ['то']],
  [C(['index', 'middle', 'ring', 'pinky'], ['thumb']), ['что']],
  [C(['thumb'], ['index', 'middle', 'ring', 'pinky']), ['это']],
  [C(['index', 'middle', 'ring', 'pinky'], ['index', 'middle', 'ring', 'pinky']), ['привет']],
];

// ---------- английская раскладка ----------
export const EN_ENTRIES = [
  [C(['index']), ['e']],
  [C(['middle']), ['t']],
  [C(['ring']), ['i']],
  [C(['pinky']), ['s']],
  [C([], ['index']), ['o']],
  [C([], ['middle']), ['a']],
  [C([], ['ring']), ['n']],
  [C([], ['pinky']), ['h']],

  [C(['index', 'middle']), ['r']],
  [C(['middle', 'ring']), ['l']],
  [C(['ring', 'pinky']), ['d']],
  [C(['index', 'ring']), ['c']],
  [C(['index', 'pinky']), ['u']],
  [C(['middle', 'pinky']), ['m']],
  [C([], ['index', 'middle']), ['w']],
  [C([], ['middle', 'ring']), ['f']],
  [C([], ['ring', 'pinky']), ['g']],
  [C([], ['index', 'ring']), ['y']],
  [C([], ['index', 'pinky']), ['p']],
  [C([], ['middle', 'pinky']), ['b']],

  [C(['index'], ['middle']), ['q']],
  [C(['middle'], ['index']), ['z']],
  [C(['middle'], ['middle']), ['k']],
  [C(['ring'], ['ring']), ['j']],
  [C(['pinky'], ['pinky']), ['x']],
  [C(['index'], ['pinky']), ['v']],

  [C(['index', 'middle', 'ring', 'pinky']), ['the']],
  [C([], ['index', 'middle', 'ring', 'pinky']), ['and']],
  [C(['index', 'middle', 'ring', 'pinky'], ['index', 'middle', 'ring', 'pinky']), ['ing']],
  [C(['thumb'], ['index', 'middle', 'ring', 'pinky']), ['that']],
  [C(['index', 'middle', 'ring', 'pinky'], ['thumb']), ['you']],
];

export const COMMON_MAP = buildMap(COMMON_ENTRIES, 'common');
export const LANG_MAPS = {
  ru: buildMap([...COMMON_ENTRIES, ...RU_ENTRIES], 'ru'),
  en: buildMap([...COMMON_ENTRIES, ...EN_ENTRIES], 'en'),
};

export const LANGUAGES = [
  { id: 'ru', label: 'РУС' },
  { id: 'en', label: 'ENG' },
];

export function activeMap(lang) {
  return LANG_MAPS[lang] || LANG_MAPS.ru;
}

/** Обратный поиск: какой аккорд печатает токен. */
export function findCodeForToken(lang, token) {
  const map = activeMap(lang);
  for (const [code, tokens] of Object.entries(map)) {
    if (tokens.length === 1 && tokens[0] === token) return code;
  }
  return null;
}

/**
 * Проверка пользовательской раскладки из JSON.
 * @returns {{ok: boolean, errors: string[]}}
 */
export function validateMap(obj) {
  const errors = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    return { ok: false, errors: ['раскладка должна быть объектом {код: [токены]}'] };
  }
  const seenTokens = new Map();
  for (const [code, tokens] of Object.entries(obj)) {
    if (!/^L:[01]{5}\|R:[01]{5}$/.test(code)) {
      errors.push(`некорректный код: ${code}`);
      continue;
    }
    if (!Array.isArray(tokens) || tokens.length === 0) {
      errors.push(`пустой список токенов для ${code}`);
      continue;
    }
    const size = (code.match(/1/g) || []).length;
    if (size === 0) errors.push(`${code}: пустой аккорд (все пальцы согнуты) — это состояние отдыха`);
    const key = tokens.join('\u0000');
    if (seenTokens.has(key)) errors.push(`токены «${key}» назначены дважды: ${seenTokens.get(key)} и ${code}`);
    seenTokens.set(key, code);
  }
  if (errors.length === 0 && Object.keys(obj).length < 5) {
    errors.push('слишком мало аккордов (меньше 5)');
  }
  return { ok: errors.length === 0, errors };
}

/** Группировка для шпаргалки: по числу задействованных пальцев. */
export function groupMapBySize(map) {
  const groups = new Map();
  for (const [code, tokens] of Object.entries(map)) {
    const size = parseChordSize(code);
    if (!groups.has(size)) groups.set(size, []);
    groups.get(size).push({ code, tokens });
  }
  return [...groups.entries()].sort((a, b) => a[0] - b[0]);
}

function parseChordSize(code) {
  return (code.match(/1/g) || []).length;
}
