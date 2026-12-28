"""기준 버전(criteria_version): 변환기가 운영 기준표 Settings에 싣는 값과 앱이 실행 행에 적는 값이 같은지.

앱은 업로드할 때 실행 행(CONTOSO_Runs)과 회차 행(CONTOSO_Batches)에 기준 버전(src/data/sharepoint.ts의 CRITERIA)을 적고, 결과를 읽을 때
채점 스크립트가 Settings에서 복사한 결과 파일의 criteriaVersion이 실행 행의 값과 같은지 본다(src/data/artifactResults.ts).
값이 다르면 앱은 결과를 「실행·회차·기준 불일치」로 막고, 그 회차의 업로드도 서버 조회 오류로 막는다. 입력은 합성 값이다.
"""
import json
import re
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND))

import test_convert_real_inputs as legacy

convert = legacy.convert
processing = legacy.processing
ROOT = BACKEND.parent
APP_SOURCE = ROOT / "src" / "data" / "sharepoint.ts"
MOCK_GENERATOR = BACKEND / "generate_mock_inputs.py"
USAGE = ROOT / "docs" / "변환기_사용법.md"
GIVEN = "OTHER-CRITERIA-v9"


def settings_of(directory):
    return dict(legacy.sheet_rows(directory / "08_운영기준표.xlsx", "Settings")[1:])


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


class AppValueTests(unittest.TestCase):
    """변환기가 아는 값이 앱 · 모의 자료 생성기 · 사용법 문서의 값과 글자까지 같다. 앱의 값을 바꾸면 여기서 멈추니 변환기와 문서도 같이 고친다."""

    def test_the_converter_knows_the_value_the_app_defines(self):
        found = re.findall(r'export const CRITERIA = "([^"]+)";', APP_SOURCE.read_text(encoding="utf-8"))
        self.assertEqual([convert.APP_CRITERIA_VERSION], found)

    def test_the_app_writes_that_constant_into_the_run_row(self):
        written = re.search(r'post\("CONTOSO_Runs", \{[^}]*CriteriaVersion: CRITERIA\b', APP_SOURCE.read_text(encoding="utf-8"))
        self.assertTrue(written, "앱이 실행 행에 적는 기준 버전이 CRITERIA가 아니면 변환기의 기본값(APP_CRITERIA_VERSION)과 사용법을 다시 정한다")

    def test_the_mock_generator_writes_the_same_value(self):
        found = re.findall(r'\["criteria_version", "([^"]+)"\]', MOCK_GENERATOR.read_text(encoding="utf-8"))
        self.assertEqual([convert.APP_CRITERIA_VERSION], found)

    def test_the_usage_document_names_the_default_in_its_option_row(self):
        section = USAGE.read_text(encoding="utf-8").split("## 5. 옵션")[1].split("\n## ")[0]
        row = next((line for line in section.splitlines() if line.startswith("| `--criteria-version")), "")
        self.assertIn(convert.APP_CRITERIA_VERSION, row)


class DefaultValueTests(legacy.TempDirectoryCase):
    def test_every_bundle_carries_the_app_value_and_the_scoring_script_hands_it_on(self):
        converted = legacy.convert_all(self.root)
        self.assertEqual(set(legacy.LEGACY_TRACKS), set(converted))
        for track, (built, directory) in converted.items():
            with self.subTest(track):
                self.assertEqual(convert.APP_CRITERIA_VERSION, settings_of(directory)["criteria_version"])
                self.assertEqual(convert.APP_CRITERIA_VERSION, built["report"]["criteriaVersion"])
                self.assertEqual(convert.APP_CRITERIA_VERSION, processing.process(directory, "2026-1", "test")["criteriaVersion"])


class OptionTests(legacy.TempDirectoryCase):
    """--criteria-version: 기본값은 앱의 값이고, 지정한 값은 다듬어 싣되 앱의 값과 다르면 경고한다."""

    def test_without_the_option_the_cli_carries_the_app_value_everywhere_and_does_not_warn(self):
        code, stdout, stderr, report, output = legacy.run_ba(self.root, "--verify")
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual(convert.APP_CRITERIA_VERSION, settings_of(output / "SW_BA")["criteria_version"])
        self.assertEqual(convert.APP_CRITERIA_VERSION, report["criteriaVersion"])
        self.assertEqual(convert.APP_CRITERIA_VERSION, read_json(output / convert.SUMMARY_NAME)["criteriaVersion"])
        self.assertEqual(4, report["verify"]["candidates"])
        self.assertFalse([warning for warning in report["warnings"] if "--criteria-version" in warning], report["warnings"])
        self.assertNotIn("--criteria-version", stdout)

    def test_giving_the_app_value_explicitly_does_not_warn(self):
        code, stdout, stderr, report, output = legacy.run_ba(self.root, "--criteria-version", convert.APP_CRITERIA_VERSION)
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual(convert.APP_CRITERIA_VERSION, settings_of(output / "SW_BA")["criteria_version"])
        self.assertFalse([warning for warning in report["warnings"] if "--criteria-version" in warning], report["warnings"])

    def test_a_given_value_is_cleaned_carried_everywhere_and_warned_about_once(self):
        code, stdout, stderr, report, output = legacy.run_ba(self.root, "--criteria-version", "  ＯＴＨＥＲ-CRITERIA-v9\u3000", "--verify")
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual(GIVEN, settings_of(output / "SW_BA")["criteria_version"])
        self.assertEqual(GIVEN, report["criteriaVersion"])
        self.assertEqual(GIVEN, read_json(output / convert.SUMMARY_NAME)["criteriaVersion"])
        self.assertEqual(GIVEN, processing.process(output / "SW_BA", "2026-1", "test")["criteriaVersion"])
        self.assertEqual(4, report["verify"]["candidates"])
        warnings = [warning for warning in report["warnings"] if "--criteria-version" in warning]
        self.assertEqual(1, len(warnings), report["warnings"])
        self.assertIn(convert.APP_CRITERIA_VERSION, warnings[0])
        self.assertIn("실행·회차·기준 불일치", warnings[0])
        self.assertEqual(1, stdout.count("[경고] " + warnings[0]))

    def test_an_empty_value_is_refused_before_anything_is_written(self):
        received, reference = legacy.make_inputs(self.root)
        for value in ("", "   ", "\u3000"):
            with self.subTest(value=value):
                with self.assertRaises(SystemExit) as raised:
                    legacy.run_main("--input-dir", received, "--mapping-file", reference / legacy.MAPPING_NAME, "--output", self.root / "변환",
                                    "--criteria-version", value)
                self.assertEqual(2, raised.exception.code)
                self.assertIn("--criteria-version", legacy.run_main.stderr)
                self.assertIn(convert.APP_CRITERIA_VERSION, legacy.run_main.stderr)
        self.assertFalse((self.root / "변환").exists())

    def test_the_cleaning_is_the_one_the_scoring_script_applies_to_the_settings_cell(self):
        for raw in ("X-v1", "  X-v1  ", "ＸＶ１", "X\u3000", "X-v1\n"):
            with self.subTest(raw=raw):
                self.assertEqual(processing.text(raw), convert.criteria_version_arg(raw))


if __name__ == "__main__":
    unittest.main()
