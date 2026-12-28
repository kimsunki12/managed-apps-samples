"""스킬 레벨 라벨(체크리스트 5-1, 결정 D7)과 스킬 진단 구간 경고 SKILL_BANDS_NONSTANDARD의 시험.

Python이 보내는 level은 강점 · 집중 보완 · 최우선 보완 그대로이고, 화면 라벨(강점 · 보완 · 집중 보완)은 앱이 정답률로 만든다.
고정 입력(tests/fixtures/score_parity/skill_cases.json)에는 두 값이 함께 있어 대응표와 경계(49.99 · 50 · 74.99 · 75)를 시험으로 묶는다.
운영 기준표의 skill_strength_min · skill_focus_min이 75 · 50이 아니면 level이 화면 라벨과 어긋날 수 있어 알리기만 하고 status와
점수는 바꾸지 않는다. 목업 기준(demo_only)은 확정값이 아니라서 알리지 않는다(목업의 강점 기준은 80이다).
"""

import re
import sys
import tempfile
import unittest
from datetime import date
from decimal import Decimal
from pathlib import Path

from openpyxl import load_workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND))

import test_convert_real_inputs as legacy
import test_score_parity as parity
import test_spare_questions as spare

processing = parity.processing
SPEC = BACKEND.parent / "docs" / "점수_규칙_명세.md"
# 결정 D7: Python level(전송값, 바꾸지 않는다) → 화면 라벨
LABEL_OF = {"강점": "강점", "집중 보완": "보완", "최우선 보완": "집중 보완"}
CODE = "SKILL_BANDS_NONSTANDARD"


def pairs(result):
    return [(item["code"], item["count"]) for item in result.get("warnings", [])]


def run(demo_only=False, earned="77", **settings):
    """스킬 S 하나(배점 100)만 있는 직무에 응시자 한 명. 기준표는 목업이 아닌 운영 기준표로 만든다."""
    batch = parity.Batch(2, demo_only=demo_only, **settings).track("L100")
    batch.person("a@example.com", "L100", parity.split_points(earned))
    return batch.run()


def level_of(result):
    return result["candidates"][0]["skills"][0]["level"]


def without_level(result):
    """진단 구간이 달라도 같아야 하는 값: 스킬 level과 입력 파일 바이트에 따른 값을 뺀 결과 전부"""
    rest = {key: value for key, value in result.items() if key not in ("manifest", "inputHash", "warnings", "candidates")}
    candidates = [{**candidate, "skills": [{key: value for key, value in skill.items() if key != "level"} for skill in candidate["skills"]]}
                  for candidate in result["candidates"]]
    return {**rest, "candidates": candidates}


class SkillLevelLabelTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.cases = parity.cases("skill_cases.json")
        cls.results = {}
        for places in sorted({case["input"]["decimalPlaces"] for case in cls.cases}):
            batch = parity.standard_batch(places)
            for case in cls.cases:
                if case["input"]["decimalPlaces"] == places:
                    parity.add_skill_person(batch, case)
            cls.results[places] = batch.run()

    def skill(self, case):
        result = self.results[case["input"]["decimalPlaces"]]
        candidate = next(item for item in result["candidates"] if item["email"] == parity.email_of(case["id"]))
        return next(item for item in candidate["skills"] if item["title"] == "S")

    def test_the_spec_table_is_the_decision_d7_mapping(self):
        text = SPEC.read_text(encoding="utf-8")
        section = text[text.index("### S-6."):text.index("### S-7.")]
        rows = re.findall(r"^\|[^|\n]*(?:이상|미만)[^|\n]*\|\s*([^|\n]+?)\s*\|\s*([^|\n]+?)\s*\|$", section, re.MULTILINE)
        self.assertEqual(LABEL_OF, dict(rows))

    def test_the_fixture_pairs_every_python_level_with_its_screen_label(self):
        for case in self.cases:
            with self.subTest(case=case["id"]):
                self.assertEqual(LABEL_OF[case["emitted"]["level"]], case["display"]["label"])
        self.assertEqual(set(LABEL_OF), {case["emitted"]["level"] for case in self.cases})

    def test_python_keeps_sending_the_three_level_values(self):
        for case in self.cases:
            with self.subTest(case=case["id"]):
                level = self.skill(case)["level"]
                self.assertIn(level, LABEL_OF)
                self.assertEqual(case["emitted"]["level"], level)
                self.assertEqual(case["display"]["label"], LABEL_OF[level])

    def test_the_four_boundary_values_are_pinned_to_python_levels(self):
        exact = {Decimal(case["exact"]["rate"]): case for case in self.cases if "exact" in case}
        boundaries = ((Decimal("49.99"), "최우선 보완", "집중 보완"), (Decimal(50), "집중 보완", "보완"),
                      (Decimal("74.99"), "집중 보완", "보완"), (Decimal(75), "강점", "강점"))
        for rate, level, label in boundaries:
            with self.subTest(rate=rate):
                self.assertIn(rate, exact)
                self.assertEqual(level, self.skill(exact[rate])["level"])
                self.assertEqual(label, exact[rate]["display"]["label"])


