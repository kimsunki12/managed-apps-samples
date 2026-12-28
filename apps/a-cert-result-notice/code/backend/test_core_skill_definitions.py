"""핵심스킬 정의 로더(core_skill_definitions.py)와 내보내기(export_core_skill_definitions.py) 테스트.

원본 xlsx는 저장소에 없으므로 openpyxl로 실제 구조(병합 셀, '-' 구성요소, 스킬 단위·행 단위 택1, 개요 시트)를
흉내 낸 합성 파일을 만들어 확인한다. 실제 파일 스모크 테스트는 환경 변수 Contoso_CORE_SKILL_XLSX가 가리키는 파일이 있을 때만 돈다.
임시 파일은 backend 폴더 안의 임시 하위 폴더에 만들고 테스트가 끝나면 지운다.
"""
import contextlib
import io
import json
import os
import re
import shutil
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path

from openpyxl import Workbook, load_workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

import core_skill_definitions as core
import export_core_skill_definitions as exporter

OVERVIEW = core.OVERVIEW_SHEET
DETAIL = core.DETAIL_SHEET
SOURCE_NAME = "(테스트)기술분야별 핵심스킬 정의.xlsx"
COMMITTED_JSON = ROOT / "src" / "data" / "coreSkillDefinitions.json"
REAL_XLSX = os.environ.get("Contoso_CORE_SKILL_XLSX", "")
REAL_MAPPING_XLSX = os.environ.get("Contoso_CORE_SKILL_MAPPING_XLSX", "")

DOT = "\u318d"  # 구성요소 글머리와 옵션 이름에 쓰이는 한글 가운뎃점
MARK = "(선택) ※ 우측 선택 분야에 따라 응시 내용이 상이합니다."
OPTION_NOTE = "{count}가지 영역 중 택1. Monito 파일은 응시 분야별로 구분 가능함"

SECURITY_OPTIONS = ["네트워크 / 클라우드", "보안진단 / 침투테스트", "PC / 서버 / 내부정보", "개인정보 / 컴플라이언스"]
ERP_COMMON = "SAP ERP 공통사항 (전략, 아키텍처, 클라우드, 컨설팅 역량 등)"
ERP_OPTIONS = [
    "FI (Financial Accounting, 재무회계)",
    "CO (Controlling, 관리회계)",
    "MM (Materials Management, 자재관리)",
    "SD (Sales and Distribution, 판매관리)",
    "PP (Production Planning, 생산계획)",
]
AI_OPTIONS = ["언어 AI엔지니어링", "비전 AI엔지니어링", "MLOps 엔지니어링"]
DB_OPTIONS = [f"DB{DOT}오라클", f"DB{DOT}MSSQL"]
SWSE_OPTIONS = ["웹 기반 개발자(SQL)", "앱기반 개발자"]
PM_SKILLS = ["프로젝트 관리 영역", "최신 프로젝트 수행방법론", "제안 역량", "AX 역량"]


def row(component, description="설명", marked=False):
    return [component, description, marked]


def skill(name, *rows, merge=True, merge_e=False):
    return {"name": name, "rows": list(rows) or [row(f"{DOT}{name} 구성")], "merge": merge, "merge_e": merge_e}


def make_field(name, detail_name, count, overview, detail):
    return {
        "name": name, "detail_name": detail_name, "count": count, "overview": [list(item) for item in overview],
        "detail": detail, "merge_a": True, "merge_overview": True,
    }


def basic(name, detail_name, skills):
    return make_field(
        name, detail_name, str(len(skills)), [(item, 0) for item in skills],
        [skill(item, row(f"{DOT}{item} 구성 가\n{DOT}{item} 구성 나", f"{item} 설명")) for item in skills],
    )


def default_spec():
    """원본 정의 파일의 구조 특징을 최소 데이터로 흉내 낸 16개 분야.

    SW(SE)·AI·DB는 행 단위 택1, Security·ERP는 스킬 단위 택1이다. AI·ERP·DB는 상세 시트에서 택1 옵션이 중간에 있어
    개요 시트와 순서가 다르고, ERP 공통 스킬은 B열 병합이 빠져 있으며, AI 옵션 이름의 띄어쓰기가 두 시트에서 다르다.
    """
    return [
        basic("DS", "Data Science", ["데이터과학(분석)", "AX역량"]),
        basic("DE", "Data Engineer", ["데이터 파이프라인", "AX 역량"]),
        make_field(
            "SW(SE)", "SW-SE", "3 (2 +특화영역1)",
            [("방법론 및 프로세스 모델링 분석", 0), ("AX 역량", 0)] + [(name, 2) for name in SWSE_OPTIONS],
            [
                skill("방법론 및 프로세스 모델링 분석", row(f"{DOT}방법론", "방법론 설명")),
                skill("AX 역량", row(f"{DOT}생성형 AI 활용", "AX 설명")),
                skill("개발자", row(f"① {SWSE_OPTIONS[0]}", "웹 개발 설명", True), row(f"② {SWSE_OPTIONS[1]}", "앱 개발 설명", True)),
            ],
        ),
        make_field(
            "SW(BA)", "SW-BA", "3",
            [("업무 컨설팅 및 사업화 전략 수립", 0), ("방법론 및 프로세스 모델링 분석", 0), ("AX 역량", 0)],
            [
                skill("업무 컨설팅 및 사업화 전략 수립", row(f"{DOT}사업화 전략: 수립 방법", "전략 설명")),
                skill(
                    "방법론 및 프로세스 모델링 분석",
                    row(f"{DOT}방법론 분석", "방법론 설명"), row(f"{DOT}프로세스 모델링", "모델링 설명"), row(f"{DOT}업무 흐름도", "흐름 설명"),
                ),
                skill("AX 역량", row(f"{DOT}생성형 AI\n활용 역량\n: 도입 사례\n- 별도 메모", "AX 설명")),
            ],
        ),
        basic("QA", "QA", ["운영 품질 관리 (Service Quality)", "DevOps 기반 품질 관리"]),
        basic("TA", "TA", ["기술 아키텍처 설계", "AX 역량"]),
        basic("AA", "AA", ["애플리케이션 아키텍처", "AX 역량"]),
        basic("PM", "PM", PM_SKILLS),
        basic("Infra", "Infra", ["서버 인프라", "AX 역량"]),
        make_field(
            "Security", "Security", "3 (2 +특화영역1)",
            [("시스템 보안", 0), ("AI 및 신기술 보안 (AX 역량)", 0)] + [(name, 4) for name in SECURITY_OPTIONS],
            [
                skill("시스템 보안", row("-", "서버 보안: 계정 통제\n네트워크 보안: 접근 통제")),
                skill("AI 및 신기술 보안 (AX 역량)", row("-", "AI 보안: 모델 공격 대응")),
            ] + [
                skill(name, row("1. 인프라 방어", f"{name} 설명 1", True), row("2. 점검 절차", f"{name} 설명 2", True), merge_e=True)
                for name in SECURITY_OPTIONS
            ],
        ),
        make_field(
            "AI", "AI", "3 (2 +특화영역1)",
            [("AI 데이터 전처리", 0), ("AX 역량", 0), ("언어 AI 엔지니어링", 3), (AI_OPTIONS[1], 3), (AI_OPTIONS[2], 3)],
            [
                skill("AI 데이터 전처리", row(f"{DOT}데이터 정제", "전처리 설명")),
                skill(
                    "언어, 비전, MLOps",
                    row(f"① {AI_OPTIONS[0]}", "언어 설명", True), row(f"② {AI_OPTIONS[1]}", "비전 설명", True),
                    row(f"③ {AI_OPTIONS[2]}", "MLOps 설명", True),
                ),
                skill("AX 역량", row(f"{DOT}생성형 AI 활용", "AX 설명")),
            ],
        ),
        basic("Cloud", "Cloud", ["클라우드 설계", "AX 역량"]),
        make_field(
            "ERP", "ERP", "3 (2 +특화영역1)",
            [(ERP_COMMON, 0), ("AX 역량", 0)] + [(name, 5) for name in ERP_OPTIONS],
            [
                skill(
                    ERP_COMMON,
                    row(f"{DOT}전략", "전략 설명"), row(f"{DOT}아키텍처", "아키텍처 설명"), row(f"{DOT}클라우드", "클라우드 설명"),
                    merge=False,
                ),
            ] + [skill(name, row("-", f"{name} 설명", True)) for name in ERP_OPTIONS]
            + [skill("AX 역량", row(f"{DOT}생성형 AI 활용", "AX 설명"))],
        ),
        basic("N/W", "Network", ["Datacenter Network(LAN)", "AX 역량"]),
        make_field(
            "DB", "DB Architect", "3 (2 +특화영역1)",
            [("데이터베이스", 0), ("AX 역량", 0)] + [(name, 2) for name in DB_OPTIONS],
            [
                skill("데이터베이스", row(f"{DOT}데이터 모델링", "모델링 설명")),
                skill("운영관리", row(f"① {DB_OPTIONS[0]}", "오라클 설명", True), row(f"② {DB_OPTIONS[1]}", "MSSQL 설명", True)),
                skill("AX 역량", row(f"{DOT}생성형 AI 활용", "AX 설명")),
            ],
        ),
        basic("DA", "Data Architect", ["데이터아키텍처", "AX 역량"]),
    ]


