import contextlib
import copy
import io
import json
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from build_simple_workflow import NOTIFY_TO_ENV, OFFICE365_REFERENCE, OFFICE365_REFERENCE_ENV, build, main
from test_native_workflow import baseline, actions_by_name, LocalGate
from test_result_payloads import ResultPayloadTests
import verify_artifacts

BACKEND = Path(__file__).resolve().parent
TEXT_CASES = Path(__file__).resolve().parents[1] / "tests" / "fixtures" / "diagnosisTextCases.json"
# 합성 값만 쓴다. 저장소 어디에도 실제 주소를 적지 않는다는 점을 아래 시험이 지킨다
NOTIFY_ADDRESS = "notify@example.com"
ADDRESS_LIKE = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}")


class SimpleWorkflowTests(unittest.TestCase):
    def setUp(self):
        self.document = build(baseline())
        self.definition = self.document["properties"]["definition"]
        self.actions = actions_by_name(self.definition["actions"])
        self.graph = next(iter(self.definition["triggers"].values()))["metadata"]["associatedData"]["graph"]

    def test_actual_graph_is_small_and_has_no_per_record_loops(self):
        self.assertLessEqual(len(self.graph["nodes"]), 19)
        self.assertFalse(any(n["type"] == "loop" for n in self.graph["nodes"]))
        self.assertFalse(any(a["type"] == "Foreach" for a in self.actions.values()))
        self.assertEqual(sum(n["type"] == "agent" for n in self.graph["nodes"]), 1)

    def test_no_writes_to_six_duplicated_business_lists(self):
        encoded = json.dumps(self.definition, ensure_ascii=False)
        for name in ("CONTOSO_Candidates", "CONTOSO_QuestionBank", "CONTOSO_Responses", "CONTOSO_Results", "CONTOSO_SkillResults", "CONTOSO_Diagnostics"):
            self.assertNotIn(name, encoded)

    def test_all_state_writes_keep_exact_etags_and_supported_native_expressions(self):
        merges = [a["inputs"]["parameters"] for a in self.actions.values() if a["type"] == "OpenApiConnection"
                  and a["inputs"]["parameters"].get("parameters/headers", {}).get("X-HTTP-Method") == "MERGE"]
        self.assertEqual(len(merges), 5)
        self.assertTrue(all(p["parameters/headers"]["IF-MATCH"] != "*" for p in merges))
        gate = LocalGate({}, {})
        receipt = json.loads(gate.evaluate(self.actions["요청_접수"]["inputs"]["parameters"]["parameters/body"]))
        self.assertEqual(receipt["Status"], "Running")
        self.assertNotIn("workflow()", json.dumps(self.document))
        for node in self.graph["nodes"]:
            for condition in node.get("data", {}).get("config", {}).get("conditions", []):
                self.assertNotIn("\\u", condition["expression"])

    def test_validation_result_mail_is_off_until_an_office365_reference_is_set(self):
        self.assertEqual(OFFICE365_REFERENCE, "")
        for name in ("결과_파일_조회", "검수_대상_추리기", "알림_결과_조회", "알림_실패_확인", "알림_공개_확인", "실패_알림_메일", "공개_알림_메일"):
            self.assertNotIn(name, self.actions)
        references = self.document["properties"]["connectionReferences"]
        self.assertEqual(references, baseline()["properties"]["connectionReferences"])
        self.assertNotIn("shared_office365", references)
        self.assertEqual(self.graph["connectionReferences"], references)

    def test_committed_native_simple_workflow_is_what_the_builder_makes_from_the_designer_export(self):
        source = json.loads((BACKEND / "native_workflow.json").read_text(encoding="utf-8"))
        generated = json.dumps(build(source), ensure_ascii=False, indent=2)
        committed = (BACKEND / "native_simple_workflow.json").read_text(encoding="utf-8")
        self.assertEqual(generated, committed, "native_simple_workflow.json은 손으로 고치지 말고 build_simple_workflow.py로 다시 만든다")

    def test_no_mail_address_is_written_in_the_builder_or_its_committed_output(self):
        for name in ("build_simple_workflow.py", "native_simple_workflow.json"):
            self.assertEqual(ADDRESS_LIKE.findall((BACKEND / name).read_text(encoding="utf-8")), [], f"{name}에 이메일 주소가 적혀 있다")

    def test_cancelled_failed_and_unprepared_requests_cannot_publish(self):
        condition = self.actions["결과_파일_준비_완료"]["expression"]["and"][0]["equals"][0]
        for status, step, expected in [("Running", 3, True), ("Running", 1, False), ("Cancelled", 3, False),
                                       ("CancelRequested", 3, False), ("Failed", 3, False), ("AwaitingReview", 4, False)]:
            gate = LocalGate({}, {"body": {"Title": "run", "BatchKey": "2030-1"}}, {
                "처리_결과_확인": {"Title": "run", "BatchKey": "2030-1", "Status": status,
                              "Step": step, "ResultStorageVersion": "files-v1", "ResultCount": 10},
            })
            self.assertEqual(gate.evaluate(condition), expected)

    def test_review_limit_hold_is_a_separate_warned_path_and_not_a_generic_failure(self):
        hold = self.actions["검수_건수_확인"]["expression"]["and"][0]["equals"][0]
        generic = self.actions["준비_실패_확인"]["expression"]["and"][0]["equals"][0]
        publish = self.actions["결과_파일_준비_완료"]["expression"]["and"][0]["equals"][0]
        for step, expect_hold, expect_publish in [(5, True, False), (3, False, True), (1, False, False)]:
            gate = LocalGate({}, {"body": {"Title": "run", "BatchKey": "2030-1"}}, {
                "처리_결과_확인": {"Title": "run", "BatchKey": "2030-1", "Status": "Running",
                              "Step": step, "ResultStorageVersion": "files-v1", "ResultCount": 10},
            })
            self.assertEqual(gate.evaluate(hold), expect_hold)
            self.assertEqual(gate.evaluate(publish), expect_publish)
        self.assertIn("검수_건수_초과_보류", self.actions)
        self.assertIn("Warning", json.dumps(self.actions["검수_보류_이력"], ensure_ascii=False))
        self.assertTrue(generic)

    def test_agent_transport_failure_is_observed_without_changing_cancelled_requests(self):
        continuation = self.actions["처리_결과_확인"]["runAfter"]
        self.assertEqual(continuation, {"인증제_처리_Agent": ["Succeeded", "Failed", "TimedOut"]})
        condition = self.actions["준비_실패_확인"]["expression"]["and"][0]["equals"][0]
        for status in ("Running", "Cancelled", "CancelRequested", "Completed", "Failed"):
            gate = LocalGate({}, {"body": {"Title": "run", "BatchKey": "2030-1"}}, {
                "처리_결과_확인": {"Title": "run", "BatchKey": "2030-1", "Status": status},
            })
            self.assertEqual(gate.evaluate(condition), status == "Running")


