"""앱(TypeScript)과 처리(Python)가 같은 입력에서 같은 점수·등급·검수 대상을 내는지 맞춰 보는 기준 자료를 만든다.

Wave 2 T1(결정 D1): 점수·등급·검수 대상은 Python(process_inputs.py · validate_diagnostics.py)이 기준이다.
이 스크립트는 목업 입력 생성기(backend/generate_mock_inputs.py)로 여러 경우의 원본 파일을 만들고, 처리 스크립트를 실제로 돌려
얻은 값을 tests/fixtures/pythonAgreement.json에 적는다. tests/pythonAgreement.test.ts가 같은 입력을 앱의 계산
(certRules.ts · fromCandidate.ts · reviewPolicy.ts)에 넣어 값을 맞춰 본다.

    python tests/support/python_agreement_cases.py --write [경로]   기준 자료를 다시 만든다 (처리나 목업 생성기를 고친 뒤)
    python tests/support/python_agreement_cases.py --check [경로]   저장된 기준 자료가 지금 처리 결과와 같은지 본다 (npm test가 돌린다)

입력 점수는 1/256의 배수만 쓴다. 이 값은 2진 부동소수로 정확히 표현되어, xlsx를 거쳐 str()로 읽는 처리 쪽 계산에 오차가 끼지 않는다.
"""

import argparse
import copy
import importlib.util
import json
import sys
import tempfile
from pathlib import Path

from openpyxl import load_workbook

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
DEFAULT_FIXTURE = ROOT / "tests" / "fixtures" / "pythonAgreement.json"
# 시나리오의 시행 연도 (따로 적지 않으면). 바이브를 반영하는 연도다
YEAR = 2030


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


generator = load("agreement_generate_mock_inputs", BACKEND / "generate_mock_inputs.py")
helpers = load("agreement_test_processing", BACKEND / "test_processing.py")
processing, diagnosis = helpers.processing, helpers.diagnosis
MOCK_PEOPLE = copy.deepcopy(generator.PEOPLE)
MOCK_CERTIFICATES = list(generator.CERTIFICATES)

NOTE = ("자동 생성 파일입니다. 직접 고치지 마세요. 처리 스크립트(process_inputs.py · validate_diagnostics.py)가 목업 입력 파일을 "
        "실제로 읽어 계산한 값이며, 다시 만들려면 `python tests/support/python_agreement_cases.py --write`를 실행합니다 "
        "(Wave 2 T1, 결정 D1: 점수·등급·검수 대상은 Python이 기준). 사람마다 `in`은 앱 계산에 넣을 입력, `py`는 Python 결과이고, "
        "`method`는 그 시나리오에서 Python이 쓴 규칙·설정 값입니다.")

TRACKS = ("Cloud", "SW개발", "AA")
VIBE_TRACKS = ("SW개발", "AA")
RECOGNIZED = {"Cloud": "AWS Certified Solutions Architect", "SW개발": "정보처리기사", "AA": "정보관리기술사"}
RECOGNIZED_NAMES = {"Cloud": {"AWS Certified Solutions Architect", "Microsoft Azure Administrator"},
                    "SW개발": {"정보처리기사"}, "AA": {"정보관리기술사"}}
# 반올림 경계: 59.99609375는 가중치 1에서 60.00, 74.99609375는 가중치 1에서 75.00 · 0.8에서 59.996875→60.00,
# 92.53125×0.8=74.025는 HALF_UP 74.03(은행가 반올림은 74.02), 93.74609375×0.8=74.996875→75.00(부동소수 계산은 74.99로 보인다)
GRID_RAWS = (0, 37.34375, 55, 59.99609375, 62.5, 70, 74.125, 74.99609375, 85, 89.99609375, 92.53125, 93.7421875, 93.74609375, 100)
CERT_RAWS = (0, 55, 59.99609375, 70, 85, 93.74609375, 100)
VIBE_CYCLE = (None, 0, 7.5, 13.125, 20, 16)
# (바이브 점수, 자격증 보유, 이름): 합계가 상한 100을 넘거나 딱 100인 경우
CAP_CASES = ((20, True, "상한 초과"), (20, False, "상한 도달"), (16, True, "상한 초과 1"))