def build_workbook(spec=None):
    spec = default_spec() if spec is None else spec
    workbook = Workbook()
    overview = workbook.active
    overview.title = OVERVIEW
    detail = workbook.create_sheet(DETAIL)

    overview["B6"], overview["C6"], overview["D6"] = "16개 기술분야", "핵심스킬 개수", "표준 핵심스킬명"
    number = 7
    for item in spec:
        first = number
        for name, option_count in item["overview"]:
            overview.cell(number, 4, name)
            if option_count:
                overview.cell(number, 5, OPTION_NOTE.format(count=option_count))
            number += 1
        overview.cell(first, 2, item["name"])
        overview.cell(first, 3, item["count"])
        if number - first > 1 and item["merge_overview"]:
            for col in (2, 3):
                overview.merge_cells(start_row=first, start_column=col, end_row=number - 1, end_column=col)

    for col, title in enumerate(["기술분야", "핵심스킬", "핵심스킬 구성요소", "세부 설명"], start=1):
        detail.cell(1, col, title)
    number = 2
    for item in spec:
        if item.get("skip_detail"):
            continue
        first = number
        for entry in item["detail"]:
            top = number
            for component, description, marked in entry["rows"]:
                detail.cell(number, 3, component)
                detail.cell(number, 4, description)
                if marked:
                    detail.cell(number, 5, MARK)
                number += 1
            detail.cell(top, 2, entry["name"])
            if number - top > 1 and entry["merge"]:
                detail.merge_cells(start_row=top, start_column=2, end_row=number - 1, end_column=2)
            if number - top > 1 and entry["merge_e"]:
                detail.merge_cells(start_row=top, start_column=5, end_row=number - 1, end_column=5)
        detail.cell(first, 1, item["detail_name"])
        if number - first > 1 and item["merge_a"]:
            detail.merge_cells(start_row=first, start_column=1, end_row=number - 1, end_column=1)
    return workbook


def spec_field(spec, name):
    return next(item for item in spec if item["name"] == name)


def find_row(worksheet, col, value):
    for number in range(1, worksheet.max_row + 1):
        if worksheet.cell(number, col).value == value:
            return number
    raise AssertionError(f"시트 「{worksheet.title}」 {col}열에서 「{value}」를 찾지 못했습니다.")


def parse(workbook):
    return core.parse_core_skill_workbook(workbook, SOURCE_NAME)


def warnings_of(catalog, code):
    return [item["message"] for item in catalog["warnings"] if item["code"] == code]


def new_scratch_dir():
    return Path(tempfile.mkdtemp(prefix="_tmp_core_skill_", dir=BACKEND))


class NormalizationTests(unittest.TestCase):
    def test_clean_name_collapses_spaces_width_and_number_prefix(self):
        clean = core.clean_name
        self.assertEqual(clean("  AX   역량 "), "AX 역량")
        self.assertEqual(clean("AX\u00a0역량\u200b"), "AX 역량")
        self.assertEqual(clean("① 웹 기반\n개발자(SQL)"), "웹 기반 개발자(SQL)")
        self.assertEqual(clean("③MLOps 엔지니어링"), "MLOps 엔지니어링")
        self.assertEqual(clean("2) 운영 관리"), "운영 관리")
        self.assertEqual(clean("1. 인프라 방어"), "인프라 방어")
        self.assertEqual(clean("1.5배 성능"), "1.5배 성능")
        self.assertEqual(clean("ＡＸ\u3000역량（SE）"), "AX 역량(SE)")
        self.assertEqual(clean(f"DB{DOT}오라클"), f"DB{DOT}오라클")
        self.assertEqual(clean(None), "")
        self.assertEqual(clean(3.0), "3")

    def test_name_key_ignores_spacing_prefix_and_width(self):
        key = core.name_key
        self.assertEqual(key("언어 AI 엔지니어링"), key("언어 AI엔지니어링"))
        self.assertEqual(key("AX 역량"), key("ax역량"))
        self.assertEqual(key("① 웹 기반 개발자(SQL)"), key("웹기반개발자（ＳＱＬ）"))
        self.assertNotEqual(key("AX 역량"), key("AX 역량 (SE 및 BA 공통)"))

    def test_label_length_counts_characters_without_spaces_including_parentheses(self):
        self.assertEqual(core.LABEL_MAX_CHARS, 10)
        self.assertEqual(core.label_length("AX 역량"), 4)
        self.assertEqual(core.label_length("보안진단 / 침투테스트"), 10)
        self.assertEqual(core.label_length("업무 컨설팅 및 사업화 전략 수립"), 13)
        self.assertEqual(core.label_length("운영 품질 관리 (Service Quality)"), 22)
        self.assertEqual(core.label_length("Datacenter Network(LAN)"), 22)

    def test_chart_label_is_the_part_before_space_and_open_parenthesis(self):
        self.assertEqual(core.chart_label("운영 품질 관리 (Service Quality)"), "운영 품질 관리")
        self.assertEqual(core.chart_label("AI 및 신기술 보안 (AX 역량)"), "AI 및 신기술 보안")
        self.assertEqual(core.chart_label("Datacenter Network(LAN)"), "Datacenter Network(LAN)")
        self.assertEqual(core.label_length(core.chart_label("AI 및 신기술 보안 (AX 역량)")), 8)


class FixtureCatalogCase(unittest.TestCase):
    """기본 합성 정의 xlsx를 파일로 저장했다가 load_core_skill_definitions로 읽은 결과를 공유한다."""

    @classmethod
    def setUpClass(cls):
        cls.directory = new_scratch_dir()
        cls.addClassCleanup(shutil.rmtree, cls.directory, ignore_errors=True)
        cls.workbook = build_workbook()
        cls.path = cls.directory / SOURCE_NAME
        cls.workbook.save(cls.path)
        cls.catalog = core.load_core_skill_definitions(cls.path)
        cls.fields = {item["field"]: item for item in cls.catalog["fields"]}
        cls.detail = cls.workbook[DETAIL]

    def skills(self, field):
        return {item["name"]: item for item in self.fields[field]["skills"]}


