"""핵심스킬 정의(운영 기준표의 CoreSkills 시트)를 채점 스크립트와 변환기에 연결한 흐름의 테스트."""

import contextlib
import functools
import hashlib
import io
import itertools
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock
from zipfile import ZipFile

from docx import Document
from openpyxl import load_workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

import convert_real_inputs as convert
import core_skill_definitions as core
import generate_mock_inputs as mock_inputs
import package_skill
import test_convert_real_inputs as legacy
import test_core_skill_definitions as definitions

processing = convert.load_processing()
InputError = processing.InputError

YEAR = 2030
BATCH = f"{YEAR}-1"
EXAM_DAY = f"{YEAR}-05-18"
DEFAULT = object()
PM_FIELD_SKILLS = ["프로젝트 관리 영역", "최신 프로젝트 수행방법론", "제안 역량", "AX 역량"]
SKILL_KEYS = {"code", "title", "earned", "max", "correctCount", "totalCount", "rate", "level",
              "correctQuestions", "wrongQuestions", "aiComment"}
EVIDENCE_KEYS = {"employeeId", "track", "skill", "rate", "questions"}
EVIDENCE_QUESTION_KEYS = {"questionKey", "title", "correct", "earned", "max", "explanation", "sourceFile", "sourceTable"}
MACHINE_REQUIRED_KEYS = {"schemaVersion", "runId", "batchKey", "completedStep", "criteriaVersion", "manifest",
                         "validation", "candidates", "questions", "responses", "diagnosticEvidence"}


@functools.lru_cache(maxsize=None)
def catalog():
    return definitions.parse(definitions.build_workbook())


def flat_rows(drop=()):
    return [row for row in core.to_flat_rows(catalog()) if row["기술분야"] not in drop]


def items_for(label, track, count=4, skip=()):
    """정의 순서의 반대로 스킬을 돌려 가며 문항 count개를 만든다. 그래서 문항 등장 순서와 정의 순서가 다르다."""
    names = [skill["name"] for skill in core.skills_for_standard_field(catalog(), track) if skill["name"] not in skip]
    return [(name, f"{label} 문항 {number}") for number, name in enumerate(itertools.islice(itertools.cycle(reversed(names)), count), 1)]


def mail(serial):
    return f"synthetic.{serial:02d}@example.com"


def write_word(path, track, items):
    document = Document()
    document.add_paragraph(f"batch_key: {BATCH}")
    document.add_paragraph(f"직무분야: {track}")
    maximum = 100 // len(items)
    for skill, title in items:
        table = document.add_table(rows=0, cols=2)
        for key, value in (("문항 제목", title), ("핵심스킬", skill), ("배점", str(maximum)), ("정답", "정답"), ("해설", f"{title} 해설")):
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
    document.save(path)


