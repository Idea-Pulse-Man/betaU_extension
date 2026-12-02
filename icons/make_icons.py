"""Draws betaU's icons: a green rounded square with a white "U". Run: python icons/make_icons.py"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

HERE = Path(__file__).resolve().parent
GREEN = (20, 168, 0, 255)


def font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    for name in ("segoeuib.ttf", "arialbd.ttf", "DejaVuSans-Bold.ttf"):
        try:
            return ImageFont.truetype(name, size)
        except OSError:
            continue
    return ImageFont.load_default()


def draw(size: int) -> Image.Image:
    scale = 8  # drawn large, then shrunk, for smooth edges
    big = size * scale
    image = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    pen = ImageDraw.Draw(image)
    pen.rounded_rectangle((0, 0, big - 1, big - 1), radius=int(big * 0.22), fill=GREEN)
    face = font(int(big * 0.72))
    box = pen.textbbox((0, 0), "U", font=face)
    x = (big - (box[2] - box[0])) / 2 - box[0]
    y = (big - (box[3] - box[1])) / 2 - box[1]
    pen.text((x, y), "U", font=face, fill=(255, 255, 255, 255))
    return image.resize((size, size), Image.LANCZOS)


for px in (16, 32, 48, 128):
    draw(px).save(HERE / f"icon{px}.png")
print("icons written")