DEFAULT_WEIGHTS = {"Cloud": 1, "SW개발": 0.8, "AA": 0.8}
DEFAULT_CUTS = {"Expert": 90, "Advanced": 75, "Basic": 60}
# 실제 운영 중인 규칙 v1의 옛 시험 값(SW개발 0.7 · 가점 3)을 처리에 그대로 넣어 본다
RULES_V1 = {"rulesVersion": 1, "gradeCuts": DEFAULT_CUTS, "weights": {"SW개발": 0.7, "AA": 0.8, "Cloud": 1},
            "certificateBonus": 3, "scoreCap": 100, "retentionYears": 2}
# 바이브 대상이 아닌 Cloud는 규칙에서도 1(100%)이어야 한다(그 외 값은 NON_VIBE_WEIGHT_REDUCED로 멈춤, 결정기록 J69)
RULES_CUSTOM = {"rulesVersion": 7, "gradeCuts": {"Expert": 92, "Advanced": 78, "Basic": 62},
                "weights": {"SW개발": 0.75, "AA": 0.85, "Cloud": 1}, "certificateBonus": 2.5, "scoreCap": 95, "retentionYears": 3}
# 결정기록 J73: 바이브를 반영하지 않는 연도(2026)의 시험. Contoso가 예전에 저장한 규칙처럼 바이브 대상(SW개발 · AA)과 비대상(Cloud, J66 때의 SW(BA) 0.8 같은 값)에
# 0.8이 남아 있어도 처리는 멈추지 않고 모든 직무를 본진단 100%로 계산한다
VIBE_OFF_YEAR = 2026
RULES_STALE_VIBE = {"rulesVersion": 3, "gradeCuts": DEFAULT_CUTS, "weights": {"SW개발": 0.8, "AA": 0.8, "Cloud": 0.8},
                    "certificateBonus": 5, "scoreCap": 100, "retentionYears": 2}

PY_FIELDS = ("isVibeTrack", "mainExamRaw", "mainExamWeighted", "vibeConverted", "vibeStatus", "combinedScore", "certBonus",
             "rawTotalBeforeCap", "finalScore", "finalGrade", "nextGradeName", "pointsToNextGrade", "targetGrade", "targetAchieved")


def split_raw(raw):
    """원점수를 25점짜리 문항 4개로 나눈다. 정수는 정수로 둔다"""
    scores, left = [], float(raw)
    for _ in range(4):
        part = min(25.0, left)
        scores.append(int(part) if part == int(part) else part)
        left -= part
    if left:
        raise ValueError(f"원점수 {raw}를 4문항에 나눌 수 없습니다.")
    return scores


def make_person(serial, track, scores, vibe, certs, label=None, name=None, **extra):
    serial = str(serial)
    return {"serial": serial, "name": name or f"가상{serial[-3:]}", "track": track, "scores": scores, "vibe": vibe,
            "certs": list(certs), "label": label, **extra}


def grid_people():
    people, number = [], 0
    for track in TRACKS:
        turn = 0
        for raw in GRID_RAWS:
            for with_cert in (False, True):
                if with_cert and raw not in CERT_RAWS:
                    continue
                number += 1
                vibe = VIBE_CYCLE[turn % len(VIBE_CYCLE)] if track in VIBE_TRACKS else None
                turn += 1
                people.append(make_person(91000000 + number, track, split_raw(raw), vibe, [RECOGNIZED[track]] if with_cert else []))
        if track in VIBE_TRACKS:
            for vibe, with_cert, label in CAP_CASES:
                number += 1
                people.append(make_person(91000000 + number, track, split_raw(100), vibe, [RECOGNIZED[track]] if with_cert else [], label))
    return people


