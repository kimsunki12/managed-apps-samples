"""진단 문장 점검(validate_diagnostics): 공용 픽스처 판정, 검수 대상 선별, 표준 출력 요약.

tests/diagnosisText.test.ts도 같은 tests/fixtures/diagnosisTextCases.json을 읽어 reviewPolicy.ts가 같은 결과를 내는지 본다.
"""

import contextlib
import copy
import importlib.util
import io
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPT = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts" / "validate_diagnostics.py"
SKILL_MD = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "SKILL.md"
RULES_MD = ROOT / "docs" / "진단문장_규칙.md"
spec = importlib.util.spec_from_file_location("validate_diagnostics", SCRIPT)
diagnosis = importlib.util.module_from_spec(spec)
spec.loader.exec_module(diagnosis)

DATA = json.loads((ROOT / "tests" / "fixtures" / "diagnosisTextCases.json").read_text(encoding="utf-8"))
ALL_CODES = {"EMPTY", "ITEM_COUNT", "SENTENCE_COUNT", "LENGTH_RANGE", "FORBIDDEN_WORD", "FORBIDDEN_NUMBER",
             "GRADE_MARKUP", "BEYOND_EXPERT", "COMPARISON", "INTERPRETATION", "FORBIDDEN_CONTENT", "TARGET_MISMATCH",
             "UNDETERMINED", "HIGHLIGHT_SKILL", "HIGHLIGHT_CONFLICT", "HIGHLIGHT_OVERPRAISE", "HIGHLIGHT_NO_EVIDENCE"}
CLEAN = next(case["diagnostic"] for case in DATA["diagnosticCases"] if case["id"] == "diagnostic_clean_advanced")
NO_CURRENT_GRADE_MARK = ("**Advanced 등급**", "Advanced 등급")


def build(value):
    """픽스처의 문장 값(문자열·@참조·base+replace·parts)을 실제 문장으로 푼다. tests/diagnosisText.test.ts와 같은 규칙."""
    if value is None:
        return None
    if isinstance(value, str):
        return DATA["texts"][value[1:]] if value.startswith("@") else value
    if "parts" in value:
        return "".join(part if isinstance(part, str) else part["repeat"][0] * part["repeat"][1] for part in value["parts"])
    text = DATA["texts"][value["base"]]
    for before, after in value["replace"]:
        if before not in text:
            raise AssertionError(f"치환 대상이 없습니다: {before!r}")
        text = text.replace(before, after, 1)
    return text


def diagnostic_of(raw):
    return {"summary": build(raw["summary"]),
            "strengths": [build(item) for item in raw["strengths"]],
            "weaknesses": [build(item) for item in raw["weaknesses"]],
            "skills": [{**skill, "comment": build(skill["comment"])} for skill in raw["skills"]]}


def person(employee_id, name="advanced"):
    return {"id": employee_id, **copy.deepcopy(DATA["candidates"][name])}


def normalized_of(people):
    return {"completedStep": 3, "runId": "test-run", "candidates": people,
            "diagnosticEvidence": [{"employeeId": p["id"], "skill": s["title"], "questions": [{"questionKey": f"{p['id']}|{s['title']}"}]}
                                   for p in people for s in p["skills"]]}


def draft_of(employee_id):
    diagnostic = diagnostic_of(CLEAN)
    for skill in diagnostic["skills"]:
        skill["evidenceQuestionKeys"] = [f"{employee_id}|{skill['title']}"]
    return {"employeeId": employee_id, **diagnostic}


def pairs(results):
    return [(item["field"], item["code"]) for item in results]


