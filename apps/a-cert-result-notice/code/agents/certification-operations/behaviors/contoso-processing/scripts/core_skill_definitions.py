"""기술분야별 핵심스킬 정의 xlsx 읽기 (5-6 / 5-7 1단계: 로더).

Contoso가 준 「기술분야별 핵심스킬 정의」 xlsx를 읽어 "분야 > 핵심스킬 > 구성요소(세부 설명)" 구조와
택1(선택형) 정보로 바꾼다. openpyxl과 표준 라이브러리만 쓴다.

원본 구조
  시트 「개요」: 16개 분야, 분야별 스킬 개수("5 (4 +특화영역1)"), 표준 핵심스킬명, 택1 표시("N가지 영역 중 택1").
  시트 「기술분야별 핵심스킬 정의」: A 기술분야(구명칭) / B 핵심스킬 / C 구성요소 / D 세부 설명 / E 선택 표시.

읽기 규칙
  병합      A·B열 병합 셀은 위 값을 아래 행에 적용한다. 병합이 빠진 빈 B(A) 칸은 앞 스킬(분야)의 이어진 행으로
            읽고 경고 MERGE_MISSING을 남긴다. E열(선택 표시)은 병합 영역만 넓혀 읽고 위→아래 채우기는 하지
            않는다(빈칸 = 표시 없음). C·D열이 여러 행에 걸쳐 병합돼 있으면 지원하지 않으므로 실패시킨다.
  이름      clean_name: 전각 영숫자·기호(ASCII 범위)와 전각 공백은 반각으로, 줄바꿈·NBSP·연속 공백은 공백 1칸으로,
            앞뒤 공백 제거, ①②③·1.·2) 같은 순번 접두 제거. 'ㆍ'(U+318D)는 바꾸지 않는다.
            name_key: clean_name + NFKC + 공백 전부 제거 + 소문자화. 서로 다른 표기(개요 시트 ↔ 상세 시트 ↔ 매핑
            파일)가 같은 스킬인지 비교할 때만 쓴다. 표시는 clean_name을 쓴다.
  구성요소  C열 줄이 ㆍ로 시작하면 새 구성요소, 글머리가 없으면 셀 전체가 구성요소 하나다. 이름 뒤 ': 부연'과
            ':' 또는 '-'로 시작하는 이어쓰기 줄은 부연(note)이고, 그 밖의 이어쓰기 줄은 이름에 이어 붙인다.
            한 행에 글머리가 2개면 구성요소 2개이며 그 행의 세부 설명(D)을 둘 다에 붙인다.
  '-'       구성요소가 '-'이면 세부 설명(D)의 "소제목: 내용" 줄마다 구성요소 1개(이름 = 소제목, 설명 = 내용)로
            만든다(source = subtitle). 소제목이 없으면(ERP 택1 스킬) 구성요소 1개를 만들고 이름은 핵심스킬명,
            설명은 D 전체로 하며(source = skill) 스킬마다 경고 COMPONENT_FROM_SKILL_NAME을 남긴다.
  택1       E열 선택 표시로 판별한다. 한 분야에서 표시가 있는 스킬이 2개 이상이면 "스킬 단위"(스킬 하나가
            옵션 하나; Security·ERP), 표시 스킬이 1개이고 그 스킬의 모든 행에 표시가 있으면 "행 단위"(행 하나가
            옵션 하나; SW(SE)·AI·DB, 옵션 이름은 C열). 행 단위 옵션은 스킬 목록에 시트 순서대로 개별 스킬
            (optional = True)로 풀어 담는다. 옵션 수는 개요 시트 E열의 "N가지"와 교차 검증한다.
  스킬 순서  개요 시트의 「표준 핵심스킬명」 순서(공통 스킬 → 택1 옵션)를 정본으로 한다. 상세 시트에서 택1 옵션의
            자리가 다르면 경고 ORDER_DIFFERS를 남기고 개요 시트 순서로 맞춘다.
  10자 규칙 label_length: 공백을 뺀 전체 이름의 글자 수(괄호와 괄호 안 포함, 한글·영문·숫자·기호 모두 1자).
            LABEL_MAX_CHARS(10)를 넘으면 경고 LABEL_TOO_LONG을 남기며 Contoso 데이터는 고치지 않는다.
            방사 차트 라벨은 공백+여는 괄호 앞부분(chart_label)만 쓰므로 그 길이도 경고에 함께 적는다.
  표시명    구성요소(C열) 칸의 표시명(label, J113 · 12/2 메일 1번): 칸의 마지막 줄이 괄호 줄이면 괄호 안,
            아니면 첫 줄에서 글머리(ㆍ)를 뗀 뒤 콜론 앞. 한 칸(행)의 구성요소는 모두 같은 표시명을 갖는다.
            '-'·택1 옵션 행은 표시명이 없다(""). 매핑 판정 분야(MAPPING_SKILL_FIELDS, 2026년)만 쓴다.
  교차검증  개요 시트와 상세 시트의 분야 수(16), 분야별 스킬 이름 집합(택1 행은 옵션으로 펼친 이름), 옵션 수,
            개수 표기가 어긋나면 실패시키고, 공백·접두만 다른 표기는 경고 NAME_SPACING_DIFFERS로 남긴다.
            표시 이름의 정본은 상세 시트의 clean_name이다.
  표준 분야명 27개  앱이 쓰는 응시 시험 단위 표준명을 (정의 분야, 택1 옵션)에 대응시킨 표 STANDARD_FIELDS를 두고,
            로드할 때 27개가 모두 풀리고 정의 파일의 모든 택1 옵션이 정확히 한 표준명에 대응하는지 검증한다.

주요 함수
  load_core_skill_definitions(path) / parse_core_skill_workbook(workbook, source_name)   원본 xlsx → 카탈로그(dict)
  skills_for_standard_field(catalog, 표준명)    응시자가 실제로 보는 스킬 = 공통 스킬 + 선택한 옵션 1개 (시트 순서)
  skill_names_for_standard_field / find_skill / compare_skill_names / standard_field_names
  to_flat_rows(catalog) / from_flat_rows(rows)  패키지 시트에 쓰기 좋은 평탄 행으로 바꾸고 되돌리기
  uses_mapping_skills(표준명, 연도) / mapping_skills_for_standard_field / compare_mapping_skill_names
                                                매핑 판정 분야(J113)의 스킬 후보 = 구성요소 표시명 + 핵심스킬명 (행 순서)

카탈로그 구조 (JSON으로 그대로 직렬화 가능)
  {"schemaVersion", "source"(파일 이름),
   "fields": [{"field": 정의 분야, "skills": [{"name", "optional", "group", "components": [
                 {"name", "note", "description", "source", "row", "label"}]}],
               "choice": None | {"kind": "skill"|"row", "group": 행 단위 묶음 이름|None, "options": [옵션 스킬명]}}],
   "standardFields": [{"standard": 표준명, "field": 정의 분야, "option": 옵션 스킬명|None}],  # 27개
   "overview": [{"field", "detailField", "declared", "total", "common", "special", "optionCount", "skills"}],
   "warnings": [{"code", "message"}]}
"""
from __future__ import annotations

import copy
import re
import unicodedata
from pathlib import Path

from openpyxl import load_workbook
from openpyxl.utils import get_column_letter

SCHEMA_VERSION = "contoso-core-skills-v1"
OVERVIEW_SHEET = "개요"
DETAIL_SHEET = "기술분야별 핵심스킬 정의"
FIELD_COUNT = 16
LABEL_MAX_CHARS = 10

