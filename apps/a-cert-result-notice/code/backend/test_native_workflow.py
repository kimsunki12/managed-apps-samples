"""Evaluate the generated gate locally; this does not emulate native publication."""

import copy
import json
import os
from pathlib import Path
import re
import unittest

from jsonschema import Draft4Validator, ValidationError

from build_native_workflow import Builder, build


def baseline():
    supplied = os.environ.get("CONTOSO_NATIVE_BASELINE")
    if supplied:
        return json.loads(Path(supplied).read_text(encoding="utf-8"))
    original = json.loads(Path(__file__).with_name("native_workflow.json").read_text(encoding="utf-8"))
    graph = next(iter(original["properties"]["definition"]["triggers"].values()))["metadata"]["associatedData"]["graph"]
    # Minimal metadata for unit tests only; production builds require the actual designer export.
    for kind in ("scope", "connector", "parsejson", "query", "select", "loop", "end"):
        graph["nodes"].append({
            "id": "test-" + kind, "name": kind,
            "type": "builtinFunction" if kind in ("parsejson", "query", "select") else kind,
            "data": {"config": {"operationId": kind, "connectionName": "shared_sharepointonline-1"}, "outcomes": []},
        })
    return original


def actions_by_name(actions):
    result = {}
    for name, action in actions.items():
        result[name] = action
        result.update(actions_by_name(action.get("actions", {})))
        result.update(actions_by_name(action.get("else", {}).get("actions", {})))
    return result


