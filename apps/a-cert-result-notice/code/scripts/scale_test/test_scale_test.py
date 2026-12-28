"""규모 시험 도구의 단위 시험. 저장소 루트에서:

  python -m unittest discover -s scripts\\scale_test

npm test에는 들어 있지 않다(Python 도구이고, 마지막 시험이 처리 스크립트를 실제로 몇 초 돌린다).
"""

import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import common  # noqa: E402

common.use_paths()

import make_diagnostics as md  # noqa: E402
import make_inputs  # noqa: E402
import measure  # noqa: E402
import process_inputs  # noqa: E402
import run_scale_test as rst  # noqa: E402
import validate_diagnostics as vd  # noqa: E402
import verify_artifacts  # noqa: E402

GRADE_PAIRS = (("무등급", "Basic"), ("Basic", "Advanced"), ("Advanced", "Expert"), ("Expert", None))
OUTCOMES = ("all", "none", "some", None)
RUN_ID = "11111111-2222-4333-8444-555555555555"


def candidate(grade, next_grade, outcomes, employee_id="P0001", titles=make_inputs.SKILLS):
    """손으로 만든 후보. outcome: all(전부 맞힘) · none(전부 놓침) · some(일부) · None(서술형 부분 점수만 있음)."""
    shapes = {"all": (4, 100.0), "none": (0, 0.0), "some": (2, 50.0), None: (0, 25.0)}
    skills = []
    for index, title in enumerate(titles):
        correct, rate = shapes[outcomes[index % len(outcomes)]]
        skills.append({"code": f"S{index}", "title": title, "totalCount": 4, "correctCount": correct, "rate": rate - index})
    return {"id": employee_id, "finalGrade": grade, "nextGradeName": next_grade, "skills": skills}


def evidence_for(person, employee_id="P0001"):
    return {(employee_id, skill["title"]): {"questions": [{"questionKey": f"Q{n}"} for n in range(1, 5)]} for skill in person["skills"]}


def pool(anomalous, others):
    candidates = [{"id": f"A{n}", "review": {"required": True}} for n in range(anomalous)]
    candidates += [{"id": f"O{n}", "review": {"required": False}} for n in range(others)]
    return {"candidates": candidates}


class TemplateComplianceTest(unittest.TestCase):
    def test_every_grade_pair_and_every_skill_outcome_passes_the_validator(self):
        for grade, next_grade in GRADE_PAIRS:
            for outcome in OUTCOMES:
                for rotation in range(len(OUTCOMES)):
                    outcomes = OUTCOMES[rotation:] + OUTCOMES[:rotation]
                    person = candidate(grade, next_grade, [outcome, *outcomes])
                    draft = md.draft_for(person, evidence_for(person))
                    with self.subTest(grade=grade, next=next_grade, first=outcome, rotation=rotation):
                        self.assertEqual(vd.text_check_results(draft, person), [])

    def test_draft_has_the_exact_shape_the_validator_requires(self):
        person = candidate("Basic", "Advanced", ["some"])
        draft = md.draft_for(person, evidence_for(person))
        self.assertEqual(set(draft), {"employeeId", "summary", "strengths", "weaknesses", "skills"})
        picks = vd.highlight_picks(person["skills"])
        self.assertEqual((len(draft["strengths"]), len(draft["weaknesses"]), len(draft["skills"])),
                         (len(picks["strengths"]), len(picks["weaknesses"]), len(make_inputs.SKILLS)))
        for skill in draft["skills"]:
            self.assertEqual(set(skill), {"title", "comment", "evidenceQuestionKeys"})
            self.assertEqual(len(skill["evidenceQuestionKeys"]), md.EVIDENCE_KEYS_PER_SKILL)

    def test_empty_draft_is_flagged_only_on_the_growth_guide(self):
        person = candidate("Advanced", "Expert", ["some"])
        draft = md.draft_for(person, evidence_for(person), empty=True)
        results = vd.text_check_results(draft, person)
        self.assertEqual([(item["field"], item["code"]) for item in results], [("summary", "EMPTY")])

    def test_build_flags_exactly_the_forced_people(self):
        people = [candidate("Basic", "Advanced", ["some"], employee_id=f"P{n:04d}") for n in range(5)]
        evidence = [{"employeeId": p["id"], "skill": s["title"], "questions": [{"questionKey": "Q1"}, {"questionKey": "Q2"}]} for p in people for s in p["skills"]]
        normalized = {"candidates": people, "diagnosticEvidence": evidence}
        diagnostics = md.build(normalized, ["P0001", "P0003"])
        self.assertEqual(md.flagged_ids(normalized, diagnostics), ["P0001", "P0003"])
        self.assertEqual(md.flagged_ids(normalized, md.build(normalized)), [])

    def test_template_drift_is_reported(self):
        person = candidate("Basic", "Advanced", ["some"])
        normalized = {"candidates": [person], "diagnosticEvidence": [
            {"employeeId": person["id"], "skill": skill["title"], "questions": [{"questionKey": "Q1"}]} for skill in person["skills"]]}
        original = md.SOME_COMMENT
        md.SKILL_COMMENTS["some"] = "너무 짧은 문장입니다."
        try:
            with self.assertRaises(md.TemplateDrift):
                md.build(normalized)
        finally:
            md.SKILL_COMMENTS["some"] = original