# 정의 분야(개요 시트의 표준명, 개요 시트 순서) → 상세 시트에서 쓰는 구명칭. 표준명 자체도 허용한다.
FIELD_ALIASES = {
    "DS": ("Data Science",),
    "DE": ("Data Engineer",),
    "SW(SE)": ("SW-SE",),
    "SW(BA)": ("SW-BA",),
    "QA": (),
    "TA": (),
    "AA": (),
    "PM": (),
    "Infra": (),
    "Security": (),
    "AI": (),
    "Cloud": (),
    "ERP": (),
    "N/W": ("Network",),
    "DB": ("DB Architect",),
    "DA": ("Data Architect",),
}
DEFINITION_FIELDS = tuple(FIELD_ALIASES)

# 앱의 표준 분야명 27개(응시 시험 단위, src/domain/fields.ts STD_FIELDS와 같은 순서)
# → (정의 분야, 택1 옵션 이름). 옵션 이름은 name_key 비교이며, 옵션 이름 중 " (" 앞부분과 같아도 일치로 본다.
STANDARD_FIELDS = (
    ("SW(WEB)", "SW(SE)", "웹 기반 개발자(SQL)"),
    ("SW(APP)", "SW(SE)", "앱기반 개발자"),
    ("SW(BA)", "SW(BA)", None),
    ("PM", "PM", None),
    ("ERP(FI)", "ERP", "FI"),
    ("ERP(CO)", "ERP", "CO"),
    ("ERP(MM)", "ERP", "MM"),
    ("ERP(SD)", "ERP", "SD"),
    ("ERP(PP)", "ERP", "PP"),
    ("Security(네트워크/클라우드)", "Security", "네트워크 / 클라우드"),
    ("Security(보안진단/침투테스트)", "Security", "보안진단 / 침투테스트"),
    ("Security(PC/서버/내부정보)", "Security", "PC / 서버 / 내부정보"),
    ("Security(개인정보/컴플라이언스)", "Security", "개인정보 / 컴플라이언스"),
    ("QA", "QA", None),
    ("TA", "TA", None),
    ("AA", "AA", None),
    ("DBA(Oracle)", "DB", "DBㆍ오라클"),
    ("DBA(MSSQL)", "DB", "DBㆍMSSQL"),
    ("DA", "DA", None),
    ("AI(언어)", "AI", "언어 AI엔지니어링"),
    ("AI(비전)", "AI", "비전 AI엔지니어링"),
    ("AI(MLOps)", "AI", "MLOps 엔지니어링"),
    ("DS", "DS", None),
    ("DE", "DE", None),
    ("Infra", "Infra", None),
    ("Cloud", "Cloud", None),
    ("N/W", "N/W", None),
)

COMPONENT_SOURCES = ("bullet", "plain", "subtitle", "skill", "option")
# 구성요소표시명은 J113에 더한 열이다. 예전 운영 기준표(열 없음)는 표시명 없이 읽는다
FLAT_COLUMNS = (
    "기술분야", "핵심스킬", "선택구분", "선택묶음", "구성요소", "구성요소부연", "세부설명", "구성요소출처", "원본행", "구성요소표시명",
)
FLAT_OPTIONAL_COLUMNS = ("구성요소표시명",)

# J113(Contoso 12/2 메일 1번): 이 분야들은 2026년 회차에 Word 출제영역을 보지 않고 문항별 핵심스킬 매핑 파일로 핵심스킬을 정한다.
# 매핑 C열 값은 정의 파일의 구성요소 표시명(①) 또는 핵심스킬명(②)이다. 다른 분야 · 다른 연도는 예전 규칙 그대로다
MAPPING_SKILL_FIELDS = ("PM", "SW(BA)", "DA", "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)")
MAPPING_SKILL_YEARS = (2026,)
_KIND_TO_FLAT = {None: "", "skill": "스킬", "row": "행"}
_FLAT_TO_KIND = {value: key for key, value in _KIND_TO_FLAT.items()}


class CoreSkillDefinitionError(ValueError):
    """정의 파일(또는 평탄 행)의 구조가 예상과 다를 때. 메시지는 한국어, code로 종류를 구분한다."""

    def __init__(self, code, detail):
        super().__init__(detail)
        self.code = code
        self.detail = detail


# ── 정규화 ──────────────────────────────────────────────────────────────────────────────

_ZERO_WIDTH = re.compile("[\u200b\u200c\u200d\u2060\ufeff]")
_SPACES = re.compile(r"\s+")
# ①~⑳·⑴~⒇·⒈~⒛·㉑~㊿ 등 원문자와 "1." "2)" 같은 순번 접두("1.5" 같은 소수는 제외)
_NUMBER_PREFIX = re.compile(r"^(?:[\u2460-\u249b\u24eb-\u24f4\u2776-\u2793\u3251-\u325f\u32b1-\u32bf]|\d{1,2}[.)](?!\d))\s*")
_MIDDLE_DOTS = re.compile("[ㆍ·・•‧∙\u119e]")


def _text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)


def _collapse(text):
    return _SPACES.sub(" ", _ZERO_WIDTH.sub("", text)).strip()


def _squash(text):
    return _SPACES.sub("", _ZERO_WIDTH.sub("", text))


def _is_blank(value):
    return _squash(_text(value)) == ""


def _to_halfwidth(text):
    out = []
    for char in text:
        code = ord(char)
        if code == 0x3000:
            out.append(" ")
        elif 0xFF01 <= code <= 0xFF5E:
            out.append(chr(code - 0xFEE0))
        else:
            out.append(char)
    return "".join(out)


def clean_name(value):
    """표시용 이름 정리(공백·줄바꿈·전각·순번 접두)."""
    text = _collapse(_to_halfwidth(_text(value)))
    return _NUMBER_PREFIX.sub("", text, count=1).strip()


def name_key(value):
    """서로 다른 표기가 같은 이름인지 비교하는 키(공백 제거·NFKC·소문자). 표시에는 쓰지 않는다."""
    return _squash(unicodedata.normalize("NFKC", clean_name(value))).casefold()


def _option_key(value):
    return _MIDDLE_DOTS.sub("", name_key(value))


def label_length(name):
    """10자 규칙의 글자 수: 공백을 뺀 전체 글자 수(괄호·괄호 안 포함)."""
    return len(_squash(clean_name(name)))


def chart_label(name):
    """방사 차트 축 라벨로 쓰는 부분(공백+여는 괄호 앞). src/components/SkillRadar.tsx와 같은 규칙."""
    return clean_name(name).split(" (")[0]


def _clean_description(text):
    return "\n".join(_cell_lines(text))


def _cell_lines(text):
    text = _ZERO_WIDTH.sub("", text).replace("\r\n", "\n").replace("\r", "\n")
    lines = []
    for line in text.split("\n"):
        line = _SPACES.sub(" ", line).strip()
        if line:
            lines.append(line)
    return lines


_FIELD_BY_KEY = {
    name_key(alias): field
    for field, aliases in FIELD_ALIASES.items()
    for alias in (field, *aliases)
}


def _canonical_field(value):
    return _FIELD_BY_KEY.get(name_key(value))


# ── 시트 접근 ───────────────────────────────────────────────────────────────────────────

