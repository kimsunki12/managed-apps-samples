"""인사 파일의 신청차수와 다른 차수를 응시한 사람(결정기록 J91)의 모의 원본을 만들고 Python 변환 · 처리 계획 결과를 적는다.

    python tests/support/result_round_j91_cases.py --out <폴더>

표준 모의 원본(backend/generate_standard_mock_inputs.py, 가상 인물)을 <폴더>/inputs-base 에 만들고 세 벌로 나눈다.
  · inputs-base   : 고치지 않은 원본 (미응시자 수를 견주는 기준)
  · inputs        : DBA(Oracle) 2차수 Monito 응시 완료자 전원의 인사 「신청차수」를 1로 바꾼다
                    (Contoso 2026-2 DBA(Oracle) 2차 증상: 완료자 전원의 신청차수가 결과 차수와 다름 → 바꾸기 전에는 「응시자 0명」 실패)
  · inputs-absent : DBA(Oracle) 2차수 Monito 응시 완료자 전원을 인사 파일에서 지운다 (완료자가 인사 파일에 없음 → 결과를 만들 수 없음)
  · inputs-one-absent : 그중 한 명만 인사 파일에서 지운다
inputs-base · inputs 를 Python 변환기(--track DBA(Oracle))와 처리 계획에 넣고, inputs-absent 의 Python 실패 줄을 <폴더>/cases.json 에 적는다.
tests/convert_result_round_j91.test.ts가 같은 입력을 앱 안 변환기(src/engine/convert)에 넣어 결과가 같은지 본다.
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

from openpyxl import load_workbook  # noqa: E402

import convert_real_inputs as convert  # noqa: E402
import generate_standard_mock_inputs as gen  # noqa: E402
import intake_plan as plan_module  # noqa: E402
import standard_names as std  # noqa: E402

FIELD = "DBA(Oracle)"
FIRST, SECOND = "DBA(Oracle)", "DBA(Oracle) 2차수"
REPORT_KEYS = ("participants", "applicants", "notTaken", "notices")
PLAN_KEYS = ("key", "field", "round", "online", "participants", "headcount", "applicants", "excluded", "ready", "issues")
J91_MARK = "Monito 결과 차수"


def monito_path(folder, base, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(base, kind, gen.YEAR, gen.MONITO_TAIL)


def completed(folder, sitting):
    book = load_workbook(monito_path(folder, sitting.base, "quiz"), read_only=True, data_only=True)
    try:
        return [convert.email_of(row[0]) for row in book.worksheets[0].iter_rows(min_row=2, values_only=True) if row[1] == "완료"]
    finally:
        book.close()


def hr_book(folder):
    path = folder / gen.BASE_FOLDER / gen.HR_NAME
    book = load_workbook(path)
    sheet = book.worksheets[0]
    headers = [cell.value for cell in sheet[1]]
    return path, book, sheet, {key: headers.index(header) for header, key in gen.HR_LAYOUT}


def set_round(folder, emails, round_number):
    path, book, sheet, columns = hr_book(folder)
    changed = set()
    for row in sheet.iter_rows(min_row=2):
        email = convert.email_of(row[columns["email"]].value)
        if email in emails:
            row[columns["round"]].value = round_number
            changed.add(email)
    book.save(path)
    if changed != set(emails):
        raise AssertionError("인사 파일에 없는 사람입니다")


def remove_people(folder, emails):
    path, book, sheet, columns = hr_book(folder)
    rows = [row[0].row for row in sheet.iter_rows(min_row=2) if convert.email_of(row[columns["email"]].value) in emails]
    for index in reversed(rows):
        sheet.delete_rows(index)
    book.save(path)
    if len(rows) < len(emails):
        raise AssertionError("인사 파일에 없는 사람입니다")


def sheet_emails(path, sheet):
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        if sheet not in book.sheetnames:
            return []
        return [str(row[0]).lower() for row in book[sheet].iter_rows(min_row=2, values_only=True) if row and row[0]]
    finally:
        book.close()


def run_python(inputs, output):
    args = ["--input-dir", str(inputs), "--output", str(output), "--vibe-tracks", ",".join(gen.VIBE_FIELDS), "--track", FIELD]
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        code = convert.main(args)
    return code, stdout.getvalue(), stderr.getvalue()


def python_results(inputs, output):
    code, stdout, stderr = run_python(inputs, output)
    if code != 0:
        raise AssertionError("Python 변환이 실패했습니다:\n" + stdout[-2000:] + stderr[-2000:])
    summary = json.loads((output / convert.SUMMARY_NAME).read_text(encoding="utf-8"))
    sittings = {}
    for item in summary["sittings"]:
        slug = item["slug"]
        report = json.loads((output / (slug + "_변환보고.json")).read_text(encoding="utf-8"))
        book = output / slug / "05_신청정보_과거성적.xlsx"
        sittings[slug] = {
            **{key: report[key] for key in REPORT_KEYS},
            "applicationStatus": report["applicationStatus"], "warnings": report["warnings"],
            "takers": sheet_emails(output / slug / "01_응시자.xlsx", "Data"),
            "data": sheet_emails(book, "Data"), "notApplied": sheet_emails(book, convert.NOT_APPLIED_SHEET),
        }
    return {"sittings": sittings, "notices": [line for line in stdout.splitlines() if line.startswith("[안내]") and J91_MARK in line]}


def python_failure(inputs, output):
    code, stdout, stderr = run_python(inputs, output)
    lines = (stdout + stderr).splitlines()
    return {"code": code, "failures": [line for line in lines if line.startswith("[실패]")],
            "causes": [line for line in lines if line.startswith("[원인]")]}


def plan_results(inputs):
    plan = plan_module.build_plan([inputs])
    return [{**{key: row[key] for key in PLAN_KEYS}, "j91": [note for note in row["notes"] if J91_MARK in note]}
            for row in plan["sittings"] if row["field"] == FIELD]


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    base = args.out / "inputs-base"
    gen.build_standard_inputs(base, include_out_of_rule=False)
    first, second = std.SITTINGS[FIRST], std.SITTINGS[SECOND]
    moved = completed(base, second)
    inputs, absent, one_absent = (args.out / name for name in ("inputs", "inputs-absent", "inputs-one-absent"))
    for folder in (inputs, absent, one_absent):
        shutil.copytree(base, folder)
    set_round(inputs, set(moved), 1)
    remove_people(absent, set(moved))
    remove_people(one_absent, {moved[0]})
    cases = {
        "field": FIELD, "vibeTracks": ",".join(gen.VIBE_FIELDS), "moved": moved,
        "first": {"slug": first.slug, "base": first.base, "key": std.sitting_batch_key(first, gen.YEAR)},
        "second": {"slug": second.slug, "base": second.base, "key": std.sitting_batch_key(second, gen.YEAR)},
        "base": python_results(base, args.out / "python-base"),
        "python": python_results(inputs, args.out / "python-output"),
        "absent": python_failure(absent, args.out / "python-absent"),
        "plan": plan_results(inputs),
    }
    with open(args.out / "cases.json", "w", encoding="utf-8", newline="\n") as handle:
        json.dump(cases, handle, ensure_ascii=False, indent=2)
    print(f"모의 원본과 Python 변환 결과를 만들었습니다: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
