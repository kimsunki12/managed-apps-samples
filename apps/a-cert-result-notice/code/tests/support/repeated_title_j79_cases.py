"""같은 제목 문항과 쉼표만 다른 제목(결정기록 J79)의 모의 원본을 만들고 Python 변환 · 처리 계획 · 채점 처리 결과를 적는다.

    python tests/support/repeated_title_j79_cases.py --out <폴더>

표준 모의 원본(backend/generate_standard_mock_inputs.py, 가상 인물)을 <폴더>/inputs 에 만든 뒤 11/3 ERP(FI) 자료의 모양으로 고친다.
  · ERP(FI) Set01 Word · 1차수 Monito: 15 · 16번 문항 제목을 둘 다 「SAP S/4 HANA CLOUD」로, 매핑 시트는 둘 다
    「SAP S/4 HANA CLOUD 문제 유형 단답형」으로 (핵심스킬은 서로 다름)
  · ERP(FI) Set01 8 · 9번: Word · Monito 제목은 「지능형 ERP(RAP 이벤트 발행)」 · 「지능형 ERP」, 매핑은 뒤에 「 문제 유형 선다형」을 붙인 꼴
    (「지능형 ERP」로 시작하는 매핑 제목이 둘이라 앞부분 일치로는 갈린다)
  · ERP(FI) 1차수 Monito 문항별 결과: 15 · 16번 점수는 응시자마다 한쪽만 맞게
    (합계가 바뀐 만큼 최종 점수 파일의 총점 · 원점수도 맞춘다)
  · ERP(FI) Set02 Word · 매핑 시트를 새로 만든다. 매핑은 「시스템 전환/보안, SAP BTP …」처럼 쉼표가 있고, Word는 한 문항만 쉼표가 없다
  · ERP(FI) 2차수 Monito 문항별 결과: Set02 제목으로 바꾸되 쉼표 자리를 줄바꿈으로 적는다 (11/3 원본과 같다)
실제 Word는 저장소에 넣지 않으므로 Word는 Monito 제목과 매핑으로 지은 가짜 Word다.
같은 입력을 Python 변환기(--track ERP(FI))와 처리 계획에 넣고, 변환 결과를 채점 처리(process_inputs.py)에 넣어 <폴더>/cases.json 에 적는다.
tests/convert_repeated_title_j79.test.ts가 같은 입력을 앱 안 변환기(src/engine/convert) · 채점(src/engine/score)에 넣어 결과가 같은지 본다.
"""

import argparse
import contextlib
import importlib.util
import io
import json
import sys
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(BACKEND))

from docx import Document  # noqa: E402
from openpyxl import load_workbook  # noqa: E402

import convert_real_inputs as convert  # noqa: E402
import generate_standard_mock_inputs as gen  # noqa: E402
import intake_plan as plan_module  # noqa: E402
import standard_names as std  # noqa: E402

FIELD = "ERP(FI)"
CODE = std.WORD_CODES[FIELD]
# 11/3 ERP(FI) Set01: Word · Monito 제목은 「SAP S/4 HANA CLOUD」, 매핑 문제제목은 Word의 「문제 유형」 칸까지 이어 적은 꼴이다
SAME = "SAP S/4 HANA CLOUD"
SAME_MAPPING = SAME + " 문제 유형 단답형"
REPEATED = (14, 15)
# 11/3 ERP(FI) Set01 8 · 9번: Word 「지능형 ERP」의 매핑 제목 「지능형 ERP 문제 유형 선다형」 말고도
# 「지능형 ERP(RAP 이벤트 발행) 문제 유형 선다형」이 같은 글자로 시작해 앞부분 일치로는 갈린다
PREFIX_TITLES = {7: "지능형 ERP(RAP 이벤트 발행)", 8: "지능형 ERP"}
CHOICE_TAIL = " 문제 유형 선다형"
# (Word 제목, 매핑 제목, Monito 열 이름). 11/3 ERP(FI) Set02 매핑 · Monito와 같은 글자이고, Word는 둘째 문항만 쉼표가 없다
COMMA_TITLES = (
    ("시스템 전환/보안, SAP BTP 문제 유형 선다형", "시스템 전환/보안, SAP BTP 문제 유형 선다형", "시스템 전환/보안\nSAP BTP"),
    ("ERP의 목적/특징 비즈니스 프로세스 기반 구조 문제 유형 선다형", "ERP의 목적/특징, 비즈니스 프로세스 기반 구조 문제 유형 선다형",
     "ERP의 목적/특징\n비즈니스 프로세스 기반 구조"),
    ("비즈니스 프로세스 기반 구조, SAP ERP AX 문제 유형 선다형", "비즈니스 프로세스 기반 구조, SAP ERP AX 문제 유형 선다형",
     "비즈니스 프로세스 기반 구조, SAP ERP AX"),
)
RUN_ID = "repeated-title-j79"
PLAN_KEYS = ("key", "field", "round", "participants", "headcount", "issues", "ready")


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = load("repeated_title_process_inputs", SCRIPTS / "process_inputs.py")


