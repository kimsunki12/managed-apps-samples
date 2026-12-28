"""[예비] 문항 가드와 AX 본진단 전용(체크리스트 5-5)의 시험.

변환기는 [예비] 문항을 Word에 쓰지 않지만 손으로 만든 해설지에는 들어올 수 있다. 채점 스크립트는 제목이 [예비]로 시작하는
Word 표와 응답 행을 중단 없이 건너뛰고 경고 SPARE_QUESTION_SKIPPED로만 알린다(개수 = 건너뛴 표 + 응답 행).
스킬 값(AX 역량 포함)은 Word 본진단 문항의 득점 ÷ 배점으로만 정해지고 바이브 값은 섞이지 않는다.
"""

import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from zipfile import ZipFile

from docx import Document
from openpyxl import load_workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
sys.path.insert(0, str(BACKEND))

import test_convert_real_inputs as legacy
import test_score_parity as parity

processing = parity.processing
MOCK = ROOT / "public" / "mock-inputs" / "contoso-2030-normal.zip"
CRITERIA = "08_운영기준표_목업전용.xlsx"
CLOUD, AA = "03_해설지_Cloud.docx", "03_해설지_AA.docx"
SPARE = "[예비] 예비 문항"
# 배점 10이 채점 문항에 합쳐졌다면 직무 배점 합계가 110이 되어 QUESTION_POINTS_MISMATCH가 난다
FULL = (("문항 제목", SPARE), ("핵심스킬", "예비 스킬"), ("배점", "10"), ("정답", "예비 정답"), ("해설", "예비 해설"))


def scored(result):
    """파일 바이트에 따라 달라지는 manifest · inputHash와 경고를 뺀 결과 전부"""
    return {key: value for key, value in result.items() if key not in ("manifest", "inputHash", "warnings")}


def pairs(result):
    return [(item["code"], item["count"]) for item in result.get("warnings", [])]


class MockCase(unittest.TestCase):
    """내려받아 풀어 둔 목업 입력(contoso-2030-normal.zip) 한 벌을 손으로 고쳐 가며 process()를 돌린다."""

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.directory = Path(temp.name)
        with ZipFile(MOCK) as archive:
            archive.extractall(self.directory)

    def process(self):
        return processing.process(self.directory, "2030-1", "test-run")

    def baseline(self):
        result = self.process()
        self.assertNotIn("warnings", result)
        return result

    def rejected(self, code):
        with self.assertRaises(processing.InputError) as raised:
            self.process()
        self.assertEqual(code, raised.exception.code)
        return raised.exception

    def edit(self, filename, change):
        path = self.directory / filename
        book = load_workbook(path)
        change(book)
        book.save(path)
        book.close()

    def append_rows(self, filename, source_type, rows):
        def append(book):
            for row in rows:
                book["Data"].append(row)

        def count(book):
            for row in book["ExpectedRows"].iter_rows(min_row=2):
                if (row[0].value, row[1].value) == (source_type, "Data"):
                    row[2].value += len(rows)
        self.edit(filename, append)
        self.edit(CRITERIA, count)

    def add_table(self, filename, fields=FULL, first=False):
        path = self.directory / filename
        document = Document(path)
        table = document.add_table(rows=0, cols=2)
        for key, value in fields:
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
        if first:
            document.tables[0]._tbl.addprevious(table._tbl)
        document.save(path)


