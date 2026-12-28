"""미응시자(체크리스트 1-2 · 8-5, 약속 F)의 시험.

applications 파일의 선택 시트 NotApplied(26년 신청 X)와, 신청정보에는 있으나 응시 결과가 없는 신청자(NO_RESULT)를 normalized.json의
선택 키 notTaken으로 내보내고 안내는 선택 키 warnings로 낸다. 두 키는 비어 있지 않을 때만 쓰므로, 신청자가 모두 응시했고
NotApplied도 없는 입력의 출력은 이전과 같다(verify_artifacts의 저장본 비교가 옛 저장본과 맞아야 한다). validation은 바꾸지 않는다.
"""

import copy
import json
import random
import sys
import tempfile
import unittest
from datetime import date
from pathlib import Path

from openpyxl import load_workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND))
sys.path.insert(0, str(BACKEND.parent / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"))

import result_payloads
import test_convert_real_inputs as legacy
import test_result_payloads as payloads
import test_score_parity as parity
import test_spare_questions as spare
import validate_diagnostics
import verify_artifacts

processing = parity.processing
split_points = parity.split_points
# 미응시자 기능 이전의 출력 키. 이 키 집합이 그대로여야 옛 저장본과 같은 JSON이다
PLAIN_KEYS = {"schemaVersion", "batchKey", "runId", "inputHash", "criteriaVersion", "demoOnly", "rulesVersion", "completedStep",
              "status", "manifest", "validation", "questions", "responses", "candidates", "diagnosticEvidence"}
NOT_TAKEN_KEYS = {"email", "name", "dept", "rank", "track", "leader", "reason"}


class NotTakenBatch(parity.Batch):
    """Batch에 applications의 NotApplied 시트(선택)와 인사의 리더여부 열(선택)을 더한 가상 원본 한 세트."""

    HEADER = ["이메일", "성명", "부서", "직급", "직무분야", "리더여부"]

    def __init__(self, places=2, **settings):
        super().__init__(places, **settings)
        self.not_applied = None  # None이면 시트를 만들지 않는다
        self.header = self.HEADER
        self.registered = "actual"  # "actual": 실제 행 수로 ExpectedRows에 등재 · None: 등재하지 않음 · 숫자: 시트가 없어도 그 값으로 등재
        self.leaders = None  # None이면 인사에 리더여부 열을 만들지 않는다. {이메일: 값}이면 만든다

    def write(self, directory):
        super().write(directory)
        directory = Path(directory)
        if self.leaders is not None:
            hr = [[*parity.HEADERS["hr"], "리더여부"], *[[*row, self.leaders.get(row[0])] for row in self.rows["hr"]]]
            parity.write_workbook(directory / "hr.xlsx", "hr", {"Data": hr}, self.year)
        if self.not_applied is not None:
            parity.write_workbook(directory / "applications.xlsx", "applications", {
                "Data": [parity.HEADERS["applications"], *self.rows["applications"]],
                "NotApplied": [self.header, *self.not_applied]}, self.year)
        count = (None if self.not_applied is None else len(self.not_applied)) if self.registered == "actual" else self.registered
        if count is not None:
            path = directory / "criteria.xlsx"
            book = load_workbook(path)
            book["ExpectedRows"].append(["applications", "NotApplied", count])
            book.save(path)
            book.close()

    def run(self, run_id="test-run"):
        with tempfile.TemporaryDirectory() as temp:
            self.write(temp)
            return parity.exported(processing.process(Path(temp), f"{self.year}-1", run_id))


def batch_of(**settings):
    """Cloud 직무 한 개에 응시자 두 명. 미응시자도 경고도 없는 입력이다."""
    batch = NotTakenBatch(2, **settings).track("Cloud")
    batch.person("a@example.com", "Cloud", split_points("80"))
    batch.person("b@example.com", "Cloud", split_points("60"))
    return batch


def applicant_without_result(batch, email, track="Cloud", name="결과 없는 신청자", dept="가상조직", rank="Specialist"):
    """신청정보 · 인사에는 있으나 응시자 · 문항 성적 행이 없는 신청자(Monito 결과 없음)."""
    batch.rows["hr"].append([email, name, dept, rank])
    batch.rows["applications"].append([email, track, batch.year, 1])
    return email


def na(email, name, dept=None, rank=None, track=None, leader=None):
    """NotApplied 시트의 한 행(열 순서는 NotTakenBatch.HEADER)."""
    return [email, name, dept, rank, track, leader]


def pairs(result):
    return [(item["code"], item["count"]) for item in result.get("warnings", [])]


def scores_of(result):
    """미응시자 때문에 달라질 수 있는 키(파일 바이트에 따른 manifest · inputHash, 안내, 미응시자)를 뺀 결과 전부"""
    return {key: value for key, value in result.items() if key not in ("manifest", "inputHash", "warnings", "notTaken")}


def rejected(case, batch, code):
    with case.assertRaises(processing.InputError) as caught:
        batch.run()
    case.assertEqual(code, caught.exception.code)
    return caught.exception


class NotTakenExportTests(unittest.TestCase):
    def test_both_kinds_are_exported_in_order_with_the_seven_keys(self):
        batch = batch_of()
        batch.leaders = {"c@example.com": " y "}
        applicant_without_result(batch, "c@example.com", name="결과 없는 신청자", dept="C부서", rank="Lead")
        batch.not_applied = [na(" New.Hire@Example.COM ", " 미신청자 ", "N부서", "Specialist", "Cloud", "y"),
                             na("z@example.com", "이름만 있음", leader="예")]
        result = batch.run()
        # 신청 X(NOT_APPLIED)가 시트 순서로 먼저, 신청 O에 결과 없음(NO_RESULT)이 그 뒤에 온다
        self.assertEqual([
            {"email": "new.hire@example.com", "name": "미신청자", "dept": "N부서", "rank": "Specialist", "track": "Cloud", "leader": "Y",
             "reason": "NOT_APPLIED"},
            {"email": "z@example.com", "name": "이름만 있음", "dept": "", "rank": "", "track": "", "leader": "", "reason": "NOT_APPLIED"},
            {"email": "c@example.com", "name": "결과 없는 신청자", "dept": "C부서", "rank": "Lead", "track": "Cloud", "leader": "Y",
             "reason": "NO_RESULT"},
        ], result["notTaken"])
        self.assertTrue(all(set(entry) == NOT_TAKEN_KEYS for entry in result["notTaken"]))
        self.assertEqual(["a@example.com", "b@example.com"], [candidate["email"] for candidate in result["candidates"]])
        self.assertEqual([("APPLICANT_WITHOUT_RESULT", 1)], pairs(result))
        self.assertTrue(all(item["message"] for item in result["warnings"]))
        self.assertEqual("awaiting-diagnosis", result["status"], "안내는 status를 바꾸지 않는다")
        self.assertEqual({"employeeUnmatched": 0, "questionUnmatched": 0, "rowCountsMatch": True, "totalsMatch": True}, result["validation"],
                         "validation은 건드리지 않는다")

    def test_a_not_applied_row_that_also_applied_or_took_the_exam_is_dropped_with_a_warning(self):
        batch = batch_of()
        applicant_without_result(batch, "c@example.com")
        batch.not_applied = [na("a@example.com", "응시자와 겹침"), na("C@Example.com", "신청자와 겹침"), na("n@example.com", "진짜 미신청")]
        result = batch.run()
        self.assertEqual([("n@example.com", "NOT_APPLIED"), ("c@example.com", "NO_RESULT")],
                         [(entry["email"], entry["reason"]) for entry in result["notTaken"]])
        self.assertEqual([("APPLICANT_WITHOUT_RESULT", 1), ("NOT_APPLIED_OVERLAP", 2)], pairs(result))

    def test_non_takers_do_not_change_any_score(self):
        plain = batch_of().run()
        batch = batch_of()
        applicant_without_result(batch, "c@example.com")
        batch.not_applied = [na("n@example.com", "미신청")]
        with_non_takers = batch.run()
        self.assertIn("notTaken", with_non_takers)
        self.assertEqual(scores_of(plain), scores_of(with_non_takers))

    def test_applicants_are_the_participants_plus_the_no_result_entries(self):
        rng = random.Random(20261030)
        for trial in range(8):
            took, missed, outside = rng.randint(1, 5), rng.randint(0, 3), rng.randint(0, 3)
            batch = NotTakenBatch(2).track("Cloud")
            takers = [batch.person(f"t{n}@example.com", "Cloud", split_points(str(rng.randint(0, 100)))) for n in range(took)]
            ghosts = [applicant_without_result(batch, f"g{n}@example.com") for n in range(missed)]
            outsiders = [f"o{n}@example.com" for n in range(outside)] if trial % 2 else []
            batch.not_applied = [na(email, f"미신청 {email}") for email in outsiders] if trial % 2 else None
            with self.subTest(trial=trial, took=took, missed=missed, outsiders=len(outsiders)):
                result = batch.run()
                listed = result.get("notTaken", [])
                candidates = [candidate["email"] for candidate in result["candidates"]]
                no_result = [entry["email"] for entry in listed if entry["reason"] == "NO_RESULT"]
                not_applied = [entry["email"] for entry in listed if entry["reason"] == "NOT_APPLIED"]
                self.assertEqual(sorted(takers), sorted(candidates))
                self.assertEqual(sorted(ghosts), sorted(no_result))
                self.assertEqual(sorted(outsiders), sorted(not_applied))
                self.assertEqual(took + missed, len(candidates) + len(no_result), "신청자 = 응시자 + NO_RESULT")
                self.assertEqual(len(listed), len({entry["email"] for entry in listed}), "한 사람이 두 번 나오지 않는다")
                self.assertFalse({entry["email"] for entry in listed} & set(candidates), "응시자는 미응시자에 없다")
                self.assertEqual([("APPLICANT_WITHOUT_RESULT", missed)] if missed else [], pairs(result))
                self.assertEqual(bool(missed or outsiders), "notTaken" in result)

    def test_leader_comes_from_the_hr_column_and_only_y_or_n_count(self):
        values = {"g1@example.com": "Y", "g2@example.com": "n", "g3@example.com": None, "g4@example.com": "리더", "g5@example.com": " N "}
        batch = batch_of()
        batch.leaders = dict(values)
        for email in values:
            applicant_without_result(batch, email)
        leaders = {entry["email"]: entry["leader"] for entry in batch.run()["notTaken"]}
        self.assertEqual({"g1@example.com": "Y", "g2@example.com": "N", "g3@example.com": "", "g4@example.com": "", "g5@example.com": "N"}, leaders)

    def test_an_hr_file_without_the_leader_column_gives_empty_leaders(self):
        batch = batch_of()
        applicant_without_result(batch, "g@example.com")
        batch.not_applied = [na("n@example.com", "미신청")]
        self.assertEqual(["", ""], [entry["leader"] for entry in batch.run()["notTaken"]])

    def test_a_not_applied_row_may_name_an_unknown_or_blank_track(self):
        batch = batch_of()
        batch.not_applied = [na("x@example.com", "엑스", track="기준표에 없는 직무"), na("y@example.com", "와이")]
        self.assertEqual(["기준표에 없는 직무", ""], [entry["track"] for entry in batch.run()["notTaken"]])


class NotAppliedSheetTests(unittest.TestCase):
    def test_only_the_two_required_columns_are_needed(self):
        batch = batch_of()
        batch.header = ["이메일", "성명"]
        batch.not_applied = [["x@example.com", "엑스"]]
        self.assertEqual([{"email": "x@example.com", "name": "엑스", "dept": "", "rank": "", "track": "", "leader": "", "reason": "NOT_APPLIED"}],
                         batch.run()["notTaken"])

    def test_a_missing_required_column_is_rejected(self):
        batch = batch_of()
        batch.header = ["이메일", "부서"]
        batch.not_applied = [["x@example.com", "예시팀"]]
        rejected(self, batch, "MISSING_COLUMN")

    def test_a_blank_name_or_email_is_rejected(self):
        for label, row in (("성명이 비어 있음", na("x@example.com", None)), ("성명이 공백뿐", na("x@example.com", "  ")),
                           ("이메일이 비어 있음", na(None, "엑스"))):
            with self.subTest(label=label):
                batch = batch_of()
                batch.not_applied = [row]
                rejected(self, batch, "MISSING_VALUE")

    def test_a_duplicate_email_is_rejected_after_normalizing(self):
        batch = batch_of()
        batch.not_applied = [na("dup@example.com", "하나"), na(" DUP@Example.com ", "둘")]
        rejected(self, batch, "DUPLICATE_OR_EMPTY_KEY")

    def test_an_empty_registered_sheet_adds_no_key(self):
        batch = batch_of()
        batch.not_applied = []
        result = batch.run()
        self.assertEqual(PLAIN_KEYS, set(result))

    def test_the_row_count_must_match_the_registered_count(self):
        batch = batch_of()
        batch.not_applied = [na("x@example.com", "엑스")]
        batch.registered = 5
        rejected(self, batch, "ROW_COUNT_MISMATCH")

    def test_a_registered_sheet_that_the_file_lacks_is_rejected(self):
        batch = batch_of()
        batch.registered = 1
        rejected(self, batch, "MISSING_SOURCE")

    def test_a_registered_sheet_has_no_notice(self):
        batch = batch_of()
        batch.not_applied = [na("x@example.com", "엑스")]
        self.assertEqual([], pairs(batch.run()))

    def test_an_unregistered_sheet_is_still_read_and_noted(self):
        batch = batch_of()
        batch.not_applied = [na("x@example.com", "엑스"), na("y@example.com", "와이")]
        batch.registered = None
        result = batch.run()
        self.assertEqual(["x@example.com", "y@example.com"], [entry["email"] for entry in result["notTaken"]])
        self.assertEqual([("NOT_APPLIED_UNREGISTERED", 1)], pairs(result))
        self.assertIn("ExpectedRows", result["warnings"][0]["message"])


class TrackWithoutParticipantsTests(unittest.TestCase):
    def test_idle_tracks_are_named_and_counted(self):
        batch = NotTakenBatch(2).track("Cloud").track("AA", "0.8", True).track("PM")
        batch.person("a@example.com", "Cloud", split_points("80"))
        result = batch.run()
        self.assertEqual([("TRACK_WITHOUT_PARTICIPANTS", 2)], pairs(result))
        message = result["warnings"][0]["message"]
        self.assertIn("「AA」", message)
        self.assertIn("「PM」", message)
        self.assertNotIn("「Cloud」", message)
        self.assertNotIn("notTaken", result)
        self.assertEqual("awaiting-diagnosis", result["status"])

    def test_a_track_whose_applicants_all_missed_the_exam_is_reported_with_the_no_result_notice(self):
        batch = NotTakenBatch(2).track("Cloud").track("PM")
        batch.person("a@example.com", "Cloud", split_points("80"))
        applicant_without_result(batch, "g@example.com", track="PM")
        result = batch.run()
        self.assertEqual([("APPLICANT_WITHOUT_RESULT", 1), ("TRACK_WITHOUT_PARTICIPANTS", 1)], pairs(result))
        self.assertEqual([("g@example.com", "PM", "NO_RESULT")], [(entry["email"], entry["track"], entry["reason"]) for entry in result["notTaken"]])


class PlainInputTests(unittest.TestCase):
    def test_a_plain_batch_has_exactly_the_old_key_set(self):
        result = batch_of().run()
        self.assertEqual(PLAIN_KEYS, set(result))
        self.assertEqual([], pairs(result))


class MockInputTests(spare.MockCase):
    """내려받아 풀어 둔 목업 입력(contoso-2030-normal.zip)에 미응시자를 더해 본다."""

    HR, APPLICATIONS = "04_GHR인사.xlsx", "05_신청정보_과거성적.xlsx"

    def add_not_applied(self, rows):
        def add(book):
            sheet = book.create_sheet("NotApplied")
            for row in [NotTakenBatch.HEADER, *rows]:
                sheet.append(row)

        def register(book):
            book["ExpectedRows"].append(["applications", "NotApplied", len(rows)])
        self.edit(self.APPLICATIONS, add)
        self.edit(spare.CRITERIA, register)

    def test_the_mock_input_has_exactly_the_old_key_set(self):
        self.assertEqual(PLAIN_KEYS, set(self.baseline()))

    def test_a_sheet_and_an_applicant_without_a_result_add_only_the_new_keys(self):
        baseline = self.baseline()
        taker = baseline["candidates"][0]["email"]
        self.append_rows(self.HR, "hr", [["ghost@example.com", "결과 없음", "예시팀", "Specialist"]])
        self.append_rows(self.APPLICATIONS, "applications", [["ghost@example.com", "Cloud", 2030, 1]])
        self.add_not_applied([na("late@example.com", "늦은 신청", "예시팀", "Lead", "AA", "Y"), na(taker, "응시자와 겹침")])
        result = self.process()
        self.assertEqual(scores_of(baseline), scores_of(result))
        self.assertEqual([("late@example.com", "NOT_APPLIED"), ("ghost@example.com", "NO_RESULT")],
                         [(entry["email"], entry["reason"]) for entry in result["notTaken"]])
        self.assertEqual({"email": "ghost@example.com", "name": "결과 없음", "dept": "예시팀", "rank": "Specialist", "track": "Cloud", "leader": "",
                          "reason": "NO_RESULT"}, result["notTaken"][1])
        self.assertEqual([("APPLICANT_WITHOUT_RESULT", 1), ("NOT_APPLIED_OVERLAP", 1)], pairs(result))


class ConverterOutputTests(unittest.TestCase):
    """변환기가 만든 입력 폴더를 받은 채점 스크립트로 처리한다. 신청은 했으나 응시를 마치지 못한 사람은 NO_RESULT로 내보낸다."""

    PEOPLE = [
        legacy.person("done.one@example.com", "SW(BA)", exam=(12, 20), vibe_answer="O", vibe_score=15),
        legacy.person("done.two@example.com", "SW(BA)", exam=(10, 10), vibe_answer="O", vibe_score=17),
        legacy.person("unfinished@example.com", "SW(BA)", vibe_answer="O", vibe_score=18, unfinished=True),
        legacy.person("pm.one@example.com", "PM", exam=(12, 10)),
        legacy.person("pm.two@example.com", "PM", exam=(16, 20)),
    ]

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        converted = legacy.convert_all(Path(temp.name), cls.PEOPLE, vibe_tracks={"SW(BA)"}, history_date=date(2025, 10, 1))
        cls.results = {track: legacy.processing.process(outdir, "2026-1", "test") for track, (_, outdir) in converted.items()}

    def test_an_unfinished_applicant_is_reported_as_no_result(self):
        result = self.results["SW(BA)"]
        self.assertEqual(["done.one@example.com", "done.two@example.com"], sorted(candidate["email"] for candidate in result["candidates"]))
        self.assertEqual([{"email": "unfinished@example.com", "name": "예시 unfinished", "dept": "예시부서", "rank": "Professional",
                           "track": "SW(BA)", "leader": "N", "reason": "NO_RESULT"}], result["notTaken"])
        self.assertEqual([("APPLICANT_WITHOUT_RESULT", 1)], pairs(result))

    def test_a_track_where_everyone_took_the_exam_has_exactly_the_old_key_set(self):
        self.assertEqual(PLAIN_KEYS, set(self.results["PM"]))


class DownstreamTests(unittest.TestCase):
    """notTaken · warnings는 스킬의 나머지 스크립트(SharePoint 행 만들기 · 저장본 비교)가 읽지 않는 선택 키다."""

    def test_result_rows_follow_the_candidates_only(self):
        batch = batch_of()
        applicant_without_result(batch, "c@example.com")
        batch.not_applied = [na("n@example.com", "미신청")]
        result = batch.run("44b11367-fc65-4272-858e-f33621f59098")
        self.assertEqual({"notTaken", "warnings"}, set(result) - PLAIN_KEYS)
        rows = result_payloads.result_rows(result)
        self.assertEqual(["a@example.com", "b@example.com"], sorted(json.loads(row["CandidateJSON"])["email"] for row in rows))
        self.assertEqual(2, result_payloads.verify_stored(result, rows))
        responses = result_payloads.response_rows(result)
        self.assertEqual(len(result["responses"]), len(responses))
        self.assertEqual(len(responses), result_payloads.verify_stored_responses(result, responses))
        self.assertTrue(result_payloads.same_json(result, json.loads(json.dumps(result))))

    def test_validation_and_the_stored_copy_check_carry_both_keys_through(self):
        fixture = payloads.ResultPayloadTests()
        fixture.setUp()
        normalized, drafts = fixture.normalized, fixture.drafts
        normalized["notTaken"] = [{"email": "n@example.com", "name": "미신청", "dept": "", "rank": "", "track": "", "leader": "", "reason": "NOT_APPLIED"}]
        normalized["warnings"] = [{"code": "APPLICANT_WITHOUT_RESULT", "message": "응시 결과가 없는 신청자가 있습니다.", "count": 1}]
        run, batch = normalized["runId"], normalized["batchKey"]
        receipt = verify_artifacts.verify(normalized, drafts, copy.deepcopy(normalized), copy.deepcopy(drafts), run, batch)
        self.assertEqual(3, receipt["Step"])
        validated = validate_diagnostics.validate(normalized, drafts)
        self.assertEqual((normalized["notTaken"], normalized["warnings"]), (validated["notTaken"], validated["warnings"]))
        for key in ("notTaken", "warnings"):
            stored = copy.deepcopy(normalized)
            del stored[key]
            with self.assertRaisesRegex(ValueError, "differ"):
                verify_artifacts.verify(normalized, drafts, stored, copy.deepcopy(drafts), run, batch)


if __name__ == "__main__":
    unittest.main()