class CatalogReadingTests(FixtureCatalogCase):
    def test_reads_sixteen_fields_in_overview_order(self):
        catalog = self.catalog
        self.assertEqual(catalog["schemaVersion"], core.SCHEMA_VERSION)
        self.assertEqual(catalog["source"], SOURCE_NAME)
        self.assertEqual(len(catalog["fields"]), 16)
        self.assertEqual([item["field"] for item in catalog["fields"]], list(core.DEFINITION_FIELDS))
        self.assertEqual([item["field"] for item in catalog["overview"]], list(core.DEFINITION_FIELDS))
        self.assertEqual(catalog["overview"][0]["detailField"], "Data Science")

    def test_in_memory_workbook_gives_the_same_structure_as_the_saved_file(self):
        self.assertEqual(parse(build_workbook())["fields"], self.catalog["fields"])

    def test_overview_counts(self):
        overview = {item["field"]: item for item in self.catalog["overview"]}
        ai = overview["AI"]
        self.assertEqual(ai["declared"], "3 (2 +특화영역1)")
        self.assertEqual((ai["total"], ai["common"], ai["special"], ai["optionCount"]), (3, 2, 1, 3))
        self.assertEqual(ai["skills"], ["AI 데이터 전처리", "AX 역량", "언어 AI 엔지니어링", AI_OPTIONS[1], AI_OPTIONS[2]])
        self.assertEqual(
            (overview["SW(SE)"]["total"], overview["SW(SE)"]["common"], overview["SW(SE)"]["optionCount"]), (3, 2, 2),
        )
        pm = overview["PM"]
        self.assertEqual((pm["total"], pm["common"], pm["special"], pm["optionCount"]), (4, 4, 0, 0))

    def test_merged_cells_are_filled_downward(self):
        base = find_row(self.detail, 2, "업무 컨설팅 및 사업화 전략 수립")
        method = self.skills("SW(BA)")["방법론 및 프로세스 모델링 분석"]
        self.assertEqual([item["name"] for item in method["components"]], ["방법론 분석", "프로세스 모델링", "업무 흐름도"])
        self.assertEqual([item["row"] for item in method["components"]], [base + 1, base + 2, base + 3])
        self.assertEqual([item["description"] for item in method["components"]], ["방법론 설명", "모델링 설명", "흐름 설명"])
        self.assertEqual(
            [item["name"] for item in self.fields["SW(BA)"]["skills"]],
            ["업무 컨설팅 및 사업화 전략 수립", "방법론 및 프로세스 모델링 분석", "AX 역량"],
        )

    def test_missing_merge_is_read_as_continuation_rows_and_warned_once(self):
        first = find_row(self.detail, 2, ERP_COMMON)
        common = self.skills("ERP")[ERP_COMMON]
        self.assertEqual([item["name"] for item in common["components"]], ["전략", "아키텍처", "클라우드"])
        self.assertEqual([item["row"] for item in common["components"]], [first, first + 1, first + 2])
        warnings = warnings_of(self.catalog, "MERGE_MISSING")
        self.assertEqual(len(warnings), 1)
        self.assertIn(f"B{first + 1}:B{first + 2}", warnings[0])
        self.assertIn("병합되지 않은 빈 칸", warnings[0])
        self.assertIn("SAP ERP 공통사항", warnings[0])

    def test_bullets_become_components_sharing_the_row_description(self):
        components = self.skills("DS")["데이터과학(분석)"]["components"]
        self.assertEqual(
            [(item["name"], item["description"], item["source"]) for item in components],
            [("데이터과학(분석) 구성 가", "데이터과학(분석) 설명", "bullet"), ("데이터과학(분석) 구성 나", "데이터과학(분석) 설명", "bullet")],
        )
        self.assertEqual(components[0]["row"], components[1]["row"])

    def test_component_note_and_continuation_lines(self):
        strategy = self.skills("SW(BA)")["업무 컨설팅 및 사업화 전략 수립"]["components"][0]
        self.assertEqual((strategy["name"], strategy["note"]), ("사업화 전략", "수립 방법"))
        ax = self.skills("SW(BA)")["AX 역량"]["components"]
        self.assertEqual(len(ax), 1)
        self.assertEqual(ax[0]["name"], "생성형 AI 활용 역량")
        self.assertEqual(ax[0]["note"], "도입 사례\n- 별도 메모")

    def test_dash_component_takes_subtitles_from_the_description(self):
        security = self.skills("Security")
        common = security["시스템 보안"]
        self.assertFalse(common["optional"])
        self.assertEqual(
            [(item["name"], item["description"], item["source"]) for item in common["components"]],
            [("서버 보안", "계정 통제", "subtitle"), ("네트워크 보안", "접근 통제", "subtitle")],
        )
        ax = security["AI 및 신기술 보안 (AX 역량)"]["components"]
        self.assertEqual([(item["name"], item["description"], item["source"]) for item in ax], [("AI 보안", "모델 공격 대응", "subtitle")])

    def test_dash_component_without_subtitle_uses_the_skill_name_and_warns(self):
        erp = self.skills("ERP")
        for name in ERP_OPTIONS:
            components = erp[name]["components"]
            self.assertEqual(len(components), 1)
            self.assertEqual(
                (components[0]["name"], components[0]["description"], components[0]["source"]), (name, f"{name} 설명", "skill"),
            )
        warnings = warnings_of(self.catalog, "COMPONENT_FROM_SKILL_NAME")
        self.assertEqual(len(warnings), 5)
        self.assertTrue(all("소제목이 없어" in message for message in warnings))

    def test_choice_kinds_groups_and_options(self):
        choices = {item["field"]: item["choice"] for item in self.catalog["fields"] if item["choice"]}
        self.assertEqual(list(choices), ["SW(SE)", "Security", "AI", "ERP", "DB"])
        self.assertEqual(choices["SW(SE)"], {"kind": "row", "group": "개발자", "options": SWSE_OPTIONS})
        self.assertEqual(choices["Security"], {"kind": "skill", "group": None, "options": SECURITY_OPTIONS})
        self.assertEqual(choices["AI"], {"kind": "row", "group": "언어, 비전, MLOps", "options": AI_OPTIONS})
        self.assertEqual(choices["ERP"], {"kind": "skill", "group": None, "options": ERP_OPTIONS})
        self.assertEqual(choices["DB"], {"kind": "row", "group": "운영관리", "options": DB_OPTIONS})
        self.assertTrue(all(item["choice"] is None for item in self.catalog["fields"] if item["field"] not in choices))

    def test_row_type_options_are_expanded_into_single_component_skills(self):
        for field, group, names in (("SW(SE)", "개발자", SWSE_OPTIONS), ("AI", "언어, 비전, MLOps", AI_OPTIONS), ("DB", "운영관리", DB_OPTIONS)):
            skills = self.skills(field)
            for name in names:
                self.assertTrue(skills[name]["optional"], name)
                self.assertEqual(skills[name]["group"], group)
                self.assertEqual(len(skills[name]["components"]), 1)
                self.assertEqual((skills[name]["components"][0]["name"], skills[name]["components"][0]["source"]), (name, "option"))
            self.assertEqual([name for name, item in skills.items() if item["optional"]], names)
            self.assertNotIn(group, skills)
        self.assertEqual(self.skills("AI")[AI_OPTIONS[1]]["components"][0]["description"], "비전 설명")

    def test_skill_type_options_are_whole_skills(self):
        for field, names in (("Security", SECURITY_OPTIONS), ("ERP", ERP_OPTIONS)):
            skills = self.skills(field)
            self.assertEqual([name for name, item in skills.items() if item["optional"]], names)
            self.assertTrue(all(skills[name]["group"] is None for name in names))
        for item in self.skills("Security")[SECURITY_OPTIONS[0]]["components"]:
            self.assertEqual(item["source"], "plain")
        self.assertEqual(
            [item["name"] for item in self.skills("Security")[SECURITY_OPTIONS[0]]["components"]], ["인프라 방어", "점검 절차"],
        )

    def test_skills_follow_the_overview_sheet_order_and_warn_when_the_detail_order_differs(self):
        self.assertEqual([item["name"] for item in self.fields["AI"]["skills"]], ["AI 데이터 전처리", "AX 역량", *AI_OPTIONS])
        self.assertEqual([item["name"] for item in self.fields["DB"]["skills"]], ["데이터베이스", "AX 역량", *DB_OPTIONS])
        self.assertEqual([item["name"] for item in self.fields["ERP"]["skills"]], [ERP_COMMON, "AX 역량", *ERP_OPTIONS])
        fields = sorted(re.search(r"「(.+?)」", message).group(1) for message in warnings_of(self.catalog, "ORDER_DIFFERS"))
        self.assertEqual(fields, ["AI", "DB", "ERP"])

    def test_spacing_difference_between_sheets_is_a_warning_and_the_detail_spelling_is_used(self):
        warnings = warnings_of(self.catalog, "NAME_SPACING_DIFFERS")
        self.assertEqual(len(warnings), 1)
        self.assertIn("언어 AI 엔지니어링", warnings[0])
        self.assertIn("언어 AI엔지니어링", warnings[0])
        self.assertIn("언어 AI엔지니어링", self.skills("AI"))
        self.assertNotIn("언어 AI 엔지니어링", self.skills("AI"))

    def test_long_names_are_warned_but_not_changed(self):
        names = [item["name"] for field in self.catalog["fields"] for item in field["skills"]]
        too_long = [name for name in names if core.label_length(name) > core.LABEL_MAX_CHARS]
        warnings = warnings_of(self.catalog, "LABEL_TOO_LONG")
        self.assertEqual(len(warnings), len(too_long))
        self.assertGreaterEqual(len(too_long), 8)
        self.assertIn("업무 컨설팅 및 사업화 전략 수립", names)
        consulting = next(message for message in warnings if "업무 컨설팅" in message)
        self.assertIn("분야 「SW(BA)」", consulting)
        self.assertIn("공백을 뺀 13자", consulting)
        security = next(message for message in warnings if "AI 및 신기술 보안" in message)
        self.assertIn("공백을 뺀 14자", security)
        self.assertIn("방사 차트 라벨 「AI 및 신기술 보안」 8자", security)
        self.assertFalse(any("「AX 역량」" in message or "「AX역량」" in message for message in warnings))
        self.assertFalse(any("「보안진단 / 침투테스트」" in message for message in warnings))

    def test_warning_codes_in_the_default_fixture(self):
        counts = Counter(item["code"] for item in self.catalog["warnings"])
        self.assertEqual(
            {code: counts[code] for code in ("MERGE_MISSING", "COMPONENT_FROM_SKILL_NAME", "ORDER_DIFFERS", "NAME_SPACING_DIFFERS")},
            {"MERGE_MISSING": 1, "COMPONENT_FROM_SKILL_NAME": 5, "ORDER_DIFFERS": 3, "NAME_SPACING_DIFFERS": 1},
        )
        self.assertEqual(
            set(counts), {"MERGE_MISSING", "COMPONENT_FROM_SKILL_NAME", "ORDER_DIFFERS", "NAME_SPACING_DIFFERS", "LABEL_TOO_LONG"},
        )


