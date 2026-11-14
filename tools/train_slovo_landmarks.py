#!/usr/bin/env python3
"""Компактная landmark-модель Slovo: центроиды классов + LOO/test.

Использование:
  python3 tools/train_slovo_landmarks.py \
    --landmarks signs/db/data/slovo_mediapipe.json \
    --annotations signs/db/slovo-annotations.csv \
    --out signs/db/slovo-centroids.json

Только numpy. Не использует test для обучения: центроиды строятся по train,
метрика считается на официальном test. Видео не скачиваются.
"""
import argparse, csv, json, math, os, sys
import numpy as np

LEN = 16
HAND_POINTS = 21
HAND_DIM = HAND_POINTS * 3
FRAME_DIM = HAND_DIM * 2 + 3

def hand_feature(pts, ref=None):
    out = np.zeros(HAND_DIM, dtype=np.float32)
    if not pts or len(pts) < HAND_POINTS:
        return out, None
    a = np.array([[p.get('x',0),p.get('y',0),p.get('z',0)] for p in pts], dtype=np.float32)
    wrist = a[0]
    scale = float(np.linalg.norm(a[9]-wrist))
    if not math.isfinite(scale) or scale < 1e-5:
        scale = 0.1
    center = wrist if ref is None else ref
    out[:] = ((a - center) / scale).reshape(-1)
    return out, (wrist, scale)

def frame_feature(frame):
    h1, meta1 = hand_feature(frame.get('hand 1'))
    if meta1 is None:
        h2, _ = hand_feature(frame.get('hand 2'))
        rel = np.zeros(3, dtype=np.float32)
    else:
        h2, meta2 = hand_feature(frame.get('hand 2'), ref=meta1[0])
        if meta2 is None:
            rel = np.zeros(3, dtype=np.float32)
        else:
            rel = (meta2[0] - meta1[0]) / max(meta1[1], 1e-5)
            rel = rel.astype(np.float32)
    return np.concatenate([h1, h2, rel])

def sequence_feature(frames):
    if not frames:
        return None
    idx = np.linspace(0, len(frames)-1, min(LEN, len(frames))).astype(int)
    arr = np.stack([frame_feature(frames[i]) for i in idx], axis=0)
    mean = arr.mean(axis=0)
    std = arr.std(axis=0)
    motion = np.abs(np.diff(arr, axis=0)).mean(axis=0) if len(arr) > 1 else np.zeros(arr.shape[1], dtype=np.float32)
    return np.concatenate([mean, std, motion]).astype(np.float32)

def load_annotations(path):
    rows = {}
    with open(path, newline='', encoding='utf-8') as f:
        for row in csv.DictReader(f, delimiter='\t'):
            rows[row['attachment_id']] = row
    return rows

def load_classes(db_path):
    data = json.load(open(db_path, encoding='utf-8'))
    return {s['text']: s['id'] for s in data['signs']} | {'no_event': 1000}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--landmarks', required=True)
    ap.add_argument('--annotations', required=True)
    ap.add_argument('--classes', default='signs/db/rsl-signs.json')
    ap.add_argument('--out', required=True)
    ap.add_argument('--limit', type=int, default=0, help='ограничить число клипов для отладки')
    args = ap.parse_args()

    annot = load_annotations(args.annotations)
    class_ids = load_classes(args.classes)
    print(f'annotations: {len(annot)}', flush=True)
    data = json.load(open(args.landmarks, encoding='utf-8'))
    print(f'landmarks: {len(data)}', flush=True)

    samples = []
    for i, (aid, frames) in enumerate(data.items()):
        a = annot.get(aid)
        if not a or not frames:
            continue
        label = a['text']
        if label not in class_ids:
            continue
        feat = sequence_feature(frames)
        if feat is None:
            continue
        samples.append((label, a['train'] == 'True', aid, feat))
        if args.limit and len(samples) >= args.limit:
            break
    print(f'samples: {len(samples)}', flush=True)
    if not samples:
        raise SystemExit('нет образцов с labels')

    train = [s for s in samples if s[1]]
    test = [s for s in samples if not s[1]]
    mean = np.mean([s[3] for s in train], axis=0)
    std = np.std([s[3] for s in train], axis=0)
    std[std < 1e-6] = 1.0
    def norm(x): return (x - mean) / std
    by_label = {}
    for label, is_train, aid, feat in train:
        by_label.setdefault(label, []).append(norm(feat))
    labels = sorted(by_label.keys())
    centroids = np.stack([np.mean(by_label[l], axis=0) for l in labels]).astype(np.float32)
    cn = np.linalg.norm(centroids, axis=1, keepdims=True); cn[cn < 1e-6] = 1
    centroids = centroids / cn

    def eval_split(items):
        if not items: return 0.0, 0
        ok = 0
        q = np.stack([norm(x[3]) for x in items])
        qn = np.linalg.norm(q, axis=1, keepdims=True); qn[qn < 1e-6] = 1
        q = q / qn
        for i, item in enumerate(items):
            d = centroids @ q[i]
            pred = labels[int(np.argmax(d))]
            ok += int(pred == item[0])
        return ok / len(items), len(items)

    train_top1, train_n = eval_split(train)
    test_top1, test_n = eval_split(test)
    print(f'train top1 {train_top1:.4f} ({train_n}) · test top1 {test_top1:.4f} ({test_n})', flush=True)

    out = {
        'version': 1,
        'language': 'RSL',
        'type': 'slovo-landmark-centroids',
        'feature': {
            'frames': LEN, 'frameDim': FRAME_DIM, 'dim': int(centroids.shape[1]),
            'normalization': 'per-hand wrist+scale, then train z-score; L2 centroids',
        },
        'classes': [{'id': class_ids.get(l, idx), 'text': l} for idx, l in enumerate(labels)],
        'mean': [round(float(v), 5) for v in mean],
        'std': [round(float(v), 5) for v in std],
        'centroids': [[round(float(v), 5) for v in row] for row in centroids],
        'eval': {
            'trainTop1': round(train_top1, 4), 'trainSamples': train_n,
            'testTop1': round(test_top1, 4), 'testSamples': test_n,
            'classes': len(labels),
        },
        'source': {
            'dataset': 'Slovo', 'landmarks': 'slovo_mediapipe.json',
            'annotations': 'slovo-annotations.csv',
            'note': 'centroids trained only on train split; test evaluated separately',
            'license': 'CC BY-SA 4.0 (variant)',
        },
    }
    os.makedirs(os.path.dirname(args.out) or '.', exist_ok=True)
    json.dump(out, open(args.out, 'w', encoding='utf-8'), ensure_ascii=False)
    print('saved', args.out, os.path.getsize(args.out), 'bytes', flush=True)

if __name__ == '__main__':
    main()
