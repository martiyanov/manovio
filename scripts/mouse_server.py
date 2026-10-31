# Сервер мыши TableType (перенесено из проекта «Буки», ZCode):
# принимает события по WebSocket с 127.0.0.1:8767
# и эмулирует системную мышь через pyautogui (macOS: нужно разрешение
# «Универсальный доступ» для этого python — см. README).
import asyncio
import json

import pyautogui

try:
    from websockets.asyncio.server import serve as ws_serve
except ImportError:  # старые версии websockets
    from websockets import serve as ws_serve

pyautogui.PAUSE = 0
pyautogui.FAILSAFE = False

HOST, PORT = "127.0.0.1", 8767


def apply_event(ev):
    t = ev.get("type")
    if t == "move":
        pyautogui.moveRel(ev.get("dx", 0), ev.get("dy", 0))
    elif t == "click":
        pyautogui.click(button=ev.get("button", "left"))
    elif t == "scroll":
        pyautogui.scroll(int(ev.get("dy", 0)))


async def handler(ws):
    peer = getattr(ws, "remote_address", "?")
    print(f"подключение: {peer}", flush=True)
    try:
        async for msg in ws:
            try:
                ev = json.loads(msg)
            except (ValueError, TypeError):
                continue
            if ev.get("type") == "ping":
                await ws.send(json.dumps({"type": "pong"}))
                continue
            apply_event(ev)
    finally:
        print(f"отключение: {peer}", flush=True)


async def main():
    async with ws_serve(handler, HOST, PORT):
        print(f"сервер мыши: ws://{HOST}:{PORT}", flush=True)
        await asyncio.Future()


if __name__ == "__main__":
    asyncio.run(main())