class StandardFieldTests(FixtureCatalogCase):
    def test_twenty_seven_standard_names_all_resolve(self):
        names = core.standard_field_names()
        self.assertEqual(len(names), 27)
        self.assertEqual(len(set(names)), 27)
        self.assertEqual([item["standard"] for item in self.catalog["standardFields"]], names)
        options_by_field = {}
        for item in self.catalog["standardFields"]:
            options_by_field.setdefault(item["field"], []).append(item["option"])
        self.assertEqual(options_by_field["SW(SE)"], SWSE_OPTIONS)
        self.assertEqual(options_by_field["Security"], SECURITY_OPTIONS)
        self.assertEqual(options_by_field["AI"], AI_OPTIONS)
        self.assertEqual(options_by_field["ERP"], ERP_OPTIONS)
        self.assertEqual(options_by_field["DB"], DB_OPTIONS)
        self.assertEqual(options_by_field["PM"], [None])

    def test_examinee_sees_common_skills_plus_the_chosen_option_only(self):
        expected = {
            "SW(WEB)": ["방법론 및 프로세스 모델링 분석", "AX 역량", SWSE_OPTIONS[0]],
            "SW(APP)": ["방법론 및 프로세스 모델링 분석", "AX 역량", SWSE_OPTIONS[1]],
            "Security(PC/서버/내부정보)": ["시스템 보안", "AI 및 신기술 보안 (AX 역량)", SECURITY_OPTIONS[2]],
            "ERP(CO)": [ERP_COMMON, "AX 역량", ERP_OPTIONS[1]],
            "AI(MLOps)": ["AI 데이터 전처리", "AX 역량", AI_OPTIONS[2]],
            "DBA(MSSQL)": ["데이터베이스", "AX 역량", DB_OPTIONS[1]],
            "PM": PM_SKILLS,
            "N/W": ["Datacenter Network(LAN)", "AX 역량"],
        }
        for standard, names in expected.items():
            self.assertEqual(core.skill_names_for_standard_field(self.catalog, standard), names, standard)

    def test_every_standard_name_has_no_option_of_another_examinee(self):
        for entry in self.catalog["standardFields"]:
            field = self.fields[entry["field"]]
            skills = core.skills_for_standard_field(self.catalog, entry["standard"])
            optional = [item["name"] for item in skills if item["optional"]]
            if entry["option"] is None:
                self.assertEqual(len(skills), len(field["skills"]), entry["standard"])
                self.assertEqual(optional, [], entry["standard"])
            else:
                common = [item for item in field["skills"] if not item["optional"]]
                self.assertEqual(optional, [entry["option"]], entry["standard"])
                self.assertEqual(len(skills), len(common) + 1, entry["standard"])

    def test_unknown_standard_name_fails_in_korean_and_spacing_is_tolerated(self):
        with self.assertRaises(core.CoreSkillDefinitionError) as raised:
            core.skills_for_standard_field(self.catalog, "SW")
        self.assertEqual(raised.exception.code, "STANDARD_FIELD_UNKNOWN")
        self.assertIn("표준 분야명 「SW」", str(raised.exception))
        self.assertIn("SW(WEB)", str(raised.exception))
        self.assertEqual(core.standard_entry(self.catalog, "Security( 네트워크/클라우드 )")["option"], SECURITY_OPTIONS[0])

    def test_skills_for_standard_field_returns_copies(self):
        first = core.skills_for_standard_field(self.catalog, "PM")
        first[0]["name"] = "바뀜"
        first[0]["components"].clear()
        first.pop()
        again = core.skills_for_standard_field(self.catalog, "PM")
        self.assertEqual([item["name"] for item in again], PM_SKILLS)
        self.assertTrue(all(item["components"] for item in again))

    def test_find_skill_ignores_spacing_and_other_options(self):
        found = core.find_skill(self.catalog, "AI(언어)", "언어 AI 엔지니어링")
        self.assertEqual(found["name"], "언어 AI엔지니어링")
        self.assertIsNone(core.find_skill(self.catalog, "AI(언어)", AI_OPTIONS[1]))
        self.assertIsNone(core.find_skill(self.catalog, "PM", "없는 스킬"))

    def test_compare_skill_names_reports_unmatched_and_missing_questions(self):
        result = core.compare_skill_names(
            self.catalog, "AI(언어)", ["AI 데이터 전처리", "AX역량", "언어 AI 엔지니어링", AI_OPTIONS[1], "없는 스킬", "없는 스킬"],
        )
        self.assertEqual(result["matched"], ["AI 데이터 전처리", "AX 역량", "언어 AI엔지니어링"])
        self.assertEqual(result["notInDefinition"], [AI_OPTIONS[1], "없는 스킬"])
        self.assertEqual(result["withoutQuestions"], [])
        partial = core.compare_skill_names(self.catalog, "PM", ["프로젝트 관리 영역"])
        self.assertEqual(partial["matched"], ["프로젝트 관리 영역"])
        self.assertEqual(partial["withoutQuestions"], PM_SKILLS[1:])


