import contextlib
import datetime
import hashlib
import io
import json
import shutil
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path

sys.dont_write_bytecode = True

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

from docx import Document
from openpyxl import load_workbook

import convert_real_inputs as convert
import generate_standard_mock_inputs as gen
import intake_plan as plan_module
import standard_names as std

YEAR = gen.YEAR
VIBE_TRACKS = ",".join(gen.VIBE_FIELDS)
SINGLE_SET_FIELD = "ERP(MM)"
# Word의 핵심스킬 · 출제영역 줄을 읽는 시험(J34)은 매핑 판정 분야(J113: PM · SW(BA) · DA · ERP 모듈의 2026년)가 아닌 분야로 본다
WORD_SKILL_FIELD = "DBA(Oracle)"

_shared = {}


def shared_input():
    """신청 X · 빈 칸 사람을 더한 모의 원본 한 벌을 이 모듈에서 한 번만 만든다. 읽기만 하고, 고치는 시험은 복사본을 쓴다."""
    if "input" not in _shared:
        scratch = tempfile.TemporaryDirectory()
        root = Path(scratch.name)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            code = gen.main(["--output", str(root / "입력"), "--include-not-applied", "--manifest", str(root / "manifest.json")])
        if code != 0:
            scratch.cleanup()
            raise AssertionError("모의 원본을 만들지 못했다")
        _shared.update(scratch=scratch, input=root / "입력", manifest=json.loads((root / "manifest.json").read_text(encoding="utf-8")))
    return _shared


def tearDownModule():
    scratch = _shared.pop("scratch", None)
    _shared.clear()
    if scratch is not None:
        scratch.cleanup()


def copy_of_input(case):
    scratch = tempfile.TemporaryDirectory()
    case.addCleanup(scratch.cleanup)
    root = Path(scratch.name)
    shutil.copytree(shared_input()["input"], root / "입력")
    return root, root / "입력"


def tree_hashes(folder):
    return {path.relative_to(folder).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(folder.rglob("*")) if path.is_file()}


def run_convert(*args):
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            code = convert.main([str(arg) for arg in args])
        except SystemExit as stop:
            code = stop.code
    return code, stdout.getvalue(), stderr.getvalue()


