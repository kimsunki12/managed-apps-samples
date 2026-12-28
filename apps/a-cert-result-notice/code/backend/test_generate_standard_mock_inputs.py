import contextlib
import io
import json
import re
import sys
import tempfile
import unittest
from collections import Counter, defaultdict
from pathlib import Path

sys.dont_write_bytecode = True

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

from docx import Document
from openpyxl import load_workbook

import core_skill_definitions as core
import generate_standard_mock_inputs as gen
import link_rule
import process_inputs as process
import standard_names as std

YEAR = gen.YEAR
# 별도응시처럼 다른 차수에 합쳐지는 이름은 모의 자료에 따로 만들지 않는다
SITTING_BASES = tuple(base for base in std.KNOWN_BASES if base not in std.MERGED_BASES)
# 별도응시처럼 다른 차수에 합쳐지는 이름은 모의 자료에 따로 만들지 않는다
SITTING_BASES = tuple(base for base in SITTING_BASES if base not in std.MERGED_BASES)
EXAMPLE_EMAIL = re.compile(r"^\s*[a-z0-9]+@example\.com\s*$", re.IGNORECASE)


def sheet_rows(path):
    book = load_workbook(path, data_only=True)
    try:
        return {sheet.title: [list(row) for row in sheet.iter_rows(values_only=True)] for sheet in book.worksheets}
    finally:
        book.close()


def first_sheet(path):
    return next(iter(sheet_rows(path).values()))


def word_tables(path):
    return [[[cell.text for cell in row.cells] for row in table.rows] for table in Document(path).tables]


def signature(folder):
    """폴더 안 모든 파일의 내용(엑셀은 칸 값, Word는 표 글자). 파일 바이트에는 만든 시각이 들어가 비교에 쓸 수 없다."""
    content = {}
    for path in sorted(item for item in folder.rglob("*") if item.is_file()):
        relative = path.relative_to(folder).as_posix()
        # ~$로 시작하는 Office 임시 파일 흉내는 압축 파일이 아니다
        if path.name.startswith("~$"):
            content[relative] = path.read_bytes()
        elif path.suffix == ".xlsx":
            content[relative] = sheet_rows(path)
        elif path.suffix == ".docx":
            content[relative] = word_tables(path)
        else:
            content[relative] = path.read_bytes()
    return content


def strings_of(rows):
    for row in rows:
        for value in row:
            if isinstance(value, str):
                yield value


