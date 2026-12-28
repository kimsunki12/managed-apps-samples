import contextlib
import io
import json
import os
import unittest
from unittest import mock

import diag_contract as dc

vd = dc.vd
BASELINE = os.environ.get("DIAG_BASELINE_RESULTS", r"C:\Contoso_Contoso\이관묶음_B프라임\_baseline\results")
SENTINELS = ("홍길동", "hong@example.com", "개발팀", "과장", "finalScore", "P_AAAA1111", "P_BBBB2222", "P_CCCC3333")


def prose(count, length, first=""):
    """문장 수와 보이는 글자 수(`**` 제외)를 정확히 맞춘 시험용 글. 말뜻은 보지 않는다."""
    parts = [first + "차근차근 나아가고 있습니다." if i == 0 else "차근차근 나아가고 있습니다." for i in range(count)]
    pad = length - len(" ".join(parts).replace("**", ""))
    assert pad >= 0
    parts[-1] = parts[-1][:-1] + "요" * pad + "."
    return " ".join(parts)


def skill(title, level, rate, earned, total, correct, count):
    return {"title": title, "level": level, "rate": rate, "earned": earned, "max": total, "correctCount": correct, "totalCount": count}


def question(key, correct):
    return {"questionKey": key, "title": f"문항 {key}", "explanation": f"설명 {key}", "correct": correct, "earned": 1, "max": 1}


def candidate(pid, grade, nxt, target, achieved, trend, skills):
    return {"id": pid, "track": "T", "finalGrade": grade, "nextGradeName": nxt, "targetGrade": target, "targetAchieved": achieved,
            "yearlyTrend": trend, "skills": skills, "name": "홍길동", "email": "hong@example.com", "dept": "개발팀", "rank": "과장", "finalScore": 91.5}


def sample():
    a = candidate("P_AAAA1111", "Basic", "Advanced", "Advanced", False, [{"year": 2087, "grade": "Basic"}, {"year": 2088, "grade": "Basic"}], [
        skill("S1", "강점", 100, 10, 10, 3, 3), skill("S2", "보완", 50, 5, 10, 1, 2), skill("S3", "보완", 0, 0, 10, 0, 2)])
    b = candidate("P_BBBB2222", "Expert", None, "Expert", True, [{"year": 2087, "grade": "Advanced"}, {"year": 2088, "grade": "Expert"}], [
        skill("S1", "강점", 100, 10, 10, 3, 3), skill("S2", "강점", 90, 9, 10, 2, 2), skill("S3", "강점", 80, 8, 10, 2, 2)])
    c = candidate("P_CCCC3333", "Advanced", "Expert", None, None, [{"year": 2088, "grade": "Advanced"}], [
        skill("S1", "보완", 40, 4, 10, 1, 3), skill("S2", "보완", 30, 3, 10, 1, 2), skill("S3", "보완", 20, 2, 10, 1, 2)])
    keys = {"S1": ["k1", "k2", "k3"], "S2": ["k4", "k5"], "S3": ["k6", "k7"]}
    evidence = []
    for person in (a, b, c):
        for item in person["skills"]:
            evidence.append({"employeeId": person["id"], "track": "T", "skill": item["title"], "rate": item["rate"],
                             "questions": [question(k, i == 0 or item["rate"] >= 90) for i, k in enumerate(keys[item["title"]])]})
    definitions = {"T": {"field": "T", "skills": [{"name": "S1", "components": [{"name": "구성", "note": "", "description": "설명"}]}]}}
    return {"completedStep": 3, "runId": "R", "candidates": [a, b, c], "diagnosticEvidence": evidence, "skillDefinitions": definitions}


def good_response(refs, normalized=None):
    normalized = normalized or sample()
    by_id = {c["id"]: c for c in normalized["candidates"]}
    people = {
        "p01": prose(3, 250, "**Basic 등급**에서 **Advanced 등급**을 향해 "),
        "p02": prose(3, 250, "**Expert 등급**을 "),
        "p03": prose(3, 250, "**Advanced 등급**에서 **Expert 등급**을 향해 "),
    }
    out = []
    for ref, pid in refs.items():
        counts = [3 if vd.skill_outcome(s) == "some" else 2 for s in by_id[pid]["skills"]]
        picks = dc.pick_highlights(by_id[pid]["skills"])
        out.append({"ref": ref, "summary": people[ref], "strengths": [prose(2, 95) for _ in picks["strengths"]], "weaknesses": [prose(2, 95) for _ in picks["weaknesses"]],
                    "skills": [{"s": f"s{i}", "comment": prose(n, 135)} for i, n in enumerate(counts, 1)]})
    return {"diagnostics": out}