class ChooseEmptyIdsTest(unittest.TestCase):
    def test_text_only_skips_data_anomalies(self):
        self.assertEqual(rst.choose_empty_ids(pool(3, 5), 2, False), ["O0", "O1"])

    def test_overlap_takes_anomalous_people_first_then_others(self):
        self.assertEqual(rst.choose_empty_ids(pool(2, 5), 4, True), ["A0", "A1", "O0", "O1"])
        self.assertEqual(rst.choose_empty_ids(pool(2, 5), 1, True), ["A0"])

    def test_zero_failures_chooses_nobody(self):
        self.assertEqual(rst.choose_empty_ids(pool(2, 2), 0, True), [])

    def test_not_enough_people_is_an_error(self):
        with self.assertRaises(ValueError):
            rst.choose_empty_ids(pool(0, 2), 3, False)
        with self.assertRaises(ValueError):
            rst.choose_empty_ids(pool(2, 1), 4, True)

    def test_merge_confirm_counts_vibe_track_or_cert_bonus_people(self):
        people = [{"isVibeTrack": True}, {"certBonus": 2}, {"isVibeTrack": False, "certBonus": 0}, {}]
        self.assertEqual(rst.merge_confirm_people({"candidates": people}), 2)


class EstimateTest(unittest.TestCase):
    def test_send_minutes_match_the_design_doc(self):
        # docs/발송흐름_설계서.md: 500명 약 25~30분, 900명 약 45~53분 (분당 17~20통)
        self.assertEqual(rst.send_minutes(500), (25, 30))
        self.assertEqual(rst.send_minutes(900), (45, 53))
        self.assertEqual(rst.send_minutes(100), (5, 6))
        self.assertEqual(rst.send_minutes(1000), (50, 59))
        self.assertEqual(rst.send_minutes(3000), (150, 177))

    def test_review_allowance_is_capped_at_100_percent(self):
        shares = {row["people"]: row["sharePercent"] for row in rst.review_allowance_rows((50, 100, 500, 900, 3000))}
        self.assertEqual((shares[50], shares[100], shares[500]), (100.0, 100.0, 20.0))
        self.assertAlmostEqual(shares[900], 11.111, places=2)
        self.assertAlmostEqual(shares[3000], 3.333, places=2)

    def test_pdf_size_is_600kb_per_person(self):
        self.assertEqual(rst.pdf_bytes(900), 540_000_000)
        self.assertEqual(rst.pdf_bytes(0), 0)

    def test_diagnosis_characters_follow_the_validator_ranges(self):
        self.assertEqual(rst.TEXT_CHARS["growth"], vd.LENGTHS["growth"])
        self.assertEqual(rst.TEXT_CHARS["highlight"], vd.LENGTHS["highlight"])
        self.assertEqual(rst.TEXT_CHARS["skill"], vd.LENGTHS["skill"])
        self.assertEqual(rst.diagnosis_chars(1, 5), (220 + 4 * 80 + 5 * 110, 300 + 4 * 115 + 5 * 180))
        self.assertEqual(rst.diagnosis_chars(900, 5), (900 * 1090, 900 * 1660))

    def test_agent_minutes_bracket_the_one_measured_point(self):
        self.assertEqual(rst.agent_minutes(10), (17, 17))
        self.assertEqual(rst.agent_minutes(100), (17, 170))
        self.assertEqual(rst.agent_minutes(5), (17, 17))

    def test_tables_render_every_estimate(self):
        text = rst.estimate_tables()
        for heading in ("검수 한도 대 인원", "안내 메일 발송 시간", "결과지 PDF 저장 용량", "진단 문장 글자 수", "Agent(LLM) 처리 시간"):
            self.assertIn(heading, text)
        self.assertIn("| 900 | 45~53분 |", text)


