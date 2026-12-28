import copy
import json
import sys
import unittest
from pathlib import Path


SCRIPTS = Path(__file__).resolve().parents[1] / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.dont_write_bytecode = True
sys.path.insert(0, str(SCRIPTS))
import result_payloads

PERSON = "P9b823044c61d6496"


class ResultPayloadTests(unittest.TestCase):
    def setUp(self):
        candidate = {key: "" for key in result_payloads.REQUIRED_FIELDS}
        candidate.update(id=PERSON, name="Example", track="Cloud",
                         finalScore=55, finalGrade="Basic", effectiveGrade="Basic",
                         skills=[{"title": "Actual skill", "rate": 75}], certificates=[])
        self.normalized = {
            "completedStep": 3, "runId": "44b11367-fc65-4272-858e-f33621f59098",
            "batchKey": "2030-1", "candidates": [candidate],
        }
        self.rows = result_payloads.result_rows(self.normalized)
        self.normalized["diagnosticEvidence"] = [{
            "employeeId": PERSON, "skill": "Actual skill",
            "questions": [{"questionKey": "actual-question", "correct": True}],
        }]
        self.drafts = [{
            "employeeId": PERSON, "summary": "Actual grounded summary",
            "strengths": ["A grounded strength"], "weaknesses": [],
            "skills": [{"title": "Actual skill", "comment": "A grounded explanation",
                        "evidenceQuestionKeys": ["actual-question"]}],
        }]
        self.normalized["questions"] = [{"key": "actual-question"}]
        self.normalized["responses"] = [{
            "employeeId": PERSON, "questionKey": "actual-question", "earned": 25, "correct": True,
        }]

    def test_preserves_entire_candidate_including_extra_fields(self):
        self.normalized["candidates"][0]["futureField"] = {"actual": [1, "value"]}
        rows = result_payloads.result_rows(self.normalized)
        self.assertEqual(json.loads(rows[0]["CandidateJSON"]), self.normalized["candidates"][0])
        self.assertEqual(result_payloads.verify_stored(self.normalized, rows), 1)

    def test_person_key_is_the_row_identity_and_employee_no_is_optional(self):
        self.assertNotIn("maskedId", result_payloads.REQUIRED_FIELDS)
        self.assertNotIn("employeeNo", result_payloads.REQUIRED_FIELDS)
        self.assertNotIn("employeeNo", self.normalized["candidates"][0])
        self.assertEqual(self.rows[0]["EmployeeId"], PERSON)
        self.assertEqual(result_payloads.verify_stored(self.normalized, self.rows), 1)

    def test_keeps_optional_employee_no_and_legacy_masked_id_in_candidate_json(self):
        self.normalized["candidates"][0].update(employeeNo="E-12345", maskedId="1234XXXX")
        rows = result_payloads.result_rows(self.normalized)
        stored = json.loads(rows[0]["CandidateJSON"])
        self.assertEqual((stored["employeeNo"], stored["maskedId"]), ("E-12345", "1234XXXX"))
        self.assertEqual(rows[0]["EmployeeId"], PERSON)
        self.assertEqual(result_payloads.verify_stored(self.normalized, rows), 1)
        stored["employeeNo"] = "E-99999"
        rows[0]["CandidateJSON"] = json.dumps(stored)
        with self.assertRaisesRegex(ValueError, "differs"):
            result_payloads.verify_stored(self.normalized, rows)

    def test_rejects_actual_compact_live_shape(self):
        compact = {"id": PERSON, "finalScore": 55, "finalGrade": "Basic", "effectiveGrade": "Basic"}
        self.rows[0]["CandidateJSON"] = json.dumps(compact)
        with self.assertRaisesRegex(ValueError, "incomplete"):
            result_payloads.verify_stored(self.normalized, self.rows)

    def test_rejects_changed_nested_value(self):
        candidate = copy.deepcopy(self.normalized["candidates"][0])
        candidate["skills"][0]["rate"] = 100
        self.rows[0]["CandidateJSON"] = json.dumps(candidate)
        with self.assertRaisesRegex(ValueError, "differs"):
            result_payloads.verify_stored(self.normalized, self.rows)

    def test_rejects_wrong_run_and_score_columns(self):
        for key, value in [("RunId", "another-run"), ("FinalScore", 80)]:
            with self.subTest(key=key):
                rows = copy.deepcopy(self.rows)
                rows[0][key] = value
                with self.assertRaisesRegex(ValueError, key):
                    result_payloads.verify_stored(self.normalized, rows)

    def test_rejects_missing_or_duplicate_people(self):
        with self.assertRaises(ValueError):
            result_payloads.verify_stored(self.normalized, [])
        self.normalized["candidates"].append(copy.deepcopy(self.normalized["candidates"][0]))
        with self.assertRaisesRegex(ValueError, "duplicate"):
            result_payloads.result_rows(self.normalized)

    def test_accepts_sharepoint_and_native_fields(self):
        self.assertEqual(result_payloads.verify_stored(self.normalized, {"value": self.rows}), 1)
        native = [{"fields": [{"Key": k, "Value": v} for k, v in self.rows[0].items()]}]
        self.assertEqual(result_payloads.verify_stored(self.normalized, native), 1)

    def test_rejects_missing_calculated_app_fields(self):
        del self.normalized["candidates"][0]["monitoUrl"]
        with self.assertRaisesRegex(ValueError, "app contract"):
            result_payloads.result_rows(self.normalized)

    def test_rejects_boolean_number_substitution(self):
        self.normalized["candidates"][0]["isVibeTrack"] = False
        rows = result_payloads.result_rows(self.normalized)
        candidate = json.loads(rows[0]["CandidateJSON"])
        candidate["isVibeTrack"] = 0
        rows[0]["CandidateJSON"] = json.dumps(candidate)
        with self.assertRaisesRegex(ValueError, "differs"):
            result_payloads.verify_stored(self.normalized, rows)

    def test_round_trips_complete_diagnosis_and_source_evidence(self):
        rows = result_payloads.diagnostic_rows(self.normalized, self.drafts)
        self.assertEqual(json.loads(rows[0]["DiagnosticJSON"]), self.drafts[0])
        self.assertEqual(json.loads(rows[0]["EvidenceJSON"]), self.normalized["diagnosticEvidence"])
        self.assertEqual(result_payloads.verify_stored_diagnostics(self.normalized, self.drafts, rows), 1)
        native = [{"fields": [{"Key": k, "Value": v} for k, v in rows[0].items()]}]
        self.assertEqual(result_payloads.verify_stored_diagnostics(self.normalized, self.drafts, {"value": native}), 1)

    def test_rejects_actual_native_diagnosis_missing_skills(self):
        rows = result_payloads.diagnostic_rows(self.normalized, self.drafts)
        compact = copy.deepcopy(self.drafts[0])
        del compact["skills"]
        rows[0]["DiagnosticJSON"] = json.dumps(compact)
        with self.assertRaisesRegex(ValueError, "DiagnosticJSON"):
            result_payloads.verify_stored_diagnostics(self.normalized, self.drafts, rows)
        with self.assertRaises(ValueError):
            result_payloads.diagnostic_rows(self.normalized, [compact])

    def test_rejects_changed_evidence_and_review_state(self):
        for key, value in [("EvidenceJSON", "[]"), ("Status", "Confirmed")]:
            with self.subTest(key=key):
                rows = result_payloads.diagnostic_rows(self.normalized, self.drafts)
                rows[0][key] = value
                with self.assertRaisesRegex(ValueError, key):
                    result_payloads.verify_stored_diagnostics(self.normalized, self.drafts, rows)

    def test_rejects_duplicate_diagnoses_and_extra_score_fields(self):
        rows = result_payloads.diagnostic_rows(self.normalized, self.drafts)
        with self.assertRaises(ValueError):
            result_payloads.verify_stored_diagnostics(self.normalized, self.drafts, rows * 2)
        self.drafts[0]["finalScore"] = 100
        with self.assertRaises(ValueError):
            result_payloads.diagnostic_rows(self.normalized, self.drafts)

    def test_round_trips_complete_responses(self):
        rows = result_payloads.response_rows(self.normalized)
        self.assertEqual(result_payloads.verify_stored_responses(self.normalized, {"value": rows}), 1)
        native = [{"fields": [{"Key": k, "Value": v} for k, v in rows[0].items()]}]
        self.assertEqual(result_payloads.verify_stored_responses(self.normalized, native), 1)

    def test_rejects_fabricated_response_hash(self):
        rows = result_payloads.response_rows(self.normalized)
        rows[0]["QuestionKey"] = "actual-q-invented-suffix"
        with self.assertRaisesRegex(ValueError, "identity"):
            result_payloads.verify_stored_responses(self.normalized, rows)

    def test_rejects_response_numeric_and_boolean_changes(self):
        for key, value in [("Earned", 0), ("Correct", 1), ("RunId", "another-run")]:
            with self.subTest(key=key):
                rows = result_payloads.response_rows(self.normalized)
                rows[0][key] = value
                with self.assertRaisesRegex(ValueError, key):
                    result_payloads.verify_stored_responses(self.normalized, rows)

    def test_rejects_duplicate_calculated_response(self):
        self.normalized["responses"] *= 2
        with self.assertRaisesRegex(ValueError, "duplicate"):
            result_payloads.response_rows(self.normalized)


if __name__ == "__main__":
    unittest.main()