def monito_path(folder, sitting, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(sitting.base, kind, gen.YEAR, gen.MONITO_TAIL)


def word_path(folder, set_number):
    return folder / gen.WORD_FOLDER / std.word_file_name(CODE, set_number, gen.WORD_TAIL)


def write_word(path, set_number, titles):
    """generate_standard_mock_inputs.write_word와 같은 모양에 제목만 바꾼다."""
    document = Document()
    for number, title in enumerate(titles, 1):
        essay = number == len(titles)
        gen.question_table(document, f"문제 {number}", title, "서술형" if essay else "선다형", "주관식\n정답" if essay else "정답")
    gen.question_table(document, "예비 1", f"{CODE} Set{set_number:02d} 예비 문항", "선다형")
    if set_number == 2:
        gen.question_table(document, f"문제 {len(titles) + 1}", f"[예비] {CODE} Set02 모의 문항", "선다형")
    document.save(path)


def set_titles():
    one = gen.question_titles(CODE, 1)
    mapped_one = list(one)
    for index in REPEATED:
        one[index], mapped_one[index] = SAME, SAME_MAPPING
    for index, title in PREFIX_TITLES.items():
        one[index], mapped_one[index] = title, title + CHOICE_TAIL
    two = gen.question_titles(CODE, 2)
    mapped = list(two)
    for index, (word, mapping, _header) in enumerate(COMMA_TITLES):
        two[index], mapped[index] = word, mapping
    return one, mapped_one, two, mapped


def edit_mapping(folder, mapped_one, mapped):
    path = folder / gen.BASE_FOLDER / gen.MAPPING_NAME
    book = load_workbook(path)
    sheet = book[f"{CODE}_Set01"]
    for index in (*REPEATED, *PREFIX_TITLES):
        sheet.cell(index + 2, 2).value = mapped_one[index]
    second = book.create_sheet(f"{CODE}_Set02")
    second.append(["문항번호", "문제제목", "표준핵심스킬"])
    for number, title in enumerate(mapped, 1):
        second.append([number, title, gen.mapped_skill(FIELD, 2, number)])
    second.append(["예비 1", f"{CODE} Set02 예비 문항", gen.mapped_skill(FIELD, 2, 1)])
    book.save(path)
    skill = lambda index: sheet.cell(index + 2, 3).value  # noqa: E731
    return [skill(index) for index in REPEATED], [[title, skill(index)] for index, title in PREFIX_TITLES.items()]


def edit_first_sitting(folder, sitting):
    """15 · 16번 열 이름을 같게 하고, 응시 완료자마다 둘 중 한 문항만 맞게 한다. 바뀐 합계만큼 최종 점수도 옮긴다.
    8 · 9번 열 이름은 Word 제목(「지능형 ERP(RAP 이벤트 발행)」 · 「지능형 ERP」) 그대로다 (11/3 원본과 같다)."""
    quiz = load_workbook(monito_path(folder, sitting, "quiz"))
    sheet = quiz.worksheets[0]
    columns = [index + 3 for index in REPEATED]
    for column in columns:
        sheet.cell(1, column).value = "[점수] - " + SAME
    for index, title in PREFIX_TITLES.items():
        sheet.cell(1, index + 3).value = "[점수] - " + title
    shifts, order = {}, 0
    for row in sheet.iter_rows(min_row=2):
        if row[1].value != "완료":
            continue
        first, second = (gen.CHOICE_POINTS, 0) if order % 2 == 0 else (0, gen.CHOICE_POINTS)
        shifts[convert.email_of(row[0].value)] = first + second - sum(row[column - 1].value for column in columns)
        row[columns[0] - 1].value, row[columns[1] - 1].value = first, second
        order += 1
    quiz.save(monito_path(folder, sitting, "quiz"))
    results = load_workbook(monito_path(folder, sitting, "results"))
    sheet = results.worksheets[0]
    headers = [cell.value for cell in sheet[1]]
    for row in sheet.iter_rows(min_row=2):
        shift = shifts.get(convert.email_of(row[headers.index("이메일")].value), 0)
        for name in ("총점", "원점수"):
            row[headers.index(name)].value += shift
    results.save(monito_path(folder, sitting, "results"))
    return order


def edit_second_sitting(folder, sitting, two):
    quiz = load_workbook(monito_path(folder, sitting, "quiz"))
    sheet = quiz.worksheets[0]
    for index, title in enumerate(two):
        header = COMMA_TITLES[index][2] if index < len(COMMA_TITLES) else title[:gen.HEADER_TITLE_LIMIT]
        sheet.cell(1, index + 3).value = "[점수] - " + header
    quiz.save(monito_path(folder, sitting, "quiz"))


def prepare(inputs):
    gen.build_standard_inputs(inputs, include_out_of_rule=False)
    first, second = std.SITTINGS[FIELD], std.SITTINGS[f"{FIELD} 2차수"]
    one, mapped_one, two, mapped = set_titles()
    write_word(word_path(inputs, 1), 1, one)
    write_word(word_path(inputs, 2), 2, two)
    skills, prefix = edit_mapping(inputs, mapped_one, mapped)
    takers = edit_first_sitting(inputs, first)
    edit_second_sitting(inputs, second, two)
    return {"repeatedSkills": skills, "repeatedTakers": takers, "prefix": prefix, "commaMapping": [mapping for _word, mapping, _header in COMMA_TITLES],
            "commaSkills": [gen.mapped_skill(FIELD, 2, number) for number in range(1, len(COMMA_TITLES) + 1)],
            "sittings": {first.slug: std.sitting_batch_key(first, gen.YEAR), second.slug: std.sitting_batch_key(second, gen.YEAR)}}


def plain(value):
    return json.loads(json.dumps(value, ensure_ascii=False, default=processing.json_default))


def sheet_values(path):
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        return [list(row) for row in book.worksheets[0].iter_rows(values_only=True)]
    finally:
        book.close()


def doc_questions(path):
    """해설지의 문항 표마다 (문항 제목, 핵심스킬)."""
    found = []
    for table in Document(path).tables:
        cells = {row.cells[0].text: row.cells[1].text for row in table.rows}
        found.append([cells["문항 제목"], cells["핵심스킬"]])
    return found


def processed(directory):
    result = plain(processing.process(Path(directory), None, RUN_ID))
    return {
        "questions": [[question["title"], question["skill"]] for question in result["questions"]],
        "candidates": {candidate["email"]: [[skill["title"], skill["correctQuestions"], skill["wrongQuestions"]] for skill in candidate["skills"]]
                       for candidate in result["candidates"]},
    }


def python_results(inputs, output):
    args = ["--input-dir", str(inputs), "--output", str(output), "--vibe-tracks", ",".join(gen.VIBE_FIELDS), "--track", FIELD]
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
        sittings[slug] = {
            "participants": report["participants"], "warnings": report["warnings"],
            "responses": plain(sheet_values(output / slug / "02_문항별성적.xlsx")),
            "doc": doc_questions(output / slug / f"03_해설지_{slug}.docx"),
            "processed": processed(output / slug),
        }
    return sittings


def plan_results(inputs):
    plan = plan_module.build_plan([inputs])
    return [{key: row[key] for key in PLAN_KEYS} for row in plan["sittings"] if row["field"] == FIELD]


def main(argv=None):
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args(argv)
    inputs = args.out / "inputs"
    cases = {"field": FIELD, "vibeTracks": ",".join(gen.VIBE_FIELDS), "same": SAME, "runId": RUN_ID, **prepare(inputs),
             "python": python_results(inputs, args.out / "python-output"), "plan": plan_results(inputs)}
    with open(args.out / "cases.json", "w", encoding="utf-8", newline="\n") as handle:
        json.dump(cases, handle, ensure_ascii=False, indent=2)
    print(f"모의 원본과 Python 변환 · 처리 결과를 만들었습니다: {args.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