class ValidationNotifyTests(unittest.TestCase):
    """Office 365 Outlook 연결 참조와 받는 사람 주소를 함께 줄 때만 들어가는 검증 결과 알림 메일 단계"""

    reference = "new_sharedoffice365_test"

    def setUp(self):
        self.document = build(baseline(), office365_reference=self.reference, notify_to=NOTIFY_ADDRESS)
        self.definition = self.document["properties"]["definition"]
        self.actions = actions_by_name(self.definition["actions"])
        self.graph = next(iter(self.definition["triggers"].values()))["metadata"]["associatedData"]["graph"]

    def test_notify_step_only_adds_its_own_actions_and_no_loops(self):
        default = actions_by_name(build(baseline())["properties"]["definition"]["actions"])
        self.assertEqual(set(self.actions) - set(default), {
            "결과_파일_조회", "검수_대상_추리기", "알림_결과_조회", "알림_실패_확인",
            "알림_공개_확인", "실패_알림_메일", "공개_알림_메일",
        })
        self.assertFalse(set(default) - set(self.actions))
        self.assertFalse(any(n["type"] == "loop" for n in self.graph["nodes"]))
        self.assertFalse(any(a["type"] == "Foreach" for a in self.actions.values()))

    def test_validation_result_mail_runs_after_any_outcome_and_splits_failed_and_published(self):
        self.assertEqual(self.actions["알림_결과_조회"]["runAfter"], {"결과_파일_준비_완료": ["Succeeded", "Failed", "Skipped", "TimedOut"]})
        failed = self.actions["알림_실패_확인"]["expression"]["and"][0]["equals"][0]
        published = self.actions["알림_공개_확인"]["expression"]["and"][0]["equals"][0]
        for status, expect_failed, expect_published in [("Failed", True, False), ("AwaitingReview", False, True), ("Cancelled", False, False)]:
            gate = LocalGate({}, {"body": {"Title": "run", "BatchKey": "2030-1"}}, {"알림_결과_조회": {"Status": status}})
            self.assertEqual(gate.evaluate(failed), expect_failed)
            self.assertEqual(gate.evaluate(published), expect_published)
        for name in ("실패_알림_메일", "공개_알림_메일"):
            host = self.actions[name]["inputs"]["host"]
            self.assertEqual((host["connectionName"], host["operationId"]), ("shared_office365", "SendEmailV2"))
            self.assertEqual(self.actions[name]["inputs"]["parameters"]["emailMessage/To"], NOTIFY_ADDRESS)
        self.assertIn("RunError", self.actions["실패_알림_메일"]["inputs"]["parameters"]["emailMessage/Body"])
        where = self.actions["검수_대상_추리기"]["inputs"]["where"]
        for term in ("review", "isVibeTrack", "certBonus"):
            self.assertIn(term, where)

    def test_completion_mail_gives_the_review_count_and_points_bounces_to_the_app(self):
        completion = self.actions["공개_알림_메일"]["inputs"]["parameters"]
        self.assertIn("검수 대상 @{length(", completion["emailMessage/Subject"])
        self.assertIn("ResultCount", completion["emailMessage/Body"])
        self.assertIn("반송은 앱에서 확인", completion["emailMessage/Body"])
        self.assertNotIn("반송은 앱에서 확인", self.actions["실패_알림_메일"]["inputs"]["parameters"]["emailMessage/Body"])

    def test_the_recipient_is_trimmed_and_every_mail_goes_to_that_one_address(self):
        padded = build(baseline(), office365_reference=self.reference, notify_to="  " + NOTIFY_ADDRESS + "\t")
        mails = [a for a in actions_by_name(padded["properties"]["definition"]["actions"]).values()
                 if a["type"] == "OpenApiConnection" and a["inputs"]["host"]["operationId"] == "SendEmailV2"]
        self.assertEqual(len(mails), 2)
        self.assertEqual({m["inputs"]["parameters"]["emailMessage/To"] for m in mails}, {NOTIFY_ADDRESS})
        node_targets = [n["data"]["config"]["parameters"]["emailMessage/To"] for n in next(iter(
            padded["properties"]["definition"]["triggers"].values()))["metadata"]["associatedData"]["graph"]["nodes"]
            if n.get("data", {}).get("config", {}).get("operationName") == "SendEmailV2"]
        self.assertEqual(node_targets, [NOTIFY_ADDRESS, NOTIFY_ADDRESS])

    def test_office365_reference_is_added_and_the_baseline_references_are_kept(self):
        original = baseline()["properties"]["connectionReferences"]
        references = self.document["properties"]["connectionReferences"]
        self.assertEqual({key: value for key, value in references.items() if key != "shared_office365"}, original)
        self.assertEqual(references["shared_office365"], {
            "api": {"name": "shared_office365"},
            "connection": {"connectionReferenceLogicalName": self.reference},
            "runtimeSource": "embedded",
        })
        self.assertEqual(self.graph["connectionReferences"], references)

    def test_a_mail_step_without_a_recipient_is_refused_and_never_defaults_to_anyone(self):
        for missing in (None, "", "   "):
            with self.assertRaises(ValueError) as caught:
                build(baseline(), office365_reference=self.reference, notify_to=missing)
            self.assertIn(NOTIFY_TO_ENV, str(caught.exception))

    def test_a_recipient_without_a_connection_reference_is_refused_instead_of_silently_dropped(self):
        for reference in (None, ""):
            with self.assertRaises(ValueError) as caught:
                build(baseline(), office365_reference=reference, notify_to=NOTIFY_ADDRESS)
            self.assertIn(OFFICE365_REFERENCE_ENV, str(caught.exception))
            self.assertNotIn(NOTIFY_ADDRESS, str(caught.exception))

    def test_only_one_plain_address_is_accepted_and_it_is_never_echoed_in_the_error(self):
        for bad in ("a@example.com;b@example.com", "a@example.com, b@example.com", "홍길동 <a@example.com>",
                    "a b@example.com", "no-at-sign", "a@localhost", '"a"@example.com', "a@@example.com"):
            with self.assertRaises(ValueError) as caught:
                build(baseline(), office365_reference=self.reference, notify_to=bad)
            self.assertNotIn("example.com", str(caught.exception))


