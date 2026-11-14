#!/usr/bin/env python3
"""Параллельная докачка Slovo MViT ONNX по HTTP Range (сервер медленный)."""
import argparse, concurrent.futures, os, time, urllib.request

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--url', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--chunk', type=int, default=4*1024*1024)
    ap.add_argument('--workers', type=int, default=8)
    args = ap.parse_args()
    with urllib.request.urlopen(urllib.request.Request(args.url, method='HEAD'), timeout=30) as r:
        total = int(r.headers['Content-Length'])
    tmp = args.out + '.part'
    if os.path.exists(tmp) and os.path.getsize(tmp) != total:
        os.remove(tmp)
    if not os.path.exists(tmp):
        with open(tmp, 'wb') as f:
            f.truncate(total)
    done = 0
    def fetch(start):
        end = min(total - 1, start + args.chunk - 1)
        for attempt in range(8):
            try:
                req = urllib.request.Request(args.url, headers={'Range': f'bytes={start}-{end}'})
                with urllib.request.urlopen(req, timeout=120) as r:
                    data = r.read()
                if len(data) != end - start + 1:
                    raise RuntimeError(f'expected {end-start+1}, got {len(data)}')
                with open(tmp, 'r+b') as f:
                    f.seek(start)
                    f.write(data)
                return len(data)
            except Exception as e:
                if attempt == 7:
                    raise
                time.sleep(2 * (attempt + 1))
    ranges = list(range(0, total, args.chunk))
    print(f'download {total} bytes in {len(ranges)} chunks with {args.workers} workers', flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as ex:
        for n in ex.map(fetch, ranges):
            done += n
            if done % (20 * 1024 * 1024) < args.chunk:
                print(f'{done * 100 // total}% {done // 1048576}MB', flush=True)
    os.replace(tmp, args.out)
    print('done', os.path.getsize(args.out), flush=True)

if __name__ == '__main__':
    main()