class StandardMockInputTests(unittest.TestCase):
    """기본 설정(차수마다 6명)으로 한 번 만들어 모양을 확인한다. 만드는 데 10초쯤 걸려 클래스에서 한 번만 만든다."""

    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        root = Path(scratch.name)
        cls.output = root / "입력"
        manifest_path = root / "manifest.json"
        printed, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(errors):
            cls.code = gen.main(["--output", str(cls.output), "--manifest", str(manifest_path)])
        cls.printed, cls.errors = printed.getvalue(), errors.getvalue()
        cls.manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        cls.base_folder = cls.output / gen.BASE_FOLDER
        cls.monito_folder = cls.output / gen.MONITO_FOLDER
        cls.hr = first_sheet(cls.base_folder / gen.HR_NAME)
        cls.monito = {
            base: {kind: first_sheet(cls.monito_folder / std.monito_file_name(base, kind, YEAR, gen.MONITO_TAIL)) for kind in std.MONITO_KINDS}
            for base in SITTING_BASES
        }

    def column(self, header):
        return self.hr[0].index(header)

    def test_the_command_line_summarises_and_points_to_the_converter(self):
        self.assertEqual((0, ""), (self.code, self.errors))
        self.assertIn("Monito 파일 162개(표준 이름 54개 × 3종)", self.printed)
        self.assertIn(gen.OUTSIDE_FOLDER, self.printed)
        self.assertIn('--vibe-tracks "SW(WEB),SW(APP)"', self.printed)

    def test_the_manifest_describes_all_54_standard_sittings(self):
        manifest = self.manifest
        self.assertEqual(YEAR, manifest["year"])
        self.assertEqual(list(std.SITTINGS), [sitting["label"] for sitting in manifest["sittings"]])
        self.assertEqual(sorted(SITTING_BASES), sorted(sitting["base"] for sitting in manifest["sittings"]))
        self.assertEqual(["SW(WEB)", "SW(APP)"], manifest["vibeFields"])
        self.assertEqual(list(std.PENDING_FIELDS), manifest["noResultFileFields"])
        self.assertEqual(sorted(path.name for path in self.monito_folder.iterdir()), manifest["files"]["monito"])

    def test_monito_names_are_the_standard_names_down_to_the_character(self):
        expected = {std.monito_file_name(base, kind, YEAR, gen.MONITO_TAIL) for base in SITTING_BASES for kind in std.MONITO_KINDS}
        self.assertEqual(162, len(expected))
        self.assertEqual(expected, {path.name for path in self.monito_folder.iterdir()})
        for base in SITTING_BASES:
            for kind in std.MONITO_KINDS:
                name = std.monito_file_name(base, kind, YEAR, gen.MONITO_TAIL)
                with self.subTest(name):
                    found = std.classify(name, YEAR)
                    self.assertEqual((kind, std.SITTING_OF_BASE[base].field, base), found)

    def test_word_files_cover_every_code_and_the_extra_sets(self):
        folder = self.output / gen.WORD_FOLDER
        expected = {std.word_file_name(code, number, gen.WORD_TAIL)
                    for code in std.WORD_CODES.values() for number in range(1, gen.WORD_SETS.get(code, 1) + 1)}
        self.assertEqual(30, len(expected))
        self.assertEqual(expected, {path.name for path in folder.iterdir()})
        self.assertEqual(sorted(expected), sorted(self.manifest["files"]["words"]))
        for name in expected:
            with self.subTest(name):
                self.assertEqual("word", std.classify(name, YEAR)[0])

    def test_every_sitting_points_at_a_word_set_that_exists(self):
        words = set(self.manifest["files"]["words"])
        for sitting in self.manifest["sittings"]:
            with self.subTest(sitting["label"]):
                self.assertIn(std.word_file_name(sitting["wordCode"], sitting["set"], gen.WORD_TAIL), words)

    def test_files_outside_the_standard_names_are_all_unclassified(self):
        folder = self.output / gen.OUTSIDE_FOLDER
        names = sorted(path.name for path in folder.iterdir())
        self.assertEqual(14, len(names))
        self.assertEqual(sorted(name for name, _kind in gen.out_of_rule_files()), names)
        self.assertEqual(names, sorted(self.manifest["files"]["outOfRule"]))
        for name in names:
            with self.subTest(name):
                self.assertIsNone(std.classify(name, YEAR))

    def test_hr_file_keeps_the_real_header_and_has_no_employee_number(self):
        self.assertEqual([header for header, _key in gen.HR_LAYOUT], self.hr[0])
        self.assertFalse(any("사번" in header for header in self.hr[0]))
        self.assertIn(" 26년 신청여부", self.hr[0])
        self.assertIn("기술인증제 대상여부\n(직군,직무분류)", self.hr[0])
        emails = {value.strip().lower() for value in (row[self.column("전자 메일 주소")] for row in self.hr[1:]) if value}
        self.assertEqual(self.manifest["hr"]["people"] - 1, len(emails))
        self.assertEqual(self.manifest["hr"]["rows"], len(self.hr) - 1)
        self.assertEqual(self.manifest["hr"]["people"], self.manifest["hr"]["rows"], "인사 행은 사람마다 한 행이다")

    def test_hr_mixes_cases_and_padding_in_email_cells_but_monito_files_do_not(self):
        cells = [row[self.column("전자 메일 주소")] for row in self.hr[1:] if row[self.column("전자 메일 주소")]]
        self.assertTrue(any(cell != cell.lower() for cell in cells))
        self.assertTrue(any(cell != cell.strip() for cell in cells))
        for base, files in self.monito.items():
            for kind, rows in files.items():
                for row in rows[1:]:
                    with self.subTest(base=base, kind=kind):
                        self.assertEqual(row[0], row[0].strip().lower())

    def test_every_standard_field_has_applicants_and_unconverted_rows_are_present(self):
        field_column = self.column("26년 신청 분야")
        people = defaultdict(set)
        for row in self.hr[1:]:
            people[row[field_column]].add(row[self.column("성명")])
        self.assertEqual({field for field, _notice in std.STD_FIELDS} | {"SW(SE)"}, set(people))
        for field, _notice in std.STD_FIELDS:
            with self.subTest(field):
                self.assertGreaterEqual(len(people[field]), 2)
        self.assertIn("이메일 없는 행", people["PM"])
        round_column = self.column("신청차수")
        self.assertTrue(any(row[field_column] == "PM" and row[round_column] == 2 for row in self.hr[1:]))

    def test_vibe_values_only_sit_on_vibe_fields_plus_two_deliberate_exceptions(self):
        field_column, answer_column = self.column("26년 신청 분야"), self.column("바이브코딩진단 응시 여부")
        score_column, name_column = self.column("바이브코딩 점수(MOCKUP)"), self.column("성명")
        answered = defaultdict(set)
        blank = set()
        for row in self.hr[1:]:
            if row[answer_column] == "O":
                answered[row[field_column]].add(row[name_column])
            if row[field_column] in gen.VIBE_FIELDS and not row[answer_column]:
                blank.add((row[field_column], row[name_column]))
            if row[answer_column] == "X":
                self.assertIn(row[score_column], (None, 0))
        outside = {field: len(names) for field, names in answered.items() if field not in gen.VIBE_FIELDS}
        self.assertEqual({"PM": 1, "SW(SE)": 1}, outside)
        for field in gen.VIBE_FIELDS:
            self.assertGreaterEqual(len(answered[field]), 2, field)
        self.assertEqual(1, len(blank), "바이브 대상 분야에 값이 빈 응시자(MISSING_VIBE_STATUS)가 한 명 있어야 한다")
        self.assertEqual(gen.OVER_LIMIT_SITTING, next(iter(blank))[0])

    def test_certificate_bonus_columns_hold_o_with_recognized_names_and_never_disagree(self):
        mark_column, names_column = self.column("자격증 가점 여부"), self.column("가점 반영 자격증")
        recognized = {name for pair in gen.RECOGNIZED.values() for name in pair}
        listed = []
        for row in self.hr[1:]:
            mark, names = row[mark_column], row[names_column]
            self.assertIn(mark, ("O", None))
            # 공유 모의 자료에는 두 열이 서로 맞지 않는 사람(E · F · G 경고)을 넣지 않는다
            self.assertEqual(mark == "O", bool(names))
            if names:
                listed.append(names.split("; "))
        self.assertTrue(listed)
        self.assertTrue(any(len(names) >= 2 for names in listed), "이름이 둘인 사람이 있어야 한다")
        self.assertTrue(all(set(names) <= recognized for names in listed))
        for name in (gen.NOT_RECOGNIZED_CERT, gen.SPACED_CERT, gen.NEAR_CERT):
            self.assertNotIn(name, recognized)
            self.assertFalse(any(name in names for names in listed), name)
        self.assertNotIn("자격명", self.hr[0])
        self.assertNotIn("취득일", self.hr[0])

    def test_bonus_cells_follow_the_mock_certificates(self):
        person = {"field": "SW(BA)"}
        for certs, expected in (([gen.SPACED_CERT], ("O", "정보처리기사")), ([gen.NEAR_CERT], (None, None)),
                                ([gen.NOT_RECOGNIZED_CERT], (None, None)), ([], (None, None)),
                                (["SQLD", gen.NOT_RECOGNIZED_CERT, "정보처리기사"], ("O", "SQLD; 정보처리기사"))):
            with self.subTest(certs):
                self.assertEqual(expected, gen.bonus_cells({**person, "certs": certs}))

    def test_history_rows_include_one_pair_that_no_sitting_accepts(self):
        accepted = {pair for sitting in std.SITTINGS.values() for pair in sitting.history}
        pairs = {(row[self.column("25년 기술분야")], row[self.column("25년 세부분야")] or "")
                 for row in self.hr[1:] if row[self.column("25년 응시여부")] == "O"}
        self.assertTrue(pairs & accepted)
        self.assertEqual({(gen.OUTSIDE_HISTORY["field25"], gen.OUTSIDE_HISTORY["detail25"])}, pairs - accepted)

    def test_quiz_results_and_links_agree_with_the_manifest(self):
        for sitting in self.manifest["sittings"]:
            files = self.monito[sitting["base"]]
            quiz, results, links = files["quiz"], files["results"], files["links"]
            with self.subTest(sitting["label"]):
                self.assertEqual(["이메일", "상태"], quiz[0][:2])
                self.assertEqual(["이메일", "시작시간", "총점", "원점수"], results[0])
                self.assertEqual(["이메일", "URL"], links[0])
                done = {row[0]: [value for value in row[2:]] for row in quiz[1:] if row[1] == "완료"}
                self.assertEqual(sitting["participants"], len(done))
                self.assertEqual(sitting["unfinished"], sum(1 for row in quiz[1:] if row[1] == "진행중"))
                self.assertEqual(set(done), {row[0] for row in results[1:]})
                self.assertEqual(set(done), {row[0] for row in links[1:]})
                self.assertEqual(gen.CHOICE_QUESTIONS + 1, len(quiz[0]) - 2)
                totals = comparisons = 0
                for email, start, total, original in results[1:]:
                    scores = sum(done[email])
                    totals += total != scores
                    comparisons += original != scores
                    self.assertEqual(sitting["examDate"], start.date().isoformat())
                self.assertEqual((sitting["totalMismatches"], sitting["comparisonMismatches"]), (totals, comparisons))

    def test_the_default_set_contains_both_kinds_of_deliberate_mismatch(self):
        totals = sum(sitting["totalMismatches"] for sitting in self.manifest["sittings"])
        comparisons = sum(sitting["comparisonMismatches"] for sitting in self.manifest["sittings"])
        self.assertGreater(totals, 0)
        self.assertGreater(comparisons, 0)
        self.assertLess(max(sitting["totalMismatches"] + sitting["comparisonMismatches"] for sitting in self.manifest["sittings"]),
                        process.REVIEW_LIMIT)

    def test_quiz_headers_cut_long_titles_like_monito_does(self):
        quiz = self.monito["PM_1차수"]["quiz"]
        header = quiz[0][2:]
        self.assertTrue(all(title.startswith("[점수] - ") for title in header))
        full = gen.question_titles("PM", 1)
        self.assertGreater(len(full[4]), gen.HEADER_TITLE_LIMIT)
        self.assertEqual("[점수] - " + full[4][:gen.HEADER_TITLE_LIMIT], header[4])
        self.assertEqual(len(full), len(set(title[:gen.HEADER_TITLE_LIMIT] for title in full)), "잘라도 제목이 서로 달라야 한다")

    def test_every_participant_has_a_valid_clearly_mock_link(self):
        seen = set()
        for base, files in self.monito.items():
            for email, url in files["links"][1:]:
                with self.subTest(base=base, email=email):
                    self.assertIsNone(link_rule.link_problem(url))
                    self.assertTrue(url.startswith("https://mock-monito.example.com/"))
                    seen.add(url)
        self.assertEqual(sum(sitting["participants"] for sitting in self.manifest["sittings"]), len(seen),
                         "응시자마다 서로 다른 링크가 있어야 한다")

    def test_only_synthetic_values_are_written(self):
        texts = list(strings_of(self.hr))
        for files in self.monito.values():
            for rows in files.values():
                texts.extend(strings_of(rows))
        for text in texts:
            if "@" in text:
                self.assertRegex(text, EXAMPLE_EMAIL)
            self.assertIsNone(re.search(r"\d{2,3}-\d{3,4}-\d{4}", text), "전화번호처럼 보이는 값")
            self.assertIsNone(re.search(r"\d{6}-[1-4]\d{6}", text), "주민등록번호처럼 보이는 값")
        names = {row[self.column("성명")] for row in self.hr[1:]}
        self.assertTrue(all(name.startswith("모의 ") or name == "이메일 없는 행" for name in names))

    def test_criteria_file_lists_recognized_certificates_for_every_notice_field(self):
        rows = first_sheet(self.base_folder / gen.CRITERIA_NAME)
        self.assertEqual(["구분", "기술 분야", "인정 자격증"], rows[0])
        self.assertEqual(set(std.NOTICE_OF.values()), {row[1] for row in rows[1:]})
        self.assertEqual({notice: list(pair) for notice, pair in gen.RECOGNIZED.items()},
                         {row[1]: row[2].split(",") for row in rows[1:]})

    def test_mapping_has_one_sheet_per_word_and_leaves_the_planned_skills_without_questions(self):
        sheets = sheet_rows(self.base_folder / gen.MAPPING_NAME)
        expected = {"{}_Set{:02d}".format(code, number) for code in std.WORD_CODES.values() for number in range(1, gen.WORD_SETS.get(code, 1) + 1)}
        self.assertEqual(expected, set(sheets))
        for sheet, rows in sheets.items():
            with self.subTest(sheet):
                self.assertEqual(["문항번호", "문제제목", "표준핵심스킬"], rows[0])
                self.assertEqual(gen.CHOICE_QUESTIONS + 1 + 1, len(rows) - 1)
                self.assertEqual("예비 1", rows[-1][0])
        for (field, number), missing in gen.MISSING_SKILLS.items():
            code = std.WORD_CODES[field]
            used = {row[2] for row in sheets["{}_Set{:02d}".format(code, number)][1:18]}
            self.assertEqual(len(gen.field_skills(field)) - missing, len(used), field)
        da = {row[2] for row in sheets["{}_Set01".format(std.WORD_CODES["DA"])][1:18]}
        self.assertTrue(all(" " not in name for name in da), "DA는 정의와 띄어쓰기만 다르게 적는다")

    def test_word_files_hold_17_questions_one_spare_and_in_set02_a_titled_spare(self):
        folder = self.output / gen.WORD_FOLDER
        for code, number in (("PM", 1), ("PM", 2), ("SWE(WEB)", 1), ("DS", 1)):
            name = std.word_file_name(code, number, gen.WORD_TAIL)
            tables = word_tables(folder / name)
            with self.subTest(name):
                titles = [table[1][1] for table in tables]
                self.assertEqual(gen.question_titles(code, number), titles[:17])
                self.assertEqual("예비 1", tables[17][2][0])
                self.assertEqual(18 + (1 if number == 2 else 0), len(tables))
                if number == 2:
                    self.assertTrue(titles[18].startswith("[예비]"))
                self.assertEqual("서술형", tables[16][1][3])
                self.assertEqual("주관식\n정답", tables[16][3][0])

    def test_definitions_load_through_the_real_loader_and_match_the_mapping_names(self):
        catalog = core.load_core_skill_definitions(self.base_folder / gen.DEFINITIONS_NAME)
        self.assertEqual(16, len(catalog["fields"]))
        for field, _notice in std.STD_FIELDS:
            with self.subTest(field):
                self.assertEqual(gen.field_skills(field), list(core.skill_names_for_standard_field(catalog, field)))
        codes = Counter(warning["code"] for warning in catalog["warnings"])
        self.assertEqual({"LABEL_TOO_LONG": 2}, dict(codes))
        for field, number in gen.MISSING_SKILLS:
            sheet = sheet_rows(self.base_folder / gen.MAPPING_NAME)["{}_Set{:02d}".format(std.WORD_CODES[field], number)]
            mapped = [row[2] for row in sheet[1:18]]
            report = core.compare_skill_names(catalog, field, mapped)
            self.assertEqual([], report["notInDefinition"], field)
            self.assertEqual(gen.MISSING_SKILLS[(field, number)], len(report["withoutQuestions"]), field)


class StandardMockInputRuleTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.root = Path(scratch.name)

    def test_the_over_limit_plan_exceeds_the_review_limit_in_one_sitting_only(self):
        _people, bundles, _groups = gen.plan_people(gen.DEFAULT_PARTICIPANTS, True)
        counts = {bundle["sitting"].label: sum(person["total_mismatch"] for person in bundle["takers"]) for bundle in bundles}
        self.assertGreater(counts[gen.OVER_LIMIT_SITTING], process.REVIEW_LIMIT)
        self.assertEqual(gen.OVER_LIMIT_PARTICIPANTS, next(len(bundle["takers"]) for bundle in bundles
                                                           if bundle["sitting"].label == gen.OVER_LIMIT_SITTING))
        others = {label: count for label, count in counts.items() if label != gen.OVER_LIMIT_SITTING}
        self.assertLess(max(others.values()), process.REVIEW_LIMIT)

    def test_the_plan_is_the_same_every_time(self):
        first, second = gen.plan_people(gen.DEFAULT_PARTICIPANTS, False), gen.plan_people(gen.DEFAULT_PARTICIPANTS, False)
        self.assertEqual(first[0], second[0])
        self.assertEqual([bundle["takers"] for bundle in first[1]], [bundle["takers"] for bundle in second[1]])

    def test_two_runs_give_the_same_files(self):
        first, second = self.root / "첫째", self.root / "둘째"
        gen.build_standard_inputs(first, participants=1)
        gen.build_standard_inputs(second, participants=1)
        self.assertEqual(signature(first), signature(second))

    def test_options_leave_out_the_definitions_and_the_out_of_rule_folder(self):
        output = self.root / "입력"
        with contextlib.redirect_stdout(io.StringIO()):
            code = gen.main(["--output", str(output), "--participants", "1", "--no-out-of-rule", "--no-definitions"])
        self.assertEqual(0, code)
        self.assertFalse((output / gen.OUTSIDE_FOLDER).exists())
        self.assertEqual(sorted([gen.CRITERIA_NAME, gen.HR_NAME, gen.MAPPING_NAME]),
                         sorted(path.name for path in (output / gen.BASE_FOLDER).iterdir()))

    def test_bad_participant_counts_are_refused_before_anything_is_written(self):
        for count in (0, -3, gen.MAX_PARTICIPANTS + 1):
            output = self.root / "입력{}".format(count)
            with self.subTest(count):
                with self.assertRaisesRegex(ValueError, "--participants"):
                    gen.build_standard_inputs(output, participants=count)
                self.assertFalse(output.exists())

    def test_a_folder_that_is_not_empty_is_refused_and_left_alone(self):
        output = self.root / "입력"
        output.mkdir()
        (output / "남의 파일.txt").write_text("keep", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "비어 있지 않습니다"):
            gen.build_standard_inputs(output, participants=1)
        self.assertEqual(["남의 파일.txt"], [path.name for path in output.iterdir()])
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors):
            self.assertEqual(1, gen.main(["--output", str(output), "--participants", "1"]))
        self.assertIn("[실패]", errors.getvalue())
        self.assertIn("비어 있지 않습니다", errors.getvalue())

    def test_a_file_in_place_of_the_output_folder_is_refused(self):
        output = self.root / "입력"
        output.write_text("파일", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "비어 있지 않습니다"):
            gen.build_standard_inputs(output, participants=1)

    def test_the_manifest_must_stay_outside_the_input_folder(self):
        output = self.root / "입력"
        errors = io.StringIO()
        with contextlib.redirect_stderr(errors), self.assertRaises(SystemExit) as raised:
            gen.main(["--output", str(output), "--manifest", str(output / "manifest.json")])
        self.assertEqual(2, raised.exception.code)
        self.assertIn("--manifest", errors.getvalue())
        self.assertFalse(output.exists())

    def test_the_default_participant_count_is_what_the_documentation_says(self):
        self.assertEqual(6, gen.DEFAULT_PARTICIPANTS)
        self.assertEqual(105, gen.OVER_LIMIT_PARTICIPANTS)
        self.assertEqual(("SW(WEB)", "SW(APP)"), gen.VIBE_FIELDS)


