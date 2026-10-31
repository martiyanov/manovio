#!/usr/bin/env bash
# Запуск TableType: статический локальный сервер.
# Откройте http://127.0.0.1:8765/app/ и разрешите камеру.
set -euo pipefail
cd "$(dirname "$0")"
PORT="${PORT:-8765}"

if ! command -v python3 >/dev/null 2>&1; then
  echo "Нужен python3 (или замените на любой статический сервер)." >&2
  exit 1
fi

echo "TableType: http://127.0.0.1:${PORT}/app/"
echo "Остановить: Ctrl+C"
exec python3 -m http.server "$PORT" --bind 127.0.0.1