class BuilderCommandTests(unittest.TestCase):
    """만들기 명령: 받는 사람 주소는 인수나 환경 변수로만 받고, 화면에는 주소를 적지 않는다"""

    def run_command(self, *args, env=None):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "native_simple_workflow.json"
            argv = ["build_simple_workflow.py", "--baseline", str(BACKEND / "native_workflow.json"), "--output", str(output), *args]
            out, err, code = io.StringIO(), io.StringIO(), 0
            with mock.patch.dict(os.environ), mock.patch.object(sys, "argv", argv), \
                    contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                for key in (NOTIFY_TO_ENV, OFFICE365_REFERENCE_ENV):
                    os.environ.pop(key, None)
                os.environ.update(env or {})
                try:
                    main()
                except SystemExit as stopped:
                    code = stopped.code
            written = output.read_text(encoding="utf-8") if output.exists() else None
        return code, out.getvalue(), err.getvalue(), written

    def mail_targets(self, written):
        document = json.loads(written)
        actions = actions_by_name(document["properties"]["definition"]["actions"])
        return [a["inputs"]["parameters"]["emailMessage/To"] for a in actions.values()
                if a["type"] == "OpenApiConnection" and a["inputs"]["host"]["operationId"] == "SendEmailV2"]

    def test_without_arguments_or_environment_values_no_mail_step_is_made(self):
        code, out, err, written = self.run_command()
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(json.loads(out)["loops"], 0)
        self.assertEqual(self.mail_targets(written), [])

    def test_arguments_make_the_mail_step_and_the_screen_never_shows_the_address(self):
        code, out, err, written = self.run_command("--office365-reference", "new_sharedoffice365_test", "--notify-to", NOTIFY_ADDRESS)
        self.assertEqual(code, 0)
        self.assertEqual(self.mail_targets(written), [NOTIFY_ADDRESS] * 2)
        self.assertIn("저장소에 올리지 말고", err)
        self.assertNotIn(NOTIFY_ADDRESS, out + err)

    def test_environment_values_work_the_same_way_as_arguments(self):
        code, out, err, written = self.run_command(env={OFFICE365_REFERENCE_ENV: "new_sharedoffice365_test", NOTIFY_TO_ENV: NOTIFY_ADDRESS})
        self.assertEqual(code, 0)
        self.assertEqual(self.mail_targets(written), [NOTIFY_ADDRESS] * 2)
        self.assertNotIn(NOTIFY_ADDRESS, out + err)

    def test_a_half_filled_request_stops_with_exit_code_2_and_writes_nothing(self):
        for args in (("--office365-reference", "new_sharedoffice365_test"), ("--notify-to", NOTIFY_ADDRESS),
                     ("--office365-reference", "new_sharedoffice365_test", "--notify-to", "a@example.com;b@example.com")):
            code, out, err, written = self.run_command(*args)
            self.assertEqual(code, 2)
            self.assertIsNone(written)
            self.assertNotIn("@example.com", out + err)


