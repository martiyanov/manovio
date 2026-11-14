/**
 * Дактиль РЖЯ — движок нормализации и распознавания по шаблонам.
 *
 * MVP: пользователь записывает по несколько видеопоследовательностей на каждую
 * букву; распознавание — DTW + kNN по нормализованным landmark'ам кисти.
 * Это НЕ signer-independent модель: она учится под конкретную руку/камеру.
 * Позже этот слой заменяется на TSM/TCN, обученный на Bukva/Slovo.
 */

export const DACTYL_LETTERS = [
  'А', 'Б', 'В', 'Г', 'Д', 'Е', 'Ё', 'Ж', 'З', 'И', 'Й',
  'К', 'Л', 'М', 'Н', 'О', 'П', 'Р', 'С', 'Т', 'У', 'Ф',
  'Х', 'Ц', 'Ч', 'Ш', 'Щ', 'Ъ', 'Ы', 'Ь', 'Э', 'Ю', 'Я',
];

export const NO_SIGN = 'no_event';
export const ALL_LABELS = [...DACTYL_LETTERS, NO_SIGN];
export const FEATURE_SIZE = 21 * 3;
const WRIST = 0;
const MIDDLE_MCP = 9;

function point(lm) {
  return Array.isArray(lm) ? { x: lm[0], y: lm[1], z: lm[2] ?? 0 } : lm;
}

/**
 * Нормализация одного кадра: перенос в запястье, масштаб по ладони,
 * поворот так, чтобы ось «запястье → основание среднего» смотрела вверх.
 * Для левой руки координаты зеркалятся, чтобы шаблоны были общими.
 */
export function normalizeLandmarks(landmarks, handedness = 'Right') {
  if (!Array.isArray(landmarks) || landmarks.length < 21) return null;
  const pts = landmarks.map(point);
  const mirror = handedness === 'Left' ? -1 : 1;
  const wrist = pts[WRIST];
  const middle = pts[MIDDLE_MCP];
  const dx = (middle.x - wrist.x) * mirror;
  const dy = middle.y - wrist.y;
  const scale = Math.hypot(dx, dy) || 1e-6;
  const angle = Math.atan2(dy, dx);
  const rot = -Math.PI / 2 - angle; // ось ладони -> вверх (0,-1)
  const cos = Math.cos(rot);
  const sin = Math.sin(rot);
  const out = new Array(FEATURE_SIZE);
  for (let i = 0; i < 21; i++) {
    const x = (pts[i].x - wrist.x) * mirror / scale;
    const y = (pts[i].y - wrist.y) / scale;
    const z = (pts[i].z ?? 0) / scale;
    out[i * 3] = x * cos - y * sin;
    out[i * 3 + 1] = x * sin + y * cos;
    out[i * 3 + 2] = z;
  }
  return out;
}

/** Расстояние между кадрами (z учитываем с меньшим весом — он шумный). */
export function frameDistance(a, b) {
  let sum = 0;
  for (let i = 0; i < FEATURE_SIZE; i++) {
    const w = i % 3 === 2 ? 0.5 : 1;
    const d = (a[i] - b[i]) * w;
    sum += d * d;
  }
  return Math.sqrt(sum);
}

