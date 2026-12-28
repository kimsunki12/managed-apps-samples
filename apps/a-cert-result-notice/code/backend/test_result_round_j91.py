"""인사 파일의 신청차수와 다른 차수를 응시한 사람(결정기록 J91) Python 쪽 시험.

Contoso 2026-2 DBA(Oracle) 2차: Monito 응시 완료자 전원의 신청차수가 2가 아니어서 「응시자 0명」으로 실패했다(고객 담당자 11/11).
tests/support/result_round_j91_cases.py가 만드는 가상 원본을 Python 변환기 · 처리 계획에 넣는다. 같은 원본을 TS(tests/convert_result_round_j91.test.ts)도 읽는다.
"""

import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]


def load(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


cases_module = load("result_round_j91_cases_for_test", ROOT / "tests" / "support" / "result_round_j91_cases.py")


class ResultRoundTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.directory = tempfile.TemporaryDirectory()
        out = Path(cls.directory.name)
        cases_module.main(["--out", str(out)])
        cls.cases = json.loads((out / "cases.json").read_text(encoding="utf-8"))

    @classmethod
    def tearDownClass(cls):
        cls.directory.cleanup()

    def test_completers_with_another_application_round_are_processed_in_the_result_round(self):
        second, moved = self.cases["second"]["slug"], self.cases["moved"]
        after, before = self.cases["python"]["sittings"], self.cases["base"]["sittings"]
        self.assertEqual(len(moved), 6)
        self.assertEqual(after[second]["participants"], 6)
        self.assertEqual(after[second]["takers"], before[second]["takers"])
        self.assertTrue(set(moved) <= set(after[second]["takers"]))
        notice = "DBA(Oracle) 2차수: 인사 파일의 신청차수가 2가 아닌 Monito 응시 완료자 6명은 Monito 결과 차수(2차수)로 처리했다"
        self.assertEqual(after[second]["notices"], [notice])
        self.assertEqual(self.cases["python"]["notices"], [f"[안내] {notice}"])
        self.assertFalse(any("Monito 완료자 중" in warning or "신청차수가 달라" in warning for warning in after[second]["warnings"]))

    def test_non_takers_are_still_counted_by_the_application_round(self):
        first, second, moved = self.cases["first"]["slug"], self.cases["second"]["slug"], self.cases["moved"]
        after, before = self.cases["python"]["sittings"], self.cases["base"]["sittings"]
        for slug in (first, second):
            with self.subTest(slug=slug):
                self.assertEqual(after[slug]["notTaken"], before[slug]["notTaken"])
        # 같은 실행에 2차수 결과가 있으면 신청차수 1인 2차수 응시자를 1차수 미응시자로 넣지 않는다
        self.assertFalse(set(moved) & (set(after[first]["data"]) | set(after[first]["notApplied"])))

    def test_plan_marks_the_result_round_sitting_ready_with_a_notice(self):
        row = next(row for row in self.cases["plan"] if row["key"] == self.cases["second"]["key"])
        self.assertTrue(row["ready"])
        self.assertEqual(row["participants"], 6)
        self.assertEqual(row["j91"], ["인사 파일의 신청차수가 다른 응시 완료자 6명은 Monito 결과 차수(2차수)로 처리한다"])

    def test_completers_missing_from_hr_are_not_converted(self):
        # 인사 파일에 없는 완료자는 멈추지 않고 빼며(J92), 0명이 되면 까닭별 인원과 원인 파일(Monito 결과 · 인사 파일)을 적는다
        absent = self.cases["absent"]
        self.assertEqual(absent["code"], 1)
        zero = [line for line in absent["failures"] if line.startswith("[실패] DBA(Oracle) 2차수:")]
        self.assertEqual(len(zero), 1, absent["failures"])
        self.assertIn("변환할 응시자가 없습니다", zero[0])
        self.assertIn("인사 정보가 맞지 않아 제외한 완료자 6명 - 인사 파일에 없는 완료자 6명 / 신청 분야를 읽을 수 없는 완료자 0명 / "
                      "신청여부가 O가 아닌 완료자 0명)", zero[0])
        self.assertIn("올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요", zero[0])
        self.assertNotIn("신청차수가 달라", zero[0])
        causes = [json.loads(line[len("[원인] "):]) for line in absent["causes"]]
        self.assertEqual([(c["track"], c["kind"], c["topic"], [f["role"] for f in c["files"]]) for c in causes],
                         [("DBA(Oracle) 2차수", "cross", "roster", ["quiz", "hr"])])


if __name__ == "__main__":
    unittest.main()