class SkillBandsWarningTests(unittest.TestCase):
    def test_the_contoso_bands_give_no_warning_even_for_real_criteria(self):
        self.assertNotIn("warnings", run())

    def test_a_different_strength_band_is_reported_once_with_both_values(self):
        result = run(skill_strength_min=80)
        self.assertEqual([(CODE, 1)], pairs(result))
        message = result["warnings"][0]["message"]
        for part in ("강점 80 이상", "보완 50 이상", "75 · 50"):
            self.assertIn(part, message)

    def test_a_different_focus_band_is_reported(self):
        result = run(skill_focus_min=40)
        self.assertEqual([(CODE, 1)], pairs(result))
        self.assertIn("보완 40 이상", result["warnings"][0]["message"])

    def test_two_different_bands_are_still_one_warning(self):
        self.assertEqual([(CODE, 1)], pairs(run(skill_strength_min=80, skill_focus_min=40)))

    def test_the_same_values_written_with_decimals_are_the_contoso_bands(self):
        self.assertNotIn("warnings", run(skill_strength_min=75.0, skill_focus_min=50.0))

    def test_demo_criteria_are_not_reported(self):
        self.assertNotIn("warnings", run(demo_only=True, skill_strength_min=80))

    def test_the_warning_changes_neither_the_status_nor_the_scores(self):
        standard, reported = run(), run(skill_strength_min=80)
        self.assertEqual(without_level(standard), without_level(reported))
        self.assertEqual(standard["status"], reported["status"])
        self.assertEqual(standard["validation"], reported["validation"])

    def test_levels_follow_the_criteria_bands_which_is_what_the_warning_is_about(self):
        # 정답률 77은 기준표가 75이면 강점이고 80이면 집중 보완이다. 앱의 화면 라벨은 항상 75 · 50으로 만든다
        self.assertEqual("강점", level_of(run()))
        self.assertEqual("집중 보완", level_of(run(skill_strength_min=80)))
        self.assertEqual("최우선 보완", level_of(run(earned="45", skill_focus_min=50)))
        self.assertEqual("집중 보완", level_of(run(earned="45", skill_focus_min=40)))


class MockCriteriaTests(spare.MockCase):
    """목업 운영 기준표는 강점 기준이 80이지만 demo_only라서 알리지 않는다. 같은 값이 목업이 아닌 기준표에 있으면 알린다."""

    def settings(self):
        book = load_workbook(self.directory / spare.CRITERIA)
        try:
            return {row[0].value: row[1].value for row in book["Settings"].iter_rows(min_row=2)}
        finally:
            book.close()

    def set_setting(self, key, value):
        def change(book):
            for row in book["Settings"].iter_rows(min_row=2):
                if row[0].value == key:
                    row[1].value = value
        self.edit(spare.CRITERIA, change)

    def test_the_mock_criteria_are_demo_only_with_a_strength_band_of_80_and_stay_quiet(self):
        settings = self.settings()
        self.assertEqual((True, 80, 50), (settings["demo_only"], settings["skill_strength_min"], settings["skill_focus_min"]))
        self.assertNotIn("warnings", self.baseline())

    def test_the_same_criteria_marked_as_real_are_reported(self):
        self.set_setting("demo_only", False)
        result = self.process()
        self.assertEqual([(CODE, 1)], pairs(result))
        self.assertIs(False, result["demoOnly"])


class ConverterCriteriaTests(unittest.TestCase):
    """변환기가 쓰는 운영 기준은 목업이 아니고 75 · 50이라서 경고가 없다(demo_only 면제 때문이 아니다)."""

    PEOPLE = [
        legacy.person("ba.one@example.com", "SW(BA)", exam=(12, 20), vibe_answer="O", vibe_score=15),
        legacy.person("ba.two@example.com", "SW(BA)", exam=(10, 10), vibe_answer="O", vibe_score=17),
        legacy.person("pm.one@example.com", "PM", exam=(12, 10)),
        legacy.person("pm.two@example.com", "PM", exam=(16, 20)),
    ]

    def test_the_converter_criteria_use_the_contoso_bands(self):
        with tempfile.TemporaryDirectory() as temp:
            converted = legacy.convert_all(Path(temp), self.PEOPLE, vibe_tracks={"SW(BA)"}, history_date=date(2025, 10, 1))
            results = {track: legacy.processing.process(outdir, "2026-1", "test") for track, (_, outdir) in converted.items()}
        self.assertEqual({"SW(BA)", "PM"}, set(results))
        for track, result in results.items():
            with self.subTest(track=track):
                self.assertIs(False, result["demoOnly"])
                self.assertNotIn(CODE, [code for code, _ in pairs(result)])


if __name__ == "__main__":
    unittest.main()