class _Sheet:
    """openpyxl 시트 + 병합 영역 조회."""

    def __init__(self, worksheet):
        self.ws = worksheet
        self.title = worksheet.title
        self.spans = {}
        for span in worksheet.merged_cells.ranges:
            for row in range(span.min_row, span.max_row + 1):
                for col in range(span.min_col, span.max_col + 1):
                    self.spans[(row, col)] = span

    def raw(self, row, col):
        """병합 아래 칸은 None인 셀 자체의 값."""
        return self.ws.cell(row=row, column=col).value

    def value(self, row, col):
        """병합 영역이면 맨 위 칸의 값."""
        span = self.spans.get((row, col))
        if span is not None:
            return self.ws.cell(row=span.min_row, column=span.min_col).value
        return self.raw(row, col)

    def is_top(self, row, col):
        span = self.spans.get((row, col))
        return span is None or span.min_row == row

    def where(self, row, col=None):
        if col is None:
            return f"시트 「{self.title}」 {row}행"
        return f"시트 「{self.title}」 {row}행 {get_column_letter(col)}열"

    def range_text(self, col, rows):
        letter = get_column_letter(col)
        parts = []
        for first, last in _row_ranges(rows):
            parts.append(f"{letter}{first}" if first == last else f"{letter}{first}:{letter}{last}")
        return f"시트 「{self.title}」 " + ", ".join(parts)


def _row_ranges(rows):
    ranges = []
    start = prev = None
    for row in sorted(rows):
        if start is None:
            start = prev = row
        elif row == prev + 1:
            prev = row
        else:
            ranges.append((start, prev))
            start = prev = row
    if start is not None:
        ranges.append((start, prev))
    return ranges


def _open_sheet(workbook, title):
    for name in workbook.sheetnames:
        if name.strip() == title:
            return _Sheet(workbook[name])
    raise CoreSkillDefinitionError(
        "SHEET_MISSING",
        f"시트 「{title}」이(가) 없습니다. 파일에 있는 시트: {', '.join(workbook.sheetnames) or '(없음)'}",
    )


def _last_data_row(sheet, first_row, cols):
    for row in range(sheet.ws.max_row, first_row - 1, -1):
        if any(not _is_blank(sheet.raw(row, col)) for col in cols):
            return row
    return first_row - 1


def _warn(warnings, code, message):
    warnings.append({"code": code, "message": message})


def _fail(code, detail):
    raise CoreSkillDefinitionError(code, detail)


# ── 개요 시트 ───────────────────────────────────────────────────────────────────────────

_COUNT_RE = re.compile(r"^(\d+)(?:\((\d+)\+특화영역(\d+)\))?$")
_OPTION_COUNT_RE = re.compile(r"(\d+)가지")


def _read_overview(sheet, warnings):
    ws = sheet.ws
    header_row = None
    for row in range(1, min(ws.max_row, 40) + 1):
        if "핵심스킬개수" in _squash(_text(sheet.value(row, 3))):
            header_row = row
            break
    if header_row is None:
        _fail("HEADER_MISMATCH", f"시트 「{sheet.title}」: C열 '핵심스킬 개수' 머리글 행을 찾지 못했습니다. 시트 구성이 바뀌었는지 확인하세요.")
    match = re.search(r"(\d+)개기술분야", _squash(_text(sheet.value(header_row, 2))))
    if not match or "핵심스킬명" not in _squash(_text(sheet.value(header_row, 4))):
        _fail(
            "HEADER_MISMATCH",
            f"{sheet.where(header_row)}: 머리글이 예상과 다릅니다. B열 'N개 기술분야', C열 '핵심스킬 개수', D열 '표준 핵심스킬명'이어야 합니다.",
        )
    declared_fields = int(match.group(1))
    if declared_fields != FIELD_COUNT:
        _fail(
            "FIELD_COUNT",
            f"{sheet.where(header_row, 2)}: 기술분야가 {declared_fields}개로 적혀 있습니다. 이 로더는 {FIELD_COUNT}개 분야 기준이라 "
            "FIELD_ALIASES·STANDARD_FIELDS 표를 함께 고쳐야 합니다.",
        )

    records = []
    current = None
    started = False
    for row in range(header_row + 1, ws.max_row + 1):
        if all(_is_blank(sheet.raw(row, col)) for col in (2, 3, 4, 5)):
            if started:
                break
            continue
        started = True
        field_text = clean_name(sheet.value(row, 2))
        if field_text and sheet.is_top(row, 2):
            canonical = _canonical_field(field_text)
            if canonical is None:
                _fail("FIELD_UNKNOWN", f"{sheet.where(row, 2)}: 알 수 없는 기술분야 「{field_text}」입니다. 알려진 분야: {', '.join(DEFINITION_FIELDS)}")
            if any(record["field"] == canonical for record in records):
                _fail("FIELD_DUPLICATE", f"{sheet.where(row, 2)}: 기술분야 「{canonical}」가 떨어진 위치에 다시 나옵니다.")
            declared = _collapse(_text(sheet.value(row, 3)))
            count = _COUNT_RE.match(_squash(declared))
            if not count:
                _fail("COUNT_FORMAT", f"{sheet.where(row, 3)}: 핵심스킬 개수 「{declared}」를 읽을 수 없습니다(예: 4 또는 5 (4 +특화영역1)).")
            total = int(count.group(1))
            common = int(count.group(2)) if count.group(2) else total
            special = int(count.group(3)) if count.group(3) else 0
            if count.group(2) and total != common + special:
                _fail("COUNT_FORMAT", f"{sheet.where(row, 3)}: 개수 표기 「{declared}」의 합이 맞지 않습니다({common} + {special} ≠ {total}).")
            current = {
                "field": canonical, "rawName": field_text, "declared": declared, "total": total, "common": common,
                "special": special, "rows": [], "firstRow": row, "gaps": [],
            }
            records.append(current)
        elif current is None:
            _fail("FIELD_BLANK", f"{sheet.where(row, 2)}: 첫 데이터 행의 기술분야가 비어 있습니다.")
        elif not field_text:
            current["gaps"].append(row)

        name = clean_name(sheet.raw(row, 4))
        if not name:
            _fail("SKILL_BLANK", f"{sheet.where(row, 4)}: 표준 핵심스킬명이 비어 있습니다.")
        mark = None
        mark_text = _squash(_text(sheet.value(row, 5)))
        if mark_text and ("택1" in mark_text or "택일" in mark_text):
            found = _OPTION_COUNT_RE.search(mark_text)
            if not found:
                _fail("OPTION_MARK", f"{sheet.where(row, 5)}: 택1 표시에서 옵션 수('N가지')를 읽을 수 없습니다.")
            mark = int(found.group(1))
        current["rows"].append({"row": row, "name": name, "option": mark})

    if len(records) != declared_fields:
        _fail(
            "FIELD_COUNT",
            f"시트 「{sheet.title}」: 머리글에는 기술분야 {declared_fields}개로 적혀 있으나 실제로는 {len(records)}개를 읽었습니다.",
        )
    for record in records:
        if record["gaps"]:
            _warn(
                warnings, "MERGE_MISSING",
                f"{sheet.range_text(2, record['gaps'])}: 병합되지 않은 빈 칸이라 분야 「{record['field']}」의 이어진 행으로 읽었습니다.",
            )
        _check_overview_counts(sheet, record)
    return records