class StateTests(unittest.TestCase):
    def test_target_state(self):
        data = sample()["candidates"]
        self.assertEqual(dc.target_state(data[0]), "next")
        self.assertEqual(dc.target_state(data[1]), "achieved")
        self.assertEqual(dc.target_state(data[2]), "none")
        self.assertEqual(dc.target_state({"targetGrade": "Expert", "targetAchieved": False, "nextGradeName": "Advanced"}), "beyond")

    def test_prev_year_uses_grade_order_and_last_entry_is_current(self):
        data = sample()["candidates"]
        self.assertEqual(dc.prev_year(data[0]), "same")
        self.assertEqual(dc.prev_year(data[1]), "up")
        self.assertIsNone(dc.prev_year(data[2]))
        self.assertEqual(dc.prev_year({"yearlyTrend": [{"year": 1, "grade": "Expert"}, {"year": 2, "grade": "Basic"}]}), "down")

    def test_outcome_label(self):
        a = sample()["candidates"][0]["skills"]
        self.assertEqual([vd.skill_outcome(s) for s in a], ["all", "some", "none"])
        self.assertEqual(vd.skill_outcome(skill("X", "보완", 10, 1, 10, 0, 2)), "some")
        self.assertIsNone(vd.skill_outcome({"title": "X", "correctCount": 0, "totalCount": 2}))


class HighlightTests(unittest.TestCase):
    """TS diagContract.test.ts 「pickHighlights」와 같은 사례다."""

    def test_one_strength_fills_second_with_complement_skill(self):
        picks = dc.pick_highlights(sample()["candidates"][0]["skills"])
        self.assertEqual(picks["strengths"], [{"s": "s1", "fill": False}, {"s": "s2", "fill": True}])
        self.assertEqual(picks["weaknesses"], [{"s": "s3", "fill": False}])

    def test_all_strong_fills_weaknesses_with_unused_strength(self):
        picks = dc.pick_highlights(sample()["candidates"][1]["skills"])
        self.assertEqual(picks["strengths"], [{"s": "s1", "fill": False}, {"s": "s2", "fill": False}])
        self.assertEqual(picks["weaknesses"], [{"s": "s3", "fill": True}])

    def test_no_strength_still_gives_two_strength_items(self):
        picks = dc.pick_highlights(sample()["candidates"][2]["skills"])
        self.assertEqual(picks["strengths"], [{"s": "s1", "fill": True}, {"s": "s2", "fill": True}])
        self.assertEqual(picks["weaknesses"], [{"s": "s3", "fill": False}])
        # 사례 B(가상 숫자): 강점 0개, 정답률 25·42·55·60. 보완(50~75%)이 집중 보완보다 먼저, 나머지가 보완할 점
        picks = dc.pick_highlights([skill("A", "집중 보완", 25, 1, 4, 1, 4), skill("B", "집중 보완", 42, 5, 12, 5, 12),
                                    skill("C", "보완", 55, 11, 20, 3, 5), skill("D", "보완", 60, 6, 10, 3, 5)])
        self.assertEqual(picks, {"strengths": [{"s": "s4", "fill": True}, {"s": "s3", "fill": True}],
                                 "weaknesses": [{"s": "s2", "fill": False}, {"s": "s1", "fill": False}]})
        self.assertEqual(dc.pick_highlights([{"title": "A", "rate": None}]), {"strengths": [], "weaknesses": []})

    def test_one_strength_without_complement_uses_best_focus_skill(self):
        # 사례 C(가상 숫자): 강점 1개(80%) + 보완 없음
        picks = dc.pick_highlights([skill("A", "집중 보완", 20, 2, 10, 1, 5), skill("B", "강점", 80, 8, 10, 4, 5), skill("C", "집중 보완", 40, 4, 10, 2, 5)])
        self.assertEqual(picks, {"strengths": [{"s": "s2", "fill": False}, {"s": "s3", "fill": True}], "weaknesses": [{"s": "s1", "fill": False}]})

    def test_weaknesses_by_lost_points(self):
        # 사례 A(가상 숫자): 정답률 100·33·70·100·33. 보완할 점은 놓친 점수 큰 순(진단문장 가이드 v13)이라 놓친 배점이 큰 70%가 첫째다
        skills = [skill("A", "강점", 100, 3, 3, 3, 3), skill("B", "집중 보완", 33, 1, 3, 1, 3), skill("C", "보완", 70, 7, 10, 2, 3),
                  skill("D", "강점", 100, 3, 3, 3, 3), skill("E", "집중 보완", 33, 1, 3, 1, 3)]
        picks = dc.pick_highlights(skills)
        self.assertEqual(picks["strengths"], [{"s": "s1", "fill": False}, {"s": "s4", "fill": False}])
        self.assertEqual(picks["weaknesses"], [{"s": "s3", "fill": False}, {"s": "s2", "fill": False}])

    def test_ties(self):
        # 같은 단계·같은 정답률이면 맞힌 문항 수 많은 순
        picks = dc.pick_highlights([skill("A", "보완", 50, 5, 10, 1, 4), skill("B", "보완", 50, 5, 10, 3, 4), skill("C", "집중 보완", 40, 4, 10, 2, 5)])
        self.assertEqual([p["s"] for p in picks["strengths"]], ["s2", "s1"])
        # 보완할 점: 놓친 점수가 같으면 정답률 낮은 순, 그다음 스킬 순서
        picks = dc.pick_highlights([skill("A", "강점", 90, 9, 10, 4, 5), skill("B", "강점", 80, 8, 10, 4, 5),
                                    skill("C", "보완", 60, 6, 10, 3, 5), skill("D", "집중 보완", 40, 6, 10, 2, 5), skill("E", "보완", 60, 6, 10, 3, 5)])
        self.assertEqual([p["s"] for p in picks["weaknesses"]], ["s4", "s3"])