class StructureErrorTests(unittest.TestCase):
    def assert_fails(self, code, workbook, *fragments):
        with self.assertRaises(core.CoreSkillDefinitionError) as raised:
            parse(workbook)
        error = raised.exception
        self.assertEqual(error.code, code, f"{error.code}: {error}")
        self.assertEqual(error.detail, str(error))
        for fragment in fragments:
            self.assertIn(fragment, str(error))
        return error

    def test_missing_sheets(self):
        workbook = build_workbook()
        del workbook[OVERVIEW]
        self.assert_fails("SHEET_MISSING", workbook, "시트 「개요」이(가) 없습니다", DETAIL)
        workbook = build_workbook()
        workbook[DETAIL].title = "정의(수정본)"
        self.assert_fails("SHEET_MISSING", workbook, f"시트 「{DETAIL}」이(가) 없습니다", "정의(수정본)")

    def test_header_mismatch(self):
        workbook = build_workbook()
        workbook[DETAIL]["A1"] = "분야"
        self.assert_fails("HEADER_MISMATCH", workbook, f"시트 「{DETAIL}」 1행", "머리글이 예상과 다릅니다", "분야 / 핵심스킬")
        workbook = build_workbook()
        workbook[OVERVIEW]["C6"] = "개수"
        self.assert_fails("HEADER_MISMATCH", workbook, "'핵심스킬 개수' 머리글 행을 찾지 못했습니다")
        workbook = build_workbook()
        workbook[OVERVIEW]["D6"] = "이름"
        self.assert_fails("HEADER_MISMATCH", workbook, f"시트 「{OVERVIEW}」 6행", "머리글이 예상과 다릅니다")

    def test_detail_sheet_without_data_rows(self):
        workbook = build_workbook()
        del workbook[DETAIL]
        sheet = workbook.create_sheet(DETAIL)
        sheet.append(["기술분야", "핵심스킬", "핵심스킬 구성요소", "세부 설명"])
        self.assert_fails("DETAIL_EMPTY", workbook, "데이터 행이 없습니다")

    def test_field_count_must_be_sixteen(self):
        workbook = build_workbook()
        workbook[OVERVIEW]["B6"] = "15개 기술분야"
        self.assert_fails("FIELD_COUNT", workbook, "15개로 적혀 있습니다", "16개 분야 기준")
        spec = default_spec()
        spec.pop()
        self.assert_fails("FIELD_COUNT", build_workbook(spec), "16개로 적혀 있으나 실제로는 15개를 읽었습니다")

    def test_unknown_field_name(self):
        workbook = build_workbook()
        detail = workbook[DETAIL]
        number = find_row(detail, 1, "Data Engineer")
        detail.cell(number, 1).value = "Mystery"
        self.assert_fails("FIELD_UNKNOWN", workbook, f"{number}행 A열", "「Mystery」")
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        number = find_row(overview, 2, "DS")
        overview.cell(number, 2).value = "XX"
        self.assert_fails("FIELD_UNKNOWN", workbook, f"시트 「{OVERVIEW}」 {number}행 B열", "「XX」")

    def test_field_sets_must_match_between_sheets(self):
        spec = default_spec()
        spec_field(spec, "DE")["skip_detail"] = True
        self.assert_fails("FIELD_MISMATCH", build_workbook(spec), "개요에만 있음: ['DE']", "상세에만 있음: -")
        workbook = build_workbook()
        detail = workbook[DETAIL]
        detail.cell(find_row(detail, 1, "SW-SE"), 1).value = "Data Science"
        self.assert_fails("FIELD_DUPLICATE", workbook, "떨어진 위치에 다시 나옵니다")

    def test_count_notation_errors(self):
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 2, "DS"), 3).value = "많음"
        self.assert_fails("COUNT_FORMAT", workbook, "핵심스킬 개수 「많음」")
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 2, "DS"), 3).value = "3"
        self.assert_fails("COUNT_MISMATCH", workbook, "스킬명 2개가 개수 표기 「3」")
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 2, "SW(SE)"), 3).value = "4"
        self.assert_fails("COUNT_FORMAT", workbook, "특화영역이 0개로 적혀 있습니다")
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 2, "AI"), 3).value = "4 (2 +특화영역1)"
        self.assert_fails("COUNT_FORMAT", workbook, "합이 맞지 않습니다")

    def test_option_count_notation_in_overview(self):
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 4, AI_OPTIONS[1]), 5).value = OPTION_NOTE.format(count=4)
        self.assert_fails("OPTION_COUNT", workbook, "택1 표시의 옵션 수(3, 4가지)")
        workbook = build_workbook()
        overview = workbook[OVERVIEW]
        overview.cell(find_row(overview, 4, AI_OPTIONS[1]), 5).value = "택1"
        self.assert_fails("OPTION_MARK", workbook, "옵션 수('N가지')를 읽을 수 없습니다")

    def test_choice_mark_errors(self):
        workbook = build_workbook()
        detail = workbook[DETAIL]
        detail.cell(find_row(detail, 3, f"② {AI_OPTIONS[1]}"), 5).value = None
        self.assert_fails("CHOICE_PARTIAL", workbook, "일부 행에만 선택 표시가 있습니다", "행 단위 택1")

        spec = default_spec()
        option = spec_field(spec, "Security")["detail"][2]
        option["merge_e"] = False
        option["rows"][1][2] = False
        self.assert_fails("CHOICE_PARTIAL", build_workbook(spec), "일부 행에만 선택 표시가 있습니다", "스킬 단위 택1")

        spec = default_spec()
        spec_field(spec, "DS")["detail"][0]["rows"][0][2] = True
        self.assert_fails("CHOICE_SINGLE", build_workbook(spec), "선택지가 하나입니다")

        workbook = build_workbook()
        detail = workbook[DETAIL]
        detail.cell(find_row(detail, 3, f"② {AI_OPTIONS[1]}"), 5).value = "비고"
        self.assert_fails("CHOICE_MARK", workbook, "「비고」", "'선택'이 없습니다")

    def test_names_and_counts_must_agree_between_sheets(self):
        spec = default_spec()
        spec_field(spec, "DS")["detail"][1]["name"] = "다른 이름"
        self.assert_fails("NAME_MISMATCH", build_workbook(spec), "핵심스킬 이름이 서로 다릅니다", "다른 이름", "AX역량")

        spec = default_spec()
        spec_field(spec, "DS")["detail"].append(skill("추가 스킬"))
        self.assert_fails("COUNT_MISMATCH", build_workbook(spec), "개요 시트의 스킬 수(2개; 택1 옵션 포함)와 상세 시트(3개)")

        spec = default_spec()
        spec_field(spec, "AI")["overview"] = [
            ["AI 데이터 전처리", 0], ["AX 역량", 3], ["언어 AI 엔지니어링", 3], [AI_OPTIONS[1], 3], [AI_OPTIONS[2], 0],
        ]
        self.assert_fails("OPTION_MISMATCH", build_workbook(spec), "택1 옵션 이름과 상세 시트의 선택 표시 항목이 서로 다릅니다")

    def test_standard_names_must_match_the_options_in_the_file(self):
        renamed = "PX (Production Planning, 생산계획)"
        spec = default_spec()
        item = spec_field(spec, "ERP")
        item["overview"] = [[renamed if name == ERP_OPTIONS[4] else name, count] for name, count in item["overview"]]
        for entry in item["detail"]:
            if entry["name"] == ERP_OPTIONS[4]:
                entry["name"] = renamed
        self.assert_fails("STANDARD_UNRESOLVED", build_workbook(spec), "표준 분야명 「ERP(PP)」", "「PP」에 해당하는 것을 찾지 못했습니다", "파일의 옵션")

        extra = "HR (Human Resources, 인사관리)"
        spec = default_spec()
        item = spec_field(spec, "ERP")
        item["overview"] = [[name, 6 if count else 0] for name, count in item["overview"]] + [[extra, 6]]
        item["detail"].insert(-1, skill(extra, row("-", f"{extra} 설명", True)))
        self.assert_fails("STANDARD_UNRESOLVED", build_workbook(spec), f"「{extra}」에 대응하는 표준 분야명이 없습니다")

    def test_unsupported_layouts(self):
        workbook = build_workbook()
        detail = workbook[DETAIL]
        base = find_row(detail, 2, "업무 컨설팅 및 사업화 전략 수립") + 1
        detail.merge_cells(start_row=base, start_column=3, end_row=base + 1, end_column=3)
        self.assert_fails("MERGE_UNSUPPORTED", workbook, f"{base}행 C열", "여러 행에 병합한 셀은 읽을 수 없습니다")

        workbook = build_workbook()
        detail = workbook[DETAIL]
        detail.cell(base + 1, 3).value = None
        detail.cell(base + 1, 4).value = None
        self.assert_fails("ROW_BLANK", workbook, f"{base + 1}행", "표 중간에 빈 행이 있습니다")

        workbook = build_workbook()
        detail = workbook[DETAIL]
        detail.cell(base - 1, 3).value = None
        self.assert_fails("COMPONENT_EMPTY", workbook, f"{base - 1}행 C열", "구성요소가 비어 있습니다", "'-'")

    def test_duplicate_skill_names_in_the_detail_sheet(self):
        workbook = build_workbook()
        detail = workbook[DETAIL]
        base = find_row(detail, 2, "업무 컨설팅 및 사업화 전략 수립")
        detail.cell(base + 4, 2).value = "업무 컨설팅 및 사업화 전략 수립"
        self.assert_fails("SKILL_DUPLICATE", workbook, f"{base + 4}행 B열", "떨어진 위치에 다시 나옵니다")

    def test_repeated_skill_name_on_following_rows_is_merged_with_a_warning(self):
        spec = default_spec()
        spec_field(spec, "SW(BA)")["detail"][1]["merge"] = False
        workbook = build_workbook(spec)
        detail = workbook[DETAIL]
        base = find_row(detail, 2, "업무 컨설팅 및 사업화 전략 수립") + 1
        detail.cell(base + 1, 2).value = "방법론 및 프로세스 모델링 분석"
        catalog = parse(workbook)
        warnings = warnings_of(catalog, "MERGE_MISSING")
        self.assertTrue(any("다시 적혀" in message and f"B{base + 1}" in message for message in warnings), warnings)
        skills = {item["name"]: item for item in next(f for f in catalog["fields"] if f["field"] == "SW(BA)")["skills"]}
        self.assertEqual(len(skills), 3)
        self.assertEqual(len(skills["방법론 및 프로세스 모델링 분석"]["components"]), 3)

    def test_unmerged_field_cells_are_read_as_continuation_rows(self):
        spec = default_spec()
        item = spec_field(spec, "DS")
        item["merge_a"] = False
        item["merge_overview"] = False
        catalog = parse(build_workbook(spec))
        warnings = warnings_of(catalog, "MERGE_MISSING")
        self.assertTrue(any(f"시트 「{OVERVIEW}」" in message and "분야 「DS」의 이어진 행" in message for message in warnings), warnings)
        self.assertTrue(any(f"시트 「{DETAIL}」 A" in message and "분야 「DS」의 이어진 행" in message for message in warnings), warnings)
        ds = next(f for f in catalog["fields"] if f["field"] == "DS")
        self.assertEqual(len(ds["skills"]), 2)

    def test_missing_description_is_a_warning(self):
        spec = default_spec()
        spec_field(spec, "DS")["detail"][0]["rows"][0][1] = None
        warnings = warnings_of(parse(build_workbook(spec)), "DESCRIPTION_EMPTY")
        self.assertEqual(len(warnings), 1)
        self.assertIn("세부 설명이 비어 있습니다", warnings[0])

    def test_files_that_cannot_be_read(self):
        directory = new_scratch_dir()
        self.addCleanup(shutil.rmtree, directory, ignore_errors=True)
        with self.assertRaises(core.CoreSkillDefinitionError) as raised:
            core.load_core_skill_definitions(directory / "없는 파일.xlsx")
        self.assertEqual(raised.exception.code, "FILE_NOT_FOUND")
        self.assertIn("없는 파일.xlsx", str(raised.exception))
        self.assertNotIn(str(directory), str(raised.exception))
        broken = directory / "깨진 파일.xlsx"
        broken.write_bytes("xlsx가 아닙니다".encode("utf-8"))
        with self.assertRaises(core.CoreSkillDefinitionError) as raised:
            core.load_core_skill_definitions(broken)
        self.assertEqual(raised.exception.code, "FILE_UNREADABLE")
        self.assertIn("깨진 파일.xlsx", str(raised.exception))
        self.assertNotIn(str(directory), str(raised.exception))