def _check_overview_counts(sheet, record):
    first, last = record["rows"][0]["row"], record["rows"][-1]["row"]
    marks = [item["option"] for item in record["rows"] if item["option"] is not None]
    option_count = len(marks)
    if marks and set(marks) != {option_count}:
        _fail(
            "OPTION_COUNT",
            f"{sheet.where(first)}~{last}행 분야 「{record['field']}」: 택1 표시의 옵션 수({', '.join(map(str, sorted(set(marks))))}가지)와 "
            f"표시된 행 수({option_count}개)가 다릅니다.",
        )
    if option_count:
        if record["special"] != 1:
            _fail(
                "COUNT_FORMAT",
                f"{sheet.where(first, 3)}: 분야 「{record['field']}」의 특화영역이 {record['special']}개로 적혀 있습니다. 택1 분야는 특화영역 1개(예: 5 (4 +특화영역1))만 지원합니다.",
            )
        expected = record["common"] + option_count
        expected_text = f"공통 {record['common']}개 + 택1 옵션 {option_count}개 = {expected}개"
    else:
        if record["special"] != 0:
            _fail("COUNT_FORMAT", f"{sheet.where(first, 3)}: 분야 「{record['field']}」에는 택1 표시가 없는데 개수에 특화영역이 적혀 있습니다.")
        expected = record["total"]
        expected_text = f"{expected}개"
    if len(record["rows"]) != expected:
        _fail(
            "COUNT_MISMATCH",
            f"{sheet.where(first)}~{last}행 분야 「{record['field']}」: 스킬명 {len(record['rows'])}개가 개수 표기 「{record['declared']}」"
            f"({expected_text})와 맞지 않습니다.",
        )
    record["optionCount"] = option_count


# ── 상세 시트 ───────────────────────────────────────────────────────────────────────────

_DASH_ONLY = re.compile(r"^[-–—−－‐‑‒―ㅡ]+$")
_BULLET = re.compile(r"^[ㆍ·•・●○▪◦‧∙]\s*")
_NOTE_COLON = re.compile(r"^[:：]\s*")
_NOTE_DASH = re.compile(r"^[-–—]\s*\S")
_SUBTITLE = re.compile(r"^(?P<title>[^:：]{1,30}?)\s*[:：]\s*(?P<body>.*)$")


def _read_detail(sheet):
    ws = sheet.ws
    heads = [_squash(_text(sheet.raw(1, col))) for col in range(1, 5)]
    if not (heads[0] == "기술분야" and heads[1] == "핵심스킬" and "구성요소" in heads[2] and "세부설명" in heads[3]):
        _fail(
            "HEADER_MISMATCH",
            f"{sheet.where(1)}: 머리글이 예상과 다릅니다. A~D열은 기술분야 / 핵심스킬 / 핵심스킬 구성요소 / 세부 설명이어야 하는데 "
            f"「{' / '.join(_collapse(_text(sheet.raw(1, col))) for col in range(1, 5))}」로 되어 있습니다.",
        )
    last_row = _last_data_row(sheet, 2, range(1, 6))
    if last_row < 2:
        _fail("DETAIL_EMPTY", f"시트 「{sheet.title}」에 데이터 행이 없습니다.")

    records = {}
    current = None
    block = None
    for row in range(2, last_row + 1):
        if all(_is_blank(sheet.raw(row, col)) for col in range(1, 6)):
            _fail("ROW_BLANK", f"{sheet.where(row)}: 표 중간에 빈 행이 있습니다.")
        for col in (3, 4):
            span = sheet.spans.get((row, col))
            if span is not None and span.min_row != span.max_row:
                _fail("MERGE_UNSUPPORTED", f"{sheet.where(row, col)}: C·D열을 여러 행에 병합한 셀은 읽을 수 없습니다. 행마다 나누어 적어 주세요.")

        field_text = clean_name(sheet.value(row, 1))
        if field_text and sheet.is_top(row, 1):
            canonical = _canonical_field(field_text)
            if canonical is None:
                _fail("FIELD_UNKNOWN", f"{sheet.where(row, 1)}: 알 수 없는 기술분야 「{field_text}」입니다. 알려진 분야: {', '.join(DEFINITION_FIELDS)}")
            if current is not None and canonical == current["field"]:
                current["gaps"].append(row)
            else:
                if canonical in records:
                    _fail("FIELD_DUPLICATE", f"{sheet.where(row, 1)}: 기술분야 「{canonical}」가 떨어진 위치에 다시 나옵니다.")
                current = {"field": canonical, "detailName": field_text, "firstRow": row, "blocks": [], "gaps": []}
                records[canonical] = current
                block = None
        elif current is None:
            _fail("FIELD_BLANK", f"{sheet.where(row, 1)}: 첫 데이터 행의 기술분야가 비어 있습니다.")
        elif not field_text:
            current["gaps"].append(row)

        skill_text = clean_name(sheet.value(row, 2))
        if skill_text and sheet.is_top(row, 2):
            key = name_key(skill_text)
            if block is not None and block["key"] == key:
                block["repeats"].append(row)
            else:
                if any(other["key"] == key for other in current["blocks"]):
                    _fail("SKILL_DUPLICATE", f"{sheet.where(row, 2)}: 분야 「{current['field']}」에 핵심스킬 「{skill_text}」가 떨어진 위치에 다시 나옵니다.")
                block = {"name": skill_text, "key": key, "firstRow": row, "rows": [], "gaps": [], "repeats": []}
                current["blocks"].append(block)
        elif block is None:
            _fail("SKILL_BLANK", f"{sheet.where(row, 2)}: 분야 「{current['field']}」의 첫 행에 핵심스킬이 비어 있습니다.")
        elif not skill_text:
            block["gaps"].append(row)

        mark_text = _squash(_text(sheet.value(row, 5)))
        if mark_text and "선택" not in mark_text:
            _fail("CHOICE_MARK", f"{sheet.where(row, 5)}: 선택 표시 문구에 '선택'이 없습니다(「{_collapse(_text(sheet.value(row, 5)))}」). 비워 두거나 '(선택) …'으로 적어 주세요.")
        block["rows"].append({"row": row, "c": _text(sheet.raw(row, 3)), "d": _text(sheet.raw(row, 4)), "marked": bool(mark_text)})
    return records


def _components_for_row(sheet, skill_name, row_info, warnings):
    row = row_info["row"]
    c_text = row_info["c"]
    if _is_blank(c_text):
        _fail("COMPONENT_EMPTY", f"{sheet.where(row, 3)}: 핵심스킬 「{skill_name}」의 구성요소가 비어 있습니다. 구성요소가 없으면 '-'를 적어 주세요.")
    if _DASH_ONLY.match(_squash(c_text)):
        return _components_from_description(sheet, skill_name, row_info, warnings)
    description = _clean_description(row_info["d"])
    if not description:
        _warn(warnings, "DESCRIPTION_EMPTY", f"{sheet.where(row, 4)}: 핵심스킬 「{skill_name}」의 세부 설명이 비어 있습니다.")
    return _parse_component_cell(sheet, c_text, description, row)


