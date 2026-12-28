"""변환 실패 원인 줄([원인])을 확인한다: 원인 정보(fault), 파일 역할 찾기, 줄의 JSON 모양, 인사 파일에 없는 응시 완료자."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from openpyxl import load_workbook  # noqa: E402

import convert_real_inputs as convert  # noqa: E402
import generate_standard_mock_inputs as gen  # noqa: E402
import standard_names as std  # noqa: E402

PM = std.SITTINGS["PM"]
QUIZ = std.monito_file_name(PM.base, "quiz", gen.YEAR, gen.MONITO_TAIL)
RESULTS = std.monito_file_name(PM.base, "results", gen.YEAR, gen.MONITO_TAIL)
LINKS = std.monito_file_name(PM.base, "links", gen.YEAR, gen.MONITO_TAIL)
WORD1 = std.word_file_name("PM", 1, gen.WORD_TAIL)
WORD2 = std.word_file_name("PM", 2, gen.WORD_TAIL)


class RoleOfNameTests(unittest.TestCase):
    def test_standard_names_get_their_roles(self):
        cases = {QUIZ: "quiz", RESULTS: "results", LINKS: "links", WORD1: "word", gen.HR_NAME: "hr", gen.MAPPING_NAME: "mapping",
                 gen.CRITERIA_NAME: "criteria", gen.DEFINITIONS_NAME: "core"}
        for name, role in cases.items():
            with self.subTest(name):
                self.assertEqual(role, convert.role_of_name(name))

    def test_an_unknown_name_has_no_role(self):
        self.assertIsNone(convert.role_of_name("모의 메모.xlsx"))
        self.assertIsNone(convert.role_of_name(QUIZ.replace("기술인증제", "기술인증재")))


class FaultFilesTests(unittest.TestCase):
    def test_a_name_only_file_takes_the_role_it_was_used_for(self):
        fault = convert.single("open", {"name": "모의 원본.xlsx"})
        self.assertEqual([{"role": "hr", "name": "모의 원본.xlsx"}], convert.fault_files(fault, {"hr": ["모의 원본.xlsx"]}))

    def test_a_name_only_file_not_used_yet_takes_the_role_of_its_name(self):
        fault = convert.single("shape", {"name": RESULTS})
        self.assertEqual([{"role": "results", "name": RESULTS}], convert.fault_files(fault, {}))
        self.assertEqual([{"role": None, "name": "모의 메모.xlsx"}], convert.fault_files(convert.single("open", {"name": "모의 메모.xlsx"}), {}))

    def test_a_role_only_file_becomes_every_file_used_for_the_role_or_none(self):
        fault = convert.cross("set", {"role": "quiz"}, {"role": "word"})
        self.assertEqual([{"role": "quiz", "name": QUIZ}, {"role": "word", "name": WORD1}, {"role": "word", "name": WORD2}],
                         convert.fault_files(fault, {"quiz": [QUIZ], "word": [WORD1, WORD2]}))
        self.assertEqual([{"role": "quiz", "name": None}, {"role": "word", "name": None}], convert.fault_files(fault, {}))

    def test_role_and_name_stay_as_given_and_repeats_are_dropped(self):
        fault = convert.cross("mapping", {"role": "word"}, {"role": "word", "name": WORD1}, {"name": WORD1}, {"role": "mapping", "name": "다른 매핑.xlsx"})
        self.assertEqual([{"role": "word", "name": WORD1}, {"role": "mapping", "name": "다른 매핑.xlsx"}],
                         convert.fault_files(fault, {"word": [WORD1], "mapping": [gen.MAPPING_NAME]}))


class FaultTests(unittest.TestCase):
    def test_the_message_is_unchanged_by_the_fault(self):
        error = convert.ConversionError("모의 파일을 열 수 없습니다.", convert.single("open", {"name": "모의.xlsx"}))
        self.assertEqual("모의 파일을 열 수 없습니다.", str(error))
        self.assertEqual({"kind": "single", "topic": "open", "files": [{"name": "모의.xlsx"}]}, error.fault)
        self.assertIsNone(convert.ConversionError("원인 없음").fault)
        self.assertIsNone(convert.MissingFileError("없음").fault)
        self.assertTrue(issubclass(convert.MissingSheetError, convert.ConversionError))

    def test_with_fault_fills_only_a_missing_fault(self):
        outer, inner = convert.single("missing", {"role": "hr"}), convert.single("shape", {"role": "hr", "name": gen.HR_NAME})
        with self.assertRaises(convert.ConversionError) as raised, convert.with_fault(outer):
            raise convert.ConversionError("바깥")
        self.assertIs(outer, raised.exception.fault)
        with self.assertRaises(convert.ConversionError) as raised, convert.with_fault(outer):
            raise convert.ConversionError("안쪽", inner)
        self.assertIs(inner, raised.exception.fault)
        with self.assertRaises(ValueError), convert.with_fault(outer):
            raise ValueError("다른 오류는 그대로")

    def test_the_cause_line_is_compact_json_with_korean_kept(self):
        error = convert.ConversionError("모의", convert.cross("set", {"role": "quiz", "name": QUIZ}, {"role": "word"}, {"name": gen.CRITERIA_NAME}))
        line = convert.fault_line("PM 온라인", error, {"word": [WORD1, WORD2]})
        expected = ('[원인] {"track":"PM 온라인","kind":"cross","topic":"set","files":['
                    '{"role":"quiz","name":"2026 기술인증제 PM_1차수_quiz_and_essay_results_비식별 (1).xlsx"},'
                    '{"role":"word","name":"CONTOSO_PM_Set01_V3.0 (1).docx"},{"role":"word","name":"CONTOSO_PM_Set02_V3.0 (1).docx"},'
                    '{"role":"criteria","name":"[모의회사] 기술인증제 및 기준 정보 통합파일_261016.xlsx"}]}')
        self.assertEqual((QUIZ, WORD1, WORD2), ("2026 기술인증제 PM_1차수_quiz_and_essay_results_비식별 (1).xlsx",
                                                "CONTOSO_PM_Set01_V3.0 (1).docx", "CONTOSO_PM_Set02_V3.0 (1).docx"))
        self.assertEqual(expected, line)
        self.assertEqual(["track", "kind", "topic", "files"], list(json.loads(line[len("[원인] "):])))

    def test_no_line_without_a_fault(self):
        self.assertIsNone(convert.fault_line("PM", convert.ConversionError("원인 없음"), {"hr": [gen.HR_NAME]}))
        self.assertIsNone(convert.fault_line("PM", ValueError("다른 오류"), {}))


class AbsentCompleterTests(unittest.TestCase):
    """인사 파일에 없는 응시 완료자는 빼고 알린다. 모두 빠지면 0명 오류가 인원을 나눠 적는다."""

    def test_completers_missing_from_hr_are_counted_in_the_zero_person_failure(self):
        with tempfile.TemporaryDirectory() as directory:
            inputs = Path(directory) / "inputs"
            gen.build_standard_inputs(inputs, include_out_of_rule=False)
            book = load_workbook(inputs / gen.MONITO_FOLDER / QUIZ, read_only=True)
            rows = list(book.worksheets[0].iter_rows(values_only=True))
            book.close()
            done = {convert.email_of(row[0]) for row in rows[1:] if row[1] == "완료"}
            hr_path = inputs / gen.BASE_FOLDER / gen.HR_NAME
            book = load_workbook(hr_path)
            sheet = book.worksheets[0]
            column = [cell.value for cell in sheet[1]].index("전자 메일 주소") + 1
            for row in range(sheet.max_row, 1, -1):
                if convert.email_of(sheet.cell(row, column).value) in done:
                    sheet.delete_rows(row)
            book.save(hr_path)
            stdout, stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = convert.main(["--input-dir", str(inputs), "--output", str(Path(directory) / "output"),
                                     "--vibe-tracks", ",".join(gen.VIBE_FIELDS), "--track", "PM"])
        self.assertEqual(["이메일", "상태"], list(rows[0][:2]))
        self.assertEqual(gen.DEFAULT_PARTICIPANTS, len(done))
        self.assertEqual(1, code)
        lines = stderr.getvalue().splitlines()
        failure = next(index for index, line in enumerate(lines) if line.startswith("[실패] PM: "))
        count = len(done)
        self.assertIn(f"변환할 응시자가 없습니다 (Monito 상태별 인원 {{'완료': {count}, '진행중': 1}}, 인사 정보가 맞지 않아 제외한 완료자 {count}명 - "
                      f"인사 파일에 없는 완료자 {count}명 / 신청 분야를 읽을 수 없는 완료자 0명 / "
                      "신청여부가 O가 아닌 완료자 0명). 파일이 이 분야·차수의 것이 맞는지, Monito 응시 완료자가 인사 파일에 있고 신청 분야·신청여부가 맞는지 확인해 주세요. "
                      "인사 파일에 없는 완료자가 있으면 올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요. "
                      "응시를 마친 사람은 인사 파일의 신청차수와 관계없이 결과 파일 이름의 차수로 처리한다.", lines[failure])
        self.assertNotIn("신청차수가 다른 완료자", lines[failure])
        self.assertNotIn("인사 정보 또는 신청 분야가 맞지 않습니다", stderr.getvalue())
        self.assertNotRegex(lines[failure], r"@", "이메일을 싣지 않는다")
        cause = json.loads(lines[failure + 1][len("[원인] "):])
        self.assertEqual({"track": "PM", "kind": "cross", "topic": "roster",
                          "files": [{"role": "quiz", "name": QUIZ}, {"role": "hr", "name": gen.HR_NAME}]}, cause)
        self.assertIn("[완료] PM 온라인", stdout.getvalue(), "다른 차수는 그대로 변환한다")


if __name__ == "__main__":
    unittest.main()
