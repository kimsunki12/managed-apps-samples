import copy
import json
import unittest
from pathlib import Path

from jsonschema import Draft4Validator, ValidationError


class NativeDiagnosticSchemaTests(unittest.TestCase):
    def setUp(self):
        self.schema = json.loads(
            Path(__file__).with_name("native_diagnostics.schema.json").read_text(encoding="utf-8")
        )
        self.row = {
            "Title": "44b11367-fc65-4272-858e-f33621f59098:90000001",
            "RunId": "44b11367-fc65-4272-858e-f33621f59098",
            "BatchKey": "2030-1",
            "EmployeeId": "90000001",
            "Status": "Draft",
            "Draft": {
                "employeeId": "90000001",
                "summary": "A grounded diagnostic summary",
                "strengths": ["An evidence-grounded strength"],
                "weaknesses": [],
                "skills": [{
                    "title": "Actual skill",
                    "comment": "A complete evidence-grounded explanation",
                    "evidenceQuestionKeys": ["a" * 64],
                }],
            },
            "Evidence": [{
                "employeeId": "90000001",
                "track": "Cloud",
                "skill": "Actual skill",
                "rate": 100,
                "questions": [{
                    "questionKey": "a" * 64,
                    "title": "Actual source question",
                    "correct": True,
                    "earned": 25,
                    "max": 25,
                    "explanation": "Actual source explanation",
                    "sourceFile": "source.docx",
                    "sourceTable": 1,
                }],
            }],
        }
        self.validator = Draft4Validator(self.schema)

    def assert_rejected(self, row):
        with self.assertRaises(ValidationError):
            self.validator.validate([row])

    def test_schema_is_valid_draft4(self):
        Draft4Validator.check_schema(self.schema)

    def test_accepts_complete_projection(self):
        self.validator.validate([self.row])

    def test_rejects_actual_null_evidence_shape(self):
        self.row["Evidence"] = None
        self.assert_rejected(self.row)

    def test_rejects_empty_or_missing_evidence(self):
        for value in ([], "", {}):
            with self.subTest(value=value):
                row = copy.deepcopy(self.row)
                row["Evidence"] = value
                self.assert_rejected(row)
        del self.row["Evidence"]
        self.assert_rejected(self.row)

    def test_rejects_empty_result_array(self):
        with self.assertRaises(ValidationError):
            self.validator.validate([])

    def test_rejects_each_missing_source_question_field(self):
        for key in self.row["Evidence"][0]["questions"][0]:
            with self.subTest(key=key):
                row = copy.deepcopy(self.row)
                del row["Evidence"][0]["questions"][0][key]
                self.assert_rejected(row)

    def test_rejects_shortened_question_key_and_missing_skill_comment(self):
        row = copy.deepcopy(self.row)
        row["Evidence"][0]["questions"][0]["questionKey"] = "a" * 63
        self.assert_rejected(row)
        del self.row["Draft"]["skills"][0]["comment"]
        self.assert_rejected(self.row)

    def test_rejects_number_boolean_substitution_and_zero_maximum(self):
        for key, value in (("correct", 1), ("earned", False), ("max", 0), ("sourceTable", 1.5)):
            with self.subTest(key=key, value=value):
                row = copy.deepcopy(self.row)
                row["Evidence"][0]["questions"][0][key] = value
                self.assert_rejected(row)

    def test_rejects_score_changes_in_diagnostic_payload(self):
        self.row["Draft"]["finalScore"] = 100
        self.assert_rejected(self.row)

    def test_rejects_blank_prose_and_duplicate_evidence_keys(self):
        row = copy.deepcopy(self.row)
        row["Draft"]["summary"] = " " * 20
        self.assert_rejected(row)
        self.row["Draft"]["skills"][0]["evidenceQuestionKeys"].append("a" * 64)
        self.assert_rejected(self.row)

    def test_rejects_non_draft_status(self):
        self.row["Status"] = "Confirmed"
        self.assert_rejected(self.row)

    def test_current_run_constraints_reject_other_run_or_batch(self):
        schema = copy.deepcopy(self.schema)
        for key in ("RunId", "BatchKey"):
            schema["items"]["properties"][key]["enum"] = [self.row[key]]
        validator = Draft4Validator(schema)
        validator.validate([self.row])
        for key, value in (("RunId", "0daf7250-f55e-4695-b48a-0d80abc41513"), ("BatchKey", "2031-1")):
            with self.subTest(key=key):
                row = copy.deepcopy(self.row)
                row[key] = value
                with self.assertRaises(ValidationError):
                    validator.validate([row])


if __name__ == "__main__":
    unittest.main()
