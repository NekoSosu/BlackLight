#!/usr/bin/env python3
"""Gera as imagens 320x170 da loja a partir de capturas do BlackLight no telemóvel.

Uso: python3 tools/make_store_shots.py <pasta_com_capturas> <pasta_de_saida> [--hires]
As capturas (m_store.png, m_screen.png, m_chat.png, m_home.png, m_terminal.png, m_deb.png, m_record.png) são da vista
móvel a 390 px de largura com device_scale_factor=2.
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont

W, H, S = 320, 170, 3                 # desenha a 3x e reduz no fim (texto nítido)
INK, VIOLET, LIME, MUTED = (13, 11, 20), (143, 107, 255), (201, 255, 92), (170, 164, 196)
FONT = "/usr/share/fonts/opentype/inter/Inter-{}.otf"

SHOTS = [
    ("m_store.png", "01-store.png", "The CPZ app store,", "in your pocket", "Screenshots, categories and trending apps"),
    ("m_screen.png", "02-screen.png", "Remote screen", "& keyboard", "The full CPZ keyboard, sound and sharp upscaling"),
    ("m_chat.png", "03-chat.png", "Chat with the", "community", "URC rooms and private messages"),
    ("m_home.png", "04-dashboard.png", "Your CPZ", "at a glance", "Battery, CPU, Wi-Fi, files and live logs"),
    ("m_terminal.png", "06-terminal.png", "A real terminal", "in your browser", "Copy, paste and the keys phones lack"),
    ("m_deb.png", "07-install-deb.png", "Install a .deb", "from your phone", "Checked and confirmed before it installs"),
    ("m_record.png", "08-record.png", "Record the", "CPZ screen", "Video with sound, saved where you choose"),
]


def font(weight, size, S=S):
    return ImageFont.truetype(FONT.format(weight), size * S)


def wrap(draw, text, f, width):
    words, lines, cur = text.split(), [], ""
    for w in words:
        test = (cur + " " + w).strip()
        if draw.textlength(test, font=f) <= width:
            cur = test
        else:
            lines.append(cur)
            cur = w
    return lines + [cur]


def make(src, dst, l1, l2, sub, S=S, small=True):
    """S = factor de desenho. small=True reduz a 320x170 (loja); small=False guarda em W*S x H*S (README)."""
    img = Image.new("RGB", (W * S, H * S), INK)
    glow = Image.new("RGB", img.size, INK)
    g = ImageDraw.Draw(glow)
    g.ellipse((-60 * S, -80 * S, 200 * S, 170 * S), fill=(48, 30, 104))
    g.ellipse((210 * S, 60 * S, 380 * S, 230 * S), fill=(36, 52, 18))
    img = Image.blend(img, glow.filter(ImageFilter.GaussianBlur(40 * S)), 0.9)
    d = ImageDraw.Draw(img)

    # telemóvel à direita, cortado em baixo
    phone_w, top, x0 = 118, 16, 190
    shot = Image.open(src).convert("RGB")
    sc = phone_w * S / shot.width
    shot = shot.resize((phone_w * S, int(shot.height * sc)), Image.LANCZOS)
    visible = H * S - top * S + 8 * S
    shot = shot.crop((0, 0, shot.width, min(shot.height, visible)))
    pad = 5 * S
    frame = Image.new("RGB", (shot.width + 2 * pad, shot.height + 2 * pad), (34, 30, 48))
    mask = Image.new("L", frame.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, frame.width - 1, frame.height + 40 * S), 18 * S, fill=255)
    inner = Image.new("L", shot.size, 0)
    ImageDraw.Draw(inner).rounded_rectangle((0, 0, shot.width - 1, shot.height + 40 * S), 13 * S, fill=255)
    frame.paste(shot, (pad, pad), inner)
    shadow = Image.new("L", img.size, 0)
    ImageDraw.Draw(shadow).rounded_rectangle((x0 * S, top * S + 6 * S, x0 * S + frame.width, H * S + 60 * S), 18 * S, fill=170)
    img.paste((70, 40, 140), (0, 0), shadow.filter(ImageFilter.GaussianBlur(14 * S)))
    img.paste(frame, (x0 * S, top * S), mask)

    # texto à esquerda
    d = ImageDraw.Draw(img)
    x, y = 16 * S, 22 * S
    d.rounded_rectangle((x, y, x + 9 * S, y + 9 * S), 2 * S, fill=VIOLET)
    d.rectangle((x + 6 * S, y + 6 * S, x + 9 * S, y + 9 * S), fill=LIME)
    d.text((x + 14 * S, y - 2 * S), "BlackLight", font=font("Bold", 10, S), fill=(235, 232, 255))
    y += 22 * S
    for line, col in ((l1, (255, 255, 255)), (l2, VIOLET)):
        d.text((x, y), line, font=font("ExtraBold", 18, S), fill=col)
        y += 22 * S
    y += 4 * S
    fs = font("Medium", 9, S)
    for line in wrap(d, sub, fs, 160 * S):
        d.text((x, y), line, font=fs, fill=MUTED)
        y += 12 * S
    if small:
        img = img.resize((W, H), Image.LANCZOS)
    img.save(dst, optimize=True)


if __name__ == "__main__":
    src, out = Path(sys.argv[1]), Path(sys.argv[2])
    out.mkdir(parents=True, exist_ok=True)
    hires = "--hires" in sys.argv          # imagens grandes (1280x680) para o README
    for a, b, *txt in SHOTS:
        if not (src / a).exists():
            continue                      # só refaz as capturas que existem na pasta
        if hires:
            make(src / a, out / b, *txt, S=4, small=False)
        else:
            make(src / a, out / b, *txt)
        print(out / b)
