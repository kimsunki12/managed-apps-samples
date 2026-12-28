import copy
import hashlib
import importlib.util
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"


def module(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = module("process_inputs")
diagnosis = module("validate_diagnostics")


def key_of(serial):
    return processing.person_key(f"demo.{serial}@example.com")


# 진단문장 가이드(docs/진단문장_규칙.md)를 만족하는 결정적 문장. 후보의 현재·다음 등급과 스킬별 문항 결과(전부 맞힘·전부 놓침·그 밖)를 따른다.
STRENGTH_TEXTS = (
    "{title} 영역이 가장 탄탄합니다. 제시된 문항에서 핵심 개념을 정확히 짚어 내셔서 새로운 업무 상황에서도 팀의 판단을 돕는 든든한 기준이 되어 줄 것으로 보입니다.",
    "{title} 영역도 탄탄합니다. 쉬운 개념부터 응용까지 고르게 이해하신 점이 팀의 다양한 업무 상황을 안정적으로 풀어 가는 든든하고 좋은 바탕이 될 것으로 보입니다.",
)
WEAKNESS_TEXTS = (
    "{title} 영역이 가장 먼저 보완할 영역입니다. 해설을 바탕으로 개념을 한 번 더 정리해 보시면 실제 업무에서 적용하는 과정이 한층 수월해질 것으로 기대됩니다.",
    "{title} 영역도 함께 보완할 영역입니다. 놓치신 부분을 차분히 짚어 보시면 실제 업무에서 판단의 근거가 더 선명해져 자신감 있게 일하실 수 있을 것으로 기대됩니다.",
)
FILL_TEXT = "{title} 영역은 이미 강점이지만 한 단계 더 다져 볼 만한 영역입니다. 응용 문항의 해설을 함께 정리해 보시면 실제 업무에서 활용하는 폭이 한층 넓어질 것으로 기대됩니다."
ALL_CORRECT_COMMENT = ("{title} 영역은 제시된 문항의 핵심 개념을 빠짐없이 정확하게 짚어 내셔서 기본기가 안정적으로 확인됩니다. "
                       "지금의 접근 방식을 실제 업무에서도 꾸준히 이어 가시면 이 영역의 완성도가 한층 높아지고 동료에게도 든든한 기준이 될 것으로 기대됩니다.")
ALL_MISSED_COMMENT = ("{title} 영역을 다루는 문항은 이번에 새로 다져 갈 부분으로 보입니다. "
                      "기본 개념과 용어부터 해설과 함께 차례로 정리해 보시면 이 영역을 든든하게 다져 가는 쉬운 첫걸음이 되고 다음 학습에 임하는 자신감도 한층 커질 것으로 기대됩니다.")
MISSED_COMMENT = ("{title} 영역은 기본 개념을 이해하고 문제의 핵심을 파악하신 점이 확인됩니다. "
                  "다만 일부 문항에서는 개념을 실제 상황에 적용하는 판단을 놓치신 것으로 보입니다. 해설에서 확인한 원리를 업무 사례와 연결해 한 번 더 정리해 보시기를 권합니다.")
# 스킬 문항 결과별 후보 값: 문장 수 규칙을 데이터 모양과 무관하게 시험한다(partial은 서술형 부분 점수만 있는 경우).
OUTCOME_COUNTS = {
    "all": {"correctCount": 2, "totalCount": 2, "rate": 100},
    "none": {"correctCount": 0, "totalCount": 2, "rate": 0},
    "some": {"correctCount": 1, "totalCount": 2, "rate": 50},
    "partial": {"correctCount": 0, "totalCount": 1, "rate": 40},
}
SKILL_COMMENTS = {"all": ALL_CORRECT_COMMENT, "none": ALL_MISSED_COMMENT, "some": MISSED_COMMENT, "partial": MISSED_COMMENT}


def grade_label(grade):
    return grade if grade == "무등급" else f"{grade} 등급"


def skill_state(skill):
    total, correct = skill["totalCount"], skill["correctCount"]
    if total > 0 and correct == total:
        return "all"
    if total > 0 and correct == 0:
        return "none" if skill["rate"] == 0 else "partial"
    return "some"


def skill_comment(skill, state=None):
    return SKILL_COMMENTS[state or skill_state(skill)].format(title=skill["title"])


def growth_guide(candidate, weak):
    grade, next_grade = candidate["finalGrade"], candidate["nextGradeName"]
    names = ", ".join(skill["title"] for skill in weak)
    first = f"이번 시험으로 확인된 현재 위치는 **{grade_label(grade)}**이며, 그동안 기본 개념을 꾸준히 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다."
    if next_grade:
        second = f"{names} 영역을 해설 내용 중심으로 먼저 하나씩 차근차근 보완해 가신다면 다음 목표인 **{grade_label(next_grade)}**에 한결 가까워지실 것으로 보입니다."
        outlook = "Expert 등급에 오르시면" if next_grade == "Expert" else "이후 Expert 등급까지 성장하시면"
        third = f"{outlook} 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다."
    else:
        second = f"{names} 영역을 해설 내용 중심으로 하나씩 함께 다져 가신다면 전문가로서의 시야와 활용 범위가 한층 더 넓어지실 것으로 보입니다."
        third = "앞으로도 구성원과 함께 지식을 나누며 전문가로서 팀의 기술 방향을 이끄는 역할을 이어 가시면 후배 구성원의 성장에도 큰 힘이 되어 주실 것으로 기대됩니다."
    return f"{first} {second} {third}"


def draft_for(candidate, evidence):
    # 핵심 요약의 스킬과 순서는 정본 highlight_picks를 따른다(잘한 점은 강점만, 보완 1순위는 정답률이 가장 낮은 스킬)
    skills = candidate["skills"]
    ranked = sorted(range(len(skills)), key=lambda i: skills[i]["rate"])
    # 정답률이 없으면(None) 정본도 옛 규칙(항목 2개, 스킬 대조 없음)을 쓴다
    picks = diagnosis.highlight_picks(skills) or {"strengths": [(i, False) for i in ranked[::-1][:2]],
                                                  "weaknesses": [(i, False) for i in ranked[:2]]}
    weak = [skills[i] for i, _ in picks["weaknesses"]] or sorted(skills, key=lambda skill: skill["rate"])[:1]
    return {
        "employeeId": candidate["id"], "summary": growth_guide(candidate, weak),
        "strengths": [STRENGTH_TEXTS[n].format(title=skills[i]["title"]) for n, (i, _) in enumerate(picks["strengths"])],
        "weaknesses": [(FILL_TEXT if fill else WEAKNESS_TEXTS[n]).format(title=skills[i]["title"]) for n, (i, fill) in enumerate(picks["weaknesses"])],
        "skills": [{"title": skill["title"], "comment": skill_comment(skill),
                    "evidenceQuestionKeys": [evidence[(candidate["id"], skill["title"])]["questions"][0]["questionKey"]]}
                   for skill in candidate["skills"]],
    }


class ProcessingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-normal.zip") as archive:
            archive.extractall(self.directory)

    def process(self):
        return processing.process(self.directory, "2030-1", "test-run")

    def edit(self, filename, sheet, change):
        path = self.directory / filename
        book = load_workbook(path)
        change(book[sheet])
        book.save(path)
        book.close()

    def alter(self, filename, sheet, cell, value):
        self.edit(filename, sheet, lambda target: target.__setitem__(cell, value))

    def rejected(self, code):
        with self.assertRaises(processing.InputError) as raised:
            self.process()
        self.assertEqual(code, raised.exception.code)

    def test_expected_scores_from_actual_source_bytes(self):
        result = self.process()
        manifest = json.loads((ROOT / "public" / "mock-inputs" / "manifest.json").read_text(encoding="utf-8"))
        self.assertEqual(manifest["scenarios"][0]["expectedScores"], [float(c["finalScore"]) for c in result["candidates"]])
        self.assertEqual(3, result["completedStep"])
        self.assertEqual(12, len(result["questions"]))
        self.assertEqual(40, len(result["responses"]))
        self.assertEqual(40, len(result["diagnosticEvidence"]))
        self.assertTrue(all(not c["aiSummaryComment"] for c in result["candidates"]))

    def source_manifest(self):
        return [{"fileName": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
                 "size": path.stat().st_size}
                for path in sorted(self.directory.iterdir()) if path.is_file()]

    def test_uploaded_source_hashes_and_sizes_are_verified(self):
        processing.verify_source_manifest(self.directory, self.source_manifest())

    def test_tampered_download_is_rejected_before_parsing(self):
        manifest = self.source_manifest()
        manifest[0]["sha256"] = "0" * 64
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("SOURCE_HASH_MISMATCH", raised.exception.code)

    def test_truncated_download_is_rejected(self):
        manifest = self.source_manifest()
        manifest[0]["size"] += 1
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("SOURCE_SIZE_MISMATCH", raised.exception.code)

    def test_unmanifested_source_is_rejected(self):
        manifest = self.source_manifest()
        (self.directory / "unexpected.xlsx").write_bytes(b"not an uploaded source")
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("SOURCE_FILE_SET_MISMATCH", raised.exception.code)

    def test_duplicate_source_names_are_rejected(self):
        manifest = self.source_manifest()
        manifest.append(dict(manifest[0]))
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("DUPLICATE_SOURCE_FILE", raised.exception.code)

    def test_manifest_path_traversal_is_rejected(self):
        manifest = self.source_manifest()
        manifest[0]["fileName"] = "../outside.xlsx"
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("INVALID_SOURCE_MANIFEST", raised.exception.code)

    def test_binary_tool_size_limit_is_enforced(self):
        manifest = self.source_manifest()
        manifest[0]["size"] = 10_000_000
        with self.assertRaises(processing.InputError) as raised:
            processing.verify_source_manifest(self.directory, manifest)
        self.assertEqual("SOURCE_FILE_TOO_LARGE", raised.exception.code)

    def test_changed_upload_changes_results(self):
        before = self.process()
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-changed.zip") as archive:
            archive.extractall(self.directory)
        after = self.process()
        self.assertEqual(55, before["candidates"][0]["finalScore"])
        self.assertEqual(80, after["candidates"][0]["finalScore"])
        self.assertNotEqual(before["inputHash"], after["inputHash"])

    def test_vibe_only_applies_to_sw_and_aa(self):
        for candidate in self.process()["candidates"]:
            self.assertEqual(candidate["track"] in {"SW개발", "AA"}, candidate["isVibeTrack"])
            if not candidate["isVibeTrack"]:
                self.assertIsNone(candidate["vibeConverted"])
                self.assertEqual(candidate["mainExamRaw"], candidate["mainExamWeighted"])

    def test_missing_practice_is_explicit_not_fabricated(self):
        candidate = self.process()["candidates"][2]
        self.assertEqual("미진행", candidate["vibeStatus"])
        self.assertIsNone(candidate["vibeRaw"])
        self.assertEqual(0, candidate["vibeConverted"])

    def test_person_key_is_stable_opaque_and_derived_from_the_normalized_email(self):
        key = processing.person_key("demo.90000001@example.com")
        self.assertEqual("Pd8aea18bc6acab9f", key)  # 저장된 데이터와 이어지는 값이라 알고리즘이 바뀌면 안 된다
        self.assertRegex(key, r"^P[0-9a-f]{16}$")
        for variant in ("  Demo.90000001@Example.COM ", "demo.90000001 @example.com", "DEMO.90000001@EXAMPLE.COM\t"):
            self.assertEqual(key, processing.person_key(variant))
        self.assertNotEqual(key, processing.person_key("demo.90000002@example.com"))
        self.assertNotIn("90000001", key)

    def test_candidate_id_is_the_person_key_of_the_delivery_email(self):
        result = self.process()
        ids = {c["id"] for c in result["candidates"]}
        self.assertEqual(10, len(ids))
        for candidate in result["candidates"]:
            self.assertEqual(processing.person_key(candidate["email"]), candidate["id"])
            self.assertNotIn("maskedId", candidate)
            self.assertNotIn("employeeNo", candidate)
        self.assertEqual(ids, {r["employeeId"] for r in result["responses"]})
        self.assertEqual(ids, {e["employeeId"] for e in result["diagnosticEvidence"]})

    def test_person_key_is_the_same_for_every_upload_and_run(self):
        before = self.process()
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-changed.zip") as archive:
            archive.extractall(self.directory)
        after = processing.process(self.directory, "2030-1", "another-run")
        self.assertEqual([c["id"] for c in before["candidates"]], [c["id"] for c in after["candidates"]])

    def test_emails_are_joined_after_normalizing_case_and_spaces(self):
        baseline = self.process()
        self.alter("06_GHR자격증.xlsx", "Data", "A4", " DEMO.90000004@Example.com ")
        self.alter("05_신청정보_과거성적.xlsx", "Data", "A5", "Demo.90000004@example.com")
        self.alter("02_문항별성적.xlsx", "Data", "A2", "DEMO.90000001@example.com")
        self.assertEqual(baseline["candidates"], self.process()["candidates"])

    def test_identity_email_must_look_like_an_email(self):
        self.alter("04_GHR인사.xlsx", "Data", "A2", "not-an-email")
        self.rejected("INVALID_EMAIL")

    def test_application_email_must_match_hr(self):
        self.alter("05_신청정보_과거성적.xlsx", "Data", "A2", "someone.else@example.com")
        self.rejected("UNMATCHED_APPLICATION")

    def test_history_must_carry_the_email_join_column(self):
        self.alter("05_신청정보_과거성적.xlsx", "History", "A1", "사번")
        self.rejected("MISSING_COLUMN")

    def test_legacy_employee_number_schema_is_rejected_with_a_clear_message(self):
        self.alter("04_GHR인사.xlsx", "Meta", "B2", "contoso-source-v1")
        with self.assertRaises(processing.InputError) as raised:
            self.process()
        self.assertEqual("UNSUPPORTED_SCHEMA", raised.exception.code)
        self.assertIn("contoso-source-v2", str(raised.exception))

    def add_employee_numbers(self, numbers):
        def change(sheet):
            sheet["E1"] = "사번"
            for row, value in enumerate(numbers, 2):
                sheet.cell(row=row, column=5, value=value)
        self.edit("04_GHR인사.xlsx", "Data", change)

    def test_employee_number_is_an_optional_attribute_not_part_of_the_identity(self):
        baseline = self.process()
        self.add_employee_numbers([*(f"E{index:03d}" for index in range(8)), 1008, 1009.0])
        result = self.process()
        self.assertEqual([c["id"] for c in baseline["candidates"]], [c["id"] for c in result["candidates"]])
        self.assertEqual([*(f"E{index:03d}" for index in range(8)), "1008", "1009"], [c["employeeNo"] for c in result["candidates"]])
        self.assertEqual(10, self.frontend_accepts(result)["candidates"])

    def test_employee_number_helper_keeps_text_and_whole_numbers(self):
        self.assertEqual("", processing.employee_number(None))
        self.assertEqual("00123", processing.employee_number("00123"))
        self.assertEqual("1000", processing.employee_number(1000.0))

    def test_duplicate_employee_number_is_rejected(self):
        self.add_employee_numbers(["E000", "E000", *(f"E{index:03d}" for index in range(2, 10))])
        self.rejected("DUPLICATE_EMPLOYEE_NO")

    def test_hr_vibe_score_is_used_as_is_without_conversion(self):
        # 15·17·19는 예전 환산 구간표에 없는 값이라 환산했다면 다른 점수가 나온다
        self.alter("07_바이브코딩.xlsx", "Data", "B2", 15)
        self.alter("07_바이브코딩.xlsx", "Data", "B4", 19)
        self.alter("07_바이브코딩.xlsx", "Data", "B5", 17)
        by_id = {c["id"]: c for c in self.process()["candidates"]}
        for serial, vibe, final in [("90000002", 15, 88), ("90000006", 19, 59), ("90000008", 17, 77)]:
            candidate = by_id[key_of(serial)]
            self.assertEqual(vibe, candidate["vibeConverted"])
            self.assertIsNone(candidate["vibeRaw"])
            self.assertEqual("응시완료", candidate["vibeStatus"])
            self.assertEqual(final, candidate["finalScore"])  # 본진단 80% + 바이브 + 자격증

    def test_hr_vibe_score_outside_twenty_points_is_rejected(self):
        for value, code in [(21, "NUMBER_OUT_OF_RANGE"), (-1, "NUMBER_OUT_OF_RANGE"), ("열여덟", "INVALID_NUMBER")]:
            with self.subTest(value=value):
                self.alter("07_바이브코딩.xlsx", "Data", "B2", value)
                self.rejected(code)

    def test_legacy_raw_score_column_is_rejected_not_silently_converted(self):
        self.alter("07_바이브코딩.xlsx", "Data", "B1", "종합점수")
        self.rejected("VIBE_LEGACY_COLUMN")

    def test_vibe_score_must_agree_with_status(self):
        self.alter("07_바이브코딩.xlsx", "Data", "B3", 10)
        self.rejected("VIBE_SCORE_STATUS_MISMATCH")

    def test_vibe_bands_in_criteria_are_ignored(self):
        baseline = self.process()

        def add_bands(sheet):
            sheet.append(["최소점수", "환산점수"])
            sheet.append([0, 1])
        path = self.directory / "08_운영기준표_목업전용.xlsx"
        book = load_workbook(path)
        add_bands(book.create_sheet("VibeBands"))
        book.save(path)
        book.close()
        self.assertEqual(baseline["candidates"], self.process()["candidates"])

    CRITERIA = "08_운영기준표_목업전용.xlsx"

    def add_vibe_row(self, email, score, status):
        self.edit("07_바이브코딩.xlsx", "Data", lambda sheet: sheet.append([email, score, status]))

        def count(sheet):
            for row in sheet.iter_rows(min_row=2):
                if row[0].value == "vibe":
                    row[2].value += 1
        self.edit(self.CRITERIA, "ExpectedRows", count)

    def add_hr_person(self, email):
        self.edit("04_GHR인사.xlsx", "Data", lambda sheet: sheet.append([email, "가상 직원", "가상조직", "Specialist"]))

        def count(sheet):
            for row in sheet.iter_rows(min_row=2):
                if row[0].value == "hr":
                    row[2].value += 1
        self.edit(self.CRITERIA, "ExpectedRows", count)

    @staticmethod
    def warning_pairs(result):
        return [(item["code"], item["count"]) for item in result.get("warnings", [])]

    def assert_vibe_rows_ignored(self, rows):
        baseline = self.process()
        self.assertNotIn("warnings", baseline)
        for email, score, status in rows:
            self.add_vibe_row(email, score, status)
        result = self.process()
        self.assertEqual(baseline["candidates"], result["candidates"])
        self.assertEqual("awaiting-diagnosis", result["status"])
        return result

    # G3(결정 8-3): 예전에는 이 입력을 UNEXPECTED_VIBE_EMPLOYEE로 중단했다. 비대상 신청자의 행은 무시하고 경고만 한다
    def test_vibe_row_with_a_score_for_a_non_vibe_track_is_ignored_with_a_warning(self):
        result = self.assert_vibe_rows_ignored([("demo.90000001@example.com", 14, "응시완료")])
        self.assertEqual([("VIBE_ROW_IGNORED", 1)], self.warning_pairs(result))
        self.assertTrue(result["warnings"][0]["message"])

    def test_vibe_row_without_a_score_for_a_non_vibe_track_is_ignored_with_a_warning(self):
        result = self.assert_vibe_rows_ignored([("demo.90000001@example.com", None, "미진행")])
        self.assertEqual([("VIBE_ROW_IGNORED", 1)], self.warning_pairs(result))

    def test_ignored_vibe_rows_skip_the_status_checks_and_are_counted_together(self):
        result = self.assert_vibe_rows_ignored([("demo.90000001@example.com", 7, "진행중"), ("demo.90000004@example.com", None, "응시완료")])
        self.assertEqual([("VIBE_ROW_IGNORED", 2)], self.warning_pairs(result))

    def test_vibe_row_for_an_email_missing_from_the_applications_is_still_rejected(self):
        self.add_vibe_row("nobody@example.com", 14, "응시완료")
        self.rejected("UNEXPECTED_VIBE_EMPLOYEE")

    def test_vibe_row_for_an_hr_person_who_did_not_apply_is_still_rejected(self):
        self.add_hr_person("extra.person@example.com")
        self.add_vibe_row("extra.person@example.com", 14, "응시완료")
        self.rejected("UNEXPECTED_VIBE_EMPLOYEE")

    def test_vibe_target_still_gets_the_status_checks(self):
        self.alter("07_바이브코딩.xlsx", "Data", "C2", "진행중")
        self.rejected("INVALID_VIBE_STATUS")

    def test_vibe_target_without_a_vibe_row_stays_unconfirmed_for_review(self):
        self.edit("07_바이브코딩.xlsx", "Data", lambda sheet: sheet.delete_rows(2))

        def count(sheet):
            for row in sheet.iter_rows(min_row=2):
                if row[0].value == "vibe":
                    row[2].value -= 1
        self.edit(self.CRITERIA, "ExpectedRows", count)
        result = self.process()
        candidate = {c["id"]: c for c in result["candidates"]}[key_of("90000002")]
        self.assertEqual(("미확인", 0), (candidate["vibeStatus"], candidate["vibeConverted"]))
        self.assertEqual("MISSING_VIBE_STATUS", candidate["review"]["reasons"][0]["code"])
        self.assertNotIn("warnings", result)

    def test_vibe_tracks_setting_turns_vibe_on_for_another_track_without_code_changes(self):
        self.edit(self.CRITERIA, "Settings", lambda sheet: sheet.append(["vibe_tracks", "SW개발, AA, Cloud"]))

        def weight_cloud(sheet):
            for row in sheet.iter_rows(min_row=2):
                if row[0].value == "Cloud":
                    row[1].value, row[2].value = 0.8, True
        self.edit(self.CRITERIA, "Tracks", weight_cloud)
        self.add_vibe_row("demo.90000001@example.com", 14, "응시완료")
        by_id = {c["id"]: c for c in self.process()["candidates"]}
        candidate = by_id[key_of("90000001")]
        self.assertTrue(candidate["isVibeTrack"])
        self.assertEqual((14, "응시완료", 59), (candidate["vibeConverted"], candidate["vibeStatus"], candidate["finalScore"]))
        self.assertEqual("MISSING_VIBE_STATUS", by_id[key_of("90000005")]["review"]["reasons"][0]["code"])

    def test_track_vibe_flag_must_match_the_declared_vibe_tracks(self):
        self.edit(self.CRITERIA, "Settings", lambda sheet: sheet.append(["vibe_tracks", "SW개발"]))
        self.rejected("INVALID_VIBE_TRACK")

    def test_unknown_vibe_track_setting_is_rejected(self):
        self.edit(self.CRITERIA, "Settings", lambda sheet: sheet.append(["vibe_tracks", "없는직무"]))
        self.rejected("INVALID_VIBE_TRACK")

    def test_certificate_bonus_is_capped(self):
        candidate = self.process()["candidates"][3]
        self.assertEqual(2, len(candidate["certificates"]))
        self.assertEqual(5, candidate["certBonus"])

    def test_final_score_is_capped_at_one_hundred(self):
        candidate = self.process()["candidates"][4]
        self.assertEqual(105, candidate["rawTotalBeforeCap"])
        self.assertEqual(100, candidate["finalScore"])

    def test_exact_grade_boundaries(self):
        candidates = self.process()["candidates"]
        for index, grade in [(6, "Basic"), (8, "Expert"), (9, "Advanced")]:
            self.assertEqual(grade, candidates[index]["finalGrade"])

    def test_prior_higher_grade_is_retained(self):
        candidate = self.process()["candidates"][5]
        self.assertEqual("무등급", candidate["finalGrade"])
        self.assertEqual("Advanced", candidate["effectiveGrade"])
        self.assertTrue(candidate["retentionNote"])

    def frontend_accepts(self, result):
        path = self.directory / "calculated-contract.json"
        path.write_text(json.dumps(result, default=processing.json_default), encoding="utf-8")
        check = subprocess.run(
            ["node", str(ROOT / "backend" / "verify_candidate_contract.mjs"), str(path)],
            cwd=ROOT, capture_output=True, text=True, encoding="utf-8", timeout=30,
        )
        self.assertEqual(0, check.returncode, check.stdout + check.stderr)
        return json.loads(check.stdout)

    def test_actual_frontend_accepts_every_calculated_candidate(self):
        result = self.process()
        self.assertEqual(10, self.frontend_accepts(result)["candidates"])
        for candidate in result["candidates"]:
            if candidate["id"] != key_of("90000006"):
                self.assertNotIn("retentionNote", candidate)

    def test_email_mismatch_blocks_processing(self):
        self.alter("02_문항별성적.xlsx", "Data", "A2", "unknown@example.com")
        self.rejected("UNMATCHED_EMPLOYEE_EMAIL")

    def test_title_mismatch_blocks_processing(self):
        self.alter("02_문항별성적.xlsx", "Data", "B2", "기준표에 없는 문항")
        self.rejected("UNMATCHED_QUESTION_TITLE")

    def test_total_mismatch_is_flagged_for_review(self):
        self.alter("01_응시자.xlsx", "Data", "C2", 99)
        result = self.process()
        self.assertEqual(sum(c["review"]["required"] for c in result["candidates"]), 1)

    def test_results_file_is_comparison_only(self):
        self.alter("09_results_대조전용.xlsx", "Data", "B2", 99)
        result = self.process()
        self.assertEqual([r["code"] for c in result["candidates"] for r in c["review"]["reasons"]], ["COMPARISON_TOTAL_MISMATCH"])

    def test_original_row_counts_are_checked(self):
        path = self.directory / "02_문항별성적.xlsx"
        book = load_workbook(path)
        book["Data"].delete_rows(2)
        book.save(path)
        book.close()
        self.rejected("ROW_COUNT_MISMATCH")

    def test_duplicate_participant_email_names_the_email(self):
        self.alter("01_응시자.xlsx", "Data", "A3", "demo.90000001@example.com")
        with self.assertRaises(processing.InputError) as raised:
            self.process()
        self.assertEqual("DUPLICATE_OR_EMPTY_KEY", raised.exception.code)
        self.assertIn("demo.90000001@example.com", str(raised.exception))

    def test_out_of_range_score_names_person_and_question(self):
        self.alter("02_문항별성적.xlsx", "Data", "C2", 30)
        with self.assertRaises(processing.InputError) as raised:
            self.process()
        self.assertEqual("NUMBER_OUT_OF_RANGE", raised.exception.code)
        self.assertIn("demo.90000001@example.com 「가용영역 장애 대응」", str(raised.exception))

    def test_certificate_spelled_differently_is_flagged_for_review(self):
        self.alter("06_GHR자격증.xlsx", "Data", "B4", "aws certified solutions architect (SAA)")
        result = self.process()
        person = next(c for c in result["candidates"] if c["id"] == key_of("90000004"))
        self.assertEqual([r["code"] for r in person["review"]["reasons"]], ["CERTIFICATE_NAME_MISMATCH"])
        self.assertEqual(person["certBonus"], 5)  # 표기가 맞는 다른 인정 자격증으로 가점은 그대로
        unrelated = next(c for c in result["candidates"] if c["id"] == key_of("90000007"))
        self.assertFalse(unrelated["review"]["required"])

    def test_duplicates_are_not_counted_twice(self):
        self.alter("02_문항별성적.xlsx", "Data", "B3", "가용영역 장애 대응")
        self.rejected("DUPLICATE_RESPONSE")

    def test_formula_cells_are_not_trusted(self):
        self.alter("01_응시자.xlsx", "Data", "C2", "=25+25")
        self.rejected("FORMULA_INPUT")

    def test_wrong_selected_round_is_rejected(self):
        with self.assertRaises(processing.InputError) as raised:
            processing.process(self.directory, "2031-1")
        self.assertEqual("WRONG_WORKSPACE", raised.exception.code)

    def test_mixed_source_rounds_are_rejected(self):
        self.alter("01_응시자.xlsx", "Meta", "B4", "2031-1")
        self.rejected("MIXED_BATCH")

    def drafts(self, normalized):
        evidence = {(e["employeeId"], e["skill"]): e for e in normalized["diagnosticEvidence"]}
        return [draft_for(c, evidence) for c in normalized["candidates"]]

    def test_diagnostic_validation_preserves_all_scores_and_source_data(self):
        source = self.process()
        source = json.loads(json.dumps(source, default=processing.json_default))
        original = copy.deepcopy(source)
        result = diagnosis.validate(source, self.drafts(source))
        self.assertEqual(original, source)
        self.assertEqual(4, result["completedStep"])
        for before, after in zip(source["candidates"], result["candidates"]):
            for key in ("id", "finalScore", "finalGrade", "mainExamRaw", "effectiveGrade", "certBonus"):
                self.assertEqual(before[key], after[key])
            self.assertEqual("초안", after["aiStatus"])

    def test_diagnosis_cannot_override_calculated_scores(self):
        source = self.process()
        drafts = self.drafts(source)
        drafts[0]["finalScore"] = 100
        with self.assertRaises(diagnosis.DiagnosticError):
            diagnosis.validate(source, drafts)

    def test_diagnosis_cannot_cite_another_skill(self):
        source = self.process()
        drafts = self.drafts(source)
        drafts[0]["skills"][0]["evidenceQuestionKeys"] = drafts[0]["skills"][1]["evidenceQuestionKeys"]
        with self.assertRaises(diagnosis.DiagnosticError):
            diagnosis.validate(source, drafts)

    def test_missing_diagnosis_blocks_step_four(self):
        source = self.process()
        with self.assertRaises(diagnosis.DiagnosticError):
            diagnosis.validate(source, self.drafts(source)[:-1])

    def test_peer_comparisons_are_flagged_for_review_not_batch_failure(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        drafts = self.drafts(source)
        drafts[0]["summary"] = "전체 평균보다 점수가 높은 우수한 응시자입니다."
        diagnosis.validate(source, drafts)
        self.assertEqual(diagnosis.review_targets(source, drafts), [drafts[0]["employeeId"]])
        self.assertEqual(diagnosis.review_targets(source, self.drafts(source)), [])

    def test_unsupported_score_interpretation_and_workplace_claims_are_flagged(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        for text in ("바이브 코딩 미진행으로 가산점을 받지 못했습니다.",
                     "응시 완료로 실무 역량도 확인되었습니다.",
                     "자격증 가산점으로 최고 점수를 달성하였습니다."):
            with self.subTest(text=text):
                drafts = self.drafts(source)
                drafts[0]["summary"] = text
                self.assertIn("문항 근거 밖", "".join(diagnosis.text_check_flags(drafts[0], source["candidates"][0])))
                self.assertEqual(diagnosis.review_targets(source, drafts), [drafts[0]["employeeId"]])

    def test_generated_drafts_satisfy_every_text_rule_for_every_candidate(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        drafts = self.drafts(source)
        for draft, candidate in zip(drafts, source["candidates"]):
            with self.subTest(candidate["id"]):
                self.assertEqual([], diagnosis.text_check_results(draft, candidate))
        self.assertEqual([], diagnosis.review_targets(source, drafts))
        # 성장 가이드의 세 틀(다음 등급 Basic·Advanced / Expert / 현재 Expert)과 전부 맞힘·전부 놓침 스킬을 모두 거친다.
        self.assertEqual({"Basic", "Advanced", "Expert", None}, {c["nextGradeName"] for c in source["candidates"]})
        self.assertLessEqual({"all", "none"}, {skill_state(s) for c in source["candidates"] for s in c["skills"]})

    def test_skill_outcomes_of_real_candidates_match_the_independent_test_helper(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        expected = {"all": "all", "none": "none", "some": "some", "partial": "some"}
        for candidate in source["candidates"]:
            for skill in candidate["skills"]:
                with self.subTest(candidate["id"], skill=skill["title"]):
                    self.assertEqual(expected[skill_state(skill)], diagnosis.skill_outcome(skill))

    def test_the_growth_guide_uses_the_final_grade_that_the_report_shows_not_the_reflected_grade(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        index, candidate = next((i, c) for i, c in enumerate(source["candidates"]) if c["finalGrade"] != c["effectiveGrade"])
        drafts = self.drafts(source)
        self.assertIn(f"**{grade_label(candidate['finalGrade'])}**", drafts[index]["summary"])
        drafts[index]["summary"] = drafts[index]["summary"].replace(f"**{grade_label(candidate['finalGrade'])}**", f"**{grade_label(candidate['effectiveGrade'])}**")
        self.assertEqual([("summary", "GRADE_MARKUP")],
                         [(r["field"], r["code"]) for r in diagnosis.text_check_results(drafts[index], candidate)])

    def test_each_text_rule_failure_flags_that_person_without_stopping_the_batch(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        index, candidate = next((i, c) for i, c in enumerate(source["candidates"]) if c["nextGradeName"] and len(c["skills"]) >= 3)
        grade, target = grade_label(candidate["finalGrade"]), grade_label(candidate["nextGradeName"])
        correct, missed, partly = 0, 1, 2
        for position, state in ((correct, "all"), (missed, "none"), (partly, "some")):
            candidate["skills"][position].update(OUTCOME_COUNTS[state])

        def summary(change):
            return lambda d: d.update(summary=change(d["summary"]))

        def item(key, position, change):
            return lambda d: d[key].__setitem__(position, change(d[key][position]))

        def comment(position, text):
            return lambda d: d["skills"][position].update(comment=text)

        cases = [
            ("성장 가이드 2문장", summary(lambda text: text.rsplit(". ", 1)[0] + "."), "summary", "SENTENCE_COUNT"),
            ("성장 가이드 글자 수 초과", summary(lambda text: text[:-1] + "가" * 70 + "."), "summary", "LENGTH_RANGE"),
            ("현재 등급 마크업 누락", summary(lambda text: text.replace(f"**{grade}**", grade)), "summary", "GRADE_MARKUP"),
            ("목표 등급 마크업 누락", summary(lambda text: text.replace(f"**{target}**", target)), "summary", "GRADE_MARKUP"),
            ("다른 곳 강조 과다", summary(lambda text: text.replace("한결", "**한결**")), "summary", "GRADE_MARKUP"),
            ("성장 가이드 숫자", summary(lambda text: text.replace("이번 시험", "2030년 시험")), "summary", "FORBIDDEN_NUMBER"),
            ("Expert 이후 표현", summary(lambda text: text.replace("전문가로서", "Tech Master로서")), "summary", "BEYOND_EXPERT"),
            ("금지 표현", item("strengths", 0, lambda text: text.replace("탄탄합니다", "부족합니다")), "strengths[0]", "FORBIDDEN_WORD"),
            ("핵심 요약 1문장", item("weaknesses", 1, lambda text: text.split(". ")[0] + "."), "weaknesses[1]", "SENTENCE_COUNT"),
            ("핵심 요약 항목 수", lambda d: d["strengths"].pop(), "strengths", "ITEM_COUNT"),
            ("전부 맞힌 스킬의 3문장", comment(correct, skill_comment(candidate["skills"][correct], "some")), f"skills[{correct}]", "SENTENCE_COUNT"),
            ("전부 놓친 스킬의 3문장", comment(missed, skill_comment(candidate["skills"][missed], "some")), f"skills[{missed}]", "SENTENCE_COUNT"),
            ("일부만 맞힌 스킬의 2문장", comment(partly, skill_comment(candidate["skills"][partly], "all")), f"skills[{partly}]", "SENTENCE_COUNT"),
            ("스킬 정답률 숫자", comment(partly, skill_comment(candidate["skills"][partly]) + " 정답률은 75%였습니다."), f"skills[{partly}]", "FORBIDDEN_NUMBER"),
        ]
        for name, change, field, code in cases:
            with self.subTest(name):
                drafts = self.drafts(source)
                change(drafts[index])
                diagnosis.validate(source, drafts)
                self.assertIn((field, code), [(r["field"], r["code"]) for r in diagnosis.text_check_results(drafts[index], candidate)])
                self.assertEqual([candidate["id"]], diagnosis.review_targets(source, drafts))

    def test_one_question_skill_numbers_are_allowed_in_skill_comments_but_scores_are_not(self):
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        candidate = source["candidates"][0]
        candidate["skills"][0].update(OUTCOME_COUNTS["some"])
        drafts = self.drafts(source)
        comment = drafts[0]["skills"][0]["comment"]
        self.assertIn("일부 문항에서는", comment)
        drafts[0]["skills"][0]["comment"] = comment.replace("일부 문항에서는", "1문항에서는")
        self.assertEqual([], diagnosis.text_check_results(drafts[0], candidate))

    def test_a_skill_with_only_partial_credit_counts_as_partly_correct(self):
        # 맞힌 문항은 없지만 서술형 부분 점수가 있으면 일부만 맞힌 것(some)이다: 3문장만 받는다
        source = json.loads(json.dumps(self.process(), default=processing.json_default))
        candidate = source["candidates"][0]
        candidate["skills"][0].update(OUTCOME_COUNTS["partial"])
        for state, codes in (("some", []), ("all", [("skills[0]", "SENTENCE_COUNT")])):
            with self.subTest(state):
                drafts = self.drafts(source)
                drafts[0]["skills"][0]["comment"] = skill_comment(candidate["skills"][0], state)
                self.assertEqual(codes, [(r["field"], r["code"]) for r in diagnosis.text_check_results(drafts[0], candidate)])

    def write_rules(self, **changes):
        rules = {"rulesVersion": 3, "gradeCuts": {"Expert": 90, "Advanced": 75, "Basic": 60},
                 "weights": {"SW개발": 0.8, "AA": 0.8, "Cloud": 1}, "certificateBonus": 5, "scoreCap": 100, "retentionYears": 2}
        rules.update(changes)
        (self.directory / "contoso-rules.json").write_text(json.dumps(rules), encoding="utf-8")

    def test_rules_file_pins_version_and_overrides_grade_cuts(self):
        baseline = self.process()
        tracks = {c["track"] for c in baseline["candidates"]}
        self.write_rules(weights={track: 0.8 if track in ("SW개발", "AA") else 1 for track in tracks},
                         gradeCuts={"Expert": 95, "Advanced": 80, "Basic": 70})
        result = self.process()
        self.assertEqual(result["rulesVersion"], 3)
        self.assertIsNone(baseline["rulesVersion"])
        by_id = {c["id"]: c for c in baseline["candidates"]}
        for candidate in result["candidates"]:
            self.assertEqual(candidate["finalScore"], by_id[candidate["id"]]["finalScore"])

    def test_invalid_rules_are_rejected(self):
        self.write_rules(gradeCuts={"Expert": 70, "Advanced": 80, "Basic": 60})
        self.rejected("INVALID_RULES")

    def test_rules_that_keep_a_vibe_track_at_full_weight_are_rejected(self):
        # 바이브 대상인데 본진단 100%면 바이브가 그 위에 더해져 점수가 부풀려진다(결정기록 J66)
        tracks = {c["track"] for c in self.process()["candidates"]}
        self.write_rules(weights={track: 1 for track in tracks})
        self.rejected("VIBE_WEIGHT_NOT_REDUCED")

    def test_rules_that_reduce_a_non_vibe_track_are_rejected(self):
        # 결정기록 J69: SW(BA)를 바이브 대상에서 뺐다. 저장된 규칙에 SW(BA) 0.8처럼 비대상 직무가 100%가 아니면 바이브 없이 점수가 깎인다
        tracks = {c["track"] for c in self.process()["candidates"]}
        self.assertTrue(tracks - set(processing.DEFAULT_VIBE_TRACKS) - set(processing.LEGACY_VIBE_TRACKS), tracks)
        self.write_rules(weights={track: 0.8 for track in tracks})
        self.rejected("NON_VIBE_WEIGHT_REDUCED")

    def test_data_anomaly_becomes_a_review_reason_instead_of_aborting(self):
        self.alter("01_응시자.xlsx", "Data", "C2", 99)
        result = self.process()
        flagged = [c for c in result["candidates"] if c["review"]["required"]]
        self.assertEqual(len(flagged), 1)
        self.assertEqual(flagged[0]["review"]["reasons"][0]["code"], "TOTAL_SCORE_MISMATCH")
        self.assertFalse(result["validation"]["totalsMatch"])
        self.assertTrue(all(c["review"] == {"required": False, "reasons": []} for c in result["candidates"] if c is not flagged[0]))


if __name__ == "__main__":
    unittest.main()
