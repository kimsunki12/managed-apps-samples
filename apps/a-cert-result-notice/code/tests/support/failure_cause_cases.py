"""변환 실패 원인 줄([원인])의 모의 원본을 만들고 Python 변환기가 적은 원인을 cases.json에 적는다.

    python tests/support/failure_cause_cases.py --out <폴더>

사례마다 표준 모의 원본(backend/generate_standard_mock_inputs.py, 가상 인물)을 <폴더>/<사례>/inputs 에 새로 만든 뒤 한 곳을 고장 낸다.
Python 변환기(--track FIELD)를 돌려 종료 코드 · [원인] 줄(JSON) · [실패] 줄을 <폴더>/cases.json 에 적는다.
사례가 기대한 원인(kind · topic · 역할)을 내지 않으면 AssertionError로 멈춘다.
앱 안 변환기(src/engine/convert) 테스트가 같은 inputs 폴더를 넣어 원인 목록이 같은지 본다.
"""

import argparse
import contextlib
import io
import json
import shutil
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
sys.path.insert(0, str(BACKEND))

from docx import Document  # noqa: E402
from openpyxl import load_workbook  # noqa: E402

import convert_real_inputs as convert  # noqa: E402
import generate_standard_mock_inputs as gen  # noqa: E402
import standard_names as std  # noqa: E402

FIELD = "PM"
CODE = std.WORD_CODES[FIELD]
SITTINGS = [sitting for sitting in std.SITTINGS.values() if sitting.field == FIELD]
FIRST = SITTINGS[0]
FIRST_SET = gen.word_set_of(FIRST)
SET_COUNT = gen.WORD_SETS.get(CODE, 1)
ENCRYPTED = convert.OLE_SIGNATURE + "EncryptedPackage".encode("utf-16-le") + b"\0" * 512
CAUSE, FAILURE = "[원인] ", "[실패]"