class ExtrapolationTest(unittest.TestCase):
    def test_linear_fit_reaches_the_limit(self):
        self.assertAlmostEqual(rst.people_at_limit([(100, 1000), (200, 2000)], 5000), 500.0)
        self.assertAlmostEqual(rst.people_at_limit([(10, 130), (20, 230), (40, 430)], 1130), 110.0)

    def test_no_growth_or_too_few_points_gives_none(self):
        self.assertIsNone(rst.people_at_limit([(100, 1000)], 5000))
        self.assertIsNone(rst.people_at_limit([(100, 1000), (200, 1000)], 5000))
        self.assertIsNone(rst.people_at_limit([(100, 2000), (200, 1000)], 5000))
        self.assertIsNone(rst.people_at_limit([(100, 1000), (100, 3000)], 5000))

    def test_first_input_to_hit_limit_ignores_flat_files(self):
        done = [{"people": 10, "inputFiles": [["a.xlsx", 100], ["b.xlsx", 50], ["c.xlsx", 10]]},
                {"people": 20, "inputFiles": [["a.xlsx", 100], ["b.xlsx", 150], ["c.xlsx", 20]]}]
        self.assertEqual(rst.first_input_to_hit_limit(done, 1050), ("b.xlsx", 110.0))
        flat = [{"people": 10, "inputFiles": [["a.xlsx", 100]]}, {"people": 20, "inputFiles": [["a.xlsx", 100]]}]
        self.assertIsNone(rst.first_input_to_hit_limit(flat, 1000))
        self.assertIsNone(rst.first_input_to_hit_limit([], 1000))


class FormatTest(unittest.TestCase):
    def test_units_are_decimal(self):
        self.assertEqual(common.format_bytes(999), "999 B")
        self.assertEqual(common.format_bytes(1000), "1.0 KB")
        self.assertEqual(common.format_bytes(5_000_000), "5.0 MB")
        self.assertEqual(common.format_bytes(1_700_000_000), "1.7 GB")

    def test_duration_text(self):
        self.assertEqual((rst.duration_text(17), rst.duration_text(125), rst.duration_text(120)), ("17분", "2시간 5분", "2시간"))

    def test_table_shape(self):
        self.assertEqual(rst.table(["가", "나"], [[1, "x"]]), "| 가 | 나 |\n|---|---|\n| 1 | x |")


class LimitDesignTest(unittest.TestCase):
    def test_limit_values_agree_between_typescript_and_python(self):
        self.assertEqual(rst.ts_review_limit(), process_inputs.REVIEW_LIMIT)
        self.assertEqual(verify_artifacts.REVIEW_LIMIT, process_inputs.REVIEW_LIMIT)
        self.assertEqual(rst.REVIEW_LIMIT, 100)

    def test_cases_cover_99_100_101_in_four_shapes(self):
        specs = rst.limit_case_specs()
        self.assertEqual(len(specs), 12)
        self.assertEqual(sorted({spec["total"] for spec in specs}), [99, 100, 101])
        for spec in specs:
            distinct = spec["text"] if spec["overlap"] else spec["anomalies"] + spec["text"]
            with self.subTest(case=spec["name"], total=spec["total"]):
                self.assertEqual(distinct, spec["total"])
                self.assertLessEqual(spec["anomalies"], spec["total"])
                if spec["overlap"]:
                    self.assertGreater(spec["anomalies"] + spec["text"], spec["total"])

    def test_every_case_fits_in_the_input_set_size(self):
        people = rst.REVIEW_LIMIT + 20
        for spec in rst.limit_case_specs():
            with self.subTest(case=spec["name"], total=spec["total"]):
                self.assertLessEqual(spec["anomalies"], people)
                self.assertLessEqual(spec["text"], people - (0 if spec["overlap"] else spec["anomalies"]))


class WorkflowGateTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.gate = rst.load_gate()

    def receipt(self, step, count=120, version="files-v1"):
        return {"Step": step, "ResultStorageVersion": version, "ResultCount": count, "RunError": ""}

    def test_gate_loads_from_the_workflow_definition(self):
        self.assertNotIn("error", self.gate)
        self.assertIn("Failed", self.gate["holdWrites"])
        self.assertIn("REVIEW_LIMIT_EXCEEDED", self.gate["holdLog"])
        self.assertIn("Warning", self.gate["holdLog"])

    def test_step_5_holds_and_step_3_publishes(self):
        self.assertEqual(rst.gate_decision(self.gate, self.receipt(5, 101), RUN_ID), (True, False))
        self.assertEqual(rst.gate_decision(self.gate, self.receipt(3, 100), RUN_ID), (False, True))

    def test_nothing_happens_for_other_steps_versions_or_empty_results(self):
        self.assertEqual(rst.gate_decision(self.gate, self.receipt(4), RUN_ID), (False, False))
        self.assertEqual(rst.gate_decision(self.gate, self.receipt(5, version="v0"), RUN_ID), (False, False))
        self.assertEqual(rst.gate_decision(self.gate, self.receipt(5, 0), RUN_ID), (False, False))

    def test_missing_gate_or_receipt_is_unknown(self):
        self.assertEqual(rst.gate_decision({"error": "x"}, self.receipt(5), RUN_ID), (None, None))
        self.assertEqual(rst.gate_decision(self.gate, None, RUN_ID), (None, None))


class JudgeTest(unittest.TestCase):
    message = "[REVIEW_LIMIT_EXCEEDED] 검수 대상 101건이 기준 100건을 넘어 보류했습니다. 입력 파일과 규칙을 먼저 확인하세요."

    def record(self, step, run_error, targets, anomalies=0, text=None):
        text = targets - anomalies if text is None else text
        return {"receipt": {"Step": step, "ResultStorageVersion": "files-v1", "ResultCount": 120, "RunError": run_error},
                "reviewTargets": targets, "dataAnomalies": anomalies, "textFlagged": text,
                "validateOutput": {"textCheck": {"count": text, "omitted": 0, "targets": []}}}

    def spec(self, total, anomalies=0, text=None):
        return {"name": "x", "anomalies": anomalies, "text": total - anomalies if text is None else text, "overlap": False, "total": total}

    def test_designed_behaviour_passes_every_check(self):
        gate = rst.load_gate()
        for total, step, error in ((99, 3, ""), (100, 3, ""), (101, 5, self.message)):
            checks, expected, _, _ = rst.judge_limit_case(self.spec(total), self.record(step, error, total), RUN_ID, gate)
            with self.subTest(total=total):
                self.assertEqual(expected, step)
                self.assertEqual([name for name, ok in checks.items() if ok is not True], [])

    def test_hold_at_the_limit_is_detected_as_a_mismatch(self):
        checks, *_ = rst.judge_limit_case(self.spec(100), self.record(5, self.message, 100), RUN_ID, rst.load_gate())
        failed = {name for name, ok in checks.items() if ok is False}
        self.assertIn("Step이 기대와 같다", failed)
        self.assertIn("보류일 때만 코드 메시지가 있다", failed)

    def test_pass_above_the_limit_is_detected_as_a_mismatch(self):
        checks, *_ = rst.judge_limit_case(self.spec(101), self.record(3, "", 101), RUN_ID, rst.load_gate())
        self.assertIn("Step이 기대와 같다", {name for name, ok in checks.items() if ok is False})

    def test_wrong_count_in_the_message_is_detected(self):
        wrong = self.message.replace("101건", "100건")
        checks, *_ = rst.judge_limit_case(self.spec(101), self.record(5, wrong, 101), RUN_ID, rst.load_gate())
        self.assertIn("메시지의 건수가 합계와 같다", {name for name, ok in checks.items() if ok is False})

    def test_data_anomaly_count_must_match_the_injected_count(self):
        checks, *_ = rst.judge_limit_case(self.spec(99, anomalies=60), self.record(3, "", 99, anomalies=61, text=38), RUN_ID, rst.load_gate())
        self.assertIn("데이터 이상 건수가 넣은 건수와 같다", {name for name, ok in checks.items() if ok is False})

    def test_unknown_gate_is_not_counted_as_a_failure(self):
        checks, *_ = rst.judge_limit_case(self.spec(99), self.record(3, "", 99), RUN_ID, {"error": "x"})
        self.assertIsNone(checks["Workflow 보류 조건"])
        self.assertIsNone(checks["Workflow 공개 조건"])


