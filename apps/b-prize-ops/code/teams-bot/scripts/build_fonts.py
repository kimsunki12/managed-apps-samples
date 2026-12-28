"""Cut static Noto Sans KR instances from the variable font for the poster generator.

Usage: python scripts/build_fonts.py [path/to/NotoSansKR-VF.ttf]
Noto Sans KR is SIL OFL, so bundling the subset is fine.
"""
import sys
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SRC = Path(sys.argv[1] if len(sys.argv) > 1 else r"C:\Windows\Fonts\NotoSansKR-VF.ttf")
OUT = Path(__file__).resolve().parent.parent / "assets" / "fonts"
OUT.mkdir(parents=True, exist_ok=True)

UNICODES = (
    list(range(0x20, 0x7F))
    + list(range(0xA0, 0x100))
    + list(range(0x2000, 0x2070))
    + list(range(0x2190, 0x2200))
    + list(range(0x25A0, 0x2600))
    + list(range(0x3000, 0x3040))
    + list(range(0x3130, 0x3190))
    + list(range(0x1100, 0x1200))
    + list(range(0xAC00, 0xD7A4))
    + list(range(0xFF00, 0xFF60))
)

for weight, name in [(800, "NotoSansKR-ExtraBold")]:
    font = TTFont(SRC)
    static = instancer.instantiateVariableFont(font, {"wght": weight})
    opts = subset.Options()
    opts.layout_features = ["*"]
    opts.name_IDs = ["*"]
    opts.notdef_outline = True
    sub = subset.Subsetter(opts)
    sub.populate(unicodes=UNICODES)
    sub.subset(static)
    target = OUT / f"{name}.ttf"
    static.save(target)
    print(target, target.stat().st_size)