class RequestTests(unittest.TestCase):
    def test_request_has_only_needed_facts(self):
        normalized = sample()
        request, refs = dc.build_request(normalized, ["P_AAAA1111", "P_BBBB2222", "P_CCCC3333"], 1)
        text = dc.to_text(request)
        self.assertEqual(refs, {"p01": "P_AAAA1111", "p02": "P_BBBB2222", "p03": "P_CCCC3333"})
        self.assertEqual(request["schema"], dc.REQUEST_SCHEMA)
        for sentinel in SENTINELS:
            self.assertNotIn(sentinel, text)
        first = request["people"][0]
        self.assertEqual((first["grade"], first["next"], first["target"], first["prevYear"]), ("Basic", "Advanced", {"grade": "Advanced", "state": "next"}, "same"))
        self.assertEqual(request["people"][1]["next"], None)
        self.assertEqual(request["people"][2]["target"], {"state": "none"})
        self.assertEqual([s["outcome"] for s in first["skills"]], ["all", "some", "none"])
        self.assertEqual(request["people"][2]["skills"][0]["outcome"], "some")

    def test_questions_are_shared_and_split_into_right_and_wrong(self):
        request, _ = dc.build_request(sample(), ["P_AAAA1111", "P_BBBB2222"], 1)
        self.assertEqual(len(request["questions"]), 7)
        s1 = request["people"][0]["skills"][0]
        self.assertEqual((len(s1["right"]), s1["wrong"]), (3, []))
        s2 = request["people"][0]["skills"][1]
        self.assertEqual((len(s2["right"]), len(s2["wrong"])), (1, 1))
        for ref in s1["right"] + s2["wrong"]:
            self.assertIn(ref, request["questions"])
        self.assertIn("S1", request["guide"]["T"])