def mock_people():
    certificates = {}
    for serial, name in MOCK_CERTIFICATES:
        certificates.setdefault(serial, []).append(name)
    return [make_person(serial, track, list(scores), vibe, certificates.get(serial, []), name, name)
            for serial, name, track, scores, vibe in MOCK_PEOPLE]


def review_people():
    """검수 대상 비교용. codes는 처리가 붙일 것으로 기대하는 사유(어긋나면 입력이 잘못된 것이라 만들기를 멈춘다), draft는 진단 초안 종류"""
    return [
        make_person(92000001, "Cloud", [25, 25, 10, 0], None, [], "일반", codes=[], draft="clean"),
        make_person(92000002, "SW개발", [25, 25, 25, 10], 16, [], "바이브만", codes=[], draft="clean"),
        make_person(92000003, "Cloud", [25, 25, 25, 5], None, [RECOGNIZED["Cloud"]], "가점만", codes=[]),
        make_person(92000004, "SW개발", [25, 25, 25, 10], 20, [RECOGNIZED["SW개발"]], "바이브와 가점", codes=[], draft="clean"),
        make_person(92000005, "AA", [25, 25, 0, 0], None, [], "바이브 미진행", codes=[]),
        make_person(92000006, "AA", [25, 25, 25, 0], None, [], "바이브 기록 없음", codes=["MISSING_VIBE_STATUS"], edit=("drop-vibe-row",)),
        make_person(92000007, "Cloud", [25, 25, 25, 0], None, [], "총점 불일치", codes=["TOTAL_SCORE_MISMATCH"], edit=("participant-total", 99)),
        make_person(92000008, "Cloud", [25, 25, 0, 0], None, [], "대조 총점 불일치", codes=["COMPARISON_TOTAL_MISMATCH"], edit=("comparison-total", 49)),
        make_person(92000009, "Cloud", [25, 25, 10, 0], None, ["AWS Certified Solutions Architect Associate"], "자격증 표기 불일치",
                    codes=["CERTIFICATE_NAME_MISMATCH"]),
        make_person(92000010, "Cloud", [25, 25, 25, 10], None, [], "문장 점검 실패 비교", codes=[], draft="comparison-phrase"),
        make_person(92000011, "SW개발", [25, 25, 10, 0], 7.5, [], "문장 점검 실패 항목 수", codes=[], draft="one-strength"),
    ]


def scenario_specs():
    grid, mock = grid_people(), mock_people()
    return [
        {"id": "default", "people": grid + mock,
         "description": "운영 기준표 기본값(소수 2자리 · 가점 5 · 상한 100 · 미진행 바이브 0 · 가중치 Cloud 1 / SW개발·AA 0.8 · 등급 60·75·90) + 목업 10명"},
        {"id": "rules-v1-old-values", "rules": RULES_V1, "people": grid + mock,
         "description": "운영 중인 규칙 v1의 옛 시험 값(SW개발 0.7 · 가점 3): 목업의 강시온 68.5 Basic · 김다온 82.5 Advanced가 나온다"},
        {"id": "rules-custom-4dp", "rules": RULES_CUSTOM, "settings": {"decimal_places": 4, "missing_vibe_contribution": 4}, "people": grid,
         "description": "규칙 파일로 가중치 · 가점 2.5 · 상한 95 · 등급 62·78·92를 바꾸고 소수 4자리 · 미진행 바이브 4점"},
        {"id": "settings-1dp", "settings": {"decimal_places": 1, "missing_vibe_contribution": 3}, "people": grid,
         "description": "규칙 파일 없이 운영 기준표 Settings만 바꿈: 소수 1자리 · 미진행 바이브 3점"},
        {"id": "settings-0dp", "settings": {"decimal_places": 0, "missing_vibe_contribution": 20}, "people": grid,
         "description": "운영 기준표 Settings: 소수 0자리(정수) · 미진행 바이브 20점"},
        {"id": "review", "people": review_people(), "drafts": True,
         "description": "검수 대상: 바이브·가점만 있는 사람은 대상이 아니고, 데이터 이상 · 판정 불가 · 진단 문장 점검 실패만 대상이다"},
        {"id": "vibe-off-2026", "year": VIBE_OFF_YEAR, "rules": RULES_STALE_VIBE, "people": grid + mock,
         "description": "2026년(바이브 미적용, 결정기록 J73): 저장된 규칙에 가중치 0.8(SW개발 · AA · Cloud)이 남아 있어도 모든 직무가 본진단 100%, 바이브 점수 없음"},
    ]


