"""A video renderer in Python that FrameSpare can render incrementally.

    framespare render examples/python -o chart.mp4 -- python renderer.py

The idea: `draw_list(n)` turns a frame number into a list of drawing commands and `rasterise`
turns that list into pixels. The list is everything the pixels depend on, so its hash is the
frame's fingerprint, and it costs microseconds where the pixels cost milliseconds.
"""
import base64
import hashlib
import io
import json
import sys
from pathlib import Path

import PIL
from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).parent
W, H, FPS, FRAMES = 1280, 720, 30, 240
FILM = json.loads((HERE / "film.json").read_text(encoding="utf8"))


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def draw_list(n):
    ops = [["fill", [13, 17, 32]]]
    if n < 170:
        ops.append(["text", 80, 60, 56, FILM["title"], round(255 * ease(n / 20))])
        top = max(v for _, v in FILM["bars"])
        for i, (name, value) in enumerate(FILM["bars"]):
            grow = ease((n - 12 - i * 9) / 34)
            x, height = 90 + i * 185, round(400 * value / top * grow, 2)
            ops.append(["bar", x, 610 - height, x + 130, 610, [90 + i * 26, 130, 255 - i * 22]])
            ops.append(["text", x + 34, 630, 30, name, 200])
            if grow > 0:
                ops.append(["text", x + 34, round(560 - height, 2), 34, str(round(value * grow)), 255])
    else:
        ops.append(["text", 120, 320, 48, FILM["closing"], round(255 * ease((n - 170) / 25))])
    return ops


def rasterise(ops):
    image = Image.new("RGB", (W, H))
    draw = ImageDraw.Draw(image, "RGBA")
    for op, *a in ops:
        if op == "fill":
            draw.rectangle((0, 0, W, H), fill=tuple(a[0]))
        elif op == "bar":
            draw.rounded_rectangle(tuple(a[:4]), 14, fill=tuple(a[4]))
        elif op == "text":
            x, y, size, text, alpha = a
            draw.text((x, y), text, font=ImageFont.load_default(size), fill=(255, 255, 255, alpha))
    return image


def fingerprint(ops):
    return {"hash": hashlib.sha256(json.dumps(ops).encode()).hexdigest()}


def describe(_):
    # The code that turns a draw list into pixels is an input too: this file and the Pillow version.
    source = hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
    return {"width": W, "height": H, "fps": FPS, "frames": FRAMES, "version": f"{source} pillow {PIL.__version__}"}


def fingerprints(m):
    return {"frames": [fingerprint(draw_list(n)) for n in range(m["from"], m["to"])]}


def capture(m):
    ops = draw_list(m["frame"])
    out = io.BytesIO()
    rasterise(ops).save(out, "PNG", compress_level=1)
    return {**fingerprint(ops), "png": base64.b64encode(out.getvalue()).decode()}


METHODS = {"describe": describe, "fingerprint": fingerprints, "capture": capture}
for line in sys.stdin:
    message = json.loads(line)
    try:
        reply = METHODS[message["method"]](message)
    except Exception as error:
        reply = {"error": f"{type(error).__name__}: {error}"}
    print(json.dumps({"id": message["id"], **reply}), flush=True)
