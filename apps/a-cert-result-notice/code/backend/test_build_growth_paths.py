"""성장경로 변환기(build_growth_paths.py) 테스트.

Contoso 「기술인증제_성장경로_카드문구집_v7.3_전문가반영.xlsx」(분야마다 Path A/B 2장, v7.2의 다음 판)의 형식을 openpyxl로 흉내 낸 합성 xlsx로 확인한다(입력 형식은
docs/성장경로_입력형식.md). 테스트용 문구는 모두 합성한 값이다. 원본은 저장소에 없으므로 환경 변수 Contoso_GROWTH_PATH_XLSX가 가리키는
실제 파일이 있을 때만 실제 파일 스모크 테스트(출하 JSON과 같은지)가 돈다.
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
from pathlib import Path

from openpyxl import Workbook

sys.dont_write_bytecode = True
BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
sys.path.insert(0, str(BACKEND))

import build_growth_paths as growth

COMMITTED_JSON = ROOT / "src" / "data" / "growthPaths.json"
FIELDS_TS = ROOT / "src" / "domain" / "fields.ts"
DATA_TS = ROOT / "src" / "domain" / "growthPathData.ts"
REAL_XLSX = os.environ.get("Contoso_GROWTH_PATH_XLSX", "")

DEFAULT_COLUMNS = ["field", "path", "badge", "title", "subtitle", "description", "examples", "reason"]
HEADER_TEXT = {
    "field": "출발 기술분야", "path": "Path(A/B)", "badge": "배지", "badgeTone": "배지 종류", "title": "목표 기술분야명",
    "subtitle": "부제", "description": "기술분야 설명", "examples": "주요 업무 예시(줄 구분)", "reason": "지금의 경험과 맞닿은 점",
}
ALIAS_HEADERS = ["기술분야", "경로", "뱃지", "제목", "역할명", "설명", "예시", "맞닿은 점"]
# 카드 문구집 v7.2 「카드 문구」 시트의 머리글(4행) 그대로. 주요 업무 예시가 두 열로 나뉘어 있다
V72_COLUMNS = ["no", "key", "area", "field", "path", "badge", "title", "subtitle", "description", "example1", "example2", "reason"]
V72_HEADERS = ["No", "키", "영역", "출발 기술분야", "Path", "배지", "목표 기술분야명", "부제", "기술분야 설명", "주요 업무 예시 1", "주요 업무 예시 2", "지금의 경험과 맞닿은 점"]
# v7.3(12/1)은 v7.2 머리글 뒤에 「주요 업무 예시 3」 열(M열)을 더했다. 맞닿은 점 열보다 오른쪽에 있다
V73_COLUMNS = [*V72_COLUMNS, "example3"]
V73_HEADERS = [*V72_HEADERS, "주요 업무 예시 3"]


def card(field="PM", path="A", **fill):
    values = {
        "field": field, "path": path, "badge": "참고 기술분야", "title": f"합성 {path}", "subtitle": "합성 역할",
        "description": "합성 설명 한 줄입니다.", "examples": "예시 하나\n예시 둘", "reason": "합성 맞닿은 점입니다.",
    }
    values.update(fill)
    return values


def pair(field="PM", **fill):
    return [card(field, letter, **fill) for letter in "AB"]


def make_xlsx(cards, columns=DEFAULT_COLUMNS, headers=None, sheet="성장경로", above=(), merges=(), lead=()):
    workbook = Workbook()
    workbook.remove(workbook.active)
    for name, lines in lead:
        page = workbook.create_sheet(name)
        for line in lines:
            page.append(list(line))
    page = workbook.create_sheet(sheet)
    header = list(headers) if headers is not None else [HEADER_TEXT[name] for name in columns]
    for line in [*above, header, *([item.get(name, "") for name in columns] for item in cards)]:
        page.append(list(line))
    for cells in merges:
        page.merge_cells(cells)
    stream = io.BytesIO()
    workbook.save(stream)
    stream.seek(0)
    return stream


def entries(catalog, field="PM"):
    return catalog["fields"][field]["cards"]


def current_json(confirmed=(), provisional=(), title="현재"):
    """합성한 현재 출력 JSON(바이트). 확정 문구 분야와 임시 문구 분야를 이름 목록으로 받는다."""
    cards = [item for name in (*confirmed, *provisional) for item in pair(name, title=f"{title} {name}")]
    catalog, _, _ = growth.convert(make_xlsx(cards))
    for name in provisional:
        catalog["fields"][name] = {"provisional": True, **catalog["fields"][name]}
    return growth.render({**catalog, "source": "현재(합성)"})


def table(cards, columns=DEFAULT_COLUMNS):
    return [[HEADER_TEXT[name] for name in columns], *([item.get(name, "") for name in columns] for item in cards)]


class GrowthPathTestCase(unittest.TestCase):
    def convert(self, cards, **options):
        return growth.convert(make_xlsx(cards, **options))

    def problems(self, cards, **options):
        with self.assertRaises(growth.GrowthPathError) as caught:
            self.convert(cards, **options)
        return caught.exception.problems

    def assertProblem(self, problems, *parts):
        self.assertTrue(
            any(all(part in problem for part in parts) for problem in problems),
            f"{parts}을(를) 모두 담은 사유가 없습니다: {problems}",
        )


class AppConstantsTests(unittest.TestCase):
    """TS(앱)의 검증 규칙과 같은 값을 쓰는지 확인한다. TS 쪽을 고치면 여기도 함께 고친다."""

    def test_standard_fields_match_the_app(self):
        names = re.findall(r'std: "([^"]+)"', FIELDS_TS.read_text(encoding="utf-8"))
        self.assertEqual(len(names), 27)
        self.assertEqual(list(growth.STANDARD_FIELDS), names)

    def test_limits_match_the_app(self):
        source = DATA_TS.read_text(encoding="utf-8")
        block = re.search(r"TEXT_LIMITS\s*=\s*\{([^}]*)\}", source).group(1)
        self.assertEqual(growth.TEXT_LIMITS, {key: int(value) for key, value in re.findall(r"(\w+):\s*(\d+)", block)})
        self.assertEqual(growth.MAX_EXAMPLES, int(re.search(r"MAX_EXAMPLES\s*=\s*(\d+)", source).group(1)))
        letters = re.search(r"PATH_LETTERS\s*=\s*\[([^\]]*)\]", source).group(1)
        self.assertEqual(list(growth.PATH_LETTERS), re.findall(r'"([A-Z])"', letters))

    def test_every_header_alias_is_unique(self):
        total = sum(len(aliases) for aliases in growth.COLUMN_ALIASES.values())
        self.assertEqual(len(growth.COLUMN_BY_HEADER), total)

    def test_committed_json_is_in_the_converter_format(self):
        raw = COMMITTED_JSON.read_bytes().replace(b"\r\n", b"\n")
        data = json.loads(raw.decode("utf-8"))
        self.assertEqual(raw, growth.render(data))
        order = [growth.STANDARD_FIELDS.index(field) for field in data["fields"]]
        self.assertEqual(order, sorted(order))

    def test_committed_json_is_the_v73_workbook_for_all_twenty_seven_fields(self):
        data = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        self.assertEqual(data["version"], growth.SCHEMA_VERSION)
        self.assertEqual(growth.SCHEMA_VERSION, 3)
        # J115(Contoso 12/3 15:59): Cloud Path B만 Security(네트워크/클라우드)에서 Infra로 바꿨다(카드 2장 그대로). 엑셀이 없어 변환기 출력 모양으로 직접 고쳤다
        self.assertEqual(data["source"], "기술인증제_성장경로_카드문구집_v7.3_전문가반영.xlsx (backend/build_growth_paths.py, Contoso 12/3 요청으로 Cloud Path B를 Security(네트워크/클라우드)에서 Infra로 교체)")
        self.assertEqual(list(data["fields"]), list(growth.STANDARD_FIELDS))
        for field, value in data["fields"].items():
            self.assertEqual(list(value), ["cards"], field)
            self.assertEqual([item["path"] for item in value["cards"]], ["A", "B"], field)
            for item in value["cards"]:
                self.assertFalse({"chip", "titleNote"} & set(item), field)
        self.assertEqual([item["title"] for item in data["fields"]["Cloud"]["cards"]], ["TA", "Infra"])
        infra = data["fields"]["Security(PC/서버/내부정보)"]["cards"][1]
        cloud_b = data["fields"]["Cloud"]["cards"][1]
        self.assertEqual(infra["title"], "Infra")
        for key in ("badge", "subtitle", "description", "examples"):
            self.assertEqual(cloud_b[key], infra[key], key)
        self.assertNotIn('"provisional"', COMMITTED_JSON.read_text(encoding="utf-8"))


class ConvertTests(GrowthPathTestCase):
    def test_roundtrip_of_the_committed_json(self):
        shipped = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        columns = ["field", "path", "badge", "badgeTone", "title", "subtitle", "description", "examples", "reason"]
        cards = [
            {"field": field, **entry, "examples": "\n".join(entry["examples"])}
            for field, value in shipped["fields"].items()
            for entry in value["cards"]
        ]
        catalog, ignored, _ = self.convert(cards, columns=columns)
        self.assertEqual(ignored, [])
        self.assertEqual(catalog["version"], shipped["version"])
        self.assertEqual(catalog["fields"], {field: {"cards": value["cards"]} for field, value in shipped["fields"].items()})

    def test_one_field_becomes_two_ordered_entries(self):
        catalog, ignored, sheet = self.convert(list(reversed(pair("PM"))))
        self.assertEqual((catalog["version"], ignored, sheet), (3, [], "성장경로"))
        self.assertEqual(list(catalog["fields"]["PM"]), ["cards"])
        self.assertEqual([item["path"] for item in entries(catalog)], ["A", "B"])
        first = entries(catalog)[0]
        self.assertEqual(list(first), ["path", "badge", "title", "subtitle", "description", "examples", "reason"])
        self.assertEqual(first["examples"], ["예시 하나", "예시 둘"])
        self.assertEqual(first["badge"], "참고 기술분야")

    def test_fields_follow_the_standard_order_not_the_sheet_order(self):
        catalog, _, _ = self.convert(pair("PM") + pair("Cloud") + pair("SW(BA)"))
        self.assertEqual(list(catalog["fields"]), ["SW(BA)", "PM", "Cloud"])

    def test_headers_accept_aliases_and_a_title_block_above(self):
        above = [["성장경로 카드 문구 (합성)"], [], ["※ 분야마다 Path A/B"]]
        cards = [{**item, "memo": "메모"} for item in pair("PM")]
        catalog, ignored, _ = self.convert(cards, columns=[*DEFAULT_COLUMNS, "memo"], headers=[*ALIAS_HEADERS, "비고"], above=above)
        self.assertEqual([item["title"] for item in entries(catalog)], ["합성 A", "합성 B"])
        self.assertEqual(ignored, ["비고"])

    def test_v72_layout_reads_two_example_columns_and_skips_the_management_columns(self):
        above = [["기술인증제 성장경로 카드 문구집 (합성)"], ["v7.2"], []]
        rows = [
            {"no": 1, "key": "PM|A", "area": "PM", "field": "PM", "path": "A", "badge": "참고 기술분야", "title": "SW(BA)", "subtitle": "합성 역할",
             "description": "합성 설명", "example1": "예시 하나", "example2": "예시 둘", "reason": "합성 맞닿은 점입니다."},
            {"no": 2, "key": "PM|B", "area": "PM", "field": "PM", "path": "B", "badge": "같은 기술분야 · 연관 영역", "title": "QA", "subtitle": "",
             "description": "합성 설명", "example1": "", "example2": "예시 셋", "reason": "합성 맞닿은 점입니다."},
        ]
        catalog, ignored, _ = self.convert(rows, columns=V72_COLUMNS, headers=V72_HEADERS, above=above, sheet="카드 문구")
        self.assertEqual(ignored, [])
        self.assertEqual([item["examples"] for item in entries(catalog)], [["예시 하나", "예시 둘"], ["예시 셋"]])
        self.assertEqual([item.get("badgeTone") for item in entries(catalog)], [None, "same"])

    def test_v73_layout_reads_the_third_example_column_after_the_reason_column(self):
        above = [["기술인증제 성장경로 카드 문구집 (합성)"], ["v7.3"], []]
        rows = [
            {"no": 1, "key": "PM|A", "area": "PM", "field": "PM", "path": "A", "badge": "참고 기술분야", "title": "SW(BA)", "subtitle": "합성 역할",
             "description": "합성 설명", "example1": "예시 하나", "example2": "예시 둘", "reason": "합성 맞닿은 점입니다.", "example3": "예시 셋"},
            {"no": 2, "key": "PM|B", "area": "PM", "field": "PM", "path": "B", "badge": "참고 기술분야", "title": "QA", "subtitle": "",
             "description": "합성 설명", "example1": "예시 넷", "example2": "예시 다섯", "reason": "합성 맞닿은 점입니다.", "example3": ""},
        ]
        catalog, ignored, _ = self.convert(rows, columns=V73_COLUMNS, headers=V73_HEADERS, above=above, sheet="카드 문구")
        self.assertEqual(ignored, [])
        # 예시 3 칸이 빈 카드는 2개 그대로다
        self.assertEqual([item["examples"] for item in entries(catalog)], [["예시 하나", "예시 둘", "예시 셋"], ["예시 넷", "예시 다섯"]])

    def test_numbered_example_columns_follow_the_header_number_not_the_column_position(self):
        columns = ["field", "path", "title", "description", "example3", "example1", "reason", "example2"]
        headers = ["출발 기술분야", "Path", "목표 기술분야명", "기술분야 설명", "주요 업무 예시 3", "주요 업무 예시 1", "지금의 경험과 맞닿은 점", "주요 업무 예시 2"]
        rows = [{**card("PM", letter), "example1": "첫째", "example2": "둘째", "example3": "셋째"} for letter in "AB"]
        catalog, ignored, _ = self.convert(rows, columns=columns, headers=headers)
        self.assertEqual(ignored, [])
        self.assertEqual(entries(catalog)[0]["examples"], ["첫째", "둘째", "셋째"])
        # 번호가 없는 예시 열은 번호 열보다 앞에, 왼쪽부터 잇는다
        columns = ["field", "path", "title", "description", "example2", "examples", "reason", "example1"]
        headers = ["출발 기술분야", "Path", "목표 기술분야명", "기술분야 설명", "주요 업무 예시 2", "주요 업무 예시", "지금의 경험과 맞닿은 점", "주요 업무 예시 1"]
        rows = [{**card("PM", letter), "examples": "맨 앞", "example1": "첫째", "example2": "둘째"} for letter in "AB"]
        catalog, _, _ = self.convert(rows, columns=columns, headers=headers)
        self.assertEqual(entries(catalog)[0]["examples"], ["맨 앞", "첫째", "둘째"])

    def test_v6_only_columns_are_listed_as_ignored(self):
        columns = [*DEFAULT_COLUMNS, "chip", "titleNote"]
        headers = [*(HEADER_TEXT[name] for name in DEFAULT_COLUMNS), "유형 칩", "제목 보조"]
        catalog, ignored, _ = self.convert(pair("PM", chip="합성형", titleNote="(합성)"), columns=columns, headers=headers)
        self.assertEqual(ignored, ["유형 칩", "제목 보조"])
        self.assertFalse({"chip", "titleNote"} & set(entries(catalog)[0]))

    def test_merged_and_blank_field_cells_share_the_field_above(self):
        merged = self.convert(pair("PM") + pair("SW(BA)"), merges=["A2:A3", "A4:A5"])[0]
        self.assertEqual(list(merged["fields"]), ["SW(BA)", "PM"])
        self.assertEqual([item["path"] for item in entries(merged)], ["A", "B"])
        blank = [card("PM", "A"), card("", "B"), card("SW(BA)", "A"), card("", "B")]
        continued = self.convert(blank)[0]
        self.assertEqual(list(continued["fields"]), ["SW(BA)", "PM"])
        self.assertEqual([item["title"] for item in entries(continued, "SW(BA)")], ["합성 A", "합성 B"])

    def test_a_row_with_only_the_field_name_starts_a_group(self):
        cards = [{"field": "PM"}, card("", "A"), card("", "B")]
        catalog, _, _ = self.convert(cards)
        self.assertEqual(len(entries(catalog)), 2)

    def test_path_labels(self):
        catalog, _, _ = self.convert([card("PM", "Path A"), card("PM", "b")])
        self.assertEqual([item["path"] for item in entries(catalog)], ["A", "B"])
        korean, _, _ = self.convert([card("PM", "경로 B"), card("PM", "a")])
        self.assertEqual([item["path"] for item in entries(korean)], ["A", "B"])
        numbered, _, _ = self.convert([card("PM", 2), card("PM", 1)])
        self.assertEqual([item["title"] for item in entries(numbered)], ["합성 1", "합성 2"])

    def test_field_names_are_normalized(self):
        names = ["Security(네트워크 / 클라우드)", "sw（ba）", " pm ", "ERP (FI)"]
        catalog, _, _ = self.convert([item for name in names for item in pair(name)])
        self.assertEqual(list(catalog["fields"]), ["SW(BA)", "PM", "ERP(FI)", "Security(네트워크/클라우드)"])

    def test_a_title_written_on_two_lines_becomes_one_line(self):
        catalog = self.convert(pair("PM", title="Security(개인정보/컴플라이언스) ·\nSecurity(PC/서버/내부정보)"))[0]
        self.assertEqual(entries(catalog)[0]["title"], "Security(개인정보/컴플라이언스) · Security(PC/서버/내부정보)")
        self.assertNotIn("titleNote", entries(catalog)[0])

    def test_badge_tone_is_same_only_for_the_same_field_badge_or_when_asked(self):
        for badge in ("같은 기술분야 · 연관 영역", "동일 기술분야 내 연관 모듈"):
            auto = self.convert([card("PM", "A", badge=badge), card("PM", "B")])[0]
            self.assertEqual(entries(auto)[0]["badgeTone"], "same", badge)
            self.assertNotIn("badgeTone", entries(auto)[1])
        columns = [*DEFAULT_COLUMNS, "badgeTone"]
        asked = [card("PM", "A", badge="참고 기술분야", badgeTone="same"), card("PM", "B", badge="같은 기술분야", badgeTone="related")]
        explicit = self.convert(asked, columns=columns)[0]
        self.assertEqual(entries(explicit)[0]["badgeTone"], "same")
        self.assertNotIn("badgeTone", entries(explicit)[1])
        self.assertProblem(self.problems([card("PM", "A", badgeTone="빨강"), card("PM", "B")], columns=columns), "배지 종류", "「빨강」")

    def test_optional_cells_may_be_blank(self):
        catalog, _, _ = self.convert(pair("PM", badge="", subtitle=""))
        self.assertEqual(list(entries(catalog)[0]), ["path", "title", "description", "examples", "reason"])

    def test_text_is_normalized(self):
        dots = "요구사항\u318d설계\u30fb구현\u2219운영\u2027테스트\u22c5배포"
        catalog, _, _ = self.convert(pair(
            "PM",
            description=f"**강조:** {dots}\r\n\r\n   둘째 줄  \n",
            badge="**참고** 기술\u00a0분야",
            reason="한 문단이\n두 줄로 적힌 경우\u200b입니다.",
        ))
        first = entries(catalog)[0]
        self.assertEqual(first["description"], "**강조:** 요구사항·설계·구현·운영·테스트·배포\n둘째 줄")
        self.assertEqual(first["badge"], "참고 기술 분야")
        self.assertEqual(first["reason"], "한 문단이 두 줄로 적힌 경우입니다.")
        self.assertNotIn("\r", json.dumps(catalog, ensure_ascii=False))

    def test_example_bullets_are_stripped(self):
        cases = [
            ("- 하나\n• 둘", ["하나", "둘"]),
            ("· 셋\n* 별표", ["셋", "별표"]),
            ("-5% 절감\n\n**굵게** 예시", ["-5% 절감", "굵게 예시"]),
            ("  공백 앞뒤  ", ["공백 앞뒤"]),
        ]
        for text, expected in cases:
            catalog, _, _ = self.convert([card("PM", "A", examples=text), card("PM", "B")])
            self.assertEqual(entries(catalog)[0]["examples"], expected, text)

    def test_limits_apply_to_visible_characters(self):
        marked = "**" + "가" * 20 + "**" + "나" * 180
        within = dict(
            title="가" * 50, badge="다" * 24, subtitle="라" * 30,
            description=marked, examples="\n".join(["바" * 50] * 2), reason="사" * 150,
        )
        catalog, _, _ = self.convert(pair("PM", **within))
        self.assertEqual(len(entries(catalog)), 2)
        self.assertTrue(entries(catalog)[0]["description"].startswith("**가"))

    def test_first_sheet_with_the_table_is_used_and_sheet_can_be_chosen(self):
        cover = ("개요", [["성장경로 카드 문구"], ["작성 안내(합성)"]])
        catalog, _, sheet = self.convert(pair("PM"), lead=[cover])
        self.assertEqual((sheet, list(catalog["fields"])), ("성장경로", ["PM"]))
        draft = ("초안", table(pair("PM")))
        first, _, name = self.convert(pair("SW(BA)"), sheet="확정", lead=[cover, draft])
        self.assertEqual((name, list(first["fields"])), ("초안", ["PM"]))
        chosen, _, name = growth.convert(make_xlsx(pair("SW(BA)"), sheet="확정", lead=[cover, draft]), sheet="확정")
        self.assertEqual((name, list(chosen["fields"])), ("확정", ["SW(BA)"]))


class ValidationTests(GrowthPathTestCase):
    def replaced(self, index, field="PM", **fill):
        cards = pair(field)
        cards[index] = {**cards[index], **fill}
        return cards

    def test_non_standard_field_name(self):
        self.assertProblem(self.problems(pair("Python")), "2행", "표준 기술분야명이 아닙니다", "「Python」")

    def test_blank_field_without_a_field_above(self):
        self.assertProblem(self.problems([card("", "A")]), "2행", "분야가 비어 있습니다")

    def test_path_count_and_letters(self):
        # J114(Contoso 12/2): 분야마다 카드 1~2개. 1개면 그 Path 하나만 쓴다
        for letter in "AB":
            with self.subTest(letter=letter):
                catalog, _, _ = self.convert([card("PM", letter)] + pair("SW(BA)"))
                self.assertEqual([item["path"] for item in entries(catalog)], [letter])
                self.assertEqual(len(entries(catalog, "SW(BA)")), 2)
        three = self.problems(pair("PM") + [card("PM", "B")])
        self.assertProblem(three, "PM", "1~2개(Path A/B 중 하나씩)여야 합니다", "현재 3개", "2행, 3행, 4행")
        self.assertProblem(three, "PM", "Path B가 두 번 이상 있습니다", "3행", "4행")
        twice = self.problems([card("PM", "A"), card("PM", "A")])
        self.assertProblem(twice, "PM", "Path A가 두 번 이상 있습니다", "2행", "3행")
        self.assertFalse(any("1~2개" in problem for problem in twice))
        # v6의 Path C는 이제 받지 않는다
        wrong = self.problems([card("PM", "A"), card("PM", "C")])
        self.assertProblem(wrong, "3행", "PM", "Path는 A, B 중 하나여야 합니다", "「C」")
        self.assertFalse(any("1~2개" in problem for problem in wrong))
        self.assertEqual(len(wrong), 1)

    def test_a_row_with_blank_card_cells_removes_the_card_and_says_so(self):
        # 행을 지우지 않고 내용 칸(제목·부제·설명·예시·맞닿은 점)만 모두 비우면 그 카드를 뺀 것으로 본다. 배지는 남아 있어도 된다
        blank = {name: "" for name in growth.CONTENT_COLUMNS}
        notes = []
        catalog, _, _ = growth.convert(make_xlsx(pair("PM") + [card("Cloud", "A"), card("Cloud", "B", **blank)]), notes=notes)
        self.assertEqual([item["path"] for item in entries(catalog, "Cloud")], ["A"])
        self.assertEqual(len(entries(catalog)), 2)
        self.assertEqual(notes, ["5행 Cloud Path B: 내용 칸이 모두 비어 있어 카드에서 뺐습니다"])
        # 빈 행이 같은 Path를 겹쳐도 그 행은 없는 것과 같다
        self.assertEqual(len(entries(self.convert([card("PM", "A"), card("PM", "A", **blank)])[0])), 1)
        # 분야에 카드가 하나도 안 남으면 실패(조용히 03②가 빠지지 않게)
        empty = self.problems(pair("PM") + [card("Cloud", "A", **blank), card("Cloud", "B", **blank)])
        self.assertProblem(empty, "Cloud", "1~2개", "현재 0개", "내용 칸이 모두 빈 4행, 5행만 있습니다")
        # 일부만 빈 행은 지금처럼 실패
        partial = self.problems([card("PM", "A"), card("PM", "B", **{**blank, "title": "제목만"})])
        self.assertProblem(partial, "3행 PM Path B", "기술분야 설명이 비어 있습니다")

    def test_required_cells(self):
        self.assertProblem(self.problems(self.replaced(1, title="")), "3행 PM Path B", "목표 기술분야명이(가) 비어 있습니다")
        self.assertProblem(self.problems(self.replaced(1, reason="")), "3행 PM Path B", "지금의 경험과 맞닿은 점이(가) 비어 있습니다")
        self.assertProblem(self.problems(self.replaced(1, description="")), "3행 PM Path B", "기술분야 설명이 비어 있습니다")
        self.assertProblem(self.problems(self.replaced(1, examples="")), "3행 PM Path B", "주요 업무 예시는 1~3개여야 합니다", "현재 0개")

    def test_text_limits(self):
        cases = [
            ({"title": "가" * 51}, "목표 기술분야명 51자 (최대 50자)"),
            ({"badge": "가" * 25}, "배지 25자 (최대 24자)"),
            ({"subtitle": "가" * 31}, "부제 31자 (최대 30자)"),
            ({"description": "가" * 201}, "기술분야 설명 201자 (최대 200자)"),
            ({"description": "**" + "가" * 100 + "**\n" + "나" * 101}, "기술분야 설명 201자 (최대 200자)"),
            ({"examples": "가" * 51}, "주요 업무 예시 51자 (최대 50자)"),
            ({"examples": "하나\n둘\n셋\n넷"}, "주요 업무 예시는 1~3개여야 합니다 (현재 4개)"),
            ({"reason": "가" * 151}, "지금의 경험과 맞닿은 점 151자 (최대 150자)"),
        ]
        for fill, message in cases:
            with self.subTest(message=message):
                self.assertProblem(self.problems(self.replaced(0, **fill)), "2행 PM Path A", message)

    def test_three_examples_are_accepted_in_order(self):
        catalog, _, _ = self.convert(self.replaced(0, examples="하나\n둘\n셋"))
        self.assertEqual(entries(catalog)[0]["examples"], ["하나", "둘", "셋"])

    def test_every_problem_is_reported_in_one_pass(self):
        cards = self.replaced(0, title="") + [card("SW(BA)", "A"), card("SW(BA)", "A")] + pair("Foo")
        problems = self.problems(cards)
        self.assertGreaterEqual(len(problems), 3)
        self.assertProblem(problems, "목표 기술분야명이(가) 비어 있습니다")
        self.assertProblem(problems, "SW(BA)", "Path A가 두 번 이상 있습니다")
        self.assertProblem(problems, "표준 기술분야명이 아닙니다", "「Foo」")

    def test_unreadable_inputs(self):
        folder = Path(tempfile.mkdtemp(prefix="_tmp_growth_paths_", dir=BACKEND))
        self.addCleanup(shutil.rmtree, folder, ignore_errors=True)
        fake = folder / "text.xlsx"
        fake.write_text("엑셀이 아닌 글", encoding="utf-8")
        for source in (folder / "없는파일.xlsx", fake, folder / "memo.txt"):
            with self.subTest(source=source.name), self.assertRaises(growth.GrowthPathError) as caught:
                growth.convert(source)
            self.assertProblem(caught.exception.problems, "엑셀(.xlsx)을 열 수 없습니다")

    def test_missing_columns_empty_sheet_and_unknown_sheet(self):
        short = [name for name in DEFAULT_COLUMNS if name not in ("reason", "path")]
        self.assertProblem(self.problems(pair("PM"), columns=short), "필수 열을 찾지 못했습니다", "Path", "지금의 경험과 맞닿은 점")
        self.assertProblem(self.problems([], headers=[]), "비어 있습니다")
        with self.assertRaises(growth.GrowthPathError) as caught:
            growth.convert(make_xlsx([]))
        self.assertProblem(caught.exception.problems, "카드 행이 없습니다")
        with self.assertRaises(growth.GrowthPathError) as caught:
            growth.convert(make_xlsx(pair("PM")), sheet="없는시트")
        self.assertProblem(caught.exception.problems, "시트 「없는시트」가 없습니다", "성장경로")

    def test_header_must_be_near_the_top(self):
        far = [["제목 줄"]] * 12
        self.assertProblem(self.problems(pair("PM"), above=far), "필수 열을 찾지 못했습니다")


class CommandLineTests(GrowthPathTestCase):
    def setUp(self):
        self.folder = Path(tempfile.mkdtemp(prefix="_tmp_growth_paths_", dir=BACKEND))
        self.addCleanup(shutil.rmtree, self.folder, ignore_errors=True)
        self.output = self.folder / "growthPaths.json"

    def book(self, cards, name="카드문구.xlsx", **options):
        path = self.folder / name
        path.write_bytes(make_xlsx(cards, **options).getvalue())
        return path

    def run_main(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = growth.main([str(item) for item in argv])
        return code, out.getvalue(), err.getvalue()

    def test_writes_a_deterministic_utf8_lf_file(self):
        book = self.book(pair("PM") + pair("SW(BA)"))
        code, out, err = self.run_main(book, "--output", self.output)
        self.assertEqual((code, err), (0, ""))
        content = self.output.read_bytes()
        self.assertTrue(content.endswith(b"\n"))
        self.assertNotIn(b"\r", content)
        self.assertFalse(content.startswith(b"\xef\xbb\xbf"))
        data = json.loads(content.decode("utf-8"))
        self.assertEqual(data["source"], "카드문구.xlsx (backend/build_growth_paths.py)")
        self.assertNotIn(str(self.folder), content.decode("utf-8"))
        self.assertEqual(list(data["fields"]), ["SW(BA)", "PM"])
        self.assertIn("엑셀 분야 2개", out)
        self.assertIn("Contoso 문구 2개 분야 · 임시 문구 0개 분야 · 데이터 없음 25개", out)
        self.assertIn("성장경로 데이터 없음 25개 분야", out)
        self.assertIn("SW(WEB)", out)
        self.assertIn("[완료]", out)
        self.run_main(book, "--output", self.output)
        self.assertEqual(self.output.read_bytes(), content)

    def test_excel_fields_never_carry_the_provisional_mark(self):
        code, _, _ = self.run_main(self.book(pair("PM") + pair("Cloud")), "--output", self.output)
        self.assertEqual(code, 0)
        text = self.output.read_text(encoding="utf-8")
        self.assertNotIn("provisional", text)
        self.assertEqual({field: list(value) for field, value in json.loads(text)["fields"].items()}, {"PM": ["cards"], "Cloud": ["cards"]})

    def test_replace_keeps_provisional_fields_missing_from_the_sheet_and_drops_confirmed_ones(self):
        self.output.write_bytes(current_json(confirmed=["SW(BA)"], provisional=["Cloud", "N/W"]))
        before = json.loads(self.output.read_text(encoding="utf-8"))
        code, out, err = self.run_main(self.book(pair("PM", title="새 제목")), "--output", self.output)
        self.assertEqual((code, err), (0, ""))
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(list(data["fields"]), ["PM", "Cloud", "N/W"])
        self.assertEqual(list(data["fields"]["PM"]), ["cards"])
        self.assertEqual([item["title"] for item in entries(data)], ["새 제목"] * 2)
        for field in ("Cloud", "N/W"):
            self.assertEqual(data["fields"][field], before["fields"][field])
            self.assertEqual(list(data["fields"][field]), ["provisional", "cards"])
        self.assertEqual(data["source"], "카드문구.xlsx (backend/build_growth_paths.py, 기존 JSON의 임시 문구 유지)")
        self.assertIn("엑셀 분야 1개", out)
        self.assertIn("Contoso 문구 1개 분야 · 임시 문구 2개 분야(Cloud, N/W) · 데이터 없음 24개", out)

    def test_a_sheet_field_replaces_a_provisional_one_and_clears_its_mark(self):
        self.output.write_bytes(current_json(provisional=["PM", "Cloud"]))
        code, out, _ = self.run_main(self.book(pair("PM", title="새 제목")), "--output", self.output)
        self.assertEqual(code, 0)
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(list(data["fields"]["PM"]), ["cards"])
        self.assertEqual([item["title"] for item in entries(data)], ["새 제목"] * 2)
        self.assertEqual(list(data["fields"]["Cloud"]), ["provisional", "cards"])
        self.assertIn("Contoso 문구 1개 분야 · 임시 문구 1개 분야(Cloud) · 데이터 없음 25개", out)

    def test_merge_keeps_confirmed_and_provisional_fields_missing_from_the_sheet(self):
        self.output.write_bytes(current_json(confirmed=["SW(BA)"], provisional=["PM", "Cloud"]))
        before = json.loads(self.output.read_text(encoding="utf-8"))
        code, out, _ = self.run_main(self.book(pair("PM", title="새 제목")), "--output", self.output, "--merge")
        self.assertEqual(code, 0)
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(list(data["fields"]), ["SW(BA)", "PM", "Cloud"])
        self.assertEqual(data["fields"]["SW(BA)"], before["fields"]["SW(BA)"])
        self.assertNotIn("provisional", data["fields"]["SW(BA)"])
        self.assertEqual(data["fields"]["Cloud"], before["fields"]["Cloud"])
        self.assertEqual(data["fields"]["PM"], {"cards": data["fields"]["PM"]["cards"]})
        self.assertEqual([item["title"] for item in entries(data)], ["새 제목"] * 2)
        self.assertEqual(data["source"], "카드문구.xlsx (backend/build_growth_paths.py, 기존 JSON에 병합)")
        self.assertIn("Contoso 문구 2개 분야 · 임시 문구 1개 분야(Cloud) · 데이터 없음 24개", out)

    def test_merging_one_sheet_field_into_the_shipped_json_keeps_the_other_twenty_six(self):
        self.output.write_bytes(COMMITTED_JSON.read_bytes())
        shipped = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        code, out, _ = self.run_main(self.book(pair("SW(WEB)", title="새 제목")), "--output", self.output, "--merge")
        self.assertEqual(code, 0)
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(list(data["fields"]), list(growth.STANDARD_FIELDS))
        self.assertEqual(data["fields"]["SW(WEB)"], {"cards": data["fields"]["SW(WEB)"]["cards"]})
        self.assertEqual([item["title"] for item in entries(data, "SW(WEB)")], ["새 제목"] * 2)
        for field in growth.STANDARD_FIELDS:
            if field != "SW(WEB)":
                self.assertEqual(data["fields"][field], shipped["fields"][field], field)
        self.assertIn("Contoso 문구 27개 분야 · 임시 문구 0개 분야 · 데이터 없음 0개", out)

    def test_one_card_removed_from_the_full_sheet_changes_only_that_field_and_says_so(self):
        # J114(Contoso 12/2): Contoso가 출하 카드 엑셀에서 Cloud 카드 하나를 행째 지우거나 내용 칸만 비워 보낸 경우
        shipped = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        columns = ["field", "path", "badge", "badgeTone", "title", "subtitle", "description", "examples", "reason"]
        rows = [
            {"field": field, **entry, "examples": "\n".join(entry["examples"])}
            for field, value in shipped["fields"].items() for entry in value["cards"]
        ]
        target = next(i for i, row in enumerate(rows) if row["field"] == "Cloud" and row["path"] == "B")
        deleted = rows[:target] + rows[target + 1:]
        blanked = [*rows[:target], {**rows[target], **{name: "" for name in growth.CONTENT_COLUMNS}}, *rows[target + 1:]]
        for label, sheet in (("행 삭제", deleted), ("내용 칸 비움", blanked)):
            with self.subTest(label):
                self.output.write_bytes(COMMITTED_JSON.read_bytes())
                code, out, err = self.run_main(self.book(sheet, columns=columns), "--output", self.output)
                self.assertEqual((code, err), (0, ""))
                data = json.loads(self.output.read_text(encoding="utf-8"))
                self.assertEqual(entries(data, "Cloud"), shipped["fields"]["Cloud"]["cards"][:1])
                self.assertEqual({field: value for field, value in data["fields"].items() if field != "Cloud"},
                                 {field: value for field, value in shipped["fields"].items() if field != "Cloud"})
                self.assertIn("카드 1장 분야 1개(결과지 03②에 카드 1장, 왼쪽 칸): Cloud(Path A)", out)
                self.assertIn("지금 JSON과 카드가 달라진 분야 1개: Cloud — 배포하면 이 분야 응시자의 결과지 PDF만 다시 만듭니다", out)
                self.assertEqual("[알림]" in out, label == "내용 칸 비움")
                if label == "내용 칸 비움":
                    self.assertIn(f"[알림] {target + 2}행 Cloud Path B: 내용 칸이 모두 비어 있어 카드에서 뺐습니다", out)
                # 같은 엑셀로 다시 돌리면 달라진 분야가 없다. --status도 카드 1장 분야를 보여 준다
                self.assertIn("지금 JSON과 카드가 달라진 분야 없음", self.run_main(self.book(sheet, columns=columns), "--output", self.output)[1])
                self.assertIn("카드 1장 분야 1개", self.run_main("--status", "--output", self.output)[1])

    def test_replace_with_one_field_drops_the_other_confirmed_fields(self):
        self.output.write_bytes(COMMITTED_JSON.read_bytes())
        code, out, _ = self.run_main(self.book(pair("SW(WEB)")), "--output", self.output)
        self.assertEqual(code, 0)
        self.assertEqual(list(json.loads(self.output.read_text(encoding="utf-8"))["fields"]), ["SW(WEB)"])
        self.assertIn("Contoso 문구 1개 분야 · 임시 문구 0개 분야 · 데이터 없음 26개", out)

    def test_replace_with_a_full_sheet_leaves_nothing_provisional(self):
        self.output.write_bytes(COMMITTED_JSON.read_bytes())
        cards = [item for field in growth.STANDARD_FIELDS for item in pair(field)]
        code, out, _ = self.run_main(self.book(cards), "--output", self.output)
        self.assertEqual(code, 0)
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual(list(data["fields"]), list(growth.STANDARD_FIELDS))
        self.assertNotIn("provisional", self.output.read_text(encoding="utf-8"))
        self.assertEqual(data["source"], "카드문구.xlsx (backend/build_growth_paths.py)")
        self.assertIn("Contoso 문구 27개 분야 · 임시 문구 0개 분야 · 데이터 없음 0개", out)

    def test_old_array_format_is_read_as_confirmed_text(self):
        old = {"version": 1, "source": "예전", "fields": {"SW(BA)": json.loads(current_json(confirmed=["SW(BA)"]))["fields"]["SW(BA)"]["cards"]}}
        self.output.write_bytes(growth.render(old))
        code, _, _ = self.run_main(self.book(pair("PM")), "--output", self.output, "--merge")
        self.assertEqual(code, 0)
        data = json.loads(self.output.read_text(encoding="utf-8"))
        self.assertEqual((data["version"], list(data["fields"])), (3, ["SW(BA)", "PM"]))
        self.assertEqual(list(data["fields"]["SW(BA)"]), ["cards"])

    def test_unknown_columns_are_listed(self):
        cards = [{**item, "memo": "메모"} for item in pair("PM")]
        book = self.book(cards, columns=[*DEFAULT_COLUMNS, "memo"], headers=[*[HEADER_TEXT[n] for n in DEFAULT_COLUMNS], "비고"])
        code, out, _ = self.run_main(book, "--output", self.output)
        self.assertEqual(code, 0)
        self.assertIn("알아보지 못해 무시한 열: 비고", out)

    def test_check_mode(self):
        book = self.book(pair("PM"))
        self.run_main(book, "--output", self.output)
        before = self.output.read_bytes()
        code, out, err = self.run_main(book, "--output", self.output, "--check")
        self.assertEqual((code, err), (0, ""))
        self.assertIn("[일치]", out)
        self.output.write_bytes(before.replace(b"\n", b"\r\n"))
        self.assertEqual(self.run_main(book, "--output", self.output, "--check")[0], 0)
        tampered = before.replace("합성 A".encode("utf-8"), "바뀐 제목".encode("utf-8"))
        self.output.write_bytes(tampered)
        code, _, err = self.run_main(book, "--output", self.output, "--check")
        self.assertEqual(code, 1)
        self.assertIn("[불일치]", err)
        self.assertEqual(self.output.read_bytes(), tampered)
        self.output.unlink()
        self.assertEqual(self.run_main(book, "--output", self.output, "--check")[0], 1)
        self.assertFalse(self.output.exists())

    def test_check_mode_uses_the_same_provisional_and_merge_rules(self):
        book = self.book(pair("PM"))
        self.output.write_bytes(current_json(confirmed=["SW(BA)"], provisional=["Cloud"]))
        stale = self.output.read_bytes()
        self.assertEqual(self.run_main(book, "--output", self.output, "--check")[0], 1)
        self.assertEqual(self.run_main(book, "--output", self.output, "--check", "--merge")[0], 1)
        self.assertEqual(self.output.read_bytes(), stale)
        self.assertEqual(self.run_main(book, "--output", self.output)[0], 0)
        written = self.output.read_bytes()
        self.assertEqual(list(json.loads(written.decode("utf-8"))["fields"]), ["PM", "Cloud"])
        code, out, _ = self.run_main(book, "--output", self.output, "--check")
        self.assertEqual(code, 0)
        self.assertIn("[일치]", out)
        self.assertEqual(self.run_main(book, "--output", self.output, "--merge")[0], 0)
        self.assertEqual(self.run_main(book, "--output", self.output, "--check", "--merge")[0], 0)
        self.assertEqual(self.run_main(book, "--output", self.output)[0], 0)
        marked = json.loads(self.output.read_text(encoding="utf-8"))
        marked["fields"]["PM"] = {"provisional": True, **marked["fields"]["PM"]}
        self.output.write_bytes(growth.render(marked))
        self.assertEqual(self.run_main(book, "--output", self.output, "--check")[0], 1)

    def test_merge_refuses_an_unreadable_existing_file(self):
        self.output.write_text("JSON이 아님", encoding="utf-8")
        code, _, err = self.run_main(self.book(pair("PM")), "--output", self.output, "--merge")
        self.assertEqual(code, 2)
        self.assertIn("병합하지 못합니다", err)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "JSON이 아님")

    def test_replace_refuses_an_unreadable_existing_file_because_it_cannot_keep_provisional_fields(self):
        for broken in ("JSON이 아님", '{"version": 2}', json.dumps({"fields": {"PM": {"provisional": False, "cards": []}}})):
            self.output.write_text(broken, encoding="utf-8")
            code, out, err = self.run_main(self.book(pair("PM")), "--output", self.output)
            self.assertEqual((code, out), (2, ""))
            self.assertIn("임시 문구 분야를 유지하지 못합니다", err)
            self.assertEqual(self.output.read_text(encoding="utf-8"), broken)

    def test_status_reports_the_current_json_without_a_sheet_and_writes_nothing(self):
        shipped = COMMITTED_JSON.read_bytes()
        code, out, err = self.run_main("--status")
        self.assertEqual((code, err), (0, ""))
        self.assertEqual(COMMITTED_JSON.read_bytes(), shipped)
        fields = json.loads(shipped.decode("utf-8"))["fields"]
        provisional = [field for field in growth.STANDARD_FIELDS if "provisional" in fields.get(field, {})]
        listed = f"({', '.join(provisional)})" if provisional else ""
        missing = len(growth.STANDARD_FIELDS) - len(fields)
        self.assertEqual(out.splitlines()[0], f"Contoso 문구 {len(fields) - len(provisional)}개 분야 · 임시 문구 {len(provisional)}개 분야{listed} · 데이터 없음 {missing}개")
        self.assertEqual(len(out.splitlines()), 1 if not missing else 2)
        self.output.write_bytes(current_json(confirmed=["PM"], provisional=["Cloud"]))
        code, out, _ = self.run_main("--status", "--output", self.output)
        self.assertEqual(code, 0)
        lines = out.splitlines()
        self.assertEqual(lines[0], "Contoso 문구 1개 분야 · 임시 문구 1개 분야(Cloud) · 데이터 없음 25개")
        self.assertTrue(lines[1].startswith("성장경로 데이터 없음 25개 분야"))
        self.assertEqual(len(lines), 2)

    def test_status_failures_exit_2(self):
        code, out, err = self.run_main("--status", "--output", self.output)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("찾을 수 없습니다", err)
        self.output.write_text("JSON이 아님", encoding="utf-8")
        code, out, err = self.run_main("--status", "--output", self.output)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("현황을 알 수 없습니다", err)
        for extra in (["--merge"], ["--check"], ["--sheet", "성장경로"], [self.book(pair("PM"))]):
            code, out, err = self.run_main("--status", "--output", self.output, *extra)
            self.assertEqual((code, out), (2, ""), extra)
            self.assertIn("--status는", err)

    def test_a_sheet_is_required_unless_status(self):
        code, out, err = self.run_main("--output", self.output)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("엑셀 경로가 필요합니다", err)
        self.assertFalse(self.output.exists())

    def test_failure_exits_2_lists_every_problem_and_writes_nothing(self):
        bad = self.book([card("PM", "A", title=""), card("PM", "A"), card("Foo", "A")])
        code, out, err = self.run_main(bad, "--output", self.output)
        self.assertEqual((code, out), (2, ""))
        self.assertIn("[실패] 3건", err)
        self.assertEqual(len([line for line in err.splitlines() if line.startswith("  - ")]), 3)
        self.assertFalse(self.output.exists())
        self.output.write_text("기존", encoding="utf-8")
        self.assertEqual(self.run_main(bad, "--output", self.output)[0], 2)
        self.assertEqual(self.output.read_text(encoding="utf-8"), "기존")

    def test_missing_source_file_exits_2(self):
        code, _, err = self.run_main(self.folder / "없음.xlsx", "--output", self.output)
        self.assertEqual(code, 2)
        self.assertIn("엑셀(.xlsx)을 열 수 없습니다", err)

    def test_help_describes_the_workflow(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out), self.assertRaises(SystemExit) as caught:
            growth.main(["--help"])
        self.assertEqual(caught.exception.code, 0)
        self.assertIn("성장경로", out.getvalue())
        for option in ("--check", "--merge", "--status"):
            self.assertIn(option, out.getvalue())


@unittest.skipUnless(REAL_XLSX and Path(REAL_XLSX).is_file(), "Contoso_GROWTH_PATH_XLSX가 가리키는 실제 파일이 있을 때만 실행")
class RealWorkbookSmokeTest(unittest.TestCase):
    def test_real_workbook_converts_cleanly(self):
        catalog, _, _ = growth.convert(Path(REAL_XLSX))
        self.assertTrue(catalog["fields"])
        for field, value in catalog["fields"].items():
            self.assertIn(field, growth.STANDARD_FIELDS)
            self.assertNotIn("provisional", value)
            self.assertIn([item["path"] for item in value["cards"]], (["A", "B"], ["A"], ["B"]))
        shipped = json.loads(COMMITTED_JSON.read_text(encoding="utf-8"))
        # v7.3 엑셀이면 J115(Cloud Path B를 Infra로 교체) 전 카드라 Cloud Path B만 다르다
        cloud = catalog["fields"].get("Cloud", {}).get("cards", [])
        if len(cloud) == 2 and cloud[1]["title"] == "Security(네트워크/클라우드)":
            self.assertEqual(cloud[0], shipped["fields"]["Cloud"]["cards"][0])
            cloud[1] = shipped["fields"]["Cloud"]["cards"][1]
        self.assertEqual(catalog["fields"], shipped["fields"])


if __name__ == "__main__":
    unittest.main()