/** DTW-расстояние между последовательностями кадров. */
export function dtwDistance(a, b) {
  if (!a?.length || !b?.length) return Infinity;
  const n = a.length;
  const m = b.length;
  let prev = new Float64Array(m + 1).fill(Infinity);
  let cur = new Float64Array(m + 1).fill(Infinity);
  prev[0] = 0;
  for (let i = 1; i <= n; i++) {
    cur[0] = Infinity;
    for (let j = 1; j <= m; j++) {
      const cost = frameDistance(a[i - 1], b[j - 1]);
      cur[j] = cost + Math.min(prev[j], cur[j - 1], prev[j - 1]);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[m] / (n + m);
}

/** Прореживание последовательности до maxFrames кадров. */
export function subsampleFrames(frames, maxFrames = 16) {
  if (!frames?.length) return [];
  if (frames.length <= maxFrames) return frames.slice();
  const out = [];
  for (let i = 0; i < maxFrames; i++) {
    out.push(frames[Math.round((i * (frames.length - 1)) / (maxFrames - 1))]);
  }
  return out;
}

/** Статистика датасета: всего образцов и по буквам. */
export function datasetStats(dataset) {
  const counts = {};
  for (const letter of DACTYL_LETTERS) counts[letter] = 0;
  counts[NO_SIGN] = 0;
  for (const s of dataset?.samples || []) {
    if (counts[s.label] == null) counts[s.label] = 0;
    counts[s.label] += 1;
  }
  return { total: dataset?.samples?.length || 0, counts };
}

/**
 * Классификация последовательности по шаблонам.
 * Возвращает лучшую букву, расстояние, уверенность и топ-3.
 */
export function classify(dataset, frames, opts = {}) {
  const samples = dataset?.samples || [];
  if (!samples.length || !frames?.length) {
    return { label: null, distance: Infinity, confidence: 0, ranking: [] };
  }
  const query = subsampleFrames(frames, opts.maxFrames ?? 16);
  const perLabel = new Map();
  let used = 0;
  for (const sample of samples) {
    if (!ALL_LABELS.includes(sample.label)) continue;
    if (opts.maxPerLabel && (perLabel.get(sample.label)?.length || 0) >= opts.maxPerLabel) continue;
    const ref = subsampleFrames(sample.frames, opts.maxFrames ?? 16);
    if (!ref.length) continue;
    const d = dtwDistance(query, ref);
    if (!perLabel.has(sample.label)) perLabel.set(sample.label, []);
    perLabel.get(sample.label).push(d);
    used += 1;
  }
  if (!used) return { label: null, distance: Infinity, confidence: 0, ranking: [] };
  const ranking = [...perLabel.entries()]
    .map(([label, ds]) => ({ label, distance: Math.min(...ds) }))
    .sort((a, b) => a.distance - b.distance);
  const best = ranking[0];
  const second = ranking[1];
  const confidence = second && second.distance > 0
    ? Math.max(0, Math.min(1, 1 - best.distance / second.distance))
    : 1;
  return {
    label: best.label,
    distance: best.distance,
    confidence,
    ranking: ranking.slice(0, 3),
  };
}

/** Создать образец (с проверкой и прореживанием). */
export function makeSample(label, frames, meta = {}) {
  if (!ALL_LABELS.includes(label)) throw new Error(`Неизвестный класс: ${label}`);
  const clean = (frames || []).filter((f) => Array.isArray(f) && f.length === FEATURE_SIZE);
  if (clean.length < 3) throw new Error('Слишком короткий образец — покажите букву дольше');
  return {
    id: `s_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    label,
    frames: subsampleFrames(clean, meta.maxFrames ?? 16),
    handedness: meta.handedness || null,
    createdAt: new Date().toISOString(),
  };
}

/** Сериализация/десериализация датасета. */
export function serializeDataset(dataset) {
  return JSON.stringify({
    version: 1,
    language: 'RSL-dactyl',
    createdAt: dataset?.createdAt || new Date().toISOString(),
    samples: dataset?.samples || [],
  }, null, 2);
}

export function parseDataset(text) {
  const data = typeof text === 'string' ? JSON.parse(text) : text;
  if (!data || !Array.isArray(data.samples)) throw new Error('Некорректный датасет');
  const samples = [];
  for (const s of data.samples) {
    if (!s || !ALL_LABELS.includes(s.label) || !Array.isArray(s.frames)) continue;
    const frames = s.frames.filter((f) => Array.isArray(f) && f.length === FEATURE_SIZE);
    if (frames.length < 3) continue;
    samples.push({
      ...s,
      frames: subsampleFrames(frames, 16),
    });
  }
  return { version: 1, language: 'RSL-dactyl', createdAt: data.createdAt || new Date().toISOString(), samples };
}
