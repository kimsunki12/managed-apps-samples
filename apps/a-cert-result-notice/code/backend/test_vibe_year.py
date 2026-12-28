"""연도별 바이브코딩 켜고 끄기(결정기록 J73) Python 쪽 시험. 공용 사례 tests/fixtures/vibeYearCases.json을 TS(tests/vibeYear.test.ts)와 함께 읽는다."""

import importlib.util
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


cases = load("vibe_year_cases_for_test", ROOT / "tests" / "support" / "vibe_year_cases.py")
processing = cases.processing
FIXTURE = cases.fixture()


def serial_of(candidate):
    return candidate["email"].split("@")[0].split(".")[-1]


class VibeYearSwitchTest(unittest.TestCase):
    def test_off_years_match_shared_fixture(self):
        self.assertEqual(list(processing.VIBE_OFF_YEARS), FIXTURE["offYears"])
        for row in FIXTURE["years"]:
            with self.subTest(year=row["year"]):
                self.assertEqual(processing.vibe_enabled(row["year"]), row["vibeEnabled"])
                self.assertEqual(processing.vibe_enabled(str(row["year"])), row["vibeEnabled"])

    def test_vibe_fields_by_year(self):
        known = set(processing.DEFAULT_VIBE_TRACKS) | set(processing.LEGACY_VIBE_TRACKS)
        for row in FIXTURE["fields"]:
            with self.subTest(field=row["field"], year=row["year"]):
                self.assertEqual(processing.vibe_enabled(row["year"]) and row["field"] in known, row["isVibe"])


class VibeYearProcessingTest(unittest.TestCase):
    def test_processing_cases(self):
        for case in FIXTURE["processing"]:
            with self.subTest(case=case["id"]), tempfile.TemporaryDirectory() as directory:
                cases.write_inputs(case, directory)
                outcome = cases.run_case(directory, case)
                expect = case["expect"]
                self.assertEqual(outcome["ok"], expect["ok"])
                if not expect["ok"]:
                    self.assertEqual(outcome["code"], expect["code"])
                    continue
                result = outcome["result"]
                candidates = result["candidates"]
                self.assertEqual(sorted({c["track"] for c in candidates if c["isVibeTrack"]}), expect["vibeTracks"])
                warnings = {w["code"]: w.get("count") for w in result.get("warnings", [])}
                for code in ("VIBE_OFF_YEAR", "VIBE_ROW_IGNORED"):
                    self.assertEqual(warnings.get(code), expect["warnings"].get(code), code)
                by_serial = {serial_of(c): c for c in candidates}
                for serial, values in expect["people"].items():
                    for key, value in values.items():
                        self.assertEqual(by_serial[serial][key], value, f"{serial} {key}")
                if case["year"] in FIXTURE["offYears"]:
                    for candidate in candidates:
                        self.assertFalse(candidate["isVibeTrack"])
                        self.assertEqual(candidate["mainExamWeighted"], candidate["mainExamRaw"])
                        self.assertIsNone(candidate["vibeConverted"])


if __name__ == "__main__":
    unittest.main()
