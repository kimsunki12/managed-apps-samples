"""바이브를 반영하던 때의 2026년 시험 자료를 그대로 쓰는 시험이 바이브를 켠 채로 돌게 한다 (결정기록 J73).

Contoso 11/9 결정으로 2026년은 바이브코딩을 반영하지 않는다(process_inputs.py VIBE_OFF_YEARS). 바이브 로직은 2027년부터 다시 쓰므로,
2026년 이름의 합성 자료로 바이브 동작을 확인하던 시험은 모듈을 시작할 때 vibe_on()으로 켜고 끝날 때 되돌린다.

    def setUpModule():
        global restore_vibe
        restore_vibe = vibe_on()

    def tearDownModule():
        restore_vibe()

처리 원본(process_inputs.py)은 여러 이름으로 따로 읽혀(import process_inputs, convert_real_inputs.load_processing() 등) 사본이 여럿이라
읽혀 있는 사본을 모두 바꾼다. 2026년에 바이브를 끄는 동작 자체는 test_vibe_year.py와 각 시험의 off-year 사례가 본다.
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import convert_real_inputs as convert


def processing_copies():
    copies = {id(module): module for module in list(sys.modules.values())
              if module is not None and hasattr(module, "VIBE_OFF_YEARS") and callable(getattr(module, "vibe_enabled", None))}
    loaded = convert.load_processing()
    copies[id(loaded)] = loaded
    return list(copies.values())


def vibe_on():
    """읽혀 있는 처리 원본 사본 모두에서 바이브를 끄는 연도를 비운다. 되돌리는 함수를 돌려준다"""
    saved = [(module, module.VIBE_OFF_YEARS) for module in processing_copies()]
    for module, _ in saved:
        module.VIBE_OFF_YEARS = ()

    def restore():
        for module, value in saved:
            module.VIBE_OFF_YEARS = value

    return restore