class SpareGuardTests(MockCase):
    def test_the_helper_recognizes_only_a_bracketed_prefix(self):
        for title in ("[예비]", "[예비] 문항", "  [예비]문항", "[ 예비 ] 문항", "［예비］ 문항", "\u00a0[예비] 문항"):
            with self.subTest(spare=title):
                self.assertTrue(processing.is_spare(title))
        for title in ("예비 문항", "문항 [예비]", "[예비 문항]", "[예비문항]", "(예비) 문항", "[예비", "", None):
            with self.subTest(scored=title):
                self.assertFalse(processing.is_spare(title))

    def test_a_spare_table_changes_nothing_but_the_warning(self):
        baseline = self.baseline()
        self.add_table(CLOUD)
        result = self.process()
        self.assertEqual(scored(baseline), scored(result))
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 1)], pairs(result))
        warning = result["warnings"][0]
        self.assertEqual({"code", "message", "count"}, set(warning))
        self.assertIn(f"「{SPARE}」", warning["message"])
        self.assertEqual("awaiting-diagnosis", result["status"])

    def test_a_spare_table_needs_none_of_the_required_fields(self):
        baseline = self.baseline()
        self.add_table(CLOUD, (("문항 제목", SPARE),))
        result = self.process()
        self.assertEqual(scored(baseline), scored(result))
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 1)], pairs(result))

    def test_a_spare_table_at_the_front_only_shifts_the_table_numbers(self):
        baseline = self.baseline()
        self.add_table(CLOUD, first=True)
        result = self.process()
        shifted = [{**question, "sourceTable": question["sourceTable"] + 1} if question["sourceFile"] == CLOUD else question
                   for question in baseline["questions"]]
        self.assertEqual(shifted, result["questions"])
        self.assertEqual(baseline["candidates"], result["candidates"])
        self.assertEqual(baseline["responses"], result["responses"])
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 1)], pairs(result))

    def test_spare_response_rows_are_skipped_before_the_title_lookup(self):
        baseline = self.baseline()
        other = "[예비] 다른 예비 문항"
        self.append_rows("02_문항별성적.xlsx", "responses", [
            ["demo.90000001@example.com", SPARE, 5, "정답"], ["demo.90000002@example.com", other, 0, "오답"]])
        result = self.process()
        self.assertEqual(scored(baseline), scored(result))
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 2)], pairs(result))
        for title in (SPARE, other):
            self.assertIn(f"「{title}」", result["warnings"][0]["message"])

    def test_tables_and_rows_add_up_in_one_warning(self):
        baseline = self.baseline()
        self.add_table(CLOUD)
        self.add_table(AA)
        self.append_rows("02_문항별성적.xlsx", "responses", [
            [f"demo.{serial}@example.com", SPARE, 0, "오답"] for serial in ("90000001", "90000003", "90000006")])
        result = self.process()
        self.assertEqual(scored(baseline), scored(result))
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 5)], pairs(result))
        self.assertEqual(1, result["warnings"][0]["message"].count(f"「{SPARE}」"), "같은 제목은 한 번만 적는다")

    def test_the_warning_lists_at_most_ten_titles(self):
        for number in range(1, 13):
            self.add_table(CLOUD, (("문항 제목", f"[예비] 문항 {number:02d}"),))
        warning = self.process()["warnings"][0]
        self.assertEqual(12, warning["count"])
        self.assertIn("「[예비] 문항 10」", warning["message"])
        self.assertNotIn("「[예비] 문항 11」", warning["message"])
        self.assertIn("외 2개", warning["message"])

    def test_every_bracket_variant_is_skipped(self):
        for title in ("[예비] 가", " [예비]나", "[ 예비 ] 다", "［예비］ 라"):
            self.add_table(CLOUD, (("문항 제목", title),))
        self.assertEqual([("SPARE_QUESTION_SKIPPED", 4)], pairs(self.process()))

    def test_a_title_without_the_bracketed_prefix_is_a_scored_question(self):
        self.add_table(CLOUD, (("문항 제목", "예비 문항"),))
        self.rejected("WORD_REVIEW_REQUIRED")

    def test_a_response_row_with_an_unlisted_title_still_stops_the_run(self):
        self.append_rows("02_문항별성적.xlsx", "responses", [["demo.90000001@example.com", "예비 문항", 5, "정답"]])
        self.rejected("UNMATCHED_QUESTION_TITLE")

    def test_a_file_with_only_spare_tables_is_still_rejected(self):
        document = Document()
        document.add_paragraph("batch_key: 2030-1")
        document.add_paragraph("직무분야: Cloud")
        # 두 표가 모두 필수 항목을 갖춰, 채점 문항이 하나도 남지 않는다는 이유로만 거부된다
        for fields in (FULL, (("문항 제목", "[예비] 둘째"), *FULL[1:])):
            table = document.add_table(rows=0, cols=2)
            for key, value in fields:
                cells = table.add_row().cells
                cells[0].text, cells[1].text = key, value
        document.save(self.directory / CLOUD)
        self.assertIn(CLOUD, str(self.rejected("WORD_REVIEW_REQUIRED")))

    def test_spare_points_never_fill_a_gap_in_the_scored_points(self):
        path = self.directory / CLOUD
        document = Document(path)
        for row in document.tables[0].rows:
            if row.cells[0].text == "배점":
                row.cells[1].text = "15"
        document.save(path)
        self.add_table(CLOUD)
        self.rejected("QUESTION_POINTS_MISMATCH")

    def test_a_spare_response_does_not_count_as_an_answer(self):
        self.edit("02_문항별성적.xlsx", lambda book: book["Data"].__setitem__("B2", SPARE))
        self.rejected("MISSING_RESPONSE")


