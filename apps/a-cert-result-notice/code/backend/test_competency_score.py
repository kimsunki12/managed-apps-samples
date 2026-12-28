"""기술전문성 최종 반영 점수의 공통 사례 (Contoso 최종 요청서 1-2 점수표 · 멀티스킬 가점, 1-1 C표).

앱 시험(tests/competencyScore.test.ts)과 같은 사례 파일을 읽는다. 처리 쪽(process_inputs.py)에는 점수 계산이 없고
직급 Target 규칙(leader_of_row · target_grade · target_achieved)만 있으므로, 그 규칙이 사례의 Target과 맞는지 보고
사례 파일의 점수표 · Case별 반영 규칙으로 점수를 다시 계산해 기대값과 같은지 확인한다. 값은 모두 가상이다.
"""
import importlib.util
import json
import sys
import unittest
from pathlib import Path


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
DATA = json.loads((ROOT / "tests" / "fixtures" / "competencyScoreCases.json").read_text(encoding="utf-8"))


def module(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / f"{name}.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = module("process_inputs")
MAX_POINTS = 5
NO_REFLECTION = {"C", "D1", None}


def facts_of(case):
    return {**DATA["defaults"], **case["facts"]}


def grade_or_none(value):
    """25년 등급 칸. 빈 칸 · #N/A는 무등급이다 (1-1 C표 「없으면 무등급」)."""
    value = (value or "").strip()
    return "무등급" if value in ("", "#N/A") else value


def leader_of(facts):
    """처리 단계의 리더 규칙(leader_of_row: 판정 재료가 있으면 경력경로 Manager)을 사례 값으로 부른다."""
    leader_column = {True: "Y", False: "N"}.get(facts["leaderFlag"], "")
    return processing.leader_of_row({"경력경로": facts["careerPath"], "주직무신청여부": facts["mainJobApplied"], "리더여부": leader_column})


def group_of(leader, target):
    return "leader" if leader == "Y" else "professional" if target == "Advanced" else "junior"


def reflected_of(code, facts):
    """Case별 반영 등급 · 연도 (1-1 C표). A · E는 25 · 26년 중 높은 등급(같으면 26년. E는 J116, Contoso 12/4부터), B 계열 · D2는 25년 등급."""
    year = DATA["year"]
    grade25 = grade_or_none(facts["grade25"])
    if code in NO_REFLECTION:
        return None, None
    if code in ("A", "E"):
        order = processing.GRADE_ORDER
        grade26 = facts["grade26"] or "무등급"
        return (grade26, year) if order.index(grade26) >= order.index(grade25) else (grade25, year - 1)
    return grade25, year - 1


def score_of(code, grade, group):
    if grade is None:
        return None
    row = next(r for r in DATA["scoreTable"][group] if r["grade"] == grade)
    multiskill = code == "B1-1" and row["multiskill"] is not None
    points = min(MAX_POINTS, row["multiskill"]) if multiskill else row["base"]
    scale = DATA["scale"]
    return {
        "basePoints": row["base"], "baseLevel": scale[row["base"] - 1], "multiskill": multiskill,
        "bonusPoints": points - row["base"], "capped": multiskill and points == row["base"],
        "points": points, "level": scale[points - 1], "weightPct": DATA["weightPct"][group],
    }


def all_cases():
    return DATA["examples"] + DATA["cases"]


class CompetencyScoreCaseTests(unittest.TestCase):
    def test_score_table_matches_the_request_sheet(self):
        # 요청서 1-2 A표. 멀티스킬 열은 Target 달성 등급에만 있고 최대 5점이다
        self.assertEqual(["미흡", "개선필요", "양호", "우수", "탁월"], DATA["scale"])
        self.assertEqual({"junior": 16, "professional": 16, "leader": 10}, DATA["weightPct"])
        for group, rows in DATA["scoreTable"].items():
            target = "Advanced" if group != "junior" else "Basic"
            self.assertEqual(list(processing.GRADE_ORDER), [r["grade"] for r in rows])
            for r in rows:
                with self.subTest(f"{group} {r['grade']}"):
                    achieved = processing.target_achieved(r["grade"], target)
                    self.assertEqual(achieved, r["multiskill"] is not None)
                    if achieved:
                        self.assertEqual(min(MAX_POINTS, r["base"] + 1), r["multiskill"])

    def test_target_rule_of_the_pipeline_matches_every_case(self):
        for case in all_cases():
            with self.subTest(case["name"]):
                facts = facts_of(case)
                expected = case["expected"]
                leader = leader_of(facts)
                target = processing.target_grade(facts["rank"], leader)
                self.assertEqual(expected["targetGrade"], target)
                self.assertEqual(expected["target25Achieved"], processing.target_achieved(grade_or_none(facts["grade25"]), target))
                self.assertEqual(expected["rankGroup"], group_of(leader, target))

    def test_reflected_grade_and_score_follow_the_case_rules(self):
        for case in all_cases():
            with self.subTest(case["name"]):
                facts = facts_of(case)
                expected = case["expected"]
                grade, year = reflected_of(expected["caseCode"], facts)
                self.assertEqual((expected["reflectedGrade"], expected["reflectedYear"]), (grade, year))
                self.assertEqual(expected["score"], score_of(expected["caseCode"], grade, expected["rankGroup"]))

    def test_the_five_request_examples_end_at_the_final_score_in_the_sheet(self):
        self.assertEqual(5, len(DATA["examples"]))
        for case in DATA["examples"]:
            with self.subTest(case["name"]):
                score = case["expected"]["score"]
                self.assertEqual(case["request"]["final"], f"{score['points']}점 ({score['level']})")

    def test_every_case_code_has_a_case(self):
        codes = {case["expected"]["caseCode"] for case in DATA["cases"]}
        self.assertEqual({"A", "B1-1", "B1-2", "B2", "E", "D2", "C", "D1", None}, codes)


if __name__ == "__main__":
    unittest.main()