class StandardMockNotAppliedOptionTests(unittest.TestCase):
    """--include-not-applied: 기본 모의 자료에 신청 X 4명과 신청여부가 빈 1명을 인사 파일 맨 뒤에 더하기만 한다. 두 벌을 한 번씩 만들어 견준다."""

    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.root = Path(scratch.name)
        cls.plain, cls.added = cls.root / "기본", cls.root / "신청X"
        cls.plain_manifest = gen.build_standard_inputs(cls.plain, participants=1)
        cls.added_manifest = gen.build_standard_inputs(cls.added, participants=1, include_not_applied=True)
        cls.plain_hr = first_sheet(cls.plain / gen.BASE_FOLDER / gen.HR_NAME)
        cls.added_hr = first_sheet(cls.added / gen.BASE_FOLDER / gen.HR_NAME)

    def column(self, header):
        return self.added_hr[0].index(header)

    def extra_rows(self):
        return self.added_hr[len(self.plain_hr):]

    def test_without_the_option_everybody_applied_and_the_manifest_says_so(self):
        self.assertEqual({"Y"}, {row[self.column(" 26년 신청여부")] for row in self.plain_hr[1:]})
        self.assertIs(False, self.plain_manifest["includeNotApplied"])
        self.assertEqual({"x": 0, "blank": 0}, self.plain_manifest["notApplied"])

    def test_the_option_appends_four_x_people_and_one_blank_applicant_to_the_hr_file(self):
        self.assertEqual(self.plain_hr, self.added_hr[:len(self.plain_hr)], "앞의 행은 옵션이 없을 때와 같다")
        extra = self.extra_rows()
        self.assertEqual(["X", "X", "X", "X", None], [row[self.column(" 26년 신청여부")] for row in extra])
        placed = [(row[self.column("26년 신청 분야")], row[self.column("신청차수")]) for row in extra]
        self.assertEqual([("SW(WEB)", 2), ("PM", None), (None, None), ("QA", 1), ("SW(APP)", 1)], placed,
                         "분야가 있는 사람 · 차수가 빈 사람 · 분야가 빈 사람 · 결과 파일 이름이 없는 분야의 사람 · 신청여부가 빈 신청자")
        self.assertTrue(self.added_manifest["includeNotApplied"])
        self.assertEqual({"x": 4, "blank": 1}, self.added_manifest["notApplied"])
        for key in ("people", "rows"):
            self.assertEqual(5, self.added_manifest["hr"][key] - self.plain_manifest["hr"][key], key)

    def test_nothing_but_the_hr_file_and_the_manifest_counts_change(self):
        def without_hr(folder):
            return {name: content for name, content in signature(folder).items() if not name.endswith(gen.HR_NAME)}

        self.assertEqual(without_hr(self.plain), without_hr(self.added))
        for key in ("sittings", "files", "noResultFileFields", "participantsPerSitting", "overLimit"):
            self.assertEqual(self.plain_manifest[key], self.added_manifest[key], key)

    def test_the_extra_people_are_synthetic_and_sit_in_no_monito_file(self):
        email = self.column("전자 메일 주소")
        extra = {row[email].strip().lower() for row in self.extra_rows()}
        self.assertEqual(5, len(extra))
        for row in self.extra_rows():
            self.assertRegex(row[email], EXAMPLE_EMAIL)
        self.assertFalse(extra & {row[email].strip().lower() for row in self.plain_hr[1:] if row[email]})
        for path in sorted((self.added / gen.MONITO_FOLDER).iterdir()):
            seen = {value.strip().lower() for value in strings_of(first_sheet(path))}
            with self.subTest(path.name):
                self.assertFalse(extra & seen)

    def test_two_runs_with_the_option_give_the_same_files(self):
        second = self.root / "신청X 다시"
        gen.build_standard_inputs(second, participants=1, include_not_applied=True)
        self.assertEqual(signature(self.added), signature(second))

    def test_the_command_line_passes_the_option_on_and_announces_it_only_then(self):
        lines = {}
        for label, extra in (("옵션 없음", []), ("옵션 있음", ["--include-not-applied"])):
            manifest_path = self.root / "{}.json".format(label)
            printed = io.StringIO()
            with contextlib.redirect_stdout(printed):
                code = gen.main(["--output", str(self.root / label), "--participants", "1", "--manifest", str(manifest_path), *extra])
            self.assertEqual(0, code, label)
            lines[label] = (printed.getvalue(), json.loads(manifest_path.read_text(encoding="utf-8")))
        self.assertNotIn("신청여부가 X인", lines["옵션 없음"][0])
        self.assertIn("신청여부가 X인 사람 4명 · 빈 칸인 사람 1명", lines["옵션 있음"][0])
        self.assertEqual((False, True), (lines["옵션 없음"][1]["includeNotApplied"], lines["옵션 있음"][1]["includeNotApplied"]))


if __name__ == "__main__":
    unittest.main()
