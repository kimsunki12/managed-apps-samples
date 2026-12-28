"""신청여부가 O가 아닌 응시 완료자(결정기록 J76)와 두 분야 응시자(J11)의 모의 원본을 만들고 Python 변환 · 처리 계획 결과를 적는다.

    python tests/support/application_j76_cases.py --out <폴더>

표준 모의 원본(backend/generate_standard_mock_inputs.py, 가상 인물)을 <폴더>/inputs 에 만든 뒤 다음처럼 고친다.
  · DE 1차수 첫 응시 완료자: 「26년 신청여부」 X, 「26년 신청 분야」 빈 칸 (신청 X인데 응시를 마침)
  · PM 1차수 첫 응시 완료자: 「26년 신청여부」 빈 칸
  · SW(BA) 1차수 첫 응시 완료자: 「26년 신청여부」 「보류」(읽을 수 없는 값)
  · SW(BA) 1차수 둘째 응시 완료자의 Monito 행 3종을 AI(언어) 1차수 첫 응시 완료자의 이메일로 바꾼다 (한 사람이 두 분야를 응시 · J11)
같은 입력을 Python 변환기(--track DE · PM · AI(언어) · SW(BA))와 처리 계획에 넣고 <폴더>/cases.json 에 사람(가상 이메일)과 결과를 적는다.
tests/convert_application_j76.test.ts가 같은 입력을 앱 안 변환기(src/engine/convert)에 넣어 결과가 같은지 본다.
"""

import argparse
import contextlib
import io
import json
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

TRACKS = ("DE", "PM", "AI(언어)", "SW(BA)")
REPORT_KEYS = ("participants", "applicants", "notTaken")
PLAN_KEYS = ("key", "field", "round", "online", "participants", "headcount", "applicants", "excluded", "ready")
J76_NOTE = "신청여부가 O가 아닌데 응시를 마친 1명은 응시한 이 분야로 결과를 만든다 (11/9 요청서 · J76)"


def monito_path(folder, base, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(base, kind, gen.YEAR, gen.MONITO_TAIL)


def completed(folder, sitting):
    book = load_workbook(monito_path(folder, sitting.base, "quiz"), read_only=True, data_only=True)
    try:
        return [convert.email_of(row[0]) for row in book.worksheets[0].iter_rows(min_row=2, values_only=True) if row[1] == "완료"]
    finally:
        book.close()


def edit_hr(folder, email, applied, track=None, keep_track=True):
    path = folder / gen.BASE_FOLDER / gen.HR_NAME
    book = load_workbook(path)
    sheet = book.worksheets[0]
    headers = [cell.value for cell in sheet[1]]
    columns = {key: headers.index(header) for header, key in gen.HR_LAYOUT}
    changed = 0
    for row in sheet.iter_rows(min_row=2):
        if convert.email_of(row[columns["email"]].value) == email:
            row[columns["applied"]].value = applied
            if not keep_track:
                row[columns["track"]].value = track
            changed += 1
    book.save(path)
    if not changed:
        raise AssertionError("인사 파일에 없는 사람입니다")


def move_monito_rows(folder, sitting, old, new):
    """이 차수 Monito 결과 파일 3종에서 old 이메일의 행을 new 이메일의 행으로 바꾼다 (점수는 그대로)."""
    for kind in std.MONITO_KINDS:
        path = monito_path(folder, sitting.base, kind)
        book = load_workbook(path)
        sheet = book.worksheets[0]
        headers = [cell.value for cell in sheet[1]]
        email_column = headers.index("이메일")
        changed = 0
        for row in sheet.iter_rows(min_row=2):
            if convert.email_of(row[email_column].value) == old:
                row[email_column].value = new
                if "URL" in headers:
                    row[headers.index("URL")].value = gen.mock_link(new)
                changed += 1
        book.save(path)
        if not changed:
            raise AssertionError("Monito 결과 파일에 없는 사람입니다")


def sheet_emails(path, sheet):
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        if sheet not in book.sheetnames:
            return []
        return [str(row[0]).lower() for row in book[sheet].iter_rows(min_row=2, values_only=True) if row and row[0]]
    finally:
        book.close()


def prepare(inputs):
    gen.build_standard_inputs(inputs, include_out_of_rule=False, include_not_applied=True)
    de, pm, ai, ba = (std.SITTINGS[label] for label in ("DE", "PM", "AI(언어)", "SW(BA)"))
    crossed, blank = completed(inputs, de)[0], completed(inputs, pm)[0]
    unreadable, replaced = completed(inputs, ba)[:2]
    both = completed(inputs, ai)[0]
    edit_hr(inputs, crossed, "X", track=None, keep_track=False)
    edit_hr(inputs, blank, None)
    edit_hr(inputs, unreadable, "보류")
    move_monito_rows(inputs, ba, replaced, both)
    return {"crossed": crossed, "blank": blank, "unreadable": unreadable, "both": both, "replaced": replaced}


def python_results(inputs, output):
    args = ["--input-dir", str(inputs), "--output", str(output), "--vibe-tracks", ",".join(gen.VIBE_FIELDS)]
    for track in TRACKS:
        args += ["--track", track]
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        code = convert.main(args)
    if code != 0:
        raise AssertionError("Python 변환이 실패했습니다:\n" + stdout.getvalue()[-2000:] + stderr.getvalue()[-2000:])
    summary = json.loads((output / convert.SUMMARY_NAME).read_text(encoding="utf-8"))
    sittings = {}
    for item in summary["sittings"]:
        slug = item["slug"]
        report = json.loads((output / (slug + "_변환보고.json")).read_text(encoding="utf-8"))
        book = output / slug / "05_신청정보_과거성적.xlsx"
        sittings[slug] = {
            "label": report["track"], **{key: report[key] for key in REPORT_KEYS},
            "applicationStatus": report["applicationStatus"], "warnings": report["warnings"],
            "takers": sheet_emails(output / slug / "01_응시자.xlsx", "Data"),
            "data": sheet_emails(book, "Data"), "notApplied": sheet_emails(book, convert.NOT_APPLIED_SHEET),
        }
    return sittings


def plan_results(inputs):
    plan = plan_module.build_plan([inputs])
    rows = [{**{key: row[key] for key in PLAN_KEYS}, "j76": J76_NOTE in row["notes"]}
            for row in plan["sittings"] if row["field"] in TRACKS]
    return {"rows": rows, "hr": {key: plan["hr"][key] for key in ("notApplied", "unconfirmed")}}


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    inputs = args.out / "inputs"
    people = prepare(inputs)
    cases = {"tracks": list(TRACKS), "vibeTracks": ",".join(gen.VIBE_FIELDS), "j76Note": J76_NOTE, "people": people,
             "python": python_results(inputs, args.out / "python-output"), "plan": plan_results(inputs)}
    with open(args.out / "cases.json", "w", encoding="utf-8", newline="\n") as handle:
        json.dump(cases, handle, ensure_ascii=False, indent=2)
    print(f"모의 원본과 Python 변환 결과를 만들었습니다: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