class FlatRowTests(FixtureCatalogCase):
    def test_flat_rows_have_one_row_per_component_in_fixed_columns(self):
        rows = core.to_flat_rows(self.catalog)
        components = sum(len(item["components"]) for field in self.catalog["fields"] for item in field["skills"])
        self.assertEqual(len(rows), components)
        self.assertTrue(all(tuple(item) == core.FLAT_COLUMNS for item in rows))
        self.assertEqual(rows[0]["기술분야"], "DS")
        self.assertEqual(rows[0]["선택구분"], "")
        ai_options = [item for item in rows if item["기술분야"] == "AI" and item["선택구분"]]
        self.assertEqual(len(ai_options), 3)
        self.assertEqual({(item["선택구분"], item["선택묶음"], item["구성요소출처"]) for item in ai_options}, {("행", "언어, 비전, MLOps", "option")})
        security_options = [item for item in rows if item["기술분야"] == "Security" and item["선택구분"]]
        self.assertEqual(len(security_options), 8)
        self.assertEqual({(item["선택구분"], item["선택묶음"]) for item in security_options}, {("스킬", "")})
        self.assertTrue(all(isinstance(item["원본행"], int) for item in rows))

    def test_round_trip(self):
        rows = core.to_flat_rows(self.catalog)
        restored = core.from_flat_rows(rows, source=SOURCE_NAME)
        self.assertEqual(restored["fields"], self.catalog["fields"])
        self.assertEqual(restored["standardFields"], self.catalog["standardFields"])
        self.assertEqual(restored["source"], SOURCE_NAME)
        self.assertEqual(core.to_flat_rows(restored), rows)

    def test_round_trip_through_an_xlsx_sheet(self):
        rows = core.to_flat_rows(self.catalog)
        workbook = Workbook()
        sheet = workbook.active
        sheet.append(list(core.FLAT_COLUMNS))
        for item in rows:
            sheet.append([item[column] for column in core.FLAT_COLUMNS])
        path = self.directory / "평탄 행.xlsx"
        workbook.save(path)
        loaded = load_workbook(path, data_only=True).active
        header = [cell.value for cell in loaded[1]]
        read = [dict(zip(header, [cell.value for cell in line])) for line in loaded.iter_rows(min_row=2)]
        self.assertEqual(core.from_flat_rows(read)["fields"], self.catalog["fields"])

    def fails(self, code, mutate, *fragments):
        rows = [dict(item) for item in core.to_flat_rows(self.catalog)]
        changed = mutate(rows)
        if isinstance(changed, list):
            rows = changed
        with self.assertRaises(core.CoreSkillDefinitionError) as raised:
            core.from_flat_rows(rows)
        self.assertEqual(raised.exception.code, code, str(raised.exception))
        for fragment in fragments:
            self.assertIn(fragment, str(raised.exception))

    def test_flat_row_validation_messages(self):
        self.fails("FLAT_ROW", lambda rows: rows[3].pop("세부설명"), "평탄 행 4번째", "'세부설명' 열이 없습니다")
        self.fails("FLAT_ROW", lambda rows: rows[0].update({"기술분야": "없는 분야"}), "알 수 없는 기술분야 「없는 분야」")
        self.fails("FLAT_ROW", lambda rows: rows[0].update({"핵심스킬": ""}), "핵심스킬과 구성요소는 비어 있을 수 없습니다")
        self.fails("FLAT_ROW", lambda rows: rows[0].update({"선택구분": "예"}), "선택구분 「예」은 비움·스킬·행 중 하나")
        self.fails("FLAT_ROW", lambda rows: rows[0].update({"구성요소출처": "x"}), "구성요소출처 「x」")
        self.fails("FLAT_ROW", lambda rows: rows[0].update({"원본행": "열두번째"}), "원본행 「열두번째」은 숫자여야 합니다")

    def test_flat_rows_must_be_contiguous_by_field_and_skill(self):
        def move_first_field_row_to_the_end(rows):
            rows.append(rows.pop(0))

        def move_first_skill_row_later(rows):
            index = next(i for i, item in enumerate(rows) if item["기술분야"] == "PM")
            rows.insert(index + 3, rows.pop(index))

        self.fails("FLAT_ROW", move_first_field_row_to_the_end, "기술분야 「DS」의 행이 떨어져 있습니다")
        self.fails("FLAT_ROW", move_first_skill_row_later, "핵심스킬 「프로젝트 관리 영역」의 행이 떨어져 있습니다")

    def test_flat_choice_columns_must_be_consistent(self):
        def other_kind_in_one_skill(rows):
            option = [i for i, item in enumerate(rows) if item["기술분야"] == "Security" and item["선택구분"]]
            rows[option[1]]["선택구분"] = "행"

        def mixed_kinds(rows):
            option = next(item for item in rows if item["기술분야"] == "AI" and item["선택구분"])
            option.update({"선택구분": "스킬", "선택묶음": ""})

        def row_options_without_group(rows):
            for item in rows:
                if item["기술분야"] == "AI" and item["선택구분"]:
                    item["선택묶음"] = ""

        self.fails("FLAT_ROW", other_kind_in_one_skill, "선택구분·선택묶음이 같은 스킬의 다른 행과 다릅니다")
        self.fails("FLAT_ROW", mixed_kinds, "기술분야 「AI」의 택1 옵션은 같은 선택구분의 스킬 2개 이상이어야 합니다")
        self.fails("FLAT_ROW", row_options_without_group, "행 단위 택1 옵션은 같은 선택묶음 이름이 필요합니다")

    def test_flat_rows_must_cover_sixteen_fields_and_all_standard_names(self):
        self.fails("FLAT_ROW", lambda rows: [item for item in rows if item["기술분야"] != "DA"], "기술분야가 15개 있습니다")
        self.fails(
            "STANDARD_UNRESOLVED",
            lambda rows: [item for item in rows if item["핵심스킬"] != ERP_OPTIONS[4]],
            "표준 분야명 「ERP(PP)」",
        )