def edit_sheet(path, sheet, change):
    book = load_workbook(path)
    try:
        change(book[sheet])
        book.save(path)
    finally:
        book.close()


def set_cell_by_email(path, sheet, email, column, value):
    def change(target):
        for row in target.iter_rows(min_row=2):
            if row[0].value == email:
                row[column].value = value
                return
        raise KeyError(email)
    edit_sheet(path, sheet, change)


def set_setting(directory, key, value):
    def change(target):
        for row in target.iter_rows(min_row=2):
            if row[0].value == key:
                row[1].value = value
                return
        raise KeyError(key)
    edit_sheet(directory / "08_운영기준표_목업전용.xlsx", "Settings", change)


def drop_vibe_row(directory, email):
    def delete(target):
        for index, row in enumerate(target.iter_rows(min_row=2), start=2):
            if row[0].value == email:
                target.delete_rows(index)
                return
        raise KeyError(email)

    def lower(target):
        for row in target.iter_rows(min_row=2):
            if row[0].value == "vibe" and row[1].value == "Data":
                row[2].value -= 1
                return
        raise KeyError("vibe")
    edit_sheet(directory / "07_바이브코딩.xlsx", "Data", delete)
    edit_sheet(directory / "08_운영기준표_목업전용.xlsx", "ExpectedRows", lower)


def apply_edit(directory, person):
    email = generator.demo_email(person["serial"])
    kind, *arguments = person["edit"]
    if kind == "participant-total":
        set_cell_by_email(directory / "01_응시자.xlsx", "Data", email, 2, arguments[0])
    elif kind == "comparison-total":
        set_cell_by_email(directory / "09_results_대조전용.xlsx", "Data", email, 1, arguments[0])
    elif kind == "drop-vibe-row":
        drop_vibe_row(directory, email)
    else:
        raise ValueError(kind)


def year_of(spec):
    return spec.get("year", YEAR)


def run_python(spec, directory):
    people = spec["people"]
    generator.PEOPLE = [(p["serial"], p["name"], p["track"], p["scores"], p["vibe"]) for p in people]
    generator.CERTIFICATES = [(p["serial"], cert) for p in people for cert in p["certs"]]
    generator.generate_scenario(directory, "normal", year_of(spec))
    for key, value in spec.get("settings", {}).items():
        set_setting(directory, key, value)
    if "rules" in spec:
        (directory / "contoso-rules.json").write_text(json.dumps(spec["rules"]), encoding="utf-8")
    for person in people:
        if "edit" in person:
            apply_edit(directory, person)
    result = processing.process(directory, f"{year_of(spec)}-1", "agreement")
    return json.loads(json.dumps(result, default=processing.json_default))


def method_of(spec):
    rules, settings = spec.get("rules"), spec.get("settings", {})
    weights = dict(rules["weights"] if rules else DEFAULT_WEIGHTS)
    if not processing.vibe_enabled(year_of(spec)):
        # 바이브를 반영하지 않는 연도는 저장된 가중치와 관계없이 모든 직무를 100%로 계산한다 (실제로 쓴 값을 적는다)
        weights = {track: 1 for track in weights}
    return {
        "rulesVersion": rules["rulesVersion"] if rules else None,
        "weights": weights,
        "bonus": rules["certificateBonus"] if rules else 5,
        "cap": rules["scoreCap"] if rules else 100,
        "gradeCuts": dict(rules["gradeCuts"] if rules else DEFAULT_CUTS),
        "decimalPlaces": settings.get("decimal_places", 2),
        "missingVibe": settings.get("missing_vibe_contribution", 0),
    }


