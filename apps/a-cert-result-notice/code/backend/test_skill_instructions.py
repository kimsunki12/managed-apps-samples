"""에이전트 지침(SKILL.md)이 process_inputs.py의 선택 결과 키 · 경고 코드와 같은 이름을 적는지의 시험(체크리스트 5-3 · 1-2 · 8-5).

지침이 코드와 다른 이름을 적으면 에이전트가 없는 코드를 찾거나 있는 코드를 놓친다. 경고 코드나 notTaken 키를 더하거나 바꾸면
이 시험이 SKILL.md의 표와 문장을 고치라고 알린다.
"""

import json
import re
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
sys.path.insert(0, str(BACKEND))

import test_not_taken as not_taken

SKILL_DIR = BACKEND.parent / "agents" / "certification-operations" / "behaviors" / "contoso-processing"
SKILL_MD = SKILL_DIR / "SKILL.md"
SCRIPT = SKILL_DIR / "scripts" / "process_inputs.py"
RULES_MD = BACKEND.parent / "docs" / "진단문장_규칙.md"
SCHEMA = BACKEND / "sharepoint_schema.json"


def emitted_codes():
    """add_warning(warnings, "코드", …) 호출부의 코드. 호출이 줄바꿈되어도 읽는다."""
    return set(re.findall(r'add_warning\(\s*warnings,\s*"([A-Z_]+)"', SCRIPT.read_text(encoding="utf-8")))


def emitted_reasons():
    return set(re.findall(r'"reason":\s*"([A-Z_]+)"', SCRIPT.read_text(encoding="utf-8")))


class SkillInstructionSyncTests(unittest.TestCase):
    def setUp(self):
        self.text = SKILL_MD.read_text(encoding="utf-8")

    def test_the_script_has_warning_codes_and_reasons_to_compare(self):
        # 정규식이 호출부를 읽지 못해 빈 집합끼리 같아지는 일을 막는다
        self.assertGreaterEqual(len(emitted_codes()), 8)
        self.assertGreaterEqual(len(emitted_reasons()), 2)

    def test_the_code_table_lists_exactly_the_warning_codes_the_script_can_emit(self):
        listed = re.findall(r"^\| `([A-Z_]+)` \|", self.text, re.M)
        self.assertEqual(sorted(emitted_codes()), sorted(listed))

    def test_the_optional_keys_and_their_fields_are_named(self):
        for name in ("warnings", "notTaken", "code", "message", "count", *sorted(not_taken.NOT_TAKEN_KEYS)):
            with self.subTest(name):
                self.assertIn(f"`{name}`", self.text)

    def test_the_reasons_of_not_taken_are_the_ones_the_script_writes(self):
        for reason in sorted(emitted_reasons()):
            with self.subTest(reason):
                self.assertIn(f"`{reason}`", self.text)

    def test_the_summary_example_uses_a_real_code(self):
        example = re.search(r"`경고: ([A-Z_]+) \d+건`", self.text)
        self.assertIsNotNone(example)
        self.assertIn(example.group(1), emitted_codes())

    def test_warnings_are_logged_as_rows_the_log_list_accepts(self):
        schema = json.loads(SCHEMA.read_text(encoding="utf-8"))
        logs = next(item for item in schema["lists"] if item["title"] == "CONTOSO_ValidationLogs")
        severity = next(field for field in logs["fields"] if field["name"] == "Severity")
        self.assertIn("Warning", severity["choices"])
        self.assertIn("Stage=3, Severity=Warning", self.text)

    def test_personal_data_of_the_non_takers_stays_out_of_logs_and_the_closing_text(self):
        self.assertIn("건수만", self.text)
        self.assertIn("이메일·성명은 쓰지 않는다", self.text)


class RulesDocumentWarningTests(unittest.TestCase):
    def test_the_skill_level_note_cites_a_warning_the_script_really_emits(self):
        rules = RULES_MD.read_text(encoding="utf-8")
        self.assertIn("`SKILL_BANDS_NONSTANDARD`", rules)
        self.assertIn("SKILL_BANDS_NONSTANDARD", emitted_codes())


if __name__ == "__main__":
    unittest.main()