class MeasureTest(unittest.TestCase):
    def test_run_reports_time_memory_and_exit_code(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "probe.py"
            script.write_text("import sys\nprint('안녕', sys.argv[1:])\n", encoding="utf-8")
            result = measure.run(script, ["a", 2])
            self.assertEqual(result["exitCode"], 0)
            self.assertIn("'a', '2'", result["stdout"])
            self.assertGreater(result["peakMemoryBytes"], 1_000_000)
            self.assertGreaterEqual(result["wallSeconds"], 0)
            self.assertFalse(result["timedOut"])

    def test_failing_script_keeps_its_exit_code_and_message(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "fail.py"
            script.write_text("import sys\nprint('bad', file=sys.stderr)\nsys.exit(3)\n", encoding="utf-8")
            result = measure.run(script, [])
            self.assertEqual(result["exitCode"], 3)
            self.assertIn("bad", result["stderr"])

    def test_timeout_is_reported(self):
        with tempfile.TemporaryDirectory() as folder:
            script = Path(folder) / "slow.py"
            script.write_text("import time\ntime.sleep(30)\n", encoding="utf-8")
            result = measure.run(script, [], timeout=1)
            self.assertTrue(result["timedOut"])


class PipelineSmokeTest(unittest.TestCase):
    """실제 처리 스크립트 세 개를 작은 가상 입력(14명)으로 한 번 돌린다. 몇 초 걸린다."""

    def test_generated_inputs_pass_the_real_pipeline_and_count_review_targets(self):
        with tempfile.TemporaryDirectory() as folder:
            prepared = rst.prepare(folder, "smoke", 14, anomalies=2)
            self.assertTrue(prepared["ok"], prepared.get("error"))
            self.assertEqual(len(prepared["inputFiles"]), 11)
            self.assertLess(prepared["largestInput"], common.SOURCE_FILE_LIMIT_BYTES)
            self.assertEqual(prepared["processOutput"]["candidates"], 14)

            record = rst.diagnose(prepared, text_failures=3, include_anomalous=False, tag="mixed")
            self.assertTrue(record["ok"], record)
            self.assertEqual((record["dataAnomalies"], record["textFlagged"], record["reviewTargets"]), (2, 3, 5))
            self.assertEqual(record["validateOutput"]["textCheck"]["count"], 3)
            self.assertEqual(record["receipt"]["Step"], 3)
            self.assertEqual(record["receipt"]["ResultCount"], 14)

            overlap = rst.diagnose(prepared, text_failures=4, include_anomalous=True, tag="overlap")
            self.assertEqual((overlap["dataAnomalies"], overlap["textFlagged"], overlap["reviewTargets"]), (2, 4, 4))

    def test_generator_is_deterministic_for_the_same_seed(self):
        with tempfile.TemporaryDirectory() as first, tempfile.TemporaryDirectory() as second:
            one = make_inputs.generate(Path(first), 10, 1)
            two = make_inputs.generate(Path(second), 10, 1)
            self.assertEqual(one["anomalyEmails"], two["anomalyEmails"])
            self.assertEqual(one["people"], two["people"])


if __name__ == "__main__":
    unittest.main()