def make_drafts(normalized, people):
    by_email = {candidate["email"]: candidate for candidate in normalized["candidates"]}
    evidence = {(item["employeeId"], item["skill"]): item for item in normalized["diagnosticEvidence"]}
    drafts = {}
    for person in people:
        kind = person.get("draft")
        if not kind:
            continue
        candidate = by_email[generator.demo_email(person["serial"])]
        draft = helpers.draft_for(candidate, evidence)
        if kind == "comparison-phrase":
            draft["strengths"][0] = draft["strengths"][0].replace("가장", "전체 평균보다", 1)
        elif kind == "one-strength":
            draft["strengths"] = draft["strengths"][:1]
        elif kind != "clean":
            raise ValueError(kind)
        failures = diagnosis.text_check_results(draft, candidate)
        if (kind == "clean") == bool(failures):
            raise RuntimeError(f"{person['label']}: 진단 초안 종류 {kind}와 Python 문장 점검 결과가 맞지 않습니다: {failures}")
        drafts[person["serial"]] = draft
    return drafts


def record(person, candidate, draft, detailed):
    expected_raw = sum(person["scores"])
    if candidate["mainExamRaw"] != expected_raw:
        raise RuntimeError(f"{person['serial']}: 원점수가 입력과 다릅니다 ({candidate['mainExamRaw']} ≠ {expected_raw}).")
    bonus_cert = any(cert in RECOGNIZED_NAMES[person["track"]] for cert in person["certs"])
    if bonus_cert != (candidate["certBonus"] > 0):
        raise RuntimeError(f"{person['serial']}: 인정 자격증 보유 여부와 가점이 맞지 않습니다.")
    codes = [reason["code"] for reason in candidate["review"]["reasons"]]
    if "codes" in person and codes != person["codes"]:
        raise RuntimeError(f"{person['serial']} {person['label']}: 검수 사유가 기대와 다릅니다 ({codes} ≠ {person['codes']}).")
    entry_in = {"track": person["track"], "vibe": person["vibe"], "bonusCert": bonus_cert}
    if person["label"]:
        entry_in["label"] = person["label"]
    py = {key: candidate[key] for key in PY_FIELDS}
    py["reviewCodes"] = codes
    entry = {"in": entry_in, "py": py}
    if detailed:
        py["id"] = candidate["id"]
        py["review"] = candidate["review"]
        py["skills"] = [{key: skill[key] for key in ("title", "correctCount", "totalCount", "rate")} for skill in candidate["skills"]]
        if draft:
            entry["draft"] = {"summary": draft["summary"], "strengths": draft["strengths"], "weaknesses": draft["weaknesses"],
                              "skills": [{"title": skill["title"], "comment": skill["comment"]} for skill in draft["skills"]]}
            py["textChecks"] = [{"field": item["field"], "code": item["code"]} for item in diagnosis.text_check_results(draft, candidate)]
    return entry


def build_scenario(spec):
    with tempfile.TemporaryDirectory(prefix="contoso-agreement-") as temp:
        normalized = run_python(spec, Path(temp))
    by_email = {candidate["email"]: candidate for candidate in normalized["candidates"]}
    if len(by_email) != len(spec["people"]):
        raise RuntimeError(f"{spec['id']}: 처리된 사람 수가 입력과 다릅니다.")
    drafts = make_drafts(normalized, spec["people"]) if spec.get("drafts") else {}
    people = [record(person, by_email[generator.demo_email(person["serial"])], drafts.get(person["serial"]), bool(spec.get("drafts")))
              for person in spec["people"]]
    targets = diagnosis.review_targets(normalized, list(drafts.values()))
    return {"id": spec["id"], "year": year_of(spec), "description": spec["description"], "method": method_of(spec),
            "reviewTargets": targets, "people": people}


