"""전 구간 대조 러너: 원본 → 변환 → 채점 → 구간 계획·저장 파일·색인 → 기준 결과(바이트·sha256).

  python scripts/parity/e2e_parity_run.py [e2e_parity.ts 인자...]
  예) python scripts/parity/e2e_parity_run.py --sets 2099-1-PM
      python scripts/parity/e2e_parity_run.py --convert <변환 작업 폴더> --score <채점 작업 폴더> --json out.json

변환·채점 단계를 Python 이 같은 원본에서 만든 중간 결과와 비교하려면 %TEMP%\\artifacts_parity\\baseline\\<회차>\\ 가 필요하다.
없으면 artifacts_baseline.py prep 으로 먼저 만든다(수십 초). 변환·채점 엔진 위치와 인자는 e2e_parity.ts 머리말 참고.
종료 코드: 0 일치 · 1 불일치 · 2 엔진·입력 준비 실패.
기준 파일(C:\\Contoso_Contoso\\이관묶음_B프라임\\_baseline)은 읽기만 하고 저장소에 복사하지 않는다. SharePoint·CDX·Contoso 에는 접속하지 않는다.
"""

import os
import subprocess
import sys
import tempfile
from pathlib import Path

sys.dont_write_bytecode = True
REPO = Path(__file__).resolve().parents[2]
PREP = Path(tempfile.gettempdir()) / "artifacts_parity" / "baseline"
BASELINE_KEYS = ("2099-1-PM", "2096-1-PM", "2088-1-SW_BA")


def wanted_sets(args: list[str]) -> list[str]:
    if "--sets" in args and args.index("--sets") + 1 < len(args):
        return [key for key in args[args.index("--sets") + 1].split(",") if key]
    return list(BASELINE_KEYS)


def ensure_prep(keys: list[str]) -> None:
    missing = [key for key in keys if not (PREP / key / "full.json").exists()]
    if not missing:
        return
    print(f"Python 중간 결과가 없어 만듭니다: {', '.join(missing)}", flush=True)
    command = [sys.executable, "-X", "utf8", str(REPO / "scripts" / "parity" / "artifacts_baseline.py"), "prep", "--only", ",".join(missing)]
    subprocess.run(command, cwd=REPO, env={**os.environ, "PYTHONUTF8": "1"}, check=True)


def main() -> int:
    args = sys.argv[1:]
    ensure_prep(wanted_sets(args))
    command = ["node", str(REPO / "scripts" / "parity" / "e2e_parity.ts"), *args]
    return subprocess.run(command, cwd=REPO, env={**os.environ, "PYTHONUTF8": "1"}).returncode


if __name__ == "__main__":
    sys.exit(main())