class AssembleTests(unittest.TestCase):
    def setUp(self):
        self.normalized = sample()
        self.ids = ["P_AAAA1111", "P_BBBB2222", "P_CCCC3333"]
        _, self.refs = dc.build_request(self.normalized, self.ids, 1)

    def assemble(self, response):
        return dc.assemble(self.refs, dc.parse_response(json.dumps(response, ensure_ascii=False)), self.normalized)

    def test_good_response_fills_ids_titles_and_keys_and_passes_validator(self):
        assembled = self.assemble(good_response(self.refs))
        self.assertEqual([d["employeeId"] for d in assembled], self.ids)
        self.assertEqual([s["title"] for s in assembled[0]["skills"]], ["S1", "S2", "S3"])
        self.assertEqual(assembled[0]["skills"][0]["evidenceQuestionKeys"], ["k1", "k2", "k3"])
        self.assertEqual(set(assembled[0]), {"employeeId", "summary", "strengths", "weaknesses", "skills"})
        vd.validate(self.normalized, assembled)
        self.assertEqual(dc.retry_problems(self.normalized, self.refs, assembled), [])

    def test_response_order_does_not_matter(self):
        response = good_response(self.refs)
        response["diagnostics"].reverse()
        response["diagnostics"][0]["skills"].reverse()
        self.assertEqual(self.assemble(response)[0]["skills"][0]["title"], "S1")

    def test_code_fence_is_tolerated_and_broken_json_is_not(self):
        body = json.dumps(good_response(self.refs), ensure_ascii=False)
        self.assertEqual(len(dc.parse_response("```json\n" + body + "\n```")["diagnostics"]), 3)
        for broken in (body[:200], "", "죄송합니다", "```json\n" + body[:200]):
            with self.assertRaises(dc.ContractError) as caught:
                dc.parse_response(broken)
            self.assertEqual(caught.exception.code, "RESPONSE_NOT_JSON")

    def assert_rejected(self, mutate, code):
        response = good_response(self.refs)
        mutate(response)
        with self.assertRaises(dc.ContractError) as caught:
            self.assemble(response)
        self.assertEqual(caught.exception.code, code)

    def test_shape_errors_are_hard_failures(self):
        self.assert_rejected(lambda r: r["diagnostics"].pop(), "REF_MISMATCH")
        self.assert_rejected(lambda r: r["diagnostics"][0].update(ref="p09"), "REF_MISMATCH")
        self.assert_rejected(lambda r: r["diagnostics"][1].update(extra=1), "FIELD_SET")
        self.assert_rejected(lambda r: r["diagnostics"][0]["skills"].pop(), "SKILL_REF_MISMATCH")
        self.assert_rejected(lambda r: r["diagnostics"][0]["skills"][0].update(s="s9"), "SKILL_REF_MISMATCH")
        self.assert_rejected(lambda r: r["diagnostics"][0]["skills"][0].update(comment=None), "FIELD_TYPE")
        self.assert_rejected(lambda r: r["diagnostics"][0]["skills"][0].update(s=1), "FIELD_TYPE")
        self.assert_rejected(lambda r: r["diagnostics"][0]["skills"][0].update(s=None), "FIELD_TYPE")
        self.assert_rejected(lambda r: r["diagnostics"][0].update(strengths=["가"] * 5), "FIELD_TYPE")
        self.assert_rejected(lambda r: r["diagnostics"][0].update(summary=None), "FIELD_TYPE")
        self.assert_rejected(lambda r: r.update(diagnostics={}), "RESPONSE_SHAPE")
        self.assert_rejected(lambda r: (r.pop("diagnostics"), r.update(error="INPUT_INVALID", detail="people 없음")), "AGENT_REPORTED_ERROR")

    def test_text_rule_violations_become_per_field_problems(self):
        response = good_response(self.refs)
        response["diagnostics"][0]["summary"] = "너무 짧은 글입니다."
        response["diagnostics"][0]["skills"][1]["comment"] = prose(3, 135) + " 부족합니다."
        response["diagnostics"][2]["strengths"] = [prose(2, 95)]
        assembled = self.assemble(response)
        problems = dc.retry_problems(self.normalized, self.refs, assembled)
        found = {(p["ref"], p["field"], p["code"]) for p in problems}
        self.assertIn(("p01", "summary", "LENGTH_RANGE"), found)
        self.assertIn(("p01", "s2", "FORBIDDEN_WORD"), found)
        self.assertIn(("p03", "strengths", "ITEM_COUNT"), found)
        self.assertEqual({p["ref"] for p in problems}, {"p01", "p03"})

    def test_review_only_codes_are_not_asked_again(self):
        assembled = self.assemble(good_response(self.refs))
        first = assembled[0]["employeeId"]
        def fake(diagnostic, candidate):
            flags = [{"field": "strengths", "code": "HIGHLIGHT_NO_EVIDENCE", "message": "검수"}]
            if diagnostic["employeeId"] != first:
                flags.append({"field": "strengths", "code": "HIGHLIGHT_OVERPRAISE", "message": "과장"})
            return flags
        with mock.patch.object(dc.vd, "text_check_results", fake):
            problems = dc.retry_problems(self.normalized, self.refs, assembled)
        self.assertEqual({p["code"] for p in problems}, {"HIGHLIGHT_OVERPRAISE"})
        self.assertNotIn("p01", {p["ref"] for p in problems})

    def test_retry_request_has_only_flagged_people_and_their_previous_text(self):
        response = good_response(self.refs)
        response["diagnostics"][2]["weaknesses"][0] = "취약한 영역입니다."
        assembled = self.assemble(response)
        retry, subset = dc.build_retry_request(self.normalized, self.refs, assembled, 1, 2)
        self.assertEqual(subset, {"p03": "P_CCCC3333"})
        self.assertEqual([p["ref"] for p in retry["people"]], ["p03"])
        self.assertEqual(retry["attempt"], 2)
        self.assertEqual([x["ref"] for x in retry["retry"]["previous"]], ["p03"])
        self.assertEqual(retry["retry"]["previous"][0]["weaknesses"][0], "취약한 영역입니다.")
        self.assertTrue(all(p["ref"] == "p03" for p in retry["retry"]["problems"]))
        self.assertNotIn("evidenceQuestionKeys", json.dumps(retry))
        self.assertIsNone(dc.build_retry_request(self.normalized, self.refs, self.assemble(good_response(self.refs)), 1, 2))

    def test_round_trip_of_a_stored_diagnostic(self):
        assembled = self.assemble(good_response(self.refs))
        candidates = {c["id"]: c for c in self.normalized["candidates"]}
        again = {"diagnostics": [dc.to_model_output(d, candidates[d["employeeId"]], f"p{i:02d}") for i, d in enumerate(assembled, 1)]}
        self.assertEqual(self.assemble(again), assembled)

    def test_key_order_is_not_part_of_the_contract(self):
        assembled = self.assemble(good_response(self.refs))
        shuffled = json.loads(json.dumps(assembled))
        shuffled[0]["skills"][0]["evidenceQuestionKeys"].reverse()
        self.assertTrue(dc.same_diagnostics(assembled, shuffled))
        shuffled[0]["summary"] += "요"
        self.assertFalse(dc.same_diagnostics(assembled, shuffled))