def sheet_rows(path):
    book = load_workbook(path, data_only=True)
    try:
        return {sheet.title: [list(row) for row in sheet.iter_rows(values_only=True)] for sheet in book.worksheets}
    finally:
        book.close()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def monito_path(folder, base, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(base, kind, YEAR, gen.MONITO_TAIL)


def word_path(folder, sitting):
    return folder / gen.WORD_FOLDER / std.word_file_name(sitting.word_code, 1, gen.WORD_TAIL)


def row_of(plan, field, round_number=1, online=False):
    found = [row for row in plan["sittings"] if (row["field"], row["round"], row["online"]) == (field, round_number, online)]
    assert len(found) == 1, (field, round_number, online, len(found))
    return found[0]


def embed_skills_in_word(path, sitting):
    """문항 표마다 「핵심스킬(출제영역)」 행을 더한다. 값은 매핑 파일과 같은 스킬이라 변환 결과가 같아야 한다."""
    document = Document(path)
    for table in document.tables:
        number = None
        for row in table.rows:
            first = "".join(row.cells[0].text.split())
            if first.startswith("문제") and first[2:].isdigit():
                number = int(first[2:])
        if number is None:
            continue
        cells = table.add_row().cells
        for cell in cells:
            cell.text = gen.mapped_skill(sitting.field, 1, number)
        cells[0].text = "핵심스킬(출제영역)"
    document.save(path)


def hr_columns(sheet):
    headers = [cell.value for cell in sheet[1]]
    return {key: headers.index(header) for header, key in gen.HR_LAYOUT}


_KEEP = object()


def edit_hr(folder, email, applied, track=_KEEP):
    """인사 파일에서 이 이메일 사람의 「26년 신청여부」(track을 주면 「26년 신청 분야」도)를 바꾼다(여러 행이면 모두)."""
    path = folder / gen.BASE_FOLDER / gen.HR_NAME
    book = load_workbook(path)
    sheet = book.worksheets[0]
    columns = hr_columns(sheet)
    changed = 0
    for row in sheet.iter_rows(min_row=2):
        if convert.email_of(row[columns["email"]].value) == email:
            row[columns["applied"]].value = applied
            if track is not _KEEP:
                row[columns["track"]].value = track
            changed += 1
    book.save(path)
    assert changed, email


def hr_names(folder):
    book = load_workbook(folder / gen.BASE_FOLDER / gen.HR_NAME, read_only=True)
    try:
        sheet = book.worksheets[0]
        rows = list(sheet.iter_rows(values_only=True))
    finally:
        book.close()
    column = list(rows[0]).index(next(header for header, key in gen.HR_LAYOUT if key == "name"))
    return {str(row[column]) for row in rows[1:] if row[column]}


def first_taker(folder, sitting):
    book = load_workbook(monito_path(folder, sitting.base, "quiz"), data_only=True)
    try:
        rows = [list(row) for row in book.worksheets[0].iter_rows(min_row=2, values_only=True)]
    finally:
        book.close()
    return next(convert.email_of(row[0]) for row in rows if row[1] == "완료")


class IntakePlanTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        shared = shared_input()
        cls.input, cls.manifest = shared["input"], shared["manifest"]
        cls.before = tree_hashes(cls.input)
        cls.plan = plan_module.build_plan([cls.input])
        cls.after = tree_hashes(cls.input)

    def test_the_plan_only_reads_the_folder(self):
        self.assertEqual(self.before, self.after)

    def test_every_standard_sitting_gets_one_row_with_its_round_key(self):
        self.assertEqual(len(std.SITTINGS), len(self.plan["sittings"]))
        self.assertEqual([std.sitting_batch_key(sitting, YEAR) for sitting in std.SITTINGS.values()], [row["key"] for row in self.plan["sittings"]])
        self.assertEqual(len({row["key"] for row in self.plan["sittings"]}), len(std.SITTINGS))
        self.assertTrue(all(row["key"].startswith("{}-{}-".format(YEAR, row["round"])) for row in self.plan["sittings"]))
        self.assertTrue(all(row["key"].endswith("_ON") == row["online"] for row in self.plan["sittings"]))

    def test_complete_sittings_are_ready_with_the_headcount_the_generator_made(self):
        items = {item["label"]: item for item in self.manifest["sittings"]}
        for row in self.plan["sittings"]:
            with self.subTest(row["label"]):
                self.assertEqual([], row["missing"])
                self.assertEqual([], row["issues"])
                self.assertTrue(row["ready"])
                self.assertEqual(items[row["label"]]["participants"], row["participants"])
                self.assertGreaterEqual(row["headcount"], row["participants"])
                self.assertEqual(items[row["label"]]["examDate"], row["examDate"])
                self.assertEqual(self.plan["criteriaVersion"], row["criteriaVersion"])
        self.assertEqual([row["key"] for row in self.plan["sittings"]], self.plan["ready"])

    def test_the_plan_names_no_person(self):
        body = json.dumps(self.plan, ensure_ascii=False)
        self.assertNotIn("@", body)
        names = hr_names(self.input)
        self.assertTrue(names)
        for name in names:
            self.assertNotIn(name, body)

    def test_only_application_x_is_counted_as_excluded_and_a_blank_application_is_an_applicant(self):
        """J76: 신청여부 빈 칸 · 읽을 수 없는 값은 신청자로 두므로 제외 인원은 응시하지 않은 신청 X뿐이다."""
        pm = [row for row in self.plan["sittings"] if row["field"] == "PM"]
        self.assertGreaterEqual(sum(row["excluded"]["notApplied"] for row in pm), 1)
        for row in self.plan["sittings"]:
            with self.subTest(row["label"]):
                self.assertEqual((0, 0, 0), (row["excluded"]["blank"], row["excluded"]["unreadable"], row["excluded"]["took"]))
        app = row_of(self.plan, "SW(APP)")
        self.assertEqual(0, app["excluded"]["notApplied"])
        self.assertEqual(app["participants"] + 2, app["applicants"], "모의 원본의 원래 미응시 신청자 1명 + 신청여부 빈 칸 1명")
        self.assertEqual(self.manifest["notApplied"]["x"], self.plan["hr"]["notApplied"])
        self.assertEqual(1, self.plan["hr"]["unconfirmed"])

    def test_files_outside_the_standard_names_are_listed(self):
        self.assertGreater(len(self.plan["unused"]), 0)
        self.assertTrue(all(item["name"] and item["reason"] for item in self.plan["unused"]))


class IntakePlanMissingFileTests(unittest.TestCase):
    def setUp(self):
        self.root, self.input = copy_of_input(self)

    def test_a_missing_monito_file_turns_only_that_sitting_red(self):
        sitting = std.SITTINGS[SINGLE_SET_FIELD]
        monito_path(self.input, sitting.base, "links").unlink()
        plan = plan_module.build_plan([self.input])
        row = row_of(plan, SINGLE_SET_FIELD)
        self.assertEqual((["links"], False), (row["missing"], row["ready"]))
        self.assertNotIn(row["key"], plan["ready"])
        self.assertEqual(len(std.SITTINGS) - 1, len(plan["ready"]))
        self.assertIsNone(row["files"]["links"])

    def test_without_the_hr_file_every_sitting_is_missing_it(self):
        (self.input / gen.BASE_FOLDER / gen.HR_NAME).unlink()
        plan = plan_module.build_plan([self.input])
        self.assertIsNone(plan["hr"])
        self.assertTrue(plan["sittings"])
        self.assertTrue(all("hr" in row["missing"] and not row["ready"] for row in plan["sittings"]))
        self.assertEqual([], plan["ready"])

    def test_without_the_criteria_file_every_sitting_is_missing_it(self):
        (self.input / gen.BASE_FOLDER / gen.CRITERIA_NAME).unlink()
        plan = plan_module.build_plan([self.input])
        self.assertTrue(all("criteria" in row["missing"] and not row["ready"] for row in plan["sittings"]))

    def test_exam_dates_on_two_days_are_a_blocking_issue(self):
        sitting = std.SITTINGS[SINGLE_SET_FIELD]
        path = monito_path(self.input, sitting.base, "results")
        book = load_workbook(path)
        book.worksheets[0].cell(row=2, column=2).value = datetime.datetime(2031, 1, 1, 9, 0)
        book.save(path)
        row = row_of(plan_module.build_plan([self.input]), SINGLE_SET_FIELD)
        self.assertFalse(row["ready"])
        self.assertIsNone(row["examDate"])
        self.assertEqual(2, len(row["examDates"]))
        self.assertTrue(row["issues"])


class IntakePlanMappingTests(unittest.TestCase):
    def setUp(self):
        self.root, self.input = copy_of_input(self)
        self.sitting = std.SITTINGS[SINGLE_SET_FIELD]

    def test_the_mapping_file_is_needed_when_the_word_has_no_core_skill(self):
        plan = plan_module.build_plan([self.input])
        self.assertTrue(all(row["mappingNeeded"] for row in plan["sittings"]))
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        plan = plan_module.build_plan([self.input])
        self.assertIsNone(plan["shared"]["mapping"])
        self.assertTrue(all("mapping" in row["missing"] and not row["ready"] for row in plan["sittings"]))

    def test_a_word_with_core_skills_needs_no_mapping_but_the_others_still_do(self):
        sitting = std.SITTINGS[WORD_SKILL_FIELD]
        embed_skills_in_word(word_path(self.input, sitting), sitting)
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        plan = plan_module.build_plan([self.input])
        own = row_of(plan, WORD_SKILL_FIELD)
        self.assertEqual((False, [], True), (own["mappingNeeded"], own["missing"], own["ready"]))
        # 같은 분야의 다른 차수(DBA(Oracle) 2차수)는 같은 Word를 쓰므로 매핑 파일이 필요 없다
        same = [row for row in plan["sittings"] if row["field"] == sitting.field]
        others = [row for row in plan["sittings"] if row["field"] != sitting.field]
        self.assertTrue(others)
        self.assertTrue(all("mapping" in row["missing"] for row in others))
        self.assertEqual([row["key"] for row in same if row["ready"]], plan["ready"])
        self.assertIn(own["key"], plan["ready"])

    def test_a_mapping_field_in_2026_needs_the_mapping_even_with_core_skills_in_the_word(self):
        # J113(Contoso 12/2 메일 1번): ERP 모듈 · PM · SW(BA) · DA의 2026년은 Word의 핵심스킬 줄을 보지 않는다
        embed_skills_in_word(word_path(self.input, self.sitting), self.sitting)
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        own = row_of(plan_module.build_plan([self.input]), SINGLE_SET_FIELD)
        self.assertEqual((True, ["mapping"], False), (own["mappingNeeded"], own["missing"], own["ready"]))


class StrictApplicationTests(unittest.TestCase):
    def setUp(self):
        self.root, self.input = copy_of_input(self)
        self.sitting = std.SITTINGS["DE"]
        self.email = first_taker(self.input, self.sitting)
        self.runs = 0

    def convert(self, *extra):
        self.runs += 1
        output = self.root / "출력{}".format(self.runs)
        code, _stdout, stderr = run_convert("--input-dir", self.input, "--output", output, "--vibe-tracks", VIBE_TRACKS, "--track", "DE", *extra)
        self.assertEqual((0, ""), (code, stderr))
        return output, read_json(output / (self.sitting.slug + "_변환보고.json"))

    def test_application_x_who_took_the_exam_stays_by_default_and_is_dropped_when_strict(self):
        _out, plain = self.convert()
        edit_hr(self.input, self.email, "X")
        _out, kept = self.convert()
        out, strict = self.convert("--strict-application")
        self.assertEqual(plain["participants"], kept["participants"])
        self.assertEqual(1, kept["applicationStatus"]["notAppliedButTook"])
        self.assertEqual(plain["participants"] - 1, strict["participants"])
        self.assertEqual(0, strict["applicationStatus"]["notAppliedButTook"])
        self.assertTrue(any("제외했다" in warning and "O가 아닌" in warning for warning in strict["warnings"]))
        sheet = sheet_rows(out / self.sitting.slug / "05_신청정보_과거성적.xlsx")[convert.NOT_APPLIED_SHEET]
        self.assertIn(self.email, [str(row[0]).lower() for row in sheet[1:]])

    def test_a_blank_application_is_an_applicant_by_default_and_excluded_when_strict(self):
        _out, plain = self.convert()
        edit_hr(self.input, self.email, None)
        _out, kept = self.convert()
        _out, strict = self.convert("--strict-application")
        self.assertEqual(plain["participants"], kept["participants"])
        self.assertEqual(plain["participants"] - 1, strict["participants"])

    def test_strict_changes_nothing_when_everyone_applied(self):
        _out, plain = self.convert()
        _out, strict = self.convert("--strict-application")
        self.assertEqual((plain["participants"], plain["applicants"]), (strict["participants"], strict["applicants"]))


class NotAppliedTakerTests(unittest.TestCase):
    """J76 (11/9 요청서 D209 · M2): 「26년 신청여부」가 O가 아니어도(X · 빈 칸 · 읽을 수 없는 값) Monito 응시를 마친 사람은 응시자다.

    처리 계획과 변환기(앱 · 스킬과 같은 기본 규칙)가 같은 사람을 응시자로 세고, 그 사람은 NotApplied(미응시) 시트에 없다.
    """

    def setUp(self):
        self.root, self.input = copy_of_input(self)
        self.before = plan_module.build_plan([self.input])

    def test_the_plan_keeps_takers_whose_application_is_x_blank_or_unreadable(self):
        values = {"DE": "X", "PM": None, "SW(BA)": "보류"}
        for label, value in values.items():
            edit_hr(self.input, first_taker(self.input, std.SITTINGS[label]), value)
        after = plan_module.build_plan([self.input])
        self.assertEqual(self.before["ready"], after["ready"])
        self.assertEqual((self.before["hr"]["notApplied"] + 1, self.before["hr"]["unconfirmed"] + 2),
                         (after["hr"]["notApplied"], after["hr"]["unconfirmed"]))
        keys = ("participants", "headcount", "applicants", "excluded", "ready")
        for label in values:
            field = std.SITTINGS[label].field
            with self.subTest(label):
                old, new = row_of(self.before, field), row_of(after, field)
                self.assertEqual([old[key] for key in keys], [new[key] for key in keys], "응시자 · 결과지 대상 · 제외 인원이 그대로다")
                self.assertIn("신청여부가 O가 아닌데 응시를 마친 1명은 응시한 이 분야로 결과를 만든다 (11/9 요청서 · J76)", new["notes"])

    def test_the_converter_gives_them_a_result_in_the_field_taken_and_keeps_them_off_not_applied(self):
        de, pm = std.SITTINGS["DE"], std.SITTINGS["PM"]
        crossed, blank = first_taker(self.input, de), first_taker(self.input, pm)
        edit_hr(self.input, crossed, "X", track=None)
        edit_hr(self.input, blank, None)
        plan = plan_module.build_plan([self.input])
        de_row = row_of(plan, "DE")
        self.assertEqual(row_of(self.before, "DE")["participants"], de_row["participants"])
        self.assertTrue(any("신청 분야가 이 분야가 아닌 응시 완료자 1명" in note for note in de_row["notes"]), de_row["notes"])
        self.assertTrue(any("J76" in note for note in de_row["notes"]), de_row["notes"])

        output = self.root / "출력"
        code, _stdout, stderr = run_convert("--input-dir", self.input, "--output", output, "--vibe-tracks", VIBE_TRACKS, "--track", "DE", "--track", "PM")
        self.assertEqual((0, ""), (code, stderr))
        for sitting, email in ((de, crossed), (pm, blank)):
            with self.subTest(sitting.label):
                report = read_json(output / (sitting.slug + "_변환보고.json"))
                self.assertEqual(row_of(plan, sitting.field)["participants"], report["participants"], "처리 계획과 변환기가 같은 수를 센다")
                takers = sheet_rows(output / sitting.slug / "01_응시자.xlsx")["Data"]
                self.assertIn(email, [str(row[0]).lower() for row in takers[1:]], "응시한 분야의 응시자(결과지 대상)다")
        de_report = read_json(output / (de.slug + "_변환보고.json"))
        self.assertEqual(1, de_report["applicationStatus"]["notAppliedButTook"])
        self.assertTrue(any("신청여부가 X인데 Monito 응시를 마친 1명" in warning for warning in de_report["warnings"]), de_report["warnings"])
        self.assertTrue(any("신청 분야가 DE가 아닌 Monito 응시 완료자 1명" in warning for warning in de_report["warnings"]), de_report["warnings"])
        self.assertGreaterEqual(read_json(output / (pm.slug + "_변환보고.json"))["applicationStatus"]["unconfirmed"], 1)
        books = sorted(output.rglob("05_신청정보_과거성적.xlsx"))
        self.assertGreaterEqual(len(books), 2)
        for book in books:
            listed = [str(row[0]).lower() for row in sheet_rows(book)[convert.NOT_APPLIED_SHEET][1:]]
            self.assertNotIn(crossed, listed, book.parent.name)
            self.assertNotIn(blank, listed, book.parent.name)


class WordCoreSkillTests(unittest.TestCase):
    def setUp(self):
        self.root, self.input = copy_of_input(self)
        self.sitting = std.SITTINGS[WORD_SKILL_FIELD]

    def convert(self, output, track=WORD_SKILL_FIELD):
        return run_convert("--input-dir", self.input, "--output", output, "--vibe-tracks", VIBE_TRACKS, "--track", track)

    def test_core_skills_written_in_the_word_replace_the_mapping_file(self):
        with_mapping = self.root / "매핑"
        self.assertEqual(0, self.convert(with_mapping)[0])
        embed_skills_in_word(word_path(self.input, self.sitting), self.sitting)
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        without_mapping = self.root / "워드"
        code, _stdout, stderr = self.convert(without_mapping)
        self.assertEqual((0, ""), (code, stderr))
        report = read_json(without_mapping / (self.sitting.slug + "_변환보고.json"))
        self.assertEqual(report["questionCount"], report["skillsFromWord"])
        responses = "02_문항별성적.xlsx"
        self.assertEqual(sheet_rows(with_mapping / self.sitting.slug / responses), sheet_rows(without_mapping / self.sitting.slug / responses))
        self.assertIsNone(read_json(without_mapping / convert.SUMMARY_NAME)["sharedFiles"]["mapping"])

    def test_without_core_skills_in_the_word_the_mapping_file_is_still_required(self):
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        code, _stdout, stderr = self.convert(self.root / "출력")
        self.assertEqual(1, code)
        self.assertIn("핵심스킬매핑", stderr)

    def test_a_mapping_field_in_2026_ignores_core_skills_in_the_word(self):
        # J113: ERP(MM) 2026년은 Word에 핵심스킬 줄이 있어도 매핑 파일로만 정한다. 매핑 파일이 없으면 이유를 알리고 멈춘다
        sitting = std.SITTINGS[SINGLE_SET_FIELD]
        with_mapping = self.root / "매핑"
        self.assertEqual(0, self.convert(with_mapping, SINGLE_SET_FIELD)[0])
        report = read_json(with_mapping / (sitting.slug + "_변환보고.json"))
        self.assertEqual((0, True), (report["skillsFromWord"], report["coreSkills"]["mappingSkills"]))
        embed_skills_in_word(word_path(self.input, sitting), sitting)
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        code, _stdout, stderr = self.convert(self.root / "워드", SINGLE_SET_FIELD)
        self.assertEqual(1, code)
        self.assertIn("매핑 파일로 정하므로(J113)", stderr)

    def test_a_word_with_core_skills_on_only_some_questions_still_needs_the_mapping(self):
        path = word_path(self.input, self.sitting)
        embed_skills_in_word(path, self.sitting)
        document = Document(path)
        removed = False
        for table in document.tables:
            for row in list(table.rows):
                if not removed and "".join(row.cells[0].text.split()).startswith("핵심스킬"):
                    row._tr.getparent().remove(row._tr)
                    removed = True
        self.assertTrue(removed)
        document.save(path)
        (self.input / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        code, _stdout, stderr = self.convert(self.root / "출력")
        self.assertEqual(1, code)
        self.assertIn("핵심스킬매핑", stderr)


def embed_area_rows_in_word(path, sitting, detail=lambda number: "세부 항목{}".format(number)):
    """실제 Word처럼 문항 표마다 「출제영역(난이도)」 행을 더한다. 값은 「핵심스킬 이름 > 세부 항목(난이도: 중)」 한 칸(두 칸에 같은 글이 합쳐진 모양)이다."""
    document = Document(path)
    for table in document.tables:
        number = None
        for row in table.rows:
            first = "".join(row.cells[0].text.split())
            if first.startswith("문제") and first[2:].isdigit():
                number = int(first[2:])
        if number is None:
            continue
        cells = table.add_row().cells
        for cell in cells[1:]:
            cell.text = "{} > {}(난이도: 중)".format(gen.mapped_skill(sitting.field, 1, number), detail(number))
        cells[0].text = "출제영역\n(난이도)"
    document.save(path)


class WordAreaRowTests(unittest.TestCase):
    """실제 Word의 「출제영역(난이도)」 행(영역 > 세부 항목(난이도))에서 핵심스킬을 읽는다."""

    SKILLS = [
        {"name": "방법론 및 프로세스 모델링 분석", "components": [{"name": "개발방법론"}, {"name": "요구사항정의"}]},
        {"name": "화면설계 및 프로세스 모델링 설계", "components": [{"name": "단위테스트, 통합테스트 케이스 설계"}]},
    ]

    def question(self, area, detail):
        return {"title": "t", "area": {"area": area, "detail": detail, "level": "중"}}

    def test_the_real_value_shape_is_split_into_area_detail_and_level(self):
        found = convert.AREA_VALUE.match("프로젝트 관리 영역 > 일정관리(일정 단축 기법)(난이도: 중)")
        self.assertEqual(("프로젝트 관리 영역", "일정관리(일정 단축 기법)", "중"), (found["area"], found["detail"], found["level"]))
        spaced = convert.AREA_VALUE.match("방법론 분석 > 개발방법론 (난이도: 상)")
        self.assertEqual(("방법론 분석", "개발방법론", "상"), (spaced["area"], spaced["detail"], spaced["level"]))

    def test_an_area_that_is_a_skill_name_decides_the_skill(self):
        questions = [self.question("방법론 및 프로세스 모델링 분석", "무엇이든")]
        self.assertEqual({"byName": 1, "byDetail": 0}, convert.resolve_word_skills(questions, self.SKILLS))
        self.assertEqual(("방법론 및 프로세스 모델링 분석", "name"), (questions[0]["skill"], questions[0]["skillFrom"]))

    def test_a_detail_that_fits_one_skill_component_is_a_guess_marked_by_detail(self):
        questions = [self.question("프로세스 모델링", "요구사항정의"), self.question("프로세스 모델링", "통합테스트 설계")]
        done = convert.resolve_word_skills(questions, self.SKILLS)
        self.assertEqual({"byName": 0, "byDetail": 1}, done)
        self.assertEqual("방법론 및 프로세스 모델링 분석", questions[0]["skill"])
        self.assertNotIn("skill", questions[1])

    def test_an_area_that_fits_nothing_or_two_skills_is_left_for_the_mapping_file(self):
        questions = [self.question("프로세스 모델링", "업무기능 분해도"), self.question("프로세스 모델링", "설계")]
        self.assertEqual({"byName": 0, "byDetail": 0}, convert.resolve_word_skills(questions, self.SKILLS))
        self.assertTrue(all("skill" not in question for question in questions))

    def test_a_question_that_already_has_a_skill_is_not_changed(self):
        questions = [{"title": "t", "skill": "직접 적은 스킬", "area": {"area": "방법론 및 프로세스 모델링 분석", "detail": "x", "level": ""}}]
        convert.resolve_word_skills(questions, self.SKILLS)
        self.assertEqual("직접 적은 스킬", questions[0]["skill"])

    def test_a_word_with_area_rows_is_read_and_converts_like_the_mapping_file(self):
        root, folder = copy_of_input(self)
        sitting = std.SITTINGS[WORD_SKILL_FIELD]
        code, _out, err = run_convert("--input-dir", folder, "--output", root / "매핑", "--vibe-tracks", VIBE_TRACKS, "--track", WORD_SKILL_FIELD)
        self.assertEqual((0, ""), (code, err))
        embed_area_rows_in_word(word_path(folder, sitting), sitting)
        questions, _spares = convert.parse_question_doc(word_path(folder, sitting))
        # Word를 읽을 때 호환 문자를 NFKC로 맞추므로(「DBㆍ오라클」의 ㆍ) 견줄 때도 같게 맞춘다
        self.assertTrue(questions and all(question["area"]["area"] == unicodedata.normalize("NFKC", gen.mapped_skill(sitting.field, 1, index + 1))
                                          for index, question in enumerate(questions)))
        self.assertTrue(all(not question.get("skill") for question in questions))
        (folder / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        code, _out, err = run_convert("--input-dir", folder, "--output", root / "워드", "--vibe-tracks", VIBE_TRACKS, "--track", WORD_SKILL_FIELD)
        self.assertEqual((0, ""), (code, err))
        report = read_json(root / "워드" / (sitting.slug + "_변환보고.json"))
        self.assertEqual({"byName": report["questionCount"], "byDetail": 0}, report["skillsFromWordArea"])
        responses = "02_문항별성적.xlsx"
        self.assertEqual(sheet_rows(root / "매핑" / sitting.slug / responses), sheet_rows(root / "워드" / sitting.slug / responses))

    def test_the_plan_needs_no_mapping_for_a_word_whose_areas_are_skill_names(self):
        root, folder = copy_of_input(self)
        sitting = std.SITTINGS[WORD_SKILL_FIELD]
        embed_area_rows_in_word(word_path(folder, sitting), sitting)
        (folder / gen.BASE_FOLDER / gen.MAPPING_NAME).unlink()
        row = row_of(plan_module.build_plan([folder]), WORD_SKILL_FIELD)
        self.assertEqual((False, [], True), (row["mappingNeeded"], row["missing"], row["ready"]))


class GenericRoundNameTests(unittest.TestCase):
    """목록에 1차수만 있던 분야도 「코드_N차수」 결과 파일과 HR 신청차수 N이 맞으면 준비된 차수가 된다."""

    MOVES = (("DA", "DA_2차수", 2), ("AI(비전)", "AI(비전)_2차수", 2), ("SW(APP)", "SW(APP)_3차수", 3))

    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        folder = Path(scratch.name) / "입력"
        shutil.copytree(shared_input()["input"], folder)
        for field, name, round_number in cls.MOVES:
            listed = next(sitting for sitting in std.SITTINGS.values() if sitting.field == field)
            for kind in ("quiz", "results", "links"):
                monito_path(folder, listed.base, kind).rename(monito_path(folder, name, kind))
        path = folder / gen.BASE_FOLDER / gen.HR_NAME
        book = load_workbook(path)
        sheet = book.worksheets[0]
        columns = hr_columns(sheet)
        rounds = {field: round_number for field, _name, round_number in cls.MOVES}
        for row in sheet.iter_rows(min_row=2):
            if row[columns["track"]].value in rounds and row[columns["round"]].value == 1:
                row[columns["round"]].value = rounds[row[columns["track"]].value]
        book.save(path)
        cls.plan = plan_module.build_plan([folder])

    def test_new_round_names_are_ready_with_the_round_in_the_key(self):
        wanted = {("DA", 2, False): "2026-2-DA", ("AI(비전)", 2, False): "2026-2-AI_VISION",
                  ("SW(APP)", 3, False): "2026-3-SW_APP", ("PM", 2, True): "2026-2-PM_ON"}
        for (field, round_number, online), key in wanted.items():
            with self.subTest(key):
                row = row_of(self.plan, field, round_number, online)
                self.assertEqual(key, row["key"])
                self.assertEqual(([], [], True), (row["missing"], row["issues"], row["ready"]))
                self.assertGreater(row["participants"], 0)
                self.assertIn(key, self.plan["ready"])

    def test_the_listed_first_round_without_files_gets_no_row(self):
        for field, _name, _round in self.MOVES:
            with self.subTest(field):
                self.assertEqual([], [row for row in self.plan["sittings"] if (row["field"], row["round"]) == (field, 1)])


if __name__ == "__main__":
    unittest.main()
