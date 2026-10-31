/**
 * Автопоиск четырёх чёрных квадратных маркеров печатного листа на кадре.
 *
 * Работает по grayscale-пикселям (без OpenCV): порог → связные компоненты →
 * фильтр по площади/заполнению/квадратности → 4 самых крупных, упорядоченных
 * как TL, TR, BR, BL. Маркеры специально вынесены в углы листа, чтобы кисти
 * их не перекрывали. Если не нашлось — приложение просит ткнуть вручную.
 */

export function detectSheetMarkers(gray, width, height, opts = {}) {
  const threshold = opts.threshold ?? 92;
  const minArea = opts.minArea ?? Math.max(30, Math.round(width * height * 0.0006));
  const maxArea = opts.maxArea ?? Math.round(width * height * 0.08);
  const minFill = opts.minFill ?? 0.55;
  const visited = new Uint8Array(width * height);
  const comps = [];
  const stack = [];

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const start = y * width + x;
      if (visited[start] || gray[start] > threshold) continue;
      let count = 0;
      let minX = x;
      let maxX = x;
      let minY = y;
      let maxY = y;
      let sumX = 0;
      let sumY = 0;
      stack.length = 0;
      stack.push(start);
      visited[start] = 1;
      while (stack.length) {
        const idx = stack.pop();
        const px = idx % width;
        const py = (idx / width) | 0;
        count += 1;
        sumX += px;
        sumY += py;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
        const nbs = [idx - 1, idx + 1, idx - width, idx + width];
        for (const nb of nbs) {
          if (nb < 0 || nb >= width * height) continue;
          if (visited[nb]) continue;
          const nx = nb % width;
          const ny = (nb / width) | 0;
          if (Math.abs(nx - px) + Math.abs(ny - py) !== 1) continue;
          if (gray[nb] > threshold) continue;
          visited[nb] = 1;
          stack.push(nb);
        }
      }
      const bw = maxX - minX + 1;
      const bh = maxY - minY + 1;
      if (count < minArea || count > maxArea) continue;
      const fill = count / (bw * bh);
      if (fill < minFill) continue;
      const aspect = bw / bh;
      if (aspect < 0.55 || aspect > 1.8) continue;
      if (bw < width * 0.015 || bh < height * 0.02) continue;
      comps.push({ x: sumX / count, y: sumY / count, area: count, fill, w: bw, h: bh });
    }
  }
  if (comps.length < 4) return null;
  comps.sort((a, b) => b.area - a.area);
  const chosen = comps.slice(0, 4);
  const cx = chosen.reduce((s, p) => s + p.x, 0) / 4;
  const cy = chosen.reduce((s, p) => s + p.y, 0) / 4;
  let ordered = chosen
    .map((p) => ({ ...p, angle: Math.atan2(p.y - cy, p.x - cx) }))
    .sort((a, b) => a.angle - b.angle);
  const start = ordered.reduce((best, p, i) => (p.x + p.y < ordered[best].x + ordered[best].y ? i : best), 0);
  ordered = [...ordered.slice(start), ...ordered.slice(0, start)];
  // TL, TR, BR, BL: второй должен быть правее четвёртого
  if (ordered[1].x < ordered[3].x) ordered = [ordered[0], ordered[3], ordered[2], ordered[1]];
  return ordered.map((p) => ({ x: p.x / width, y: p.y / height, area: p.area, fill: p.fill }));
}