def _components_from_description(sheet, skill_name, row_info, warnings):
    """구성요소가 '-'인 행: 세부 설명의 "소제목: 내용"을 구성요소로 쓴다."""
    row = row_info["row"]
    lines = _cell_lines(row_info["d"])
    if not lines:
        _fail("COMPONENT_EMPTY", f"{sheet.where(row, 4)}: 핵심스킬 「{skill_name}」의 구성요소가 '-'인데 세부 설명도 비어 있습니다.")
    if _SUBTITLE.match(lines[0]):
        components = []
        for line in lines:
            match = _SUBTITLE.match(line)
            if match:
                title = clean_name(match.group("title"))
                if title:
                    components.append(_component(title, "", match.group("body").strip(), "subtitle", row))
                    continue
            if not components:
                _fail("COMPONENT_EMPTY", f"{sheet.where(row, 4)}: 핵심스킬 「{skill_name}」의 구성요소가 '-'인데 세부 설명 첫 줄에서 소제목을 읽을 수 없습니다(「{line}」).")
            components[-1]["description"] = f"{components[-1]['description']}\n{line}".strip()
        return components
    _warn(
        warnings, "COMPONENT_FROM_SKILL_NAME",
        f"{sheet.where(row)}: 핵심스킬 「{skill_name}」의 구성요소가 '-'이고 세부 설명에 소제목이 없어 구성요소 이름을 핵심스킬명으로 썼습니다.",
    )
    return [_component(skill_name, "", "\n".join(lines), "skill", row)]


def _component(name, note, description, source, row, label=""):
    return {"name": name, "note": note, "description": description, "source": source, "row": row, "label": label}


_PAREN_LINE = re.compile(r"^[(（](?P<inner>.*)[)）]$")


def component_label(c_text):
    """구성요소(C열) 칸의 표시명(J113, Contoso 12/2 메일 1번 ①): 마지막 줄이 괄호 줄이면 괄호 안,
    아니면 첫 줄에서 글머리를 뗀 뒤 콜론 앞. src/engine/convert/coreSkillDefinitions.ts componentLabel과 같다."""
    lines = _cell_lines(_text(c_text))
    if not lines:
        return ""
    last = _PAREN_LINE.match(lines[-1])
    if last:
        return clean_name(last.group("inner"))
    head = _BULLET.sub("", lines[0], count=1)
    return clean_name(re.split(r"[:：]", head, maxsplit=1)[0])


def _parse_component_cell(sheet, c_text, description, row):
    lines = _cell_lines(c_text)
    label = component_label(c_text)
    has_bullet = any(_BULLET.match(line) for line in lines)
    segments = []
    if has_bullet:
        for line in lines:
            if _BULLET.match(line):
                segments.append([_BULLET.sub("", line, count=1)])
            elif segments:
                segments[-1].append(line)
            else:
                segments.append([line])
    else:
        segments = [lines]
    components = []
    for segment in segments:
        name, note = _segment_name_and_note(segment)
        if not name:
            _fail("COMPONENT_EMPTY", f"{sheet.where(row, 3)}: 구성요소 이름을 읽을 수 없습니다(「{' '.join(segment)}」).")
        components.append(_component(name, note, description, "bullet" if has_bullet else "plain", row, label))
    return components


def _is_note_line(line):
    return bool(_NOTE_COLON.match(line) or _NOTE_DASH.match(line))


def _split_head(text):
    depth = 0
    for index, char in enumerate(text):
        if char in "([（［【":
            depth += 1
        elif char in ")]）］】":
            depth = max(0, depth - 1)
        elif char in ":：" and depth == 0:
            head = text[:index].strip()
            after = text[index + 1:].strip()
            return (head, after) if head else (after, "")
    return text, ""


def _segment_name_and_note(lines):
    head_lines = [lines[0]]
    index = 1
    while index < len(lines) and not _is_note_line(lines[index]):
        head_lines.append(lines[index])
        index += 1
    name, first_note = _split_head(" ".join(head_lines))
    notes = [first_note] if first_note else []
    for line in lines[index:]:
        if _NOTE_COLON.match(line):
            text = _NOTE_COLON.sub("", line, count=1)
            if text:
                notes.append(text)
        elif _NOTE_DASH.match(line):
            notes.append(line)
        elif notes:
            notes[-1] = f"{notes[-1]} {line}"
        else:
            notes.append(line)
    return clean_name(name), "\n".join(notes)


def _build_field(sheet, record, warnings):
    field_name = record["field"]
    blocks = record["blocks"]
    if record["gaps"]:
        _warn(
            warnings, "MERGE_MISSING",
            f"{sheet.range_text(1, record['gaps'])}: 병합되지 않은 빈 칸이라 분야 「{field_name}」의 이어진 행으로 읽었습니다.",
        )
    for block in blocks:
        if block["gaps"]:
            _warn(
                warnings, "MERGE_MISSING",
                f"{sheet.range_text(2, block['gaps'])}: 병합되지 않은 빈 칸이라 위의 핵심스킬 「{block['name']}」의 이어진 행으로 읽었습니다.",
            )
        if block["repeats"]:
            _warn(
                warnings, "MERGE_MISSING",
                f"{sheet.range_text(2, block['repeats'])}: 같은 핵심스킬 「{block['name']}」이 연속으로 다시 적혀 한 스킬의 이어진 행으로 합쳐 읽었습니다.",
            )

    marked_blocks = [block for block in blocks if any(item["marked"] for item in block["rows"])]
    kind = None
    option_block = None
    if len(marked_blocks) >= 2:
        kind = "skill"
        for block in marked_blocks:
            unmarked = [item["row"] for item in block["rows"] if not item["marked"]]
            if unmarked:
                _fail(
                    "CHOICE_PARTIAL",
                    f"{sheet.range_text(5, unmarked)}: 분야 「{field_name}」 핵심스킬 「{block['name']}」의 일부 행에만 선택 표시가 있습니다. "
                    "스킬 단위 택1은 스킬의 모든 행(또는 병합 셀)에 표시해야 합니다.",
                )
    elif len(marked_blocks) == 1:
        option_block = marked_blocks[0]
        kind = "row"
        rows = option_block["rows"]
        if len(rows) < 2:
            _fail(
                "CHOICE_SINGLE",
                f"{sheet.where(rows[0]['row'], 5)}: 분야 「{field_name}」에서 선택 표시가 핵심스킬 「{option_block['name']}」의 1개 행뿐이라 "
                "선택지가 하나입니다. 스킬 단위 택1은 선택 스킬마다, 행 단위 택1은 옵션 행마다 표시하세요.",
            )
        unmarked = [item["row"] for item in rows if not item["marked"]]
        if unmarked:
            _fail(
                "CHOICE_PARTIAL",
                f"{sheet.range_text(5, unmarked)}: 분야 「{field_name}」 핵심스킬 「{option_block['name']}」의 일부 행에만 선택 표시가 있습니다. "
                "행 단위 택1은 모든 옵션 행에 표시해야 합니다.",
            )

    skills = []
    for block in blocks:
        if block is option_block:
            for item in block["rows"]:
                name = clean_name(item["c"])
                if not name or _DASH_ONLY.match(_squash(item["c"])):
                    _fail("OPTION_NAME", f"{sheet.where(item['row'], 3)}: 택1 옵션 행의 구성요소(C열)에 옵션 이름이 없습니다.")
                description = _clean_description(item["d"])
                if not description:
                    _warn(warnings, "DESCRIPTION_EMPTY", f"{sheet.where(item['row'], 4)}: 택1 옵션 「{name}」의 세부 설명이 비어 있습니다.")
                skills.append({
                    "name": name, "optional": True, "group": block["name"],
                    "components": [_component(name, "", description, "option", item["row"])],
                })
        else:
            components = []
            for item in block["rows"]:
                components.extend(_components_for_row(sheet, block["name"], item, warnings))
            skills.append({
                "name": block["name"], "optional": kind == "skill" and block in marked_blocks, "group": None,
                "components": components,
            })

    seen = {}
    for skill in skills:
        key = name_key(skill["name"])
        if key in seen:
            _fail("SKILL_DUPLICATE", f"분야 「{field_name}」에 핵심스킬 「{skill['name']}」가 중복됩니다(공백·접두를 무시하고 비교).")
        seen[key] = True

    choice = None
    if kind == "skill":
        choice = {"kind": "skill", "group": None, "options": [skill["name"] for skill in skills if skill["optional"]]}
    elif kind == "row":
        choice = {"kind": "row", "group": option_block["name"], "options": [skill["name"] for skill in skills if skill["optional"]]}
    return {"field": field_name, "skills": skills, "choice": choice}