class ExportTests(FixtureCatalogCase):
    def run_cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = exporter.main([str(item) for item in argv])
        return code, out.getvalue(), err.getvalue()

    def test_render_is_deterministic_utf8_with_lf(self):
        first = exporter.render_export(self.catalog)
        second = exporter.render_export(core.load_core_skill_definitions(self.path))
        self.assertIsInstance(first, bytes)
        self.assertEqual(first, second)
        self.assertTrue(first.endswith(b"\n"))
        self.assertNotIn(b"\r", first)
        self.assertEqual(json.loads(first.decode("utf-8")), exporter.build_export(self.catalog))

    def test_export_content(self):
        data = exporter.build_export(self.catalog)
        self.assertEqual(
            list(data), ["schemaVersion", "source", "labelMaxChars", "standardFields", "definitionFields", "warnings"],
        )
        self.assertEqual(data["source"], SOURCE_NAME)
        self.assertEqual(data["labelMaxChars"], 10)
        self.assertEqual(list(data["standardFields"]), core.standard_field_names())
        self.assertEqual(list(data["definitionFields"]), list(core.DEFINITION_FIELDS))
        self.assertEqual(
            data["standardFields"]["AI(비전)"],
            {"field": "AI", "option": AI_OPTIONS[1], "skills": ["AI 데이터 전처리", "AX 역량", AI_OPTIONS[1]]},
        )
        self.assertEqual(data["standardFields"]["PM"], {"field": "PM", "option": None, "skills": PM_SKILLS})
        self.assertEqual(
            data["definitionFields"]["AI"],
            {
                "declaredTotal": 3, "commonSkills": ["AI 데이터 전처리", "AX 역량"],
                "choice": {"kind": "row", "group": "언어, 비전, MLOps", "options": AI_OPTIONS},
            },
        )
        self.assertEqual(data["definitionFields"]["Security"]["choice"]["kind"], "skill")
        self.assertIsNone(data["definitionFields"]["PM"]["choice"])
        counts = Counter(item["code"] for item in self.catalog["warnings"])
        self.assertEqual(data["warnings"]["counts"], dict(sorted(counts.items())))
        self.assertEqual(len(data["warnings"]["messages"]), sum(counts.values()))

    def test_export_has_no_component_text_and_no_paths(self):
        text = exporter.render_export(self.catalog).decode("utf-8")
        for body in ("전략 설명", "계정 통제", "구성 가", "도입 사례"):
            self.assertNotIn(body, text)
        self.assertNotIn(str(self.directory), text)
        self.assertNotIn("@", text)

    def test_cli_writes_checks_and_reports_failures(self):
        output = self.directory / "out" / "coreSkillDefinitions.json"
        code, out, err = self.run_cli(self.path, "--output", output)
        self.assertEqual(code, 0, err)
        self.assertIn("정의 분야 16개, 표준 분야명 27개", out)
        self.assertIn("택1 분야 5개", out)
        first = output.read_bytes()
        self.assertEqual(first, exporter.render_export(self.catalog))

        code, out, err = self.run_cli(self.path, "--output", output)
        self.assertEqual(code, 0, err)
        self.assertEqual(output.read_bytes(), first)

        code, out, err = self.run_cli(self.path, "--output", output, "--check")
        self.assertEqual(code, 0, err)
        self.assertIn("[일치]", out)

        changed = first.replace(b"PM", b"PX", 1)
        output.write_bytes(changed)
        code, out, err = self.run_cli(self.path, "--output", output, "--check")
        self.assertEqual(code, 1)
        self.assertIn("[불일치]", err)
        self.assertEqual(output.read_bytes(), changed)

        code, out, err = self.run_cli(self.path, "--output", self.directory / "없는 출력.json", "--check")
        self.assertEqual(code, 1)

        code, out, err = self.run_cli(self.directory / "없는 파일.xlsx", "--output", output)
        self.assertEqual(code, 2)
        self.assertIn("[실패] FILE_NOT_FOUND", err)
        self.assertIn("없는 파일.xlsx", err)
        self.assertNotIn(str(self.directory), err)

    def test_source_path_is_required_and_has_no_personal_default(self):
        with contextlib.redirect_stderr(io.StringIO()):
            with self.assertRaises(SystemExit) as raised:
                exporter.main([])
        self.assertEqual(raised.exception.code, 2)
        self.assertEqual(exporter.DEFAULT_OUTPUT, COMMITTED_JSON)

    # ── J113 (Contoso 12/2 메일 1번): --mapping → 매핑 판정 분야의 mappingSkills ──

    def mapping_workbook(self, extra=()):
        book = Workbook()
        book.remove(book.active)
        sheets = {
            "BA_Set02": [[1, "가", "프로세스 모델링"], ["예비 1", "예비", "정의에 없는 예비 값"], [2, "나", "방법론 및 프로세스 모델링 분석"]],
            "BA_Set01": [[1, "다", "사업화 전략"], [2, "라", "프로세스 모델링"]],
            "PM_Set01": [[1, "마", "프로젝트 관리 영역 구성 가"], *extra],
            "QA_Set01": [[1, "바", "매핑 판정 분야가 아닌 값"]],
        }
        for name, rows in sheets.items():
            sheet = book.create_sheet(name)
            sheet.append(["문항번호", "문제제목", "표준핵심스킬"])
            for item in rows:
                sheet.append(item)
        path = self.directory / f"(테스트)문항_핵심스킬매핑{len(extra)}.xlsx"
        book.save(path)
        return path

    def test_mapping_export_adds_definition_row_order_for_mapping_fields_only(self):
        path = self.mapping_workbook()
        names = exporter.read_mapping_names(path, exporter.mapping_targets(self.catalog))
        self.assertEqual(names, {"SW(BA)": ["사업화 전략", "프로세스 모델링", "방법론 및 프로세스 모델링 분석"], "PM": ["프로젝트 관리 영역 구성 가"]})
        data = exporter.build_export(self.catalog, (path.name, names))
        self.assertEqual(
            list(data), ["schemaVersion", "source", "mappingSource", "labelMaxChars", "standardFields", "definitionFields", "warnings"],
        )
        self.assertEqual(data["mappingSource"], path.name)
        self.assertEqual(
            data["standardFields"]["SW(BA)"]["mappingSkills"],
            ["업무 컨설팅 및 사업화 전략 수립", "사업화 전략", "방법론 및 프로세스 모델링 분석", "프로세스 모델링", "AX 역량"],
        )
        self.assertEqual(data["standardFields"]["PM"]["mappingSkills"], [PM_SKILLS[0], "프로젝트 관리 영역 구성 가", *PM_SKILLS[1:]])
        self.assertEqual(data["standardFields"]["PM"]["skills"], PM_SKILLS)
        self.assertEqual([std for std, entry in data["standardFields"].items() if "mappingSkills" in entry], ["SW(BA)", "PM"])
        self.assertEqual(
            exporter.mapping_targets(self.catalog), ["SW(BA)", "PM", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)", "DA"],
        )

    def test_mapping_cli_reports_missing_fields_and_unknown_values(self):
        output = self.directory / "out" / "mapping.json"
        code, out, err = self.run_cli(self.path, "--mapping", self.mapping_workbook(), "--output", output)
        self.assertEqual(code, 0, err)
        self.assertIn("매핑 판정 분야 8개 중 매핑 값 있음 2개: SW(BA) 3개, PM 1개", out)
        self.assertIn("[주의] 매핑 파일에 시트가 없는 매핑 판정 분야: ERP(FI), ERP(CO), ERP(MM), ERP(SD), ERP(PP), DA", out)
        self.assertIn("mappingSkills", output.read_text(encoding="utf-8"))
        code, out, err = self.run_cli(self.path, "--mapping", self.mapping_workbook(), "--output", output, "--check")
        self.assertEqual(code, 0, err)

        code, out, err = self.run_cli(self.path, "--mapping", self.mapping_workbook([[2, "사", "없는 스킬"]]), "--output", output)
        self.assertEqual(code, 2)
        self.assertIn("[실패] MAPPING: PM: 매핑 표준핵심스킬 값 「없는 스킬」", err)