class ConverterOutputTests(unittest.TestCase):
    """변환기는 [예비] 표를 Word에 쓰지 않으므로 변환 결과에서는 이 가드가 작동하지 않는 것이 정상이다."""

    def convert(self, with_spares):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name).resolve()

        def write_word(path, track):
            document = Document()
            titles = legacy.titles_of(track)
            for number, title in enumerate(titles, 1):
                essay = number == len(titles)
                legacy.question_table(document, f"문제 {number}", title, "서술형" if essay else "선다형", "주관식\n정답" if essay else "정답")
            for number in range(1, 6):
                legacy.question_table(document, f"예비 {number}", f"[예비] 예비 문항 {number}", "선다형")
            document.save(path)
        if not with_spares:
            return legacy.convert_all(root, tracks=("PM",))["PM"]
        with mock.patch.object(legacy, "write_word", write_word):
            return legacy.convert_all(root, tracks=("PM",))["PM"]

    def test_converted_input_has_no_spare_question_left_to_skip(self):
        built, directory = self.convert(with_spares=True)
        self.assertEqual((17, 5), (built["report"]["questionCount"], built["report"]["spareQuestionsExcluded"]))
        result = processing.process(directory, "2026-1", "test-run")
        self.assertNotIn("SPARE_QUESTION_SKIPPED", [item["code"] for item in result.get("warnings", [])])
        self.assertEqual(17, len(result["questions"]))
        self.assertFalse(any(processing.is_spare(question["title"]) for question in result["questions"]))
        _, plain = self.convert(with_spares=False)
        self.assertEqual(processing.process(plain, "2026-1", "test-run")["candidates"], result["candidates"])


class MainDiagnosisOnlyTests(MockCase):
    """AX 역량을 포함한 모든 스킬의 rate는 본진단 문항에서만 나온다. 바이브 값 · 상태와 무관하다(코드 변경 없이 시험으로 고정)."""

    def test_changing_only_the_vibe_sheet_moves_no_skill(self):
        before = self.baseline()
        rows = {"B2": 5, "B3": 11, "C3": "응시완료", "B4": 0, "B5": 2}

        def change(book):
            for cell, value in rows.items():
                book["Data"][cell] = value
        self.edit("07_바이브코딩.xlsx", change)
        after = self.process()
        self.assertEqual([c["skills"] for c in before["candidates"]], [c["skills"] for c in after["candidates"]])
        self.assertEqual(before["diagnosticEvidence"], after["diagnosticEvidence"])
        moved = [c["id"] for b, c in zip(before["candidates"], after["candidates"]) if b["combinedScore"] != c["combinedScore"]]
        self.assertEqual(4, len(moved), "바이브 값은 점수에는 반영된다")

    def test_the_ax_skill_rate_is_earned_over_max_of_its_written_questions(self):
        layout = (("AX 역량", (20, 20)), ("S", (30, 30)))
        outcomes = []
        for vibe in (("응시완료", 18), ("응시완료", 3), ("미진행", None), None):
            batch = parity.Batch().track("AA", "0.8", True, layout=layout)
            email = batch.person("ax.one@example.com", "AA", ["20", "0", "30", "15"], vibe)
            result = batch.run()
            candidate = next(item for item in result["candidates"] if item["email"] == email)
            evidence = [item for item in result["diagnosticEvidence"] if item["employeeId"] == candidate["id"]]
            outcomes.append((candidate, evidence))
        first, evidence = outcomes[0]
        ax = next(skill for skill in first["skills"] if skill["title"] == "AX 역량")
        self.assertEqual((20, 40, 50, 1, 2, "집중 보완"),
                         (ax["earned"], ax["max"], ax["rate"], ax["correctCount"], ax["totalCount"], ax["level"]))
        for candidate, other_evidence in outcomes:
            self.assertEqual(first["skills"], candidate["skills"])
            self.assertEqual(evidence, other_evidence)
        self.assertEqual([70, 55, 52, 52], [candidate["combinedScore"] for candidate, _ in outcomes])


if __name__ == "__main__":
    unittest.main()