# ── 개요 ↔ 상세 교차검증 ────────────────────────────────────────────────────────────────

def _cross_check(overview, field, warnings):
    """개요 시트의 스킬 이름·개수·택1 옵션을 상세 시트와 맞춰 보고, 스킬 순서를 개요 시트 순서로 정렬한다."""
    name = overview["field"]
    detail_by_key = {name_key(skill["name"]): skill for skill in field["skills"]}
    overview_keys = [name_key(item["name"]) for item in overview["rows"]]
    if len(set(overview_keys)) != len(overview_keys):
        _fail("SKILL_DUPLICATE", f"시트 「{OVERVIEW_SHEET}」 분야 「{name}」에 같은 표준 핵심스킬명이 중복됩니다(공백·접두를 무시하고 비교).")
    only_overview = [item["name"] for item in overview["rows"] if name_key(item["name"]) not in detail_by_key]
    only_detail = [skill["name"] for skill in field["skills"] if name_key(skill["name"]) not in set(overview_keys)]
    if len(overview["rows"]) != len(field["skills"]):
        _fail(
            "COUNT_MISMATCH",
            f"분야 「{name}」: 개요 시트의 스킬 수({len(overview['rows'])}개; 택1 옵션 포함)와 상세 시트({len(field['skills'])}개)가 다릅니다. "
            f"개요에만 있음: {only_overview or '-'} / 상세에만 있음: {only_detail or '-'}",
        )
    if only_overview or only_detail:
        _fail(
            "NAME_MISMATCH",
            f"분야 「{name}」: 개요 시트와 상세 시트의 핵심스킬 이름이 서로 다릅니다. "
            f"개요에만 있음: {only_overview or '-'} / 상세에만 있음: {only_detail or '-'}",
        )
    detail_options = {name_key(skill["name"]) for skill in field["skills"] if skill["optional"]}
    overview_options = {name_key(item["name"]) for item in overview["rows"] if item["option"] is not None}
    if len(detail_options) != overview["optionCount"]:
        _fail(
            "OPTION_COUNT",
            f"분야 「{name}」: 개요 시트의 택1 옵션은 {overview['optionCount']}가지인데 상세 시트의 선택 표시는 {len(detail_options)}개입니다.",
        )
    if detail_options != overview_options:
        _fail(
            "OPTION_MISMATCH",
            f"분야 「{name}」: 개요 시트의 택1 옵션 이름과 상세 시트의 선택 표시 항목이 서로 다릅니다.",
        )

    ordered = [detail_by_key[key] for key in overview_keys]
    for item, skill in zip(overview["rows"], ordered):
        if item["name"] != skill["name"]:
            _warn(
                warnings, "NAME_SPACING_DIFFERS",
                f"분야 「{name}」: 개요 시트 「{item['name']}」와 상세 시트 「{skill['name']}」는 띄어쓰기·표기만 다릅니다(상세 시트 표기를 사용).",
            )
    if [skill["name"] for skill in ordered] != [skill["name"] for skill in field["skills"]]:
        _warn(
            warnings, "ORDER_DIFFERS",
            f"분야 「{name}」: 상세 시트의 핵심스킬 순서(택1 옵션 위치)가 개요 시트와 달라 개요 시트 순서(공통 스킬 → 택1 옵션)로 맞췄습니다.",
        )
    field["skills"] = ordered
    if field["choice"] is not None:
        field["choice"]["options"] = [skill["name"] for skill in ordered if skill["optional"]]


# ── 표준 분야명 27개 대응 ───────────────────────────────────────────────────────────────

def standard_field_names():
    """앱의 표준 분야명 27개(src/domain/fields.ts STD_FIELD_ORDER와 같은 순서)."""
    return [entry[0] for entry in STANDARD_FIELDS]


def _option_matches(alias, option_name):
    wanted = _option_key(alias)
    cleaned = clean_name(option_name)
    return wanted in (_option_key(cleaned), _option_key(cleaned.split(" (")[0]))


def _resolve_standard_fields(fields):
    by_name = {field["field"]: field for field in fields}
    entries = []
    used = {}
    for standard, field_name, alias in STANDARD_FIELDS:
        field = by_name.get(field_name)
        if field is None:
            _fail("STANDARD_UNRESOLVED", f"표준 분야명 「{standard}」: 정의 파일에 분야 「{field_name}」이(가) 없습니다.")
        choice = field["choice"]
        if alias is None:
            if choice is not None:
                _fail("STANDARD_UNRESOLVED", f"표준 분야명 「{standard}」: 정의 분야 「{field_name}」는 택1 분야인데 STANDARD_FIELDS에 옵션이 지정돼 있지 않습니다.")
            entries.append({"standard": standard, "field": field_name, "option": None})
            continue
        if choice is None:
            _fail("STANDARD_UNRESOLVED", f"표준 분야명 「{standard}」: 정의 분야 「{field_name}」에 택1 옵션이 없는데 옵션 「{alias}」가 지정돼 있습니다.")
        matches = [option for option in choice["options"] if _option_matches(alias, option)]
        if len(matches) != 1:
            _fail(
                "STANDARD_UNRESOLVED",
                f"표준 분야명 「{standard}」: 정의 분야 「{field_name}」의 택1 옵션 중 「{alias}」에 해당하는 것을 "
                f"{'찾지 못했습니다' if not matches else '하나로 정하지 못했습니다'}. 파일의 옵션: {', '.join(choice['options'])}",
            )
        option = matches[0]
        if (field_name, option) in used:
            _fail("STANDARD_UNRESOLVED", f"표준 분야명 「{standard}」와 「{used[(field_name, option)]}」가 같은 옵션 「{option}」에 대응합니다.")
        used[(field_name, option)] = standard
        entries.append({"standard": standard, "field": field_name, "option": option})
    for field in fields:
        for option in (field["choice"]["options"] if field["choice"] else []):
            if (field["field"], option) not in used:
                _fail(
                    "STANDARD_UNRESOLVED",
                    f"정의 분야 「{field['field']}」의 택1 옵션 「{option}」에 대응하는 표준 분야명이 없습니다. STANDARD_FIELDS 표를 갱신하세요.",
                )
    return entries


# ── 불러오기 ────────────────────────────────────────────────────────────────────────────

def load_core_skill_definitions(path):
    """원본 xlsx 경로 → 카탈로그. 구조가 예상과 다르면 CoreSkillDefinitionError(한국어 메시지)."""
    source = Path(path)
    if not source.is_file():
        _fail("FILE_NOT_FOUND", f"핵심스킬 정의 파일을 찾을 수 없습니다: {source.name}")
    try:
        workbook = load_workbook(source, data_only=True, keep_links=False)
    except Exception as error:
        raise CoreSkillDefinitionError(
            "FILE_UNREADABLE", f"핵심스킬 정의 파일을 읽을 수 없습니다: {source.name} ({type(error).__name__})"
        ) from error
    try:
        return parse_core_skill_workbook(workbook, source.name)
    finally:
        workbook.close()


