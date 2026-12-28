from pathlib import Path
from PIL import Image, ImageDraw

OUT = Path(__file__).parent
RED = (216, 35, 42, 255)
WHITE = (255, 255, 255, 255)
CLEAR = (0, 0, 0, 0)


def gift_color(size: int) -> Image.Image:
    k = 8
    s = size * k
    u = s / 100
    img = Image.new("RGBA", (s, s), CLEAR)
    d = ImageDraw.Draw(img)

    d.rounded_rectangle([0, 0, s - 1, s - 1], radius=22 * u, fill=RED)

    # 상자와 뚜껑
    d.rounded_rectangle([27 * u, 50 * u, 73 * u, 80 * u], radius=3 * u, fill=WHITE)
    d.rounded_rectangle([21 * u, 38 * u, 79 * u, 52 * u], radius=3 * u, fill=WHITE)

    # 세로 리본
    d.rectangle([45 * u, 38 * u, 55 * u, 80 * u], fill=RED)

    # 매듭 리본
    for x0, x1 in ((27, 50), (50, 73)):
        d.ellipse([x0 * u, 20 * u, x1 * u, 40 * u], fill=WHITE)
        d.ellipse([(x0 + 5) * u, 25 * u, (x1 - 5) * u, 35 * u], fill=RED)
    d.ellipse([44 * u, 31 * u, 56 * u, 43 * u], fill=WHITE)

    return img.resize((size, size), Image.LANCZOS)


def gift_outline(size: int) -> Image.Image:
    k = 16
    s = size * k
    u = s / 100
    w = int(round(5.5 * u))
    img = Image.new("RGBA", (s, s), CLEAR)
    d = ImageDraw.Draw(img)

    d.rounded_rectangle([20 * u, 50 * u, 80 * u, 86 * u], radius=3 * u, outline=WHITE, width=w)
    d.rounded_rectangle([14 * u, 36 * u, 86 * u, 52 * u], radius=3 * u, outline=WHITE, width=w)
    d.line([50 * u, 36 * u, 50 * u, 86 * u], fill=WHITE, width=w)
    for x0, x1 in ((24, 50), (50, 76)):
        d.ellipse([x0 * u, 14 * u, x1 * u, 36 * u], outline=WHITE, width=w)

    return img.resize((size, size), Image.LANCZOS)


gift_color(192).save(OUT / "color.png")
gift_outline(32).save(OUT / "outline.png")
gift_color(512).save(OUT / "preview_512.png")
print("done")