def monito_path(folder, sitting, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(sitting.base, kind, gen.YEAR, gen.MONITO_TAIL)


def word_path(folder, set_number):
    return folder / gen.WORD_FOLDER / std.word_file_name(CODE, set_number, gen.WORD_TAIL)


def hr_path(folder):
    return folder / gen.BASE_FOLDER / gen.HR_NAME


def mapping_path(folder):
    return folder / gen.BASE_FOLDER / gen.MAPPING_NAME


def first_sheet(path, change):
    book = load_workbook(path)
    change(book.worksheets[0])
    book.save(path)


def completers(folder, sitting):
    book = load_workbook(monito_path(folder, sitting, "quiz"), read_only=True)
    try:
        rows = list(book.worksheets[0].iter_rows(values_only=True))
    finally:
        book.close()
    header = list(rows[0])
    return {convert.email_of(row[header.index("이메일")]) for row in rows[1:] if row[header.index("상태")] == "완료"}


def entry(role, name):
    return {"role": role, "name": name}


def quiz_name():
    return monito_path(Path(), FIRST, "quiz").name


def word_names():
    return [word_path(Path(), number).name for number in range(1, SET_COUNT + 1)]


# 사례: 이름 → (입력을 고장 내는 함수, 기대 종료 코드, 원인 하나하나가 맞는지 보는 함수). 고장 함수는 기대에 쓸 값을 돌려줄 수 있다
def break_nothing(inputs):
    return None


def break_word_encrypted(inputs):
    word_path(inputs, FIRST_SET).write_bytes(ENCRYPTED)
    for number in range(1, SET_COUNT + 1):
        if number != FIRST_SET:
            word_path(inputs, number).unlink()
    return [entry("word", word_path(inputs, FIRST_SET).name)]


def break_results_missing_column(inputs):
    def rename(sheet):
        for cell in sheet[1]:
            if cell.value == "이메일":
                cell.value = "이메일주소"
    first_sheet(monito_path(inputs, FIRST, "results"), rename)
    return [entry("results", monito_path(inputs, FIRST, "results").name)]


def break_zero_people(inputs):
    def unfinished(sheet):
        column = [cell.value for cell in sheet[1]].index("상태") + 1
        for row in range(2, sheet.max_row + 1):
            sheet.cell(row, column).value = "진행중"
    first_sheet(monito_path(inputs, FIRST, "quiz"), unfinished)
    return [entry("quiz", quiz_name()), entry("hr", gen.HR_NAME)]


def break_set_mismatch(inputs):
    def retitle(sheet):
        for cell in sheet[1]:
            if str(cell.value or "").startswith("[점수]"):
                cell.value = f"[점수] - 어느 Set에도 없는 모의 문항 {cell.column}"
    first_sheet(monito_path(inputs, FIRST, "quiz"), retitle)
    return [entry("quiz", quiz_name()), *[entry("word", name) for name in word_names()]]


def break_unmapped_question(inputs):
    book = load_workbook(mapping_path(inputs))
    book[f"{CODE}_Set{FIRST_SET:02d}"].delete_rows(3 + 2)
    book.save(mapping_path(inputs))
    return [entry("word", word_path(inputs, FIRST_SET).name), entry("mapping", gen.MAPPING_NAME)]


def break_mapping_sheet_missing(inputs):
    book = load_workbook(mapping_path(inputs))
    targets = {f"{code}_Set{FIRST_SET:02d}".lower() for code in (CODE, *convert.MAPPING_CODE_ALIASES.get(FIELD, ()))}
    for index, sheet in enumerate(book.worksheets):
        if sheet.title.lower() in targets:
            sheet.title = f"UNUSED{index}"
    book.save(mapping_path(inputs))
    return [entry("word", word_path(inputs, FIRST_SET).name), entry("mapping", gen.MAPPING_NAME)]


def break_word_gaps(inputs):
    """첫 Set Word의 2번 문항 정답 칸과 3번 문항 해설 칸을 비운다. 두 문항을 한 오류에 함께 알려야 한다."""
    path = word_path(inputs, FIRST_SET)
    document = Document(path)
    for table, label in ((document.tables[1], "정답"), (document.tables[2], "해설")):
        for row in table.rows:
            if row.cells[0].text == label:
                for cell in row.cells[1:]:
                    cell.text = ""
    document.save(path)
    titles = gen.question_titles(CODE, FIRST_SET)
    return [entry("word", path.name)], [f"「{titles[1]}」(정답)", f"「{titles[2]}」(해설)"]


def check_word_gaps(value):
    files, gaps = value
    single = only("single", "value", files)

    def check(causes, record):
        single(causes, record)
        lines = [line for line in record["failures"] if "정답이나 해설이 비어 있습니다" in line]
        assert lines, record["failures"]
        for line in lines:
            assert f"Word 문항 2개에 정답이나 해설이 비어 있습니다 - {', '.join(gaps)}." in line, line
    return check


def break_links_missing(inputs):
    monito_path(inputs, FIRST, "links").unlink()
    return [entry("links", None)]


def break_hr_missing(inputs):
    hr_path(inputs).unlink()
    return [entry("hr", None)]


def break_name_mismatch(inputs):
    renamed = []
    for sitting in SITTINGS:
        for kind in std.MONITO_KINDS:
            path = monito_path(inputs, sitting, kind)
            if path.exists():
                target = path.with_name(path.name.replace("기술인증제", "기술인증재"))
                path.rename(target)
                renamed.append(target.name)
    return renamed


def break_hr_absent_completers(inputs):
    emails = completers(inputs, FIRST)

    def drop(sheet):
        column = [cell.value for cell in sheet[1]].index("전자 메일 주소") + 1
        for row in range(sheet.max_row, 1, -1):
            if convert.email_of(sheet.cell(row, column).value) in emails:
                sheet.delete_rows(row)
    first_sheet(hr_path(inputs), drop)
    return len(emails)


def only(kind, topic, files, track=None):
    """모든 원인이 같은 kind · topic · 파일이어야 한다. track을 주면 원인이 하나이고 그 차수여야 한다."""
    def check(causes, _record):
        assert causes, "원인 줄이 없습니다"
        if track is not None:
            assert [cause["track"] for cause in causes] == [track], causes
        for cause in causes:
            assert (cause["kind"], cause["topic"], cause["files"]) == (kind, topic, files), cause
    return check


def check_name_mismatch(renamed):
    def check(causes, _record):
        assert [cause["track"] for cause in causes] == [FIELD], causes
        cause = causes[0]
        assert (cause["kind"], cause["topic"]) == ("cross", "name"), cause
        assert sorted(item["name"] for item in cause["files"]) == sorted(renamed), cause
        assert all(item["role"] is None for item in cause["files"]), cause
    return check


def check_absent(count):
    roster = only("cross", "roster", [entry("quiz", quiz_name()), entry("hr", gen.HR_NAME)], FIRST.label)

    def check(causes, record):
        roster(causes, record)
        lines = [line for line in record["failures"] if line.startswith(f"{FAILURE} {FIRST.label}:")]
        assert len(lines) == 1, record["failures"]
        for part in (f"인사 정보가 맞지 않아 제외한 완료자 {count}명 - 인사 파일에 없는 완료자 {count}명", "신청 분야를 읽을 수 없는 완료자 0명",
                     "신청여부가 O가 아닌 완료자 0명", "올린 인사 파일이 최신인지"):
            assert part in lines[0], (part, lines[0])
        assert "신청차수가 다른 완료자" not in lines[0] and "신청차수가 달라" not in lines[0], lines[0]
    return check


CASES = {
    "ok": (break_nothing, 0, lambda _value: lambda causes, _record: None),
    "word_encrypted": (break_word_encrypted, 1, lambda files: only("single", "open", files)),
    "results_missing_column": (break_results_missing_column, 1, lambda files: only("single", "shape", files, FIRST.label)),
    "zero_people": (break_zero_people, 1, lambda files: only("cross", "roster", files, FIRST.label)),
    "set_mismatch": (break_set_mismatch, 1, lambda files: only("cross", "set", files, FIRST.label)),
    "unmapped_question": (break_unmapped_question, 1, lambda files: only("cross", "mapping", files)),
    "mapping_sheet_missing": (break_mapping_sheet_missing, 1, lambda files: only("cross", "mapping", files)),
    "word_gaps": (break_word_gaps, 1, check_word_gaps),
    "links_missing": (break_links_missing, 1, lambda files: only("single", "missing", files, FIRST.label)),
    "hr_missing": (break_hr_missing, 1, lambda files: only("single", "missing", files, "")),
    "name_mismatch": (break_name_mismatch, 1, check_name_mismatch),
    "hr_absent_completers": (break_hr_absent_completers, 1, check_absent),
}


def run_case(out, name):
    folder = out / name
    if folder.exists():
        shutil.rmtree(folder)
    inputs = folder / "inputs"
    gen.build_standard_inputs(inputs, include_out_of_rule=False)
    broken, expected_code, expect = CASES[name]
    value = broken(inputs)
    args = ["--input-dir", str(inputs), "--output", str(folder / "output"), "--vibe-tracks", ",".join(gen.VIBE_FIELDS), "--track", FIELD]
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        code = convert.main(args)
    lines = (stdout.getvalue() + stderr.getvalue()).splitlines()
    errors = stderr.getvalue().splitlines()
    record = {"code": code, "causes": [json.loads(line[len(CAUSE):]) for line in errors if line.startswith(CAUSE)],
              "failures": [line for line in lines if line.startswith(FAILURE)]}
    for before, after in zip(errors, errors[1:]):
        if after.startswith(CAUSE):
            assert before.startswith(FAILURE), f"{name}: [원인] 줄이 [실패] 줄 바로 뒤에 있지 않습니다: {before!r}"
    try:
        assert code == expected_code, f"종료 코드 {code} (기대 {expected_code})"
        if expected_code == 0:
            assert not record["causes"] and not record["failures"], record
        expect(value)(record["causes"], record)
    except AssertionError as error:
        raise AssertionError(f"{name}: {error}\n" + "\n".join(lines[-20:])) from None
    return {"inputs": f"{name}/inputs", **record}


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    args.out.mkdir(parents=True, exist_ok=True)
    cases = {"field": FIELD, "vibeTracks": ",".join(gen.VIBE_FIELDS), "cases": {name: run_case(args.out, name) for name in CASES}}
    with open(args.out / "cases.json", "w", encoding="utf-8", newline="\n") as handle:
        json.dump(cases, handle, ensure_ascii=False, indent=2)
    print(f"실패 원인 사례 {len(CASES)}개의 모의 원본과 Python 변환 결과를 만들었습니다: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
