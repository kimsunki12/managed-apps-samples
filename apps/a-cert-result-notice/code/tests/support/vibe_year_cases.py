"""연도별 바이브코딩 켜고 끄기(결정기록 J73) 처리 사례의 입력을 만들고 Python 처리 결과를 적는다.

tests/fixtures/vibeYearCases.json의 processing 사례마다 목업 생성기(backend/generate_mock_inputs.py, 가상 10명)로 원본 파일을 만들고,
규칙(rules)이 있으면 contoso-rules.json으로 넣은 뒤 process_inputs.py를 돌린다.

    python tests/support/vibe_year_cases.py --out <폴더>

<폴더>/<사례 id>/inputs/ 에 원본 파일이, <폴더>/<사례 id>/python.json 에 처리 결과가 생긴다. 성공이면 {"ok": true, "full": normalized 글자}
(처리의 --output과 같은 들여쓰기 2 글자), 실패면 {"ok": false, "code": 오류 코드}. tests/vibeYear.test.ts가 같은 입력을 앱 안 채점
(src/engine/score)에 넣어 바이트까지 같은지 본다. backend/test_vibe_year.py는 이 모듈의 run_case로 Python 쪽 기대값을 본다.
"""

import argparse
import importlib.util
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
FIXTURE = ROOT / "tests" / "fixtures" / "vibeYearCases.json"
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
RUN_ID = "vibe-year-run"


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


generator = load("vibe_year_generate_mock_inputs", ROOT / "backend" / "generate_mock_inputs.py")
processing = load("vibe_year_process_inputs", SCRIPTS / "process_inputs.py")


def fixture():
    return json.loads(FIXTURE.read_text(encoding="utf-8"))


def batch_key(case):
    return f"{case['year']}-1"


def write_inputs(case, directory):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    generator.generate_scenario(directory, "normal", case["year"])
    if case["rules"] is not None:
        (directory / processing.RULES_FILE).write_text(json.dumps(case["rules"], ensure_ascii=False), encoding="utf-8")


def run_case(directory, case):
    """{"ok": True, "result": 결과, "full": 글자} 또는 {"ok": False, "code": 오류 코드}"""
    try:
        result = processing.process(Path(directory), batch_key(case), RUN_ID)
    except processing.InputError as error:
        return {"ok": False, "code": error.code}
    full = json.dumps(result, ensure_ascii=False, default=processing.json_default, indent=2)
    return {"ok": True, "result": json.loads(full), "full": full}


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    for case in fixture()["processing"]:
        inputs = args.out / case["id"] / "inputs"
        write_inputs(case, inputs)
        outcome = run_case(inputs, case)
        outcome.pop("result", None)
        with open(args.out / case["id"] / "python.json", "w", encoding="utf-8", newline="\n") as handle:
            json.dump(outcome, handle, ensure_ascii=False)
    print(f"사례 {len(fixture()['processing'])}개의 입력과 처리 결과를 만들었습니다: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
