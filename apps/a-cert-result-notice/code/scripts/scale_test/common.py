"""규모 시험 도구가 함께 쓰는 경로와 처리 스크립트 불러오기.

처리 스크립트(process_inputs 등)와 모의 생성기는 읽기만 한다. 이 폴더의 도구는 그것들을 호출하거나 import할 뿐 고치지 않는다.
"""

import sys
from pathlib import Path

sys.dont_write_bytecode = True

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
BACKEND = ROOT / "backend"
PIPELINE = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing"
SCRIPTS = PIPELINE / "scripts"
REVIEW_POLICY_TS = ROOT / "src" / "data" / "reviewPolicy.ts"

YEAR = 2030
BATCH_KEY = f"{YEAR}-1"
SOURCE_FILE_LIMIT_BYTES = 5_000_000


def use_paths():
    """처리 스크립트와 backend 폴더를 import 경로에 올린다(verify_artifacts가 이름만으로 서로 import하기 때문)."""
    for path in (SCRIPTS, BACKEND):
        if str(path) not in sys.path:
            sys.path.insert(0, str(path))


def format_bytes(size):
    """사람이 읽는 크기. 1 KB = 1,000 바이트(처리 스크립트의 5,000,000 바이트 한도와 같은 십진 단위)."""
    value = float(size)
    for unit in ("B", "KB", "MB", "GB"):
        if value < 1000 or unit == "GB":
            return f"{value:.0f} {unit}" if unit == "B" else f"{value:.1f} {unit}"
        value /= 1000
    return f"{value:.1f} GB"