def parse_core_skill_workbook(workbook, source_name=""):
    """openpyxl 워크북(data_only) → 카탈로그."""
    warnings = []
    overview_sheet = _open_sheet(workbook, OVERVIEW_SHEET)
    detail_sheet = _open_sheet(workbook, DETAIL_SHEET)
    overview = _read_overview(overview_sheet, warnings)
    detail = _read_detail(detail_sheet)

    overview_fields = [record["field"] for record in overview]
    if set(overview_fields) != set(detail):
        _fail(
            "FIELD_MISMATCH",
            f"개요 시트와 상세 시트의 기술분야가 다릅니다. 개요에만 있음: {[f for f in overview_fields if f not in detail] or '-'} / "
            f"상세에만 있음: {[f for f in detail if f not in overview_fields] or '-'}",
        )

    fields = []
    for record in overview:
        detail_record = detail[record["field"]]
        field = _build_field(detail_sheet, detail_record, warnings)
        _cross_check(record, field, warnings)
        fields.append(field)

    standard_fields = _resolve_standard_fields(fields)

    for field in fields:
        for skill in field["skills"]:
            length = label_length(skill["name"])
            if length > LABEL_MAX_CHARS:
                _warn(
                    warnings, "LABEL_TOO_LONG",
                    f"분야 「{field['field']}」 핵심스킬 「{skill['name']}」: 공백을 뺀 {length}자로 {LABEL_MAX_CHARS}자를 넘습니다"
                    f"(방사 차트 라벨 「{chart_label(skill['name'])}」 {label_length(chart_label(skill['name']))}자).",
                )

    return {
        "schemaVersion": SCHEMA_VERSION,
        "source": source_name,
        "fields": fields,
        "standardFields": standard_fields,
        "overview": [
            {
                "field": record["field"],
                "detailField": detail[record["field"]]["detailName"],
                "declared": record["declared"],
                "total": record["total"],
                "common": record["common"],
                "special": record["special"],
                "optionCount": record["optionCount"],
                "skills": [item["name"] for item in record["rows"]],
            }
            for record in overview
        ],
        "warnings": warnings,
    }


# ── 조회 ────────────────────────────────────────────────────────────────────────────────

def standard_entry(catalog, standard_field):
    """표준 분야명 → {"standard", "field", "option"}. 공백 차이는 무시하고 찾는다."""
    entries = catalog["standardFields"]
    for entry in entries:
        if entry["standard"] == standard_field:
            return entry
    wanted = name_key(standard_field)
    for entry in entries:
        if name_key(entry["standard"]) == wanted:
            return entry
    raise CoreSkillDefinitionError(
        "STANDARD_FIELD_UNKNOWN",
        f"표준 분야명 「{standard_field}」을(를) 알 수 없습니다. 표준 분야명: {', '.join(entry['standard'] for entry in entries)}",
    )


def definition_field(catalog, field):
    for item in catalog["fields"]:
        if item["field"] == field:
            return item
    raise CoreSkillDefinitionError("FIELD_UNKNOWN", f"정의 분야 「{field}」을(를) 알 수 없습니다.")


def skills_for_standard_field(catalog, standard_field):
    """표준 분야명 하나 → 그 응시자가 실제로 보는 스킬(공통 스킬 + 선택한 옵션 1개, 정의 파일 시트 순서). 복사본."""
    entry = standard_entry(catalog, standard_field)
    field = definition_field(catalog, entry["field"])
    return copy.deepcopy([
        skill for skill in field["skills"] if not skill["optional"] or skill["name"] == entry["option"]
    ])


def skill_names_for_standard_field(catalog, standard_field):
    return [skill["name"] for skill in skills_for_standard_field(catalog, standard_field)]


def find_skill(catalog, standard_field, skill_name):
    """표기(공백·접두) 차이를 무시하고 해당 응시 분야의 스킬을 찾는다. 없으면 None."""
    wanted = name_key(skill_name)
    for skill in skills_for_standard_field(catalog, standard_field):
        if name_key(skill["name"]) == wanted:
            return skill
    return None


def compare_skill_names(catalog, standard_field, names):
    """다른 출처(문항 매핑·Word 해설지)의 스킬명 목록을 정의와 비교한다.

    matched          정의 스킬 중 이름이 일치한 것(정의 순서)
    notInDefinition  정의에 없는 이름(입력 순서, 중복 제외)
    withoutQuestions 정의에는 있지만 입력에 없는 스킬(문항이 없어 축에서 빼야 할 후보, 정의 순서)
    """
    definition = skill_names_for_standard_field(catalog, standard_field)
    given = {}
    for name in names:
        given.setdefault(name_key(name), name)
    keys = {name_key(name) for name in definition}
    return {
        "matched": [name for name in definition if name_key(name) in given],
        "notInDefinition": [name for key, name in given.items() if key not in keys],
        "withoutQuestions": [name for name in definition if name_key(name) not in given],
    }


def uses_mapping_skills(standard_field, year):
    """J113: 이 응시 분야 · 연도는 매핑 C열(구성요소 표시명 또는 핵심스킬명)로 핵심스킬을 정하는가."""
    try:
        year = int(year)
    except (TypeError, ValueError):
        return False
    return year in MAPPING_SKILL_YEARS and name_key(standard_field) in {name_key(name) for name in MAPPING_SKILL_FIELDS}


def mapping_skills_for_standard_field(catalog, standard_field):
    """J113 매핑 판정 분야의 스킬 후보(정의 파일 행 순서). 매핑 C열에 올 수 있는 이름 하나가 후보 하나다.

    ① 구성요소 표시명(component_label): 그 행의 구성요소만 진단에 쓴다(세부 설명 = 그 행의 D열).
    ② 핵심스킬명: 그 스킬의 구성요소 전체를 쓴다(예전 방식).
    이름이 겹치면(공백 · 대소문자 무시) 핵심스킬명이 이기고, 표시명끼리 겹치면 두 행의 구성요소를 합친다.
    반환: [{"name", "components", "skill"(속한 핵심스킬명), "kind": "skill"|"component", "row"}] (복사본)
    """
    entries = []
    for skill in skills_for_standard_field(catalog, standard_field):
        rows = [component["row"] for component in skill["components"] if component["row"] is not None]
        entries.append({"name": skill["name"], "components": skill["components"], "skill": skill["name"], "kind": "skill",
                        "row": min(rows) if rows else None})
        by_row = {}
        for component in skill["components"]:
            if component.get("label") and component["source"] in ("bullet", "plain"):
                by_row.setdefault((component["row"], component["label"]), []).append(component)
        for (row, label), components in by_row.items():
            entries.append({"name": label, "components": components, "skill": skill["name"], "kind": "component", "row": row})
    order = {id(entry): index for index, entry in enumerate(entries)}
    entries.sort(key=lambda entry: (entry["row"] is None, entry["row"] or 0, entry["kind"] != "skill", order[id(entry)]))
    skill_keys = {name_key(entry["name"]) for entry in entries if entry["kind"] == "skill"}
    result, by_key = [], {}
    for entry in entries:
        key = name_key(entry["name"])
        if entry["kind"] == "component" and key in skill_keys:
            continue
        if key in by_key:
            by_key[key]["components"] = by_key[key]["components"] + entry["components"]
            continue
        by_key[key] = entry
        result.append(entry)
    return copy.deepcopy(result)