class FixtureParityTests(unittest.TestCase):
    def test_case_ids_are_unique(self):
        ids = [case["id"] for key in ("countCases", "fieldCases", "diagnosticCases", "outcomeCases") for case in DATA[key]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_every_flag_code_has_a_fixture_case(self):
        used = {code for case in DATA["fieldCases"] for code in case["expect"]}
        used |= {item["code"] for case in DATA["diagnosticCases"] for item in case["expect"]}
        self.assertEqual(ALL_CODES, used)

    def test_counting_cases(self):
        for case in DATA["countCases"]:
            with self.subTest(case["id"]):
                self.assertEqual(case["length"], diagnosis.text_length(case["text"]))
                self.assertEqual(case["sentences"], diagnosis.sentence_count(case["text"]))

    def test_field_cases(self):
        for case in DATA["fieldCases"]:
            with self.subTest(case["id"]):
                context = case.get("context", {})
                text = build(case["text"])
                flags = diagnosis.field_flags(case["kind"], text, grade=context.get("grade"), next_grade=context.get("nextGrade"),
                                              outcome=context.get("outcome"), target_grade=context.get("targetGrade"),
                                              target_achieved=context.get("targetAchieved"))
                self.assertEqual(case["expect"], [code for code, _ in flags])
                if "messages" in case:
                    self.assertEqual(case["messages"], [message for _, message in flags])
                if isinstance(text, str):
                    if "length" in case:
                        self.assertEqual(case["length"], diagnosis.text_length(text))
                    if "sentences" in case:
                        self.assertEqual(case["sentences"], diagnosis.sentence_count(text))

    def test_diagnostic_cases(self):
        for case in DATA["diagnosticCases"]:
            with self.subTest(case["id"]):
                candidate = DATA["candidates"][case["candidate"]] if case["candidate"] else None
                results = diagnosis.text_check_results(diagnostic_of(case["diagnostic"]), candidate)
                self.assertEqual([(item["field"], item["code"]) for item in case["expect"]], pairs(results))
                for expected, actual in zip(case["expect"], results):
                    for key in ("label", "message"):
                        if key in expected:
                            self.assertEqual(expected[key], actual[key])

    def test_guide_examples_pass_the_rules(self):
        for name, kind, outcome in (("highlight.strong1", "highlight", None), ("skill.all", "skill", "all"),
                                    ("skill.mixed", "skill", "some"), ("skill.none", "skill", "none")):
            with self.subTest(name):
                self.assertEqual([], diagnosis.field_flags(kind, DATA["texts"][name], outcome=outcome))

    def test_outcome_cases(self):
        for case in DATA["outcomeCases"]:
            with self.subTest(case["id"]):
                self.assertEqual(case["expect"], diagnosis.skill_outcome(case["skill"]))


class ReviewTargetTests(unittest.TestCase):
    def setUp(self):
        self.people = [person("p-a"), person("p-b"), person("p-c")]
        self.normalized = normalized_of(self.people)
        self.drafts = [draft_of(p["id"]) for p in self.people]

    def results(self, index):
        return pairs(diagnosis.text_check_results(self.drafts[index], self.people[index]))

    def test_a_clean_batch_has_no_review_targets(self):
        diagnosis.validate(self.normalized, self.drafts)
        self.assertEqual([], diagnosis.review_targets(self.normalized, self.drafts))
        self.assertEqual({"count": 0, "omitted": 0, "targets": []}, diagnosis.text_check_summary(self.normalized, self.drafts))

    def test_a_text_failure_flags_only_that_person_and_never_stops_the_batch(self):
        self.drafts[1]["summary"] = self.drafts[1]["summary"].replace(*NO_CURRENT_GRADE_MARK)
        diagnosis.validate(self.normalized, self.drafts)
        self.assertEqual(["p-b"], diagnosis.review_targets(self.normalized, self.drafts))

    def test_missing_highlight_items_are_text_failures_not_structure_errors(self):
        self.drafts[0]["strengths"] = []
        diagnosis.validate(self.normalized, self.drafts)
        self.assertEqual([("strengths", "ITEM_COUNT")], self.results(0))

    def test_the_candidate_grades_decide_the_grade_markup(self):
        self.people[2]["finalGrade"], self.people[2]["nextGradeName"] = "Basic", "Advanced"
        self.assertEqual([("summary", "GRADE_MARKUP")], self.results(2))
        self.assertEqual([], self.results(0))
        self.assertEqual(["p-c"], diagnosis.review_targets(self.normalized, self.drafts))

    def test_all_correct_skills_need_two_sentences_and_partly_correct_ones_three(self):
        self.people[0]["skills"][1]["correctCount"] = 3
        self.people[1]["skills"][0]["correctCount"] = 2
        self.assertEqual([("skills[1]", "SENTENCE_COUNT")], self.results(0))
        self.assertEqual([("skills[0]", "SENTENCE_COUNT")], self.results(1))
        self.assertEqual([], self.results(2))
        self.assertEqual(["p-a", "p-b"], diagnosis.review_targets(self.normalized, self.drafts))

    def test_all_missed_skills_need_two_sentences_like_all_correct_ones(self):
        self.people[0]["skills"][1].update(correctCount=0, rate=0)
        self.people[1]["skills"][0].update(correctCount=0, rate=0)
        self.drafts[1]["skills"][0]["comment"] = DATA["texts"]["skill.none"]
        self.assertEqual([("skills[1]", "SENTENCE_COUNT")], self.results(0))
        self.assertEqual([], self.results(1))
        self.assertEqual([], self.results(2))
        self.assertEqual(["p-a"], diagnosis.review_targets(self.normalized, self.drafts))

    def test_a_skill_with_only_partial_credit_counts_as_partly_correct(self):
        self.people[0]["skills"][1].update(correctCount=0, rate=40)
        self.people[1]["skills"][1].update(correctCount=0, rate=40)
        self.drafts[1]["skills"][1]["comment"] = DATA["texts"]["skill.all"]
        self.people[2]["skills"][1].update(correctCount=0, rate=40)
        self.drafts[2]["skills"][1]["comment"] = DATA["texts"]["skill.undetermined"]
        self.assertEqual([], self.results(0))
        self.assertEqual([("skills[1]", "SENTENCE_COUNT")], self.results(1))
        self.assertEqual([("skills[1]", "UNDETERMINED")], self.results(2))
        self.assertEqual(["p-b", "p-c"], diagnosis.review_targets(self.normalized, self.drafts))

    def test_review_required_people_are_targets_even_when_their_text_is_clean(self):
        self.people[0]["review"] = {"required": True, "reasons": []}
        self.assertEqual(["p-a"], diagnosis.review_targets(self.normalized, self.drafts))
        self.assertEqual(0, diagnosis.text_check_summary(self.normalized, self.drafts)["count"])

    def test_flag_strings_keep_the_label_and_message_format(self):
        self.drafts[0]["summary"] = self.drafts[0]["summary"].replace(*NO_CURRENT_GRADE_MARK)
        flags = diagnosis.text_check_flags(self.drafts[0], self.people[0])
        results = diagnosis.text_check_results(self.drafts[0], self.people[0])
        self.assertEqual([f"{item['label']}: {item['message']}" for item in results], flags)
        self.assertTrue(flags[0].startswith("성장 가이드: "))

    def test_summary_names_people_fields_and_codes_but_never_the_text(self):
        self.drafts[1]["summary"] = self.drafts[1]["summary"].replace(*NO_CURRENT_GRADE_MARK)
        self.drafts[2]["skills"][0]["comment"] = "순위가 높습니다."
        summary = diagnosis.text_check_summary(self.normalized, self.drafts)
        self.assertEqual(2, summary["count"])
        self.assertEqual(0, summary["omitted"])
        self.assertEqual(["p-b", "p-c"], [target["employeeId"] for target in summary["targets"]])
        self.assertEqual([("summary", "GRADE_MARKUP")], [(f["field"], f["code"]) for f in summary["targets"][0]["flags"]])
        self.assertEqual([("skills[0]", "SENTENCE_COUNT"), ("skills[0]", "LENGTH_RANGE"), ("skills[0]", "COMPARISON")],
                         [(f["field"], f["code"]) for f in summary["targets"][1]["flags"]])
        for target in summary["targets"]:
            for flag in target["flags"]:
                self.assertEqual({"field", "code", "message"}, set(flag))
        dump = json.dumps(summary, ensure_ascii=False)
        for text in (self.drafts[1]["summary"], self.drafts[2]["skills"][0]["comment"], *self.drafts[0]["strengths"], *self.drafts[0]["weaknesses"]):
            self.assertNotIn(text, dump)

    def test_summary_is_capped_and_reports_how_many_were_left_out(self):
        for item in self.drafts:
            item["summary"] = item["summary"].replace(*NO_CURRENT_GRADE_MARK)
        summary = diagnosis.text_check_summary(self.normalized, self.drafts, listed=2)
        self.assertEqual((3, 1, ["p-a", "p-b"]), (summary["count"], summary["omitted"], [t["employeeId"] for t in summary["targets"]]))


class CommandLineTests(unittest.TestCase):
    def setUp(self):
        self.people = [person("p-a"), person("p-b")]
        self.normalized = normalized_of(self.people)
        self.drafts = [draft_of(p["id"]) for p in self.people]

    def run_script(self, folder):
        paths = {name: Path(folder) / f"{name}.json" for name in ("normalized", "diagnostics", "output")}
        paths["normalized"].write_text(json.dumps(self.normalized, ensure_ascii=False), encoding="utf-8")
        paths["diagnostics"].write_text(json.dumps(self.drafts, ensure_ascii=False), encoding="utf-8")
        argv = ["validate_diagnostics.py", "--normalized", str(paths["normalized"]), "--diagnostics", str(paths["diagnostics"]),
                "--output", str(paths["output"])]
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", argv), contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = diagnosis.main()
        return code, out.getvalue(), err.getvalue(), paths["output"]

    def test_it_prints_the_text_check_summary_and_still_writes_the_result(self):
        self.drafts[1]["summary"] = self.drafts[1]["summary"].replace(*NO_CURRENT_GRADE_MARK)
        with tempfile.TemporaryDirectory() as folder:
            code, out, _, output = self.run_script(folder)
            written = json.loads(output.read_text(encoding="utf-8"))
        self.assertEqual(0, code)
        printed = json.loads(out)
        self.assertEqual({"status": "awaiting-human-review", "completedStep": 4, "runId": "test-run"},
                         {key: printed[key] for key in ("status", "completedStep", "runId")})
        self.assertEqual({"count": 1, "omitted": 0}, {key: printed["textCheck"][key] for key in ("count", "omitted")})
        self.assertEqual("p-b", printed["textCheck"]["targets"][0]["employeeId"])
        self.assertEqual(["GRADE_MARKUP"], [flag["code"] for flag in printed["textCheck"]["targets"][0]["flags"]])
        self.assertNotIn(self.drafts[1]["summary"], out)
        self.assertEqual(4, written["completedStep"])

    def test_a_structure_error_stops_the_batch_and_names_the_identification_key(self):
        self.drafts[1]["employeeId"] = "p-a"
        with tempfile.TemporaryDirectory() as folder:
            code, out, err, output = self.run_script(folder)
            self.assertFalse(output.exists())
        self.assertEqual((1, ""), (code, out))
        failure = json.loads(err)
        self.assertEqual("INVALID_DIAGNOSIS", failure["code"])
        self.assertIn("식별 키", failure["detail"])
        self.assertNotIn("사번", failure["detail"])


class SkillInstructionTests(unittest.TestCase):
    """에이전트 지침(SKILL.md 4단계)이 검증기와 어긋나지 않는지 본다."""

    def setUp(self):
        self.text = SKILL_MD.read_text(encoding="utf-8")

    def test_examples_state_their_real_length_and_pass_every_rule(self):
        contexts = {"보완할 점": ("highlight", {}), "스킬 코멘트": ("skill", {"outcome": "some"}),
                    "성장 가이드": ("growth", {"grade": "Advanced", "next_grade": "Expert"})}
        found = re.findall(r"^ +- (보완할 점|스킬 코멘트|성장 가이드)\((\d+)자\): (.+)$", self.text, re.M)
        self.assertEqual(sorted(contexts), sorted(label for label, _, _ in found))
        for label, claimed, example in found:
            with self.subTest(label):
                kind, context = contexts[label]
                self.assertEqual(int(claimed), diagnosis.text_length(example))
                self.assertEqual([], diagnosis.field_flags(kind, example, **context))

    def test_the_length_ranges_in_the_instructions_are_the_ones_the_validator_enforces(self):
        for kind, (low, high) in diagnosis.LENGTHS.items():
            self.assertIn(f"{low}~{high}자", self.text, kind)

    def test_the_retry_instruction_names_what_the_script_prints(self):
        for name in ("textCheck.count", "textCheck.targets", "employeeId"):
            self.assertIn(name, self.text)


class RulesDocumentTests(unittest.TestCase):
    """docs/진단문장_규칙.md가 검증기의 점검 코드와 같은 이름·같은 개수를 적는지 본다(체크리스트 5-3)."""

    def setUp(self):
        self.text = RULES_MD.read_text(encoding="utf-8")

    def section(self, number):
        found = re.search(rf"^## {number}\. .*?(?=^## |\Z)", self.text, re.M | re.S)
        self.assertIsNotNone(found, f"{number}절이 없습니다")
        return found.group(0)

    def test_the_code_table_lists_each_validator_code_exactly_once(self):
        listed = re.findall(r"^\| `([A-Z_]+)` \|", self.section(3), re.M)
        self.assertEqual(sorted(ALL_CODES), sorted(listed))

    def test_the_layer_table_states_how_many_codes_there_are(self):
        stated = re.search(r"3절의 코드 (\d+)개", self.section(2))
        self.assertIsNotNone(stated)
        self.assertEqual(len(ALL_CODES), int(stated.group(1)))

    def test_the_validator_source_emits_exactly_the_documented_codes(self):
        source = SCRIPT.read_text(encoding="utf-8")
        found = re.findall(r'(?:\.append\(\(|return \[\()"([A-Z_]+)"|results\.append\(\{[^}]*"code": "([A-Z_]+)"', source)
        self.assertEqual(ALL_CODES, {code for pair in found for code in pair if code})


if __name__ == "__main__":
    unittest.main()