class CommittedDataTests(unittest.TestCase):
    def test_standard_names_match_the_app(self):
        text = (ROOT / "src" / "domain" / "fields.ts").read_text(encoding="utf-8")
        app_names = re.findall(r'\{ std: "([^"]+)", notice:', text)
        self.assertEqual(len(app_names), 27)
        self.assertEqual(core.standard_field_names(), app_names)

    def test_committed_json_follows_the_standard_name_table(self):
        data = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        self.assertEqual(data["schemaVersion"], core.SCHEMA_VERSION)
        self.assertEqual(list(data["standardFields"]), core.standard_field_names())
        self.assertEqual(list(data["definitionFields"]), list(core.DEFINITION_FIELDS))
        for standard, field, alias in core.STANDARD_FIELDS:
            entry = data["standardFields"][standard]
            self.assertEqual(entry["field"], field, standard)
            self.assertEqual(entry["option"] is None, alias is None, standard)
            self.assertTrue(entry["skills"], standard)

    def test_no_personal_paths_or_addresses_in_the_loader_exporter_and_json(self):
        for path in (Path(core.__file__), Path(exporter.__file__), COMMITTED_JSON):
            text = path.read_text(encoding="utf-8")
            self.assertIsNone(re.search(r"[A-Za-z]:\\|[A-Za-z]:/Users", text), path.name)
        self.assertNotIn("@", COMMITTED_JSON.read_text(encoding="utf-8"))


@unittest.skipUnless(REAL_XLSX and Path(REAL_XLSX).is_file(), "환경 변수 Contoso_CORE_SKILL_XLSX가 가리키는 정의 파일이 없어 건너뜁니다")
class RealWorkbookSmokeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.catalog = core.load_core_skill_definitions(REAL_XLSX)

    def test_structure(self):
        catalog = self.catalog
        self.assertEqual(len(catalog["fields"]), 16)
        self.assertEqual(len(catalog["standardFields"]), 27)
        self.assertEqual(len(core.skill_names_for_standard_field(catalog, "PM")), 4)
        self.assertEqual(len(core.skill_names_for_standard_field(catalog, "SW(BA)")), 5)
        choices = {item["field"]: (item["choice"]["kind"], len(item["choice"]["options"])) for item in catalog["fields"] if item["choice"]}
        self.assertEqual(
            choices, {"SW(SE)": ("row", 2), "Security": ("skill", 4), "AI": ("row", 3), "ERP": ("skill", 5), "DB": ("row", 2)},
        )
        for entry in catalog["standardFields"]:
            overview = next(item for item in catalog["overview"] if item["field"] == entry["field"])
            self.assertEqual(len(core.skills_for_standard_field(catalog, entry["standard"])), overview["total"], entry["standard"])

    def test_committed_json_is_what_the_exporter_makes_from_the_source(self):
        committed = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        mapping = None
        if REAL_MAPPING_XLSX and Path(REAL_MAPPING_XLSX).is_file():
            mapping = (Path(REAL_MAPPING_XLSX).name, exporter.read_mapping_names(REAL_MAPPING_XLSX, exporter.mapping_targets(self.catalog)))
        else:
            # 매핑 파일이 없으면 mappingSkills(J113)를 빼고 정의 파일 부분만 비교한다
            committed.pop("mappingSource", None)
            for entry in committed["standardFields"].values():
                entry.pop("mappingSkills", None)
        expected = exporter.build_export(self.catalog, mapping)
        expected["source"] = committed["source"] = None
        if mapping:
            expected["mappingSource"] = committed["mappingSource"] = None
        self.assertEqual(
            committed, expected,
            "src/data/coreSkillDefinitions.json이 원본과 다릅니다. python backend/export_core_skill_definitions.py \"<xlsx 경로>\" "
            "--mapping \"<매핑 xlsx 경로>\" 로 다시 내보내세요.",
        )

    def test_flat_rows_round_trip(self):
        rows = core.to_flat_rows(self.catalog)
        self.assertEqual(core.from_flat_rows(rows)["fields"], self.catalog["fields"])


if __name__ == "__main__":
    unittest.main()