class LocalGate:
    """Interpret only the expressions used by the read/validate scope."""

    def __init__(self, reads, trigger, initial_bodies=None):
        self.reads = reads
        self.trigger = trigger
        self.bodies = dict(initial_bodies or {})
        self.loops = {}
        self.item = None
        self.writes = []

    def evaluate(self, expression):
        if not isinstance(expression, str) or not expression.startswith("@"):
            return expression
        tokens = re.findall(r"'(?:[^']|'')*'|[A-Za-z_][A-Za-z_0-9]*|-?\d+(?:\.\d+)?|\?\[|[(),\]]", expression[1:])
        position = 0

        def read():
            nonlocal position
            token = tokens[position]
            position += 1
            if token.startswith("'"):
                value = token[1:-1].replace("''", "'")
            elif re.fullmatch(r"-?\d+(?:\.\d+)?", token):
                value = float(token) if "." in token else int(token)
            elif token in ("true", "false", "null"):
                value = {"true": True, "false": False, "null": None}[token]
            else:
                if tokens[position] != "(":
                    raise AssertionError(f"Unsupported expression: {expression}")
                position += 1
                args = []
                while tokens[position] != ")":
                    args.append(read())
                    if tokens[position] == ",":
                        position += 1
                    elif tokens[position] != ")":
                        raise AssertionError(f"Unexpected expression token: {expression}")
                position += 1
                functions = {
                    "body": lambda name: self.bodies[name], "items": lambda name: self.loops[name],
                    "item": lambda: self.item, "triggerOutputs": lambda: self.trigger,
                    "string": lambda v: str(v) if isinstance(v, bool) else v if isinstance(v, str) else json.dumps(v, ensure_ascii=False),
                    "json": json.loads, "first": lambda v: v[0], "length": len,
                    "equals": lambda a, b: a == b and (not isinstance(a, bool) and not isinstance(b, bool) or type(a) is type(b)),
                    "and": lambda *v: all(v), "or": lambda *v: any(v),
                    "lessOrEquals": lambda a, b: a <= b, "concat": lambda *v: "".join(map(str, v)),
                    "coalesce": lambda *v: next((x for x in v if x is not None), None),
                    "empty": lambda v: v is None or v == "" or v == [] or v == {},
                    "setProperty": lambda obj, key, value: {**obj, key: value},
                    "utcNow": lambda: "2026-10-17T00:00:00Z",
                    "greater": lambda a, b: a > b,
                    "if": lambda condition, yes, no: yes if condition else no,
                    "createArray": lambda *values: list(values),
                    "sub": lambda a, b: a - b,
                    "substring": lambda value, start, count: value[start:start + count],
                    "not": lambda value: not value,
                    "contains": lambda values, value: value in values,
                    "union": lambda left, right: list(dict.fromkeys(left + right)),
                    "greaterOrEquals": lambda left, right: left >= right,
                    "trim": lambda value: value.strip(),
                    "replace": lambda value, old, new: value.replace(old, new),
                }
                if token not in functions:
                    raise AssertionError(f"Unsupported gate function: {token}")
                value = functions[token](*args)
            while position < len(tokens) and tokens[position] == "?[":
                position += 1
                key = read()
                if tokens[position] != "]":
                    raise AssertionError(f"Invalid property expression: {expression}")
                position += 1
                if isinstance(value, dict):
                    if key in value:
                        value = value[key]
                    else:
                        for part in key.split("/"):
                            value = value.get(part) if isinstance(value, dict) else None
                else:
                    value = None
            return value

        result = read()
        if position != len(tokens):
            raise AssertionError(f"Unconsumed expression: {expression}")
        return result

    def resolve(self, value):
        if isinstance(value, dict):
            return {k: self.resolve(v) for k, v in value.items()}
        if isinstance(value, list):
            return [self.resolve(v) for v in value]
        return self.evaluate(value)

    def run(self, actions):
        for name, action in actions.items():
            kind = action["type"]
            if kind == "Scope":
                self.run(action["actions"])
            elif kind == "Foreach":
                for entry in self.evaluate(action["foreach"]):
                    self.loops[name] = entry
                    self.run(action["actions"])
            elif kind == "OpenApiConnection":
                parameters = action["inputs"]["parameters"]
                if parameters.get("parameters/method") == "POST":
                    payload = json.loads(self.evaluate(parameters["parameters/body"]))
                    self.writes.append((parameters["parameters/uri"], payload))
                    self.bodies[name] = {"Id": len(self.writes)}
                else:
                    self.bodies[name] = copy.deepcopy(self.reads[name])
            elif kind == "ParseJson":
                content = self.evaluate(action["inputs"]["content"])
                content = json.loads(content) if isinstance(content, str) else content
                schema = self.resolve(action["inputs"]["schema"])
                Draft4Validator.check_schema(schema)
                try:
                    Draft4Validator(schema).validate(content)
                except ValidationError as error:
                    raise ValueError(name + ": " + error.message) from error
                self.bodies[name] = content
            elif kind in ("Select", "Query"):
                entries = self.evaluate(action["inputs"]["from"])
                output = []
                old_item = self.item
                for entry in entries:
                    self.item = entry
                    if kind == "Select":
                        output.append(self.resolve(action["inputs"]["select"]))
                    elif self.evaluate(action["inputs"]["where"]):
                        output.append(entry)
                self.item = old_item
                self.bodies[name] = output
            else:
                raise AssertionError(f"Unsupported local gate action: {kind}")


class NativeWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.document = build(baseline())
        cls.definition = cls.document["properties"]["definition"]
        cls.actions = actions_by_name(cls.definition["actions"])

    def setUp(self):
        self.run_id = "44b11367-fc65-4272-858e-f33621f59098"
        self.batch = "2030-1"
        self.employee = "P9b823044c61d6496"
        self.key = "a" * 64
        skill = {"code": "A", "title": "Operations", "earned": 25, "max": 25, "correctCount": 1, "totalCount": 1,
                 "rate": 100, "level": "강점", "correctQuestions": ["Source question"], "wrongQuestions": [], "aiComment": ""}
        from build_native_workflow import candidate_schema
        self.candidate = {k: "" for k in candidate_schema("unused")["required"]}
        self.candidate.update(id=self.employee, name="Example", dept="Department", rank="Rank",
                              email="example@example.com", track="Cloud", isVibeTrack=False,
                              vibeRaw=None, vibeConverted=None, pointsToNextGrade=None, nextGradeName=None,
                              skills=[skill], certificates=[], yearlyTrend=[{"year": 2030, "score": 100, "grade": "Expert"}],
                              strengthBullets=[], weaknessBullets=[], finalGrade="Expert", effectiveGrade="Expert")
        for key in ("mainExamRaw", "mainExamWeighted", "combinedScore", "rawTotalBeforeCap", "finalScore", "correctRate"):
            self.candidate[key] = 100
        self.candidate.update(certBonus=0, totalQuestions=1, correctQuestionsCount=1)
        question = {"key": self.key, "track": "Cloud", "title": "Source question", "skill": "Operations",
                    "max": 25, "answer": "Actual answer", "explanation": "Actual explanation",
                    "sourceFile": "source.docx", "sourceTable": 1}
        response = {"employeeId": self.employee, "questionKey": self.key, "earned": 25, "correct": True}
        evidence = {"employeeId": self.employee, "track": "Cloud", "skill": "Operations", "rate": 100,
                    "questions": [{"questionKey": self.key, "title": question["title"], "correct": True, "earned": 25,
                                   "max": 25, "explanation": question["explanation"], "sourceFile": "source.docx", "sourceTable": 1}]}
        draft = {"employeeId": self.employee, "summary": "Grounded source summary", "strengths": [], "weaknesses": [],
                 "skills": [{"title": "Operations", "comment": "Grounded source comment", "evidenceQuestionKeys": [self.key]}]}
        self.drafts = [copy.deepcopy(draft)]
        self.receipt = {"schemaVersion": "contoso-processing-v1", "runId": self.run_id, "batchKey": self.batch,
                        "completedStep": 3, "criteriaVersion": "v1", "manifest": [{"name": "source.docx", "sha256": self.key, "bytes": 123}],
                        "validation": {"employeeUnmatched": 0, "questionUnmatched": 0, "totalsMatch": True, "rowCountsMatch": True},
                        "candidates": [self.candidate], "questions": [question], "responses": [response], "diagnosticEvidence": [evidence]}
        scoped = {"RunId": self.run_id, "BatchKey": self.batch, "EmployeeId": self.employee}
        self.tables = {
            "Candidates": [{**scoped, "Name": "Example", "Email": "example@example.com", "Track": "Cloud", "Department": "Department", "Rank": "Rank"}],
            "QuestionBank": [{**scoped, "QuestionKey": self.key, "Track": "Cloud", "QuestionTitle": question["title"],
                              "Skill": question["skill"], "MaxPoints": 25, "Explanation": question["explanation"], "Answer": question["answer"],
                              "SourceFile": "source.docx", "SourceTable": 1}],
            "Results": [{**scoped, "Track": "Cloud", "FinalScore": 100, "Grade": "Expert", "EffectiveGrade": "Expert", "CandidateJSON": json.dumps(self.candidate)}],
            "Responses": [{**scoped, "QuestionKey": self.key, "Earned": 25, "Correct": True}],
            "SkillResults": [{**scoped, "Skill": "Operations", "Rate": 100, "SkillJSON": json.dumps(skill)}],
            "Diagnostics": [{**scoped, "Status": "Draft", "DiagnosticJSON": json.dumps(draft), "EvidenceJSON": json.dumps([evidence])}],
        }

    def execute(self, extra_reads=None):
        reads = {"Read_" + k: {"value": v} for k, v in self.tables.items()}
        reads.update(Read_Processing_Errors={"value": []}, Read_Machine_Output=self.receipt,
                     Read_Diagnostic_Artifact=self.drafts)
        reads.update(extra_reads or {})
        trigger = {"body": {"Title": self.run_id, "BatchKey": self.batch}}
        initial = {"Read_Requested_Run": {"SourceManifest": json.dumps([{"fileName": "source.docx", "sha256": self.key, "size": 123}]), "CriteriaVersion": "v1"}}
        gate = LocalGate(reads, trigger, initial)
        gate.run(self.actions["Validate_Persisted_Data"]["actions"])
        return gate

    def test_complete_persisted_contract_passes(self):
        self.execute()

    def reference_preparation(self, existing=None, receipt=None, drafts=None):
        reads = {"Read_Reference_Preparation_Errors": {"value": []},
                 "Read_Reference_Machine_Output": receipt if receipt is not None else self.receipt,
                 "Read_Prepared_Drafts": self.drafts if drafts is None else drafts}
        reads.update({"Read_Existing_Reference_" + name: {"value": (existing or {}).get(name, [])}
                      for name in self.tables})
        gate = LocalGate(reads, {"body": {"Title": self.run_id, "BatchKey": self.batch}},
                         {"Read_Requested_Run": {"CriteriaVersion": "v1"}})
        return gate

    def test_workflow_creates_all_six_tables_without_agent_row_transcription(self):
        gate = self.reference_preparation()
        gate.run(self.actions["Persist_Prepared_Data"]["actions"])
        self.assertEqual(len(gate.writes), 6)
        rows = {uri.split("CONTOSO_")[1].split("'")[0]: row for uri, row in gate.writes}
        self.assertEqual(set(rows), set(self.tables))
        for name, row in rows.items():
            for key, value in self.tables[name][0].items():
                if name == "QuestionBank" and key == "EmployeeId":
                    continue
                if name == "SkillResults" and key == "BatchKey":
                    continue
                if name == "Responses" and key == "BatchKey":
                    continue
                actual = json.loads(row[key]) if key.endswith("JSON") else row[key]
                expected = json.loads(value) if key.endswith("JSON") else value
                self.assertEqual(actual, expected)
            self.assertEqual(row["RunId"], self.run_id)
        self.assertEqual(rows["SkillResults"]["Title"], f"{self.run_id}:{self.employee}:A")

    def test_reference_preparation_never_backfills_or_overwrites_existing_rows(self):
        for name in self.tables:
            with self.subTest(table=name):
                gate = self.reference_preparation({name: self.tables[name]})
                with self.assertRaisesRegex(ValueError, "Must_Be_Empty"):
                    gate.run(self.actions["Persist_Prepared_Data"]["actions"])
                self.assertEqual(gate.writes, [])

    def test_reference_preparation_rejects_a_cross_run_artifact_before_writing(self):
        receipt = copy.deepcopy(self.receipt)
        receipt["runId"] = "0daf7250-f55e-4695-b48a-0d80abc41513"
        gate = self.reference_preparation(receipt=receipt)
        with self.assertRaisesRegex(ValueError, "Reference_Machine_Output"):
            gate.run(self.actions["Persist_Prepared_Data"]["actions"])
        self.assertEqual(gate.writes, [])

    def test_missing_duplicate_or_foreign_drafts_rejected_before_any_write(self):
        foreign = copy.deepcopy(self.drafts[0])
        foreign["employeeId"] = "P1f2e3d4c5b6a7988"
        for drafts in ([], self.drafts * 2, [foreign]):
            with self.subTest(drafts=drafts):
                gate = self.reference_preparation(drafts=drafts)
                with self.assertRaises(ValueError):
                    gate.run(self.actions["Persist_Prepared_Data"]["actions"])
                self.assertEqual(gate.writes, [])

    def test_korean_diagnosis_serialization_preserves_the_validated_artifact(self):
        title = "운영 안정성"
        self.candidate["skills"][0]["title"] = title
        self.receipt["diagnosticEvidence"][0]["skill"] = title
        self.drafts[0]["skills"][0]["title"] = title
        self.drafts[0]["summary"] = '운영 문항의 정답과 해설 확인.\n"원문"을 보존합니다.'
        gate = self.reference_preparation()
        gate.run(self.actions["Persist_Prepared_Data"]["actions"])
        saved = next(row for uri, row in gate.writes if "CONTOSO_Diagnostics" in uri)
        self.assertEqual(json.loads(saved["DiagnosticJSON"]), self.drafts[0])
        self.assertEqual(json.loads(saved["EvidenceJSON"]), self.receipt["diagnosticEvidence"])

    def test_independent_gate_rejects_even_structurally_valid_narrative_transcription_changes(self):
        draft = json.loads(self.tables["Diagnostics"][0]["DiagnosticJSON"])
        draft["summary"] = "Different but structurally valid summary"
        self.tables["Diagnostics"][0]["DiagnosticJSON"] = json.dumps(draft)
        with self.assertRaisesRegex(ValueError, "Full_Diagnostic_Draft"):
            self.execute()

    def test_boolean_assertion_content_is_valid_json_not_native_title_case(self):
        gate = LocalGate({}, {}, {})
        gate.bodies["Read_Processing_Errors"] = {"value": []}
        action = self.actions["No_Processing_Errors"]
        text = gate.resolve(action["inputs"]["content"])
        self.assertEqual(text, "true")
        self.assertIs(json.loads(text), True)
        gate.bodies["Read_Processing_Errors"] = {"value": [{"Code": "ERROR"}]}
        text = gate.resolve(action["inputs"]["content"])
        self.assertEqual(text, "false")
        self.assertIs(json.loads(text), False)

    def test_missing_evidence_regression(self):
        self.tables["Diagnostics"][0]["EvidenceJSON"] = None
        with self.assertRaisesRegex(ValueError, "Single_Diagnosis"):
            self.execute()

    def test_complete_but_wrong_evidence_rejected(self):
        evidence = json.loads(self.tables["Diagnostics"][0]["EvidenceJSON"])
        evidence[0]["questions"][0]["explanation"] = "Invented explanation"
        self.tables["Diagnostics"][0]["EvidenceJSON"] = json.dumps(evidence)
        with self.assertRaisesRegex(ValueError, "Full_Diagnostic_Evidence"):
            self.execute()

    def test_truncated_candidate_rejected(self):
        self.tables["Results"][0]["CandidateJSON"] = json.dumps({"id": self.employee, "finalScore": 100})
        with self.assertRaisesRegex(ValueError, "Full_Candidate"):
            self.execute()

    def test_optional_employee_no_is_accepted_but_must_be_text(self):
        self.candidate["employeeNo"] = "E-12345"
        self.tables["Results"][0]["CandidateJSON"] = json.dumps(self.candidate)
        self.execute()
        self.candidate["employeeNo"] = 12345
        self.tables["Results"][0]["CandidateJSON"] = json.dumps(self.candidate)
        with self.assertRaisesRegex(ValueError, "Full_Candidate"):
            self.execute()

    def test_candidate_contract_does_not_require_masked_id_but_tolerates_a_stored_one(self):
        self.assertNotIn("maskedId", self.candidate)
        self.execute()
        self.candidate["maskedId"] = "9000XXXX"
        self.tables["Results"][0]["CandidateJSON"] = json.dumps(self.candidate)
        self.execute()

    def test_entire_missing_candidate_not_hidden_by_matching_table_counts(self):
        second = copy.deepcopy(self.candidate)
        second["id"] = "P1f2e3d4c5b6a7988"
        self.receipt["candidates"].append(second)
        self.drafts.append({**self.drafts[0], "employeeId": second["id"]})
        with self.assertRaisesRegex(ValueError, "Unique_Candidate_IDs"):
            self.execute()

    def test_source_manifest_mismatch_rejected(self):
        self.receipt["manifest"][0]["sha256"] = "b" * 64
        with self.assertRaisesRegex(ValueError, "Exact_Uploaded_Source"):
            self.execute()

    def test_nonhex_source_hash_rejected_without_schema_pattern(self):
        manifest = [{"fileName": "source.docx", "sha256": "z" * 64, "size": 123}]
        gate = LocalGate({"Read_Processing_Errors": {"value": []}}, {},
                         {"Read_Requested_Run": {"SourceManifest": json.dumps(manifest)}})
        with self.assertRaisesRegex(ValueError, "Uploaded_Source_Manifest"):
            gate.run(self.actions["Validate_Persisted_Data"]["actions"])

    def test_whitespace_diagnostic_skill_comment_rejected(self):
        draft = json.loads(self.tables["Diagnostics"][0]["DiagnosticJSON"])
        draft["skills"][0]["comment"] = " \t \n "
        self.tables["Diagnostics"][0]["DiagnosticJSON"] = json.dumps(draft)
        with self.assertRaisesRegex(ValueError, "Full_Diagnostic_Draft"):
            self.execute()

    def test_unknown_nested_draft_evidence_key_rejected(self):
        draft = json.loads(self.tables["Diagnostics"][0]["DiagnosticJSON"])
        draft["skills"][0]["evidenceQuestionKeys"] = ["b" * 64]
        self.tables["Diagnostics"][0]["DiagnosticJSON"] = json.dumps(draft)
        self.drafts[0] = copy.deepcopy(draft)
        with self.assertRaisesRegex(ValueError, "Validate_Draft_References"):
            self.execute()

    def test_wrong_response_score_rejected(self):
        self.tables["Responses"][0]["Earned"] = 0
        with self.assertRaisesRegex(ValueError, "Exact_Calculated_Response"):
            self.execute()

    def test_duplicate_responses_rejected(self):
        self.tables["Responses"].append(copy.deepcopy(self.tables["Responses"][0]))
        with self.assertRaisesRegex(ValueError, "Unique_Responses"):
            self.execute()

    def test_source_question_mismatch_rejected(self):
        self.tables["QuestionBank"][0]["SourceTable"] = 2
        with self.assertRaisesRegex(ValueError, "Exact_Stored_Question"):
            self.execute()

    def test_processing_error_blocks_publication(self):
        with self.assertRaisesRegex(ValueError, "No_Processing_Errors"):
            self.execute({"Read_Processing_Errors": {"value": [{"Code": "UNMATCHED_EMPLOYEE_EMAIL"}]}})

    def test_pagination_never_silently_accepted(self):
        with self.assertRaisesRegex(ValueError, "No_Responses_Pagination"):
            self.execute({"Read_Responses": {"value": self.tables["Responses"], "odata.nextLink": "next-page"}})

    def test_schema_and_runtime_graph_agree(self):
        associated = next(iter(self.definition["triggers"].values()))["metadata"]["associatedData"]
        nodes = {n["id"]: n for n in associated["graph"]["nodes"]}
        self.assertEqual(len(nodes), len(associated["graph"]["nodes"]))
        for node_id, names in associated["nodeActionMapping"].items():
            self.assertIn(node_id, nodes)
            self.assertEqual(len(names), 1)
            action = self.actions[names[0]]
            self.assertEqual(action["metadata"]["nodeId"], node_id)
            node = nodes[node_id]
            if action["type"] == "ParseJson":
                self.assertEqual(action["inputs"], node["data"]["config"]["parameters"])
        for edge in associated["graph"]["edges"]:
            self.assertIn(edge["source"], nodes)
            self.assertIn(edge["target"], nodes)

    def test_preserves_actual_agent_runtime_shape_and_trigger(self):
        trigger = next(iter(self.definition["triggers"].values()))
        self.assertEqual(trigger["runtimeConfiguration"]["concurrency"]["runs"], 1)
        self.assertIn("Queued", trigger["conditions"][0]["expression"])
        self.assertEqual(self.actions["Agent"]["inputs"]["parameters"]["body/agentId"], "contoso_CertificationOperations")
        self.assertIn('"workflowClaimed":true', self.actions["Agent"]["inputs"]["parameters"]["body/prompt"])

    def test_preserves_native_agent_transport_version(self):
        template = baseline()
        agent = actions_by_name(template["properties"]["definition"]["actions"])["Agent"]
        for operation in ("InvokeAgent", "InvokeAgent_V2"):
            agent["inputs"]["host"]["operationId"] = operation
            actual = actions_by_name(build(template)["properties"]["definition"]["actions"])["Agent"]
            self.assertEqual(actual["inputs"]["host"], agent["inputs"]["host"])

    def test_all_conditional_tails_have_valid_handles(self):
        associated = next(iter(self.definition["triggers"].values()))["metadata"]["associatedData"]
        nodes = {n["id"]: n for n in associated["graph"]["nodes"]}
        for edge in associated["graph"]["edges"]:
            node = nodes[edge["source"]]
            if node["type"] == "ifElse":
                self.assertIn(edge.get("sourceHandle"), {outcome["id"] for outcome in node["data"]["outcomes"]})

    def test_within_native_container_depth(self):
        def depth(actions, level=0):
            return max([level] + [max(depth(a.get("actions", {}), level + 1),
                                      depth(a.get("else", {}).get("actions", {}), level + 1))
                                  for a in actions.values()])
        self.assertLessEqual(depth(self.definition["actions"]), 8)

    def test_writes_are_conditional_and_failures_never_change_active_pointer(self):
        writes = [a["inputs"]["parameters"] for a in self.actions.values()
                  if a["type"] == "OpenApiConnection" and a["inputs"]["parameters"].get("parameters/method") == "POST"]
        merges = [p for p in writes if p["parameters/headers"].get("X-HTTP-Method") == "MERGE"]
        self.assertTrue(merges)
        self.assertTrue(all(p["parameters/headers"]["IF-MATCH"] != "*" for p in merges))
        failure = json.dumps(self.actions["Handle_Processing_Failure"]["actions"])
        self.assertNotIn('"ActiveRunId":', failure)
        self.assertNotIn("UpdateListItem", json.dumps(self.actions["Agent"]))
        self.assertNotIn("Record_Unconfirmed_Agent", self.actions)

    def test_http_bodies_evaluate_typed_values_and_escape_error_details(self):
        gate = LocalGate({}, {"body": {"Title": self.run_id, "BatchKey": self.batch}}, {
            "Candidate_IDs": [self.employee], "Read_Failure_Errors": {"value": [{"Code": "SOURCE_ERROR", "Detail": 'bad "quoted" value\nnext line'}]},
        })
        claim = gate.evaluate(self.actions["Claim_Run"]["inputs"]["parameters"]["parameters/body"])
        self.assertEqual(json.loads(claim)["StartedAt"], "2026-10-17T00:00:00Z")
        publication = gate.evaluate(self.actions["Promote_Verified_Run"]["inputs"]["parameters"]["parameters/body"])
        self.assertEqual(json.loads(publication)["ResultCount"], 1)
        self.assertIs(type(json.loads(publication)["ResultCount"]), int)
        self.assertIsNone(json.loads(publication)["RunError"])
        failure = gate.evaluate(self.actions["Mark_Run_Failed"]["inputs"]["parameters"]["parameters/body"])
        self.assertEqual(json.loads(failure)["RunError"], '[SOURCE_ERROR] bad "quoted" value\nnext line')

    def test_native_expressions_do_not_use_unsupported_property_setters(self):
        self.assertNotIn("setProperty(", json.dumps(self.definition))
        for action in self.actions.values():
            if action["type"] == "ParseJson":
                self.assertIsInstance(action["inputs"]["schema"], dict)
                self.assertNotRegex(json.dumps(action["inputs"]["schema"]), r'"@')
                self.assertNotIn('"pattern"', json.dumps(action["inputs"]["schema"]))


if __name__ == "__main__":
    unittest.main()
