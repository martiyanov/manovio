#!/bin/zsh
# Запуск сервера мыши TableType (перенесено из «Буки»; первый раз создаёт venv).
set -e
cd "$(dirname "$0")/.."
if [ ! -x .venv/bin/python ]; then
  python3 -m venv .venv
fi
.venv/bin/pip install -q websockets pyautogui
exec .venv/bin/python scripts/mouse_server.py