def compare_mapping_skill_names(catalog, standard_field, names):
    """compare_skill_names의 매핑 판정 분야판. 후보는 mapping_skills_for_standard_field의 이름이다.

    matched          쓰인 후보 이름(후보 순서)
    notInDefinition  후보에 없는 이름(입력 순서, 중복 제외)
    withoutQuestions 이름도, 구성요소 표시명도 쓰이지 않은 핵심스킬(정의 순서). 문항이 하나도 없는 영역이다
    """
    candidates = mapping_skills_for_standard_field(catalog, standard_field)
    given = {}
    for name in names:
        given.setdefault(name_key(name), name)
    keys = {name_key(entry["name"]) for entry in candidates}
    used_skills = {entry["skill"] for entry in candidates if name_key(entry["name"]) in given}
    return {
        "matched": [entry["name"] for entry in candidates if name_key(entry["name"]) in given],
        "notInDefinition": [name for key, name in given.items() if key not in keys],
        "withoutQuestions": [name for name in skill_names_for_standard_field(catalog, standard_field) if name not in used_skills],
    }


# ── 평탄 행 ─────────────────────────────────────────────────────────────────────────────

def to_flat_rows(catalog):
    """카탈로그 → 구성요소 1개당 1행인 dict 목록(열 순서는 FLAT_COLUMNS, 시트 순서 유지)."""
    rows = []
    for field in catalog["fields"]:
        choice = field["choice"]
        for skill in field["skills"]:
            kind = _KIND_TO_FLAT[choice["kind"]] if skill["optional"] and choice else ""
            for component in skill["components"]:
                rows.append({
                    "기술분야": field["field"],
                    "핵심스킬": skill["name"],
                    "선택구분": kind,
                    "선택묶음": skill["group"] or "",
                    "구성요소": component["name"],
                    "구성요소부연": component["note"],
                    "세부설명": component["description"],
                    "구성요소출처": component["source"],
                    "원본행": component["row"],
                    "구성요소표시명": component.get("label", ""),
                })
    return rows


def _flat_value(row, column, where):
    if column not in row:
        if column in FLAT_OPTIONAL_COLUMNS:
            return ""
        _fail("FLAT_ROW", f"{where}: '{column}' 열이 없습니다. 열: {', '.join(FLAT_COLUMNS)}")
    value = row[column]
    return "" if value is None else _text(value)


def from_flat_rows(rows, source=""):
    """to_flat_rows의 역변환. 표준 분야명 27개 완전성까지 검증하며 overview·warnings는 비어 있다."""
    fields = []
    field_by_name = {}
    last_field = None
    last_skill = None
    for number, row in enumerate(rows, start=1):
        where = f"평탄 행 {number}번째"
        field_name = _canonical_field(_flat_value(row, "기술분야", where))
        if field_name is None:
            _fail("FLAT_ROW", f"{where}: 알 수 없는 기술분야 「{_flat_value(row, '기술분야', where)}」입니다.")
        skill_name = _flat_value(row, "핵심스킬", where)
        component_name = _flat_value(row, "구성요소", where)
        if not skill_name or not component_name:
            _fail("FLAT_ROW", f"{where}: 핵심스킬과 구성요소는 비어 있을 수 없습니다.")
        kind_text = _flat_value(row, "선택구분", where)
        if kind_text not in _FLAT_TO_KIND:
            _fail("FLAT_ROW", f"{where}: 선택구분 「{kind_text}」은 비움·스킬·행 중 하나여야 합니다.")
        kind = _FLAT_TO_KIND[kind_text]
        group = _flat_value(row, "선택묶음", where) or None
        source_kind = _flat_value(row, "구성요소출처", where)
        if source_kind not in COMPONENT_SOURCES:
            _fail("FLAT_ROW", f"{where}: 구성요소출처 「{source_kind}」은 {', '.join(COMPONENT_SOURCES)} 중 하나여야 합니다.")
        row_text = _flat_value(row, "원본행", where)
        if row_text and not row_text.isdigit():
            _fail("FLAT_ROW", f"{where}: 원본행 「{row_text}」은 숫자여야 합니다.")

        if field_name != last_field:
            if field_name in field_by_name:
                _fail("FLAT_ROW", f"{where}: 기술분야 「{field_name}」의 행이 떨어져 있습니다. 분야별로 연속해서 두세요.")
            field_by_name[field_name] = {"field": field_name, "skills": [], "choice": None, "_kind": None, "_group": None}
            fields.append(field_by_name[field_name])
            last_field, last_skill = field_name, None
        field = field_by_name[field_name]
        if skill_name != last_skill:
            if any(skill["name"] == skill_name for skill in field["skills"]):
                _fail("FLAT_ROW", f"{where}: 핵심스킬 「{skill_name}」의 행이 떨어져 있습니다. 스킬별로 연속해서 두세요.")
            field["skills"].append({"name": skill_name, "optional": kind is not None, "group": group, "components": [], "_kind": kind})
            last_skill = skill_name
        skill = field["skills"][-1]
        if skill["_kind"] != kind or skill["group"] != group:
            _fail("FLAT_ROW", f"{where}: 핵심스킬 「{skill_name}」의 선택구분·선택묶음이 같은 스킬의 다른 행과 다릅니다.")
        skill["components"].append(_component(component_name, _flat_value(row, "구성요소부연", where),
                                              _flat_value(row, "세부설명", where), source_kind,
                                              int(row_text) if row_text else None, _flat_value(row, "구성요소표시명", where)))

    if len(fields) != FIELD_COUNT:
        _fail("FLAT_ROW", f"평탄 행에 기술분야가 {len(fields)}개 있습니다({FIELD_COUNT}개여야 합니다).")
    for field in fields:
        options = [skill for skill in field["skills"] if skill["optional"]]
        kinds = {skill["_kind"] for skill in options}
        if options:
            if len(kinds) != 1 or len(options) < 2:
                _fail("FLAT_ROW", f"기술분야 「{field['field']}」의 택1 옵션은 같은 선택구분의 스킬 2개 이상이어야 합니다.")
            kind = kinds.pop()
            group = {skill["group"] for skill in options}
            if kind == "row":
                if len(group) != 1 or None in group:
                    _fail("FLAT_ROW", f"기술분야 「{field['field']}」의 행 단위 택1 옵션은 같은 선택묶음 이름이 필요합니다.")
                if any(len(skill["components"]) != 1 for skill in options):
                    _fail("FLAT_ROW", f"기술분야 「{field['field']}」의 행 단위 택1 옵션은 구성요소가 1개여야 합니다.")
            elif group != {None}:
                _fail("FLAT_ROW", f"기술분야 「{field['field']}」의 스킬 단위 택1 옵션에는 선택묶음이 없어야 합니다.")
            field["choice"] = {
                "kind": kind, "group": next(iter(group)) if kind == "row" else None,
                "options": [skill["name"] for skill in options],
            }
        field.pop("_kind")
        field.pop("_group")
        for skill in field["skills"]:
            skill.pop("_kind")

    return {
        "schemaVersion": SCHEMA_VERSION,
        "source": source,
        "fields": fields,
        "standardFields": _resolve_standard_fields(fields),
        "overview": [],
        "warnings": [],
    }