def build_fixture():
    return {"note": NOTE, "scenarios": [build_scenario(spec) for spec in scenario_specs()]}


def dumps(value):
    return json.dumps(value, ensure_ascii=False, separators=(", ", ": "))


def render(value, depth=0):
    """사람 한 명을 한 줄로 두고 위쪽 구조만 들여써서, 값이 바뀌면 줄 단위로 비교된다"""
    one_line = dumps(value)
    if not isinstance(value, (dict, list)) or not value or depth >= 4 or len(one_line) <= 220:
        return one_line
    pad, inner = "  " * depth, "  " * (depth + 1)
    if isinstance(value, dict):
        rows = [f"{inner}{json.dumps(key, ensure_ascii=False)}: {render(item, depth + 1)}" for key, item in value.items()]
        return "{\n" + ",\n".join(rows) + f"\n{pad}}}"
    return "[\n" + ",\n".join(f"{inner}{render(item, depth + 1)}" for item in value) + f"\n{pad}]"


def shorten(value):
    text = dumps(value)
    return text if len(text) <= 120 else text[:117] + "..."


def first_difference(committed, current, path="$"):
    if isinstance(committed, dict) and isinstance(current, dict):
        for key in [*committed, *(key for key in current if key not in committed)]:
            if key not in committed or key not in current:
                return f"{path}.{key}: {'저장본에 없음' if key not in committed else '지금 결과에 없음'}"
            found = first_difference(committed[key], current[key], f"{path}.{key}")
            if found:
                return found
        return None
    if isinstance(committed, list) and isinstance(current, list):
        for index in range(min(len(committed), len(current))):
            item = committed[index]
            found = first_difference(item, current[index], f"{path}[{item.get('id', index) if isinstance(item, dict) else index}]")
            if found:
                return found
        return None if len(committed) == len(current) else f"{path}: 항목 수가 다릅니다 (저장본 {len(committed)} / 지금 {len(current)})"
    same = committed == current and isinstance(committed, bool) == isinstance(current, bool)
    return None if same else f"{path}: 저장본 {shorten(committed)} / 지금 {shorten(current)}"


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
        sys.stderr.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--write", nargs="?", const=str(DEFAULT_FIXTURE), metavar="경로", help="기준 자료를 다시 만든다")
    mode.add_argument("--check", nargs="?", const=str(DEFAULT_FIXTURE), metavar="경로", help="저장된 기준 자료가 지금 처리 결과와 같은지 본다")
    args = parser.parse_args(argv)
    fixture = build_fixture()
    people = sum(len(scenario["people"]) for scenario in fixture["scenarios"])
    if args.write is not None:
        path = Path(args.write)
        path.parent.mkdir(parents=True, exist_ok=True)
        with open(path, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(render(fixture) + "\n")
        print(f"기준 자료를 만들었습니다: {path} (시나리오 {len(fixture['scenarios'])}개, 사람 {people}명)")
        return 0
    path = Path(args.check)
    if not path.exists():
        print(f"저장된 기준 자료가 없습니다: {path}. --write로 만들어 주세요.")
        return 1
    difference = first_difference(json.loads(path.read_text(encoding="utf-8")), json.loads(json.dumps(fixture)))
    if difference:
        print(f"저장된 기준 자료가 지금 Python 처리 결과와 다릅니다 - {difference}\n"
              "처리 스크립트나 목업 생성기를 고쳤다면 `python tests/support/python_agreement_cases.py --write`로 다시 만든 뒤 "
              "값이 바뀐 이유를 확인하고, 앱 계산을 새 값에 맞춰 주세요.")
        return 1
    print(f"기준 자료가 지금 Python 처리 결과와 같습니다 (시나리오 {len(fixture['scenarios'])}개, 사람 {people}명).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