class ArtifactVerificationTests(unittest.TestCase):
    def setUp(self):
        fixture = ResultPayloadTests()
        fixture.setUp()
        self.normalized = fixture.normalized
        self.drafts = fixture.drafts

    def test_complete_actual_files_produce_only_a_small_publication_receipt(self):
        result = verify_artifacts.verify(self.normalized, self.drafts, copy.deepcopy(self.normalized), copy.deepcopy(self.drafts),
                                         self.normalized["runId"], self.normalized["batchKey"])
        self.assertEqual(result, {"Step": 3, "ResultStorageVersion": "files-v1", "ResultCount": 1, "RunError": ""})

    def test_more_than_the_review_limit_holds_publication_with_a_coded_error(self):
        normalized, drafts = copy.deepcopy(self.normalized), copy.deepcopy(self.drafts)
        verify_artifacts_limit = verify_artifacts.REVIEW_LIMIT
        try:
            verify_artifacts.REVIEW_LIMIT = 0
            drafts[0]["summary"] = "전체 평균보다 점수가 높은 응시자입니다."
            result = verify_artifacts.verify(normalized, drafts, copy.deepcopy(normalized), copy.deepcopy(drafts),
                                             normalized["runId"], normalized["batchKey"])
        finally:
            verify_artifacts.REVIEW_LIMIT = verify_artifacts_limit
        self.assertEqual(result["Step"], 5)
        self.assertTrue(result["RunError"].startswith("[REVIEW_LIMIT_EXCEEDED]"))

    def test_review_limit_counts_diagnosis_text_failures_but_not_clean_drafts(self):
        texts = json.loads(TEXT_CASES.read_text(encoding="utf-8"))["texts"]
        normalized, drafts = copy.deepcopy(self.normalized), copy.deepcopy(self.drafts)
        normalized["candidates"][0]["nextGradeName"] = "Advanced"
        # 스킬이 하나(정답률 75, 강점)뿐이라 핵심 요약은 잘한 점 1개·보완할 점 0개다(validate_diagnostics.highlight_picks)
        title = normalized["candidates"][0]["skills"][0]["title"]
        drafts[0].update(summary=texts["growth.basic"], strengths=[texts["highlight.strong1"].replace("운영체제(OS)", title)], weaknesses=[])
        drafts[0]["skills"][0]["comment"] = texts["skill.mixed"]

        def receipt():
            return verify_artifacts.verify(normalized, drafts, copy.deepcopy(normalized), copy.deepcopy(drafts),
                                           normalized["runId"], normalized["batchKey"])

        limit = verify_artifacts.REVIEW_LIMIT
        try:
            verify_artifacts.REVIEW_LIMIT = 0
            published = receipt()
            drafts[0]["strengths"].pop()
            held = receipt()
        finally:
            verify_artifacts.REVIEW_LIMIT = limit
        self.assertEqual(published, {"Step": 3, "ResultStorageVersion": "files-v1", "ResultCount": 1, "RunError": ""})
        self.assertEqual(held["Step"], 5)
        self.assertTrue(held["RunError"].startswith("[REVIEW_LIMIT_EXCEEDED]"))

    def test_changed_nested_saved_calculation_or_diagnosis_is_rejected(self):
        machine, drafts = copy.deepcopy(self.normalized), copy.deepcopy(self.drafts)
        machine["candidates"][0]["finalScore"] += 1
        with self.assertRaisesRegex(ValueError, "differ"):
            verify_artifacts.verify(self.normalized, self.drafts, machine, self.drafts, self.normalized["runId"], self.normalized["batchKey"])
        drafts[0]["summary"] = "Unexpected saved sentence"
        with self.assertRaisesRegex(ValueError, "differ"):
            verify_artifacts.verify(self.normalized, self.drafts, self.normalized, drafts, self.normalized["runId"], self.normalized["batchKey"])


if __name__ == "__main__":
    unittest.main()
