import importlib.util
import json
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

from openpyxl import load_workbook


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
CASES = json.loads((ROOT / "tests" / "fixtures" / "targetGradeCases.json").read_text(encoding="utf-8"))
LEADER_CASES = json.loads((ROOT / "tests" / "fixtures" / "leaderRuleCases.json").read_text(encoding="utf-8"))


def module(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = module("process_inputs")
diagnosis = module("validate_diagnostics")


def key_of(serial):
    return processing.person_key(f"demo.{serial}@example.com")


def sentence(*parts):
    return " ".join(parts)


# 성장 가이드(3문장)의 두 틀. 한쪽은 Target 달성을, 다른 쪽은 Target을 눈앞에 두었다고 쓴다
CLAIM_ACHIEVED = sentence(
    "이번 시험으로 확인된 현재 위치는 **Basic 등급**이며, 직급의 Target 등급을 이미 달성하셨고 그동안 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.",
    "해설 내용 중심으로 영역을 하나씩 차근차근 보완해 가신다면 다음 목표인 **Advanced 등급**에 한결 가까워지실 것으로 보입니다.",
    "이후 Expert 등급까지 성장하시면 구성원과 함께 지식을 나누며 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다.")
CLAIM_NEAR = sentence(
    "이번 시험으로 확인된 현재 위치는 **무등급**이며, 직급의 Target 등급인 Advanced 등급을 눈앞에 두고 있고 그동안 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.",
    "해설 내용 중심으로 영역을 하나씩 차근차근 보완해 가신다면 다음 목표인 **Basic 등급**에 한결 가까워지실 것으로 보입니다.",
    "이후 Expert 등급까지 성장하시면 구성원과 함께 지식을 나누며 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다.")


def basic_guide(first):
    # 현재 등급이 Basic이고 다음 목표가 Advanced인 응시자의 성장 가이드. 첫 문장만 바꿔 Target 문장을 시험한다
    return sentence(
        first,
        "해설 내용 중심으로 영역을 하나씩 차근차근 보완해 가신다면 다음 목표인 **Advanced 등급**에 한결 가까워지실 것으로 보입니다.",
        "이후 Expert 등급까지 성장하시면 구성원과 함께 지식을 나누며 팀의 기술 방향을 이끄는 중요한 역할을 맡으실 수 있을 것으로 기대됩니다.")


# 2027-1 07-003: 이미 달성한 응시자인데 「Target 등급인 Advanced」를 눈앞에 두었다고 쓴 성장 가이드. 달성 쪽은 「달성하지 못했다」는 말만 점검해서 자동 통과였다
CLAIM_OTHER_GRADE_AS_TARGET = basic_guide("이번 시험으로 확인된 현재 위치는 **Basic 등급**이며, 직급의 Target 등급인 Advanced 등급을 눈앞에 두고 계시고 그동안 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.")
CLAIM_TARGET_NEAR = basic_guide("이번 시험으로 확인된 현재 위치는 **Basic 등급**이며, 직급의 Target 등급을 눈앞에 두고 계시고 그동안 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.")
# 「눈앞」이 Target이 아니라 다음 목표 등급에 붙은 멀쩡한 문장(쉼표 없이 25자 안에 Target과 「눈앞」이 함께 있다)
CLAIM_ACHIEVED_THEN_NEXT_NEAR = basic_guide("이번 시험으로 확인된 현재 위치는 **Basic 등급**이며, 직급의 Target 등급을 달성하셨고 Advanced 등급을 눈앞에 두고 계시며 그동안 쌓아 오신 노력이 눈에 띄는 결과로 이어지고 있습니다.")


def target_mismatches(candidate, summary):
    draft = {"employeeId": candidate["id"], "summary": summary, "strengths": [], "weaknesses": [], "skills": []}
    return [r["message"] for r in diagnosis.text_check_results(draft, candidate) if r["code"] == "TARGET_MISMATCH"]


class TargetRuleTests(unittest.TestCase):
    def test_target_grade_follows_the_shared_rank_cases(self):
        self.assertGreaterEqual(len(CASES["targetCases"]), 20)
        for case in CASES["targetCases"]:
            with self.subTest(case["name"]):
                leader = processing.leader_flag(case["leader"])
                self.assertEqual(case["target"], processing.target_grade(case["rank"], leader))

    def test_leader_follows_career_path_like_case_judging(self):
        # 앱 tests/leaderRule.test.ts와 같은 사례. 경력경로 Manager + 리더여부 N + Specialist면 Target Advanced (요청서 1-1 A3)
        self.assertGreaterEqual(len(LEADER_CASES["cases"]), 8)
        for case in LEADER_CASES["cases"]:
            with self.subTest(case["name"]):
                leader = processing.leader_of_row(dict(case["row"]))
                self.assertEqual(case["leader"], leader)
                self.assertEqual(case["target"], processing.target_grade(case["row"]["직급"], leader))

    def test_target_achieved_follows_the_shared_grade_order(self):
        for case in CASES["achievedCases"]:
            with self.subTest(f"{case['grade']} / {case['target']}"):
                self.assertEqual(case["achieved"], processing.target_achieved(case["grade"], case["target"]))

    def test_every_grade_name_the_pipeline_can_produce_is_ordered(self):
        self.assertEqual(("무등급", "Basic", "Advanced", "Expert"), processing.GRADE_ORDER)


class TargetPipelineTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name)
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-normal.zip") as archive:
            archive.extractall(self.directory)

    def process(self):
        result = processing.process(self.directory, "2030-1", "test-run")
        return json.loads(json.dumps(result, default=processing.json_default))

    def set_hr(self, ranks, leaders=None):
        path = self.directory / "04_GHR인사.xlsx"
        book = load_workbook(path)
        sheet = book["Data"]
        if leaders:
            sheet["E1"] = "리더여부"
        for row in range(2, sheet.max_row + 1):
            email = str(sheet.cell(row=row, column=1).value)
            for serial, rank in ranks.items():
                if email == f"demo.{serial}@example.com":
                    sheet.cell(row=row, column=4, value=rank)
            for serial, leader in (leaders or {}).items():
                if email == f"demo.{serial}@example.com":
                    sheet.cell(row=row, column=5, value=leader)
        book.save(path)
        book.close()

    def by_serial(self, result):
        return {serial: next(c for c in result["candidates"] if c["id"] == key_of(serial))
                for serial in (f"900000{n:02d}" for n in range(1, 11))}

    def test_every_candidate_carries_the_target_fields(self):
        result = self.process()
        for candidate in result["candidates"]:
            self.assertEqual("Basic", candidate["targetGrade"])
            self.assertIs(candidate["finalGrade"] != "무등급", candidate["targetAchieved"])

    def test_target_follows_rank_and_leader_flag_from_the_hr_file(self):
        # 90000001 무등급(55) · 90000003 Basic(60.0 경계) · 90000007 Basic(60) · 90000008 Advanced(76) · 90000010 Advanced(75 경계)
        self.set_hr({"90000001": "Professional", "90000003": "Professional", "90000008": "KGP", "90000010": " professional "},
                    {"90000007": "y", "90000002": "N"})
        people = self.by_serial(self.process())
        expected = {
            "90000001": ("Advanced", False),  # Professional인데 무등급 — 다음 등급(Basic)보다 Target이 높다
            "90000002": ("Basic", True),      # Specialist · 리더 아님 · Expert
            "90000003": ("Advanced", False),  # Professional · Basic 60.0 — 01-004와 같은 경우
            "90000007": ("Advanced", False),  # 리더(소문자 y)
            "90000008": ("Advanced", True),   # 내부 코드 KGP
            "90000010": ("Advanced", True),   # 공백이 붙은 professional · 75.0 경계
        }
        for serial, (target, achieved) in expected.items():
            with self.subTest(serial):
                self.assertEqual((target, achieved), (people[serial]["targetGrade"], people[serial]["targetAchieved"]))
        self.assertEqual({"90000003": "Basic", "90000007": "Basic", "90000008": "Advanced", "90000010": "Advanced"},
                         {serial: people[serial]["finalGrade"] for serial in ("90000003", "90000007", "90000008", "90000010")})

    def test_the_validator_reads_the_pipeline_target_to_catch_the_01_004_sentence(self):
        self.set_hr({"90000003": "Professional", "90000001": "Professional"})
        people = self.by_serial(self.process())

        basic_60 = people["90000003"]
        self.assertEqual(("Basic", "Advanced", "Advanced", False), (basic_60["finalGrade"], basic_60["nextGradeName"], basic_60["targetGrade"], basic_60["targetAchieved"]))
        self.assertEqual(1, len(target_mismatches(basic_60, CLAIM_ACHIEVED)))
        self.assertEqual(0, len(target_mismatches(basic_60, CLAIM_NEAR)))  # Target이 바로 다음 등급이면 「눈앞」은 맞는 말이다
        ungraded = people["90000001"]
        self.assertEqual(("무등급", "Basic", "Advanced", False), (ungraded["finalGrade"], ungraded["nextGradeName"], ungraded["targetGrade"], ungraded["targetAchieved"]))
        self.assertEqual(1, len(target_mismatches(ungraded, CLAIM_NEAR)))  # Target이 다음 등급보다 높으면 「눈앞」은 과장이다

    def test_the_validator_catches_the_07_003_sentence_for_a_candidate_who_met_the_target(self):
        # 기본 인사 파일에서는 모두 Target이 Basic이라, Basic 60.0 경계인 90000003은 Target을 이미 달성했다
        basic_60 = self.by_serial(self.process())["90000003"]
        self.assertEqual(("Basic", "Advanced", "Basic", True), (basic_60["finalGrade"], basic_60["nextGradeName"], basic_60["targetGrade"], basic_60["targetAchieved"]))
        self.assertEqual(["직급 Target 등급(Basic)과 다른 등급(Advanced)을 Target 등급이라고 썼습니다."], target_mismatches(basic_60, CLAIM_OTHER_GRADE_AS_TARGET))
        self.assertEqual(["직급 Target 등급(Basic)을 이미 달성했는데 「눈앞」이라고 썼습니다."], target_mismatches(basic_60, CLAIM_TARGET_NEAR))
        self.assertEqual([], target_mismatches(basic_60, CLAIM_ACHIEVED))
        self.assertEqual([], target_mismatches(basic_60, CLAIM_ACHIEVED_THEN_NEXT_NEAR))


if __name__ == "__main__":
    unittest.main()