def write_inputs(directory, tracks, people, core_rows=None, core_count=None):
    """합성 원본 한 벌. tracks = {트랙: [(핵심스킬, 문항 제목), ...]}, people = [(순번, 트랙, 틀린 문항 제목 모음, 응답 행을 거꾸로 쓸지)].

    core_rows가 None이면 CoreSkills 시트를 넣지 않는다. core_count는 ExpectedRows의 CoreSkills 행 수를 바꿀 때 쓴다.
    """
    participants = [["이메일", "응시일", "본진단총점", "Monito개인링크"]]
    responses = [["이메일", "문항제목", "획득점수", "정오답"]]
    hr = [["이메일", "성명", "부서", "직급"]]
    applications = [["이메일", "직무분야", "신청연도", "회차"]]
    for serial, track, wrong, reverse in people:
        items = tracks[track]
        assert 100 % len(items) == 0, "문항 배점 합계를 100으로 맞추려면 문항 수가 100의 약수여야 한다"
        scores = [(title, 0 if title in wrong else 100 // len(items)) for _, title in items]
        participants.append([mail(serial), EXAM_DAY, sum(score for _, score in scores), ""])
        hr.append([mail(serial), f"합성 응시자 {serial:02d}", "합성 부서", "Specialist"])
        applications.append([mail(serial), track, YEAR, 1])
        for title, score in reversed(scores) if reverse else scores:
            responses.append([mail(serial), title, score, "정답" if score else "오답"])
    sheets = {
        "01_응시자.xlsx": ("participants", {"Data": participants}),
        "02_문항별성적.xlsx": ("responses", {"Data": responses}),
        "04_GHR인사.xlsx": ("hr", {"Data": hr}),
        "05_신청정보_과거성적.xlsx": ("applications", {
            "Data": applications, "History": [["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"]]}),
        "06_GHR자격증.xlsx": ("certificates", {"Data": [["이메일", "자격증명"]]}),
        "07_바이브코딩.xlsx": ("vibe", {"Data": [["이메일", "바이브점수", "진행상태"]]}),
    }
    expected = [["source_type", "sheet", "row_count"]]
    for source_type, data in sheets.values():
        for sheet, rows in data.items():
            expected.append([source_type, sheet, len(rows) - 1])
    criteria = {
        "Settings": [
            ["key", "value"], ["criteria_version", "TEST-CORE-SKILLS-v1"], ["demo_only", True], ["year", YEAR], ["round", 1],
            ["exam_date", EXAM_DAY], ["missing_vibe_contribution", 0], ["rounding", "ROUND_HALF_UP"], ["decimal_places", 2],
            ["certificate_bonus", 5], ["score_cap", 100], ["skill_strength_min", 75], ["skill_focus_min", 50], ["vibe_tracks", ""],
        ],
        "Tracks": [["직무분야", "본진단가중치", "바이브대상"], *[[track, 1, False] for track in tracks]],
        "Grades": [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]],
        "RecognizedCertificates": [["직무분야", "자격증명"]],
    }
    if core_rows is not None:
        criteria["CoreSkills"] = [list(core.FLAT_COLUMNS), *[[row[column] for column in core.FLAT_COLUMNS] for row in core_rows]]
        expected.append(["criteria", "CoreSkills", len(core_rows) if core_count is None else core_count])
    criteria["ExpectedRows"] = expected
    sheets["08_운영기준표.xlsx"] = ("criteria", criteria)
    for name, (source_type, data) in sheets.items():
        mock_inputs.spreadsheet(directory / name, data, source_type, YEAR)
    for number, (track, items) in enumerate(tracks.items(), 1):
        write_word(directory / f"03_해설지_{number:02d}.docx", track, items)


def candidate_of(result, serial):
    return next(candidate for candidate in result["candidates"] if candidate["email"] == mail(serial))


def skill_pairs(candidate):
    return [(skill["code"], skill["title"]) for skill in candidate["skills"]]


def evidence_skills(result, candidate):
    return [item["skill"] for item in result["diagnosticEvidence"] if item["employeeId"] == candidate["id"]]


TWO_PM = [(1, "PM", frozenset(), False), (2, "PM", frozenset({"PM 문항 3"}), True)]
PM_ORDER = [("A", "프로젝트 관리 영역"), ("B", "최신 프로젝트 수행방법론"), ("C", "AX 역량")]


class ScratchCase(unittest.TestCase):
    """시스템 임시 폴더 대신 backend 아래 작업 폴더를 쓰고 테스트가 끝나면 지운다."""

    def setUp(self):
        self.root = Path(tempfile.mkdtemp(prefix="_tmp_core_pipeline_", dir=BACKEND))
        self.addCleanup(shutil.rmtree, self.root, ignore_errors=True)


class PipelineCase(ScratchCase):
    def setUp(self):
        super().setUp()
        self.count = 0

    def inputs(self, tracks, people, core_rows=DEFAULT, core_count=None):
        self.count += 1
        directory = self.root / f"입력{self.count}"
        directory.mkdir()
        write_inputs(directory, tracks, people, flat_rows() if core_rows is DEFAULT else core_rows, core_count)
        return directory

    def run_process(self, tracks, people, **options):
        return processing.process(self.inputs(tracks, people, **options), BATCH, "test")

    def pm_tracks(self):
        return {"PM": items_for("PM", "PM", skip=("제안 역량",))}


class DefinitionOrderTests(PipelineCase):
    def test_skills_follow_the_definition_order_whatever_the_response_row_order(self):
        result = self.run_process(self.pm_tracks(), TWO_PM)
        for serial in (1, 2):
            with self.subTest(serial=serial):
                candidate = candidate_of(result, serial)
                self.assertEqual(PM_ORDER, skill_pairs(candidate))
                self.assertEqual([title for _, title in PM_ORDER], evidence_skills(result, candidate))

    def test_codes_stay_consecutive_when_a_defined_skill_has_no_question(self):
        # 정의 순서 3번째 스킬(제안 역량)에 문항이 없어도 AX 역량의 코드는 D가 아니라 C다
        result = self.run_process(self.pm_tracks(), TWO_PM)
        self.assertEqual("C", dict((title, code) for code, title in skill_pairs(candidate_of(result, 1)))["AX 역량"])

    def test_without_a_definition_the_order_still_depends_on_each_persons_rows(self):
        result = self.run_process(self.pm_tracks(), TWO_PM, core_rows=None)
        self.assertEqual(["AX 역량", "최신 프로젝트 수행방법론", "프로젝트 관리 영역"], [title for _, title in skill_pairs(candidate_of(result, 1))])
        self.assertEqual(["AX 역량", "프로젝트 관리 영역", "최신 프로젝트 수행방법론"], [title for _, title in skill_pairs(candidate_of(result, 2))])

    def test_all_defined_skills_with_questions_get_codes_in_definition_order(self):
        result = self.run_process({"PM": items_for("PM", "PM")}, TWO_PM)
        for serial in (1, 2):
            self.assertEqual([("A", "프로젝트 관리 영역"), ("B", "최신 프로젝트 수행방법론"), ("C", "제안 역량"), ("D", "AX 역량")],
                             skill_pairs(candidate_of(result, serial)))
        self.assertEqual([], result["skillDefinitions"]["PM"]["withoutQuestions"])


class SkillNameTests(PipelineCase):
    def test_skill_not_in_the_definition_stops_with_the_defined_names(self):
        items = self.pm_tracks()["PM"]
        items[0] = ("정의에 없는 스킬", items[0][1])
        with self.assertRaises(InputError) as raised:
            self.run_process({"PM": items}, TWO_PM)
        self.assertEqual("SKILL_NOT_IN_DEFINITION", raised.exception.code)
        message = str(raised.exception)
        self.assertIn("PM", message)
        self.assertIn("「정의에 없는 스킬」(문항 1개)", message)
        for name in PM_FIELD_SKILLS:
            self.assertIn(f"「{name}」", message)
        self.assertNotIn("@", message)

    def test_names_that_differ_only_in_spacing_become_the_definition_names(self):
        items = [("AX역량", "PM 문항 1"), ("최신 프로젝트  수행방법론", "PM 문항 2"), ("프로젝트관리 영역", "PM 문항 3"), ("AX 역량", "PM 문항 4")]
        result = self.run_process({"PM": items}, TWO_PM)
        defined = {"프로젝트 관리 영역", "최신 프로젝트 수행방법론", "AX 역량"}
        self.assertEqual(defined, {question["skill"] for question in result["questions"]})
        for serial in (1, 2):
            candidate = candidate_of(result, serial)
            self.assertEqual(PM_ORDER, skill_pairs(candidate))
            self.assertEqual(defined, set(evidence_skills(result, candidate)))
        self.assertEqual(["프로젝트 관리 영역", "최신 프로젝트 수행방법론", "AX 역량"],
                         [skill["name"] for skill in result["skillDefinitions"]["PM"]["skills"]])

    def test_question_keys_do_not_change_when_names_are_normalized(self):
        spaced = {"PM": [("AX역량", "PM 문항 1"), *self.pm_tracks()["PM"][1:]]}
        plain = {"PM": [("AX 역량", "PM 문항 1"), *self.pm_tracks()["PM"][1:]]}
        first = {question["title"]: question["key"] for question in self.run_process(spaced, TWO_PM)["questions"]}
        second = {question["title"]: question["key"] for question in self.run_process(plain, TWO_PM)["questions"]}
        self.assertEqual(first, second)


class SkillDefinitionsTests(PipelineCase):
    def test_skills_without_questions_leave_the_candidates_and_are_listed_in_the_definitions(self):
        result = self.run_process(self.pm_tracks(), TWO_PM)
        for candidate in result["candidates"]:
            self.assertNotIn("제안 역량", [skill["title"] for skill in candidate["skills"]])
        self.assertNotIn("제안 역량", {item["skill"] for item in result["diagnosticEvidence"]})
        self.assertEqual(["제안 역량"], result["skillDefinitions"]["PM"]["withoutQuestions"])

    def test_structure_lists_only_asked_skills_in_definition_order_with_three_component_values(self):
        tracks = {**self.pm_tracks(), "SW(BA)": items_for("BA", "SW(BA)", skip=("업무 컨설팅 및 사업화 전략 수립",))}
        people = [*TWO_PM, (3, "SW(BA)", frozenset(), False)]
        result = self.run_process(tracks, people)
        self.assertEqual({"PM", "SW(BA)"}, set(result["skillDefinitions"]))
        for track in tracks:
            definition = result["skillDefinitions"][track]
            self.assertEqual({"field", "skills", "withoutQuestions"}, set(definition))
            self.assertEqual(track, definition["field"])
            asked = {question["skill"] for question in result["questions"] if question["track"] == track}
            self.assertEqual([skill["name"] for skill in core.skills_for_standard_field(catalog(), track) if skill["name"] in asked],
                             [skill["name"] for skill in definition["skills"]])
            for entry in definition["skills"]:
                self.assertEqual({"name", "components"}, set(entry))
                expected = core.find_skill(catalog(), track, entry["name"])["components"]
                self.assertEqual([{"name": item["name"], "note": item["note"], "description": item["description"]} for item in expected],
                                 entry["components"])
                for component in entry["components"]:
                    self.assertEqual({"name", "note", "description"}, set(component))
                    self.assertTrue(all(isinstance(value, str) for value in component.values()))
        ax = next(skill for skill in result["skillDefinitions"]["SW(BA)"]["skills"] if skill["name"] == "AX 역량")
        self.assertEqual("도입 사례\n- 별도 메모", ax["components"][0]["note"])
        self.assertEqual(["업무 컨설팅 및 사업화 전략 수립"], result["skillDefinitions"]["SW(BA)"]["withoutQuestions"])

    def test_new_information_stays_out_of_the_closed_candidate_and_evidence_items(self):
        with_definitions = self.run_process(self.pm_tracks(), TWO_PM)
        without = self.run_process(self.pm_tracks(), TWO_PM, core_rows=None)
        self.assertEqual({"skillDefinitions"}, set(with_definitions) - set(without))
        for result in (with_definitions, without):
            for candidate in result["candidates"]:
                for skill in candidate["skills"]:
                    self.assertEqual(SKILL_KEYS, set(skill))
            for item in result["diagnosticEvidence"]:
                self.assertEqual(EVIDENCE_KEYS, set(item))
                for question in item["questions"]:
                    self.assertEqual(EVIDENCE_QUESTION_KEYS, set(question))
        self.assertEqual(set(without["candidates"][0]), set(with_definitions["candidates"][0]))

    def test_normalized_output_serializes_and_keeps_the_machine_required_keys(self):
        result = self.run_process({**self.pm_tracks(), "SW(BA)": items_for("BA", "SW(BA)")}, [*TWO_PM, (3, "SW(BA)", frozenset(), False)])
        text = json.dumps(result, ensure_ascii=False, default=processing.json_default)
        self.assertTrue(MACHINE_REQUIRED_KEYS <= set(json.loads(text)))
        self.assertEqual(result["skillDefinitions"], json.loads(json.dumps(result["skillDefinitions"], ensure_ascii=False)))
        self.assertIn("skillDefinitions", json.loads(text))


BA_LABEL_ITEMS = [("프로세스 모델링", "BA 문항 1"), ("방법론 및 프로세스 모델링 분석", "BA 문항 2"), ("생성형AI", "BA 문항 3"), ("업무 흐름도", "BA 문항 4")]


class MappingSkillYearTests(PipelineCase):
    """J113(Contoso 12/2 메일 1번): PM · SW(BA) · DA · ERP 모듈의 2026년은 매핑 C열의 구성요소 표시명도 핵심스킬로 받는다."""

    def run_in(self, year, tracks, people):
        module = sys.modules[__name__]
        with mock.patch.multiple(module, YEAR=year, BATCH=f"{year}-1", EXAM_DAY=f"{year}-05-18"):
            return self.run_process(tracks, people)

    def test_2026_target_field_takes_component_labels_with_that_rows_description(self):
        result = self.run_in(2026, {"SW(BA)": BA_LABEL_ITEMS}, [(1, "SW(BA)", frozenset(), False)])
        order = ["방법론 및 프로세스 모델링 분석", "프로세스 모델링", "업무 흐름도", "생성형 AI"]
        self.assertEqual(list(zip("ABCD", order)), skill_pairs(candidate_of(result, 1)))
        definition = result["skillDefinitions"]["SW(BA)"]
        self.assertEqual(order, [skill["name"] for skill in definition["skills"]])
        described = {skill["name"]: [component["description"] for component in skill["components"]] for skill in definition["skills"]}
        # ① 표시명은 그 행의 세부 설명(D열)만, ② 핵심스킬명은 예전처럼 그 스킬의 구성요소 전체
        self.assertEqual({"방법론 및 프로세스 모델링 분석": ["방법론 설명", "모델링 설명", "흐름 설명"], "프로세스 모델링": ["모델링 설명"],
                          "업무 흐름도": ["흐름 설명"], "생성형 AI": ["AX 설명"]}, described)
        self.assertEqual(["업무 컨설팅 및 사업화 전략 수립"], definition["withoutQuestions"])

    def test_other_years_and_other_fields_keep_skill_names_only(self):
        for year, track in ((2025, "SW(BA)"), (2027, "SW(BA)"), (2026, "SW(WEB)")):
            with self.subTest(year=year, track=track):
                with self.assertRaises(InputError) as raised:
                    self.run_in(year, {track: BA_LABEL_ITEMS}, [(1, track, frozenset(), False)])
                self.assertEqual("SKILL_NOT_IN_DEFINITION", raised.exception.code)
                self.assertIn("「프로세스 모델링」", str(raised.exception))

    def test_2026_target_field_with_skill_names_only_keeps_the_old_result(self):
        tracks = {"PM": items_for("PM", "PM", skip=("제안 역량",))}
        old = self.run_process(tracks, TWO_PM)
        new = self.run_in(2026, tracks, TWO_PM)
        for serial in (1, 2):
            self.assertEqual(skill_pairs(candidate_of(old, serial)), skill_pairs(candidate_of(new, serial)))
        self.assertEqual(old["skillDefinitions"], new["skillDefinitions"])


class OptionFieldTests(PipelineCase):
    def test_row_choice_field_accepts_only_the_taken_option(self):
        tracks = {"SW(WEB)": items_for("웹", "SW(WEB)"), "SW(APP)": items_for("앱", "SW(APP)")}
        result = self.run_process(tracks, [(1, "SW(WEB)", frozenset(), False), (2, "SW(APP)", frozenset(), True)])
        self.assertEqual(["방법론 및 프로세스 모델링 분석", "AX 역량", "웹 기반 개발자(SQL)"],
                         [skill["name"] for skill in result["skillDefinitions"]["SW(WEB)"]["skills"]])
        self.assertEqual(["방법론 및 프로세스 모델링 분석", "AX 역량", "앱기반 개발자"],
                         [skill["name"] for skill in result["skillDefinitions"]["SW(APP)"]["skills"]])
        self.assertEqual([("A", "방법론 및 프로세스 모델링 분석"), ("B", "AX 역량"), ("C", "웹 기반 개발자(SQL)")], skill_pairs(candidate_of(result, 1)))
        self.assertEqual([("A", "방법론 및 프로세스 모델링 분석"), ("B", "AX 역량"), ("C", "앱기반 개발자")], skill_pairs(candidate_of(result, 2)))

    def test_row_choice_option_of_the_other_branch_is_rejected(self):
        items = items_for("앱", "SW(APP)")
        items[0] = ("웹 기반 개발자(SQL)", items[0][1])
        with self.assertRaises(InputError) as raised:
            self.run_process({"SW(APP)": items}, [(1, "SW(APP)", frozenset(), False)])
        self.assertEqual("SKILL_NOT_IN_DEFINITION", raised.exception.code)
        self.assertIn("「웹 기반 개발자(SQL)」", str(raised.exception))
        self.assertIn("「앱기반 개발자」", str(raised.exception))

    def test_skill_choice_fields_accept_only_the_taken_option(self):
        tracks = {"Security(네트워크/클라우드)": items_for("보안", "Security(네트워크/클라우드)"),
                  "ERP(FI)": items_for("ERP", "ERP(FI)")}
        result = self.run_process(tracks, [(1, "Security(네트워크/클라우드)", frozenset(), False), (2, "ERP(FI)", frozenset(), True)])
        names = {track: [skill["name"] for skill in result["skillDefinitions"][track]["skills"]] for track in tracks}
        self.assertEqual(["시스템 보안", "AI 및 신기술 보안 (AX 역량)", "네트워크 / 클라우드"], names["Security(네트워크/클라우드)"])
        self.assertIn("FI (Financial Accounting, 재무회계)", names["ERP(FI)"])
        self.assertNotIn("CO (Controlling, 관리회계)", names["ERP(FI)"])
        self.assertEqual([("A", "시스템 보안"), ("B", "AI 및 신기술 보안 (AX 역량)"), ("C", "네트워크 / 클라우드")],
                         skill_pairs(candidate_of(result, 1)))

    def test_skill_choice_option_of_another_branch_is_rejected(self):
        for track, other in (("Security(네트워크/클라우드)", "보안진단 / 침투테스트"), ("ERP(FI)", "CO (Controlling, 관리회계)")):
            with self.subTest(track=track):
                items = items_for("선택", track)
                items[0] = (other, items[0][1])
                with self.assertRaises(InputError) as raised:
                    self.run_process({track: items}, [(1, track, frozenset(), False)])
                self.assertEqual("SKILL_NOT_IN_DEFINITION", raised.exception.code)
                self.assertIn(f"「{other}」", str(raised.exception))

    def test_dash_components_are_already_resolved_by_the_loader(self):
        tracks = {"Security(네트워크/클라우드)": items_for("보안", "Security(네트워크/클라우드)"), "ERP(FI)": items_for("ERP", "ERP(FI)")}
        result = self.run_process(tracks, [(1, "Security(네트워크/클라우드)", frozenset(), False), (2, "ERP(FI)", frozenset(), False)])
        security = {skill["name"]: skill for skill in result["skillDefinitions"]["Security(네트워크/클라우드)"]["skills"]}
        self.assertEqual(["서버 보안", "네트워크 보안"], [item["name"] for item in security["시스템 보안"]["components"]])
        self.assertEqual(["계정 통제", "접근 통제"], [item["description"] for item in security["시스템 보안"]["components"]])
        erp = {skill["name"]: skill for skill in result["skillDefinitions"]["ERP(FI)"]["skills"]}
        fi = erp["FI (Financial Accounting, 재무회계)"]
        self.assertEqual(["FI (Financial Accounting, 재무회계)"], [item["name"] for item in fi["components"]])


class FallbackTests(PipelineCase):
    LEGACY_KEYS = {"schemaVersion", "batchKey", "runId", "inputHash", "criteriaVersion", "demoOnly", "rulesVersion", "completedStep",
                   "status", "manifest", "validation", "questions", "responses", "candidates", "diagnosticEvidence"}

    def test_without_the_core_skills_sheet_nothing_changes(self):
        result = self.run_process({"PM": [("스킬 나", "PM 문항 1"), ("스킬 가", "PM 문항 2"), ("스킬 나", "PM 문항 3"), ("스킬 가", "PM 문항 4")]},
                                  TWO_PM, core_rows=None)
        self.assertEqual(self.LEGACY_KEYS, set(result))
        self.assertEqual([("A", "스킬 나"), ("B", "스킬 가")], skill_pairs(candidate_of(result, 1)))
        self.assertEqual([("A", "스킬 가"), ("B", "스킬 나")], skill_pairs(candidate_of(result, 2)))

    def test_non_standard_track_is_skipped_even_when_the_sheet_exists(self):
        odd = [("스킬 나", "직무 문항 1"), ("스킬 가", "직무 문항 2"), ("스킬 나", "직무 문항 3"), ("스킬 가", "직무 문항 4")]
        result = self.run_process({"PM": self.pm_tracks()["PM"], "예시직무": odd},
                                  [(1, "PM", frozenset(), False), (2, "예시직무", frozenset(), False), (3, "예시직무", frozenset(), True)])
        self.assertEqual(["PM"], list(result["skillDefinitions"]))
        self.assertEqual(PM_ORDER, skill_pairs(candidate_of(result, 1)))
        self.assertEqual([("A", "스킬 나"), ("B", "스킬 가")], skill_pairs(candidate_of(result, 2)))
        self.assertEqual([("A", "스킬 가"), ("B", "스킬 나")], skill_pairs(candidate_of(result, 3)))
        self.assertEqual({"스킬 나", "스킬 가"}, {question["skill"] for question in result["questions"] if question["track"] == "예시직무"})

    def test_sheet_without_any_standard_track_adds_no_key(self):
        odd = [("스킬 나", "직무 문항 1"), ("스킬 가", "직무 문항 2"), ("스킬 나", "직무 문항 3"), ("스킬 가", "직무 문항 4")]
        result = self.run_process({"예시직무": odd}, [(1, "예시직무", frozenset(), False)])
        self.assertEqual(self.LEGACY_KEYS, set(result))

    def test_demo_mock_input_is_unchanged(self):
        directory = self.root / "데모"
        with ZipFile(ROOT / "public" / "mock-inputs" / "contoso-2030-normal.zip") as archive:
            archive.extractall(directory)
        result = processing.process(directory, "2030-1", "test")
        self.assertEqual(self.LEGACY_KEYS, set(result))


class CoreSkillsSheetTests(PipelineCase):
    def test_sheet_with_missing_fields_is_invalid(self):
        with self.assertRaises(InputError) as raised:
            self.run_process(self.pm_tracks(), TWO_PM, core_rows=flat_rows(drop=("QA",)))
        self.assertEqual("INVALID_CORE_SKILLS", raised.exception.code)
        self.assertIn("criteria/CoreSkills", str(raised.exception))
        self.assertIn("15개", str(raised.exception))

    def test_header_only_sheet_and_bad_values_are_invalid(self):
        broken = [dict(row) for row in flat_rows()]
        broken[0]["선택구분"] = "미정"
        for name, rows in (("header only", []), ("bad choice kind", broken)):
            with self.subTest(name):
                with self.assertRaises(InputError) as raised:
                    self.run_process(self.pm_tracks(), TWO_PM, core_rows=rows)
                self.assertEqual("INVALID_CORE_SKILLS", raised.exception.code)

    def test_row_count_must_match_expected_rows(self):
        self.run_process(self.pm_tracks(), TWO_PM, core_count=len(flat_rows()))
        for count in (len(flat_rows()) - 1, len(flat_rows()) + 1):
            with self.subTest(count=count):
                with self.assertRaises(InputError) as raised:
                    self.run_process(self.pm_tracks(), TWO_PM, core_count=count)
                self.assertEqual("ROW_COUNT_MISMATCH", raised.exception.code)
                self.assertIn("CoreSkills", str(raised.exception))

    def test_xlsx_round_trip_through_read_sheet_keeps_the_definition(self):
        directory = self.inputs(self.pm_tracks(), TWO_PM)
        book = load_workbook(directory / "08_운영기준표.xlsx", read_only=True, data_only=False)
        try:
            rows = processing.read_sheet(book, "CoreSkills")
        finally:
            book.close()
        self.assertEqual(len(flat_rows()), len(rows))
        self.assertTrue(all(type(row["원본행"]) is int for row in rows if row["원본행"] is not None))
        self.assertTrue(any(row["선택구분"] is None for row in rows), "빈 칸은 None으로 읽힌다")
        self.assertTrue(any(row["구성요소부연"] is None for row in rows))
        rebuilt = core.from_flat_rows(rows, source="criteria/CoreSkills")
        self.assertEqual(flat_rows(), core.to_flat_rows(rebuilt))


class LoadPathTests(PipelineCase):
    def prepare(self, with_core=True):
        directory = self.inputs(self.pm_tracks(), TWO_PM, core_rows=DEFAULT if with_core else None)
        manifest = [{"fileName": path.name, "sha256": hashlib.sha256(path.read_bytes()).hexdigest(), "size": path.stat().st_size}
                    for path in sorted(directory.iterdir())]
        (self.root / f"명세{self.count}.json").write_text(json.dumps(manifest), encoding="utf-8")
        return directory, self.root / f"명세{self.count}.json"

    def environment(self):
        return {**os.environ, "PYTHONIOENCODING": "utf-8", "PYTHONDONTWRITEBYTECODE": "1"}

    def run_script(self, script, directory, manifest):
        output = self.root / f"결과{self.count}.json"
        done = subprocess.run(
            [sys.executable, str(script), "--input-dir", str(directory), "--source-manifest", str(manifest), "--batch-key", BATCH,
             "--run-id", "test", "--output", str(output)],
            capture_output=True, text=True, encoding="utf-8", cwd=self.root, env=self.environment())
        return done, output

    def test_script_runs_directly_and_finds_the_sibling_loader(self):
        directory, manifest = self.prepare()
        done, output = self.run_script(SCRIPTS / "process_inputs.py", directory, manifest)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(["PM"], list(json.loads(output.read_text(encoding="utf-8"))["skillDefinitions"]))

    def test_file_loaded_by_path_finds_the_sibling_loader_without_an_import_path(self):
        directory, _ = self.prepare()
        code = ("import importlib.util, json, sys\nfrom pathlib import Path\n"
                "spec = importlib.util.spec_from_file_location('process_inputs', sys.argv[1])\n"
                "module = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(module)\n"
                "print(json.dumps(sorted(module.process(Path(sys.argv[2]), sys.argv[3], 't')['skillDefinitions'])))\n")
        done = subprocess.run([sys.executable, "-c", code, str(SCRIPTS / "process_inputs.py"), str(directory), BATCH],
                              capture_output=True, text=True, encoding="utf-8", cwd=self.root, env=self.environment())
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(["PM"], json.loads(done.stdout))

    def test_old_script_folder_without_the_loader_fails_clearly_only_for_core_skills_input(self):
        lone = self.root / "옛스크립트"
        lone.mkdir()
        shutil.copy(SCRIPTS / "process_inputs.py", lone / "process_inputs.py")
        directory, manifest = self.prepare(with_core=True)
        done, _ = self.run_script(lone / "process_inputs.py", directory, manifest)
        self.assertEqual(1, done.returncode)
        failure = json.loads(done.stderr.strip().splitlines()[-1])
        self.assertEqual("MISSING_CORE_SKILLS_LOADER", failure["code"])
        self.assertIn("스킬 ZIP", failure["detail"])
        directory, manifest = self.prepare(with_core=False)
        done, output = self.run_script(lone / "process_inputs.py", directory, manifest)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertNotIn("skillDefinitions", json.loads(output.read_text(encoding="utf-8")))

    def test_package_lists_the_loader_next_to_process_inputs(self):
        # ZIP은 만들지 않는다: ZipFile을 대신 세워 두고 담으려는 파일 이름만 모은다
        with mock.patch.object(package_skill, "ZipFile") as archive, \
                mock.patch.object(sys, "argv", ["package_skill.py", "--output", "not-created.zip"]), \
                contextlib.redirect_stdout(io.StringIO()):
            package_skill.main()
        written = archive.return_value.__enter__.return_value.write.call_args_list
        names = [call.args[1].as_posix() for call in written]
        self.assertIn("contoso-processing/scripts/core_skill_definitions.py", names)
        self.assertIn("contoso-processing/scripts/process_inputs.py", names)
        self.assertFalse(Path("not-created.zip").exists())


CORE_FILE = "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx"
PM_CYCLE = ["AX 역량", "최신 프로젝트 수행방법론", "프로젝트 관리 영역"]
BA_CYCLE = ["방법론 및 프로세스 모델링 분석", "AX 역량"]


def write_mapping(reference, cycles=None):
    cycles = cycles or {"PM": PM_CYCLE, "SW(BA)": BA_CYCLE}
    sheets = {}
    for track, config in legacy.LEGACY_TRACKS.items():
        names = cycles[track]
        sheets[config["mapping"]] = [["문항번호", "문제제목", "표준핵심스킬"],
                                     *[[number, title, names[number % len(names)]] for number, title in enumerate(legacy.titles_of(track), 1)]]
    legacy.save_workbook(reference / legacy.MAPPING_NAME, sheets)


class ApplyCoreDefinitionsTests(unittest.TestCase):
    def test_non_standard_track_is_left_alone(self):
        questions = [{"skill": "아무 스킬"}]
        self.assertIsNone(convert.apply_core_definitions("SW개발", questions, catalog()))
        self.assertEqual([{"skill": "아무 스킬"}], questions)

    def test_names_are_rewritten_and_compared_with_the_definition(self):
        questions = [{"skill": "AX역량"}, {"skill": "프로젝트 관리 영역"}, {"skill": "AX 역량"}]
        summary = convert.apply_core_definitions("PM", questions, catalog())
        self.assertEqual(["AX 역량", "프로젝트 관리 영역", "AX 역량"], [question["skill"] for question in questions])
        self.assertEqual({"field": "PM", "matched": ["프로젝트 관리 영역", "AX 역량"],
                          "withoutQuestions": ["최신 프로젝트 수행방법론", "제안 역량"], "renamedQuestions": 1, "mappingSkills": False}, summary)

    def test_mapping_mode_also_accepts_component_labels(self):
        # J113(Contoso 12/2 메일 1번): 매핑 판정 분야는 C열에 구성요소 표시명(①)이나 핵심스킬명(②)을 쓴다
        questions = [{"skill": "프로세스 모델링"}, {"skill": "방법론 및 프로세스 모델링 분석"}, {"skill": "생성형AI"}]
        summary = convert.apply_core_definitions("SW(BA)", questions, catalog(), mapping_mode=True)
        self.assertEqual(["프로세스 모델링", "방법론 및 프로세스 모델링 분석", "생성형 AI"], [question["skill"] for question in questions])
        self.assertEqual({"field": "SW(BA)", "matched": ["방법론 및 프로세스 모델링 분석", "프로세스 모델링", "생성형 AI"],
                          "withoutQuestions": ["업무 컨설팅 및 사업화 전략 수립"], "renamedQuestions": 1, "mappingSkills": True}, summary)
        with self.assertRaises(convert.ConversionError) as raised:
            convert.apply_core_definitions("SW(BA)", [{"skill": "프로세스 모델링"}], catalog())
        self.assertIn("「프로세스 모델링」", str(raised.exception))

    def test_unknown_name_stops_with_the_defined_names(self):
        with self.assertRaises(convert.ConversionError) as raised:
            convert.apply_core_definitions("PM", [{"skill": "없는 스킬"}], catalog())
        message = str(raised.exception)
        for fragment in ("PM", "「없는 스킬」", "「프로젝트 관리 영역」", "「제안 역량」"):
            self.assertIn(fragment, message)

    def test_mapping_names_that_differ_only_by_parenthetical_are_aligned(self):
        # 매핑(261022 · 261103)은 「SAP ERP 공통사항」 · 「AX 역량 (SE 및 BA 공통)」, 정의는 괄호 설명이 붙거나 빠진 이름이다
        erp = [{"skill": "SAP ERP 공통사항"}, {"skill": definitions.ERP_COMMON}]
        summary = convert.apply_core_definitions("ERP(FI)", erp, catalog())
        self.assertEqual([definitions.ERP_COMMON] * 2, [question["skill"] for question in erp])
        self.assertEqual(1, summary["renamedQuestions"])
        web = [{"skill": "AX 역량 (SE 및 BA 공통)"}]
        self.assertEqual(1, convert.apply_core_definitions("SW(WEB)", web, catalog())["renamedQuestions"])
        self.assertEqual([{"skill": "AX 역량"}], web)

    def test_align_skill_names_leaves_ambiguous_and_unknown_names(self):
        questions = [{"skill": "AX 역량"}, {"skill": "없는 스킬"}, {"skill": "재무 회계"}]
        self.assertEqual(0, convert.align_skill_names(questions, ["AX 역량 (SE 공통)", "AX 역량 (BA 공통)", "재무회계"]))
        self.assertEqual(["AX 역량", "없는 스킬", "재무 회계"], [question["skill"] for question in questions])


class MappingSheetTests(unittest.TestCase):
    """옛(261022 「기술인증제 문항별_핵심스킬매핑」) · 새(261103 「전체문항_핵심스킬매핑」) 매핑 파일의 시트 고르기. 시트 이름은 가상 목록이다."""

    PC = "Security(PC/서버/내부정보)"

    @staticmethod
    def sitting(field):
        # 문항 Word 코드표가 옛 코드든 새 코드든 같은 결과가 나와야 한다
        return mock.Mock(field=field, word_code=convert.std.WORD_CODES.get(field))

    def test_exact_name_is_found_case_insensitively(self):
        names = ["SWE(WEB)_Set01", "swe(web)_set02", "BA_Set02"]
        self.assertEqual("swe(web)_set02", convert.pick_mapping_sheet(names, "CONTOSO_SWE(WEB)_Set02.docx", self.sitting("SW(WEB)")))
        self.assertEqual("BA_Set02", convert.pick_mapping_sheet(names, "CONTOSO_BA_Set02.docx", self.sitting("SW(BA)")))

    def test_security_pc_sheet_is_found_in_old_and_new_workbooks(self):
        fresh = ["SEC(PC서버내부정보)_Set01", "SEC(PC서버내부정보)_Set02", "SEC(개인정보)_Set02", "BA_Set02"]
        old = ["SEC(PC서버)_Set01", "SEC(개인정보)_Set01"]
        for code in ("SEC(PC서버)", "SEC(PC서버내부정보)"):
            self.assertEqual("SEC(PC서버내부정보)_Set02",
                             convert.pick_mapping_sheet(fresh, f"CONTOSO_{code}_Set02.docx", self.sitting(self.PC)))
            self.assertEqual("SEC(PC서버)_Set01", convert.pick_mapping_sheet(old, f"CONTOSO_{code}_Set01.docx", self.sitting(self.PC)))

    def test_erp_word_without_parentheses_finds_erp_sheet(self):
        # J113: Contoso 12/2 ERP Word 이름은 「CONTOSO_ERPFI_Set01_V3.0.docx」(괄호 없음), 매핑 시트는 「ERP(FI)_Set01」
        names = ["ERP(FI)_Set01", "ERP(FI)_Set02", "ERP(SD)_Set02", "BA_Set02"]
        self.assertEqual(("ERP(FI)", "ERPFI", "01"), convert.std.classify_word("CONTOSO_ERPFI_Set01_V3.0.docx"))
        self.assertEqual(("ERP(SD)", "ERPSD", "01"), convert.std.classify_word("CONTOSO_ERPSD_Set01_V3.0_261116.docx"))
        self.assertEqual("ERP(FI)_Set02", convert.pick_mapping_sheet(names, "CONTOSO_ERPFI_Set02_V3.2.docx", self.sitting("ERP(FI)")))
        self.assertEqual("ERP(SD)_Set02", convert.pick_mapping_sheet(names, "CONTOSO_ERPSD_Set02_V3.1.docx", self.sitting("ERP(SD)")))
        self.assertEqual("ERP(FI)_Set01", convert.pick_mapping_sheet(names, "CONTOSO_ERP(FI)_Set01_V3.0.docx", self.sitting("ERP(FI)")))

    def test_new_security_codes_and_aa_are_found_by_field(self):
        names = ["SEC(보안진단침투테스트)_Set02", "SEC(네트워크클라우드)_Set02", "AA_Set01", "TA_Set01"]
        for word, field, expected in (
                ("CONTOSO_SEC(보안진단침투테스트)_Set02.docx", "Security(보안진단/침투테스트)", "SEC(보안진단침투테스트)_Set02"),
                ("CONTOSO_SEC(네트워크클라우드)_Set02.docx", "Security(네트워크/클라우드)", "SEC(네트워크클라우드)_Set02"),
                ("CONTOSO_AA_Set01.docx", "AA", "AA_Set01")):
            self.assertEqual(expected, convert.pick_mapping_sheet(names, word, self.sitting(field)), word)

    def test_other_field_or_set_is_not_picked(self):
        names = ["SEC(PC서버내부정보)_Set01", "SEC(개인정보)_Set02", "SWE(APP)_Set02"]
        picked = convert.pick_mapping_sheet(names, "CONTOSO_SEC(PC서버)_Set02.docx", self.sitting(self.PC))
        self.assertTrue(picked.endswith("_Set02"))
        self.assertNotIn(picked, names)
        self.assertEqual("SWE(WEB)_Set02", convert.pick_mapping_sheet(names, "CONTOSO_SWE(WEB)_Set02.docx", self.sitting("SW(WEB)")))

    def test_both_mapping_file_names_are_recognised(self):
        for name in ("(가상회사)(공유) 전체문항_핵심스킬매핑_261103_최종.xlsx",
                     "(가상회사)(공유) 기술인증제 문항별_핵심스킬매핑_261022_최종.xlsx"):
            self.assertEqual(("mapping", None, None), convert.std.classify(name, YEAR))


class ConverterCoreSkillsTests(ScratchCase):
    def run_cli(self, *args):
        self.stdout, self.stderr = io.StringIO(), io.StringIO()
        # 작업 폴더가 저장소 안이라 "출력은 저장소 밖" 검사(저장소 폴더 · .git이 있는 폴더)에 걸린다. 합성 입력인 이 테스트에서만 그 검사를 비켜 둔다.
        # 검사 자체는 test_convert_real_inputs가 실제 값으로 확인한다.
        with mock.patch.object(convert, "APP", self.root / "앱" / "앱"), \
                mock.patch.object(convert, "inside_git_work_tree", return_value=None), \
                mock.patch.object(sys, "argv", ["convert_real_inputs.py", *map(str, args)]), \
                contextlib.redirect_stdout(self.stdout), contextlib.redirect_stderr(self.stderr):
            return convert.main()

    def prepare(self, definition=True, cycles=None):
        received, reference = legacy.make_inputs(self.root)
        write_mapping(reference, cycles)
        if definition:
            definitions.build_workbook().save(reference / CORE_FILE)
        return received, reference

    def convert_both(self, received, reference, *extra):
        return self.run_cli("--input-dir", received, "--input-dir", reference, "--output", self.root / "변환", "--vibe-tracks", "SW(BA)", *extra)

    def report(self, name):
        return json.loads((self.root / "변환" / f"{name}_변환보고.json").read_text(encoding="utf-8"))

    def test_definition_file_is_found_by_name_written_as_a_sheet_and_applied_when_verifying(self):
        received, reference = self.prepare()
        code = self.convert_both(received, reference, "--verify")
        stdout = self.stdout.getvalue()
        self.assertEqual((0, ""), (code, self.stderr.getvalue()))
        self.assertIn("[완료] PM", stdout)
        self.assertIn("[완료] SW(BA)", stdout)
        self.assertIn("[경고] PM: 핵심스킬 정의에는 있으나 문항이 없는 스킬 1개(제안 역량)", stdout)
        self.assertIn("[경고] SW(BA): 핵심스킬 정의에는 있으나 문항이 없는 스킬 1개(업무 컨설팅 및 사업화 전략 수립)", stdout)
        self.assertNotIn("@", stdout)

        flat = core.to_flat_rows(catalog())
        for track, slug in (("PM", "PM"), ("SW(BA)", "SW_BA")):
            with self.subTest(track=track):
                criteria = self.root / "변환" / slug / "08_운영기준표.xlsx"
                rows = legacy.sheet_rows(criteria, "CoreSkills")
                self.assertEqual(list(core.FLAT_COLUMNS), rows[0])
                self.assertEqual(len(flat), len(rows) - 1)
                self.assertIn(["criteria", "CoreSkills", len(flat)], legacy.sheet_rows(criteria, "ExpectedRows"))
                settings = dict(legacy.sheet_rows(criteria, "Settings")[1:])
                self.assertEqual(CORE_FILE, settings["core_skills_file"])
                self.assertEqual(core.SCHEMA_VERSION, settings["core_skills_schema"])
                summary = self.report(slug)["coreSkills"]
                self.assertEqual((CORE_FILE, True, track), (summary["file"], summary["applied"], summary["field"]))
        pm, ba = self.report("PM")["coreSkills"], self.report("SW_BA")["coreSkills"]
        self.assertEqual((["프로젝트 관리 영역", "최신 프로젝트 수행방법론", "AX 역량"], ["제안 역량"]), (pm["matched"], pm["withoutQuestions"]))
        self.assertEqual((["방법론 및 프로세스 모델링 분석", "AX 역량"], ["업무 컨설팅 및 사업화 전략 수립"]), (ba["matched"], ba["withoutQuestions"]))
        # J91: 신청차수가 2인 pm.three도 PM 1차수 응시를 마쳐 1차수 응시자다
        self.assertEqual(3, self.report("PM")["verify"]["candidates"])
        self.assertNotIn("@", json.dumps(self.report("PM"), ensure_ascii=False))

        result = processing.process(self.root / "변환" / "PM", "2026-1", "test")
        self.assertEqual(["PM"], list(result["skillDefinitions"]))
        self.assertEqual(["제안 역량"], result["skillDefinitions"]["PM"]["withoutQuestions"])
        for candidate in result["candidates"]:
            self.assertEqual(PM_ORDER, skill_pairs(candidate))
        result = processing.process(self.root / "변환" / "SW_BA", "2026-1", "test")
        for candidate in result["candidates"]:
            self.assertEqual([("A", "방법론 및 프로세스 모델링 분석"), ("B", "AX 역량")], skill_pairs(candidate))

    def test_contoso_12_2_file_names_without_spaces_are_found_by_name_and_kept_apart(self):
        # J113: Contoso 12/2 실제 파일 이름 그대로. 정의 파일은 「핵심스킬」과 「정의」 사이에 띄어쓰기가 없다
        real_core, real_mapping = "핵심스킬정의_261026_최종_1202.xlsx", "문항_핵심스킬매핑_261110_최종_1202.xlsx"
        received, reference = self.prepare(definition=False)
        (reference / legacy.MAPPING_NAME).rename(reference / real_mapping)
        definitions.build_workbook().save(reference / real_core)
        roots = [received.resolve(), reference.resolve()]
        self.assertEqual(reference.resolve() / real_core, convert.find_file(roots, convert.CORE_SKILLS_PATTERN, "핵심스킬 정의", convert.CORE_SKILLS_EXCLUDE))
        self.assertEqual(reference.resolve() / real_mapping, convert.find_file(roots, convert.MAPPING_PATTERN, "핵심스킬 매핑"))
        code = self.convert_both(received, reference, "--verify")
        self.assertEqual((0, ""), (code, self.stderr.getvalue()))
        self.assertNotIn("핵심스킬 정의 없이 변환한다", self.stdout.getvalue())
        for slug in ("PM", "SW_BA"):
            summary = self.report(slug)["coreSkills"]
            self.assertEqual((real_core, True), (summary["file"], summary["applied"]))

    def test_explicit_option_takes_a_file_the_name_pattern_would_not_find(self):
        received, reference = self.prepare(definition=False)
        chosen = self.root / "지정한 정의.xlsx"
        definitions.build_workbook().save(chosen)
        code = self.convert_both(received, reference, "--core-skills-file", chosen, "--verify")
        self.assertEqual((0, ""), (code, self.stderr.getvalue()))
        self.assertNotIn("핵심스킬 정의 없이 변환한다", self.stdout.getvalue())
        for slug in ("PM", "SW_BA"):
            summary = self.report(slug)["coreSkills"]
            self.assertEqual(("지정한 정의.xlsx", True), (summary["file"], summary["applied"]))
            criteria = self.root / "변환" / slug / "08_운영기준표.xlsx"
            self.assertIn(["criteria", "CoreSkills", len(core.to_flat_rows(catalog()))], legacy.sheet_rows(criteria, "ExpectedRows"))
        self.assertEqual(3, self.report("PM")["verify"]["candidates"])

    def test_names_that_differ_only_in_notation_are_rewritten_with_a_warning(self):
        received, reference = self.prepare(cycles={"PM": ["AX역량", "최신 프로젝트 수행방법론", "프로젝트 관리 영역"], "SW(BA)": BA_CYCLE})
        self.assertEqual(0, self.convert_both(received, reference), self.stderr.getvalue())
        self.assertIn("표기만 달라 정의의 표기로 바꿨다", self.stdout.getvalue())
        self.assertGreater(self.report("PM")["coreSkills"]["renamedQuestions"], 0)
        self.assertEqual(0, self.report("SW_BA")["coreSkills"]["renamedQuestions"])
        result = processing.process(self.root / "변환" / "PM", "2026-1", "test")
        self.assertEqual({"프로젝트 관리 영역", "최신 프로젝트 수행방법론", "AX 역량"}, {question["skill"] for question in result["questions"]})

    def test_skill_name_missing_from_the_definition_stops_the_conversion(self):
        received, reference = self.prepare(cycles={"PM": ["AX 역량", "정의에 없는 스킬", "프로젝트 관리 영역"], "SW(BA)": BA_CYCLE})
        self.assertEqual(1, self.convert_both(received, reference))
        stderr = self.stderr.getvalue()
        self.assertIn("[실패] PM:", stderr)
        for fragment in ("「정의에 없는 스킬」", "「프로젝트 관리 영역」", "「제안 역량」", "정의"):
            self.assertIn(fragment, stderr)
        self.assertNotIn("[완료] PM", self.stdout.getvalue())

    def test_missing_definition_file_only_warns_and_converts_without_definitions(self):
        received, reference = legacy.make_inputs(self.root)
        legacy.save_workbook(reference / "'26년 기술인증제_핵심스킬정의.xlsx", {"옛 파일": [["이 이름은 찾지 않는다"]]})
        code = self.convert_both(received, reference, "--verify")
        stdout = self.stdout.getvalue()
        self.assertEqual((0, ""), (code, self.stderr.getvalue()))
        self.assertEqual(1, stdout.count("핵심스킬 정의 없이 변환한다"), "같은 경고는 한 번만 출력한다")
        self.assertIn("[경고]", stdout)
        self.assertIn("[완료] PM", stdout)
        for slug in ("PM", "SW_BA"):
            summary = self.report(slug)["coreSkills"]
            self.assertEqual((None, False), (summary["file"], summary["applied"]))
            self.assertTrue(any("핵심스킬 정의 없이 변환한다" in warning for warning in self.report(slug)["warnings"]))
            book = load_workbook(self.root / "변환" / slug / "08_운영기준표.xlsx", read_only=True)
            try:
                self.assertNotIn("CoreSkills", book.sheetnames)
            finally:
                book.close()
        self.assertNotIn("skillDefinitions", processing.process(self.root / "변환" / "PM", "2026-1", "test"))

    def test_unreadable_or_ambiguous_definition_files_fail_before_writing(self):
        received, reference = self.prepare(definition=False)
        base = ["--input-dir", received, "--input-dir", reference, "--output", self.root / "변환"]
        self.assertEqual(1, self.run_cli(*base, "--core-skills-file", reference / legacy.MAPPING_NAME))
        self.assertIn("[실패] 핵심스킬 정의", self.stderr.getvalue())
        self.assertFalse((self.root / "변환").exists())
        definitions.build_workbook().save(reference / "(가)기술분야별 핵심스킬 정의_261026.xlsx")
        other = definitions.build_workbook()
        other.create_sheet("메모")
        other.save(reference / "(나)기술분야별 핵심스킬 정의_261026.xlsx")
        self.assertEqual(1, self.run_cli(*base))
        self.assertIn("여러 개", self.stderr.getvalue())
        self.assertFalse((self.root / "변환").exists())
        self.assertEqual(0, self.run_cli(*base, "--core-skills-file", reference / "(가)기술분야별 핵심스킬 정의_261026.xlsx", "--track", "PM"),
                         self.stderr.getvalue())

    def test_missing_explicit_definition_file_is_an_argument_error(self):
        received, reference = self.prepare(definition=False)
        with self.assertRaises(SystemExit) as raised:
            self.run_cli("--input-dir", received, "--output", self.root / "변환", "--core-skills-file", self.root / "없음.xlsx")
        self.assertEqual(2, raised.exception.code)
        self.assertIn("지정한 파일이 없습니다", self.stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