# 기록은 핵심 요약을 2개씩 채우고 서술형 부분 점수 스킬을 2~3문장으로 쓰던 때의 글이라, 그 뒤 바뀐 규칙의 코드는 보지 않는다
RULES_AFTER_RECORDS = frozenset({"ITEM_COUNT", "HIGHLIGHT_SKILL", "HIGHLIGHT_CONFLICT", "HIGHLIGHT_OVERPRAISE", "UNDETERMINED", "SENTENCE_COUNT"})


@unittest.skipUnless(os.path.isdir(BASELINE), "기록 폴더가 없어 건너뜁니다 (DIAG_BASELINE_RESULTS로 지정 가능).")
class RecordedDiagnosticsTests(unittest.TestCase):
    def test_every_recorded_diag_file_roundtrips_and_passes_validator(self):
        folders = [os.path.join(BASELINE, name) for name in sorted(os.listdir(BASELINE)) if os.path.isdir(os.path.join(BASELINE, name))]
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            code = dc.check_records(folders, RULES_AFTER_RECORDS)
        self.assertEqual(code, 0, buffer.getvalue())


DRAFT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents", "certification-diagnostics-draft", "settings.mcs.yml")
EXISTING = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "agents", "certification-operations", "settings.mcs.yml")


class DraftInstructionTests(unittest.TestCase):
    """초안 지침의 숫자와 출력 스키마가 검증기·규약 구현과 어긋나지 않는지 본다. 모델 품질은 보지 않는다."""

    def setUp(self):
        with open(DRAFT, encoding="utf-8") as handle:
            self.text = handle.read()

    def test_lengths_match_validator(self):
        for kind in ("growth", "highlight", "skill"):
            low, high = vd.LENGTHS[kind]
            self.assertIn(f"{low}~{high}자", self.text)

    def test_output_schema_and_forbidden_words_are_stated(self):
        for key in sorted(dc.PERSON_KEYS) + ["diagnostics", "s", "comment"]:
            self.assertIn(f'"{key}"', self.text)
        for word in vd.FORBIDDEN_WORDS:
            self.assertIn(word, self.text)
        self.assertIn(dc.REQUEST_SCHEMA, self.text)

    def test_model_is_not_asked_for_app_filled_fields(self):
        for name in ("evidenceQuestionKeys", "employeeId"):
            self.assertNotIn(name, self.text)

    def test_old_processing_work_is_explicitly_ruled_out(self):
        for phrase in ("contoso-processing", "runId", "SharePoint", "Python", "INPUT_INVALID"):
            self.assertIn(phrase, self.text)
        self.assertNotIn("normalized.json", self.text)
        self.assertNotIn("diagnostics.json", self.text)

    def test_replacement_keeps_identity_of_existing_agent_and_changes_only_instructions(self):
        try:
            import yaml
        except ImportError:
            self.skipTest("PyYAML이 없어 건너뜁니다.")
        with open(EXISTING, encoding="utf-8") as handle:
            existing = yaml.safe_load(handle)
        draft = yaml.safe_load(self.text)
        for config in (existing, draft):
            config["configuration"]["agentSettings"]["instructions"] = None
        self.assertEqual(draft, existing)


if __name__ == "__main__":
    unittest.main()
