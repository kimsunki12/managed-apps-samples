"""성장경로 카드 문구 엑셀 → src/data/growthPaths.json 변환.

결과지 03② 「유관 기술분야로도 이렇게 넓혀 갈 수 있습니다」 카드 문구를 앱(TS)이 읽는 JSON으로 바꾼다.
분야마다 Path A/B 중 1~2개이고(카드 1개 분야는 J114, 결과지 03②의 왼쪽 칸에 같은 크기로 1장) 개인 결과와 무관한 고정 문구다. 엑셀 한 행이 카드 한 장이다.
카드를 빼려면 그 행을 지운다. 행은 두고 내용 칸(목표 기술분야명·부제·설명·예시·맞닿은 점)만 모두 비운 행도 카드를 뺀 것으로 보고 [알림]으로 알린다
(일부만 빈 행은 지금처럼 실패). 그래서 분야에 카드가 하나도 안 남으면 실패한다.
원본은 Contoso 「기술인증제_성장경로_카드문구집_v7.3_전문가반영.xlsx」(12/1, v7.2는 11/3)의 「카드 문구」 시트(54행). 주요 업무 예시는 「주요 업무 예시 1」「… 2」「… 3」처럼
여러 열로 나뉘어 있어도 되고(머리글 끝 번호 순서. v7.3의 「… 3」은 맞닿은 점 열 뒤에 있다. 번호가 없으면 왼쪽부터), 한 칸에 줄바꿈으로 적어도 된다. No·키·영역 열은 읽지 않는다.
열 이름·표기 규칙은 docs/성장경로_입력형식.md, 검증 규칙(분야명·경로 수·글자 수 상한)은 src/domain/growthPathData.ts와 같다.
같은 엑셀로 다시 실행하면 결과가 바이트 단위로 같다(타임스탬프·절대 경로 없음).

JSON의 분야 값은 {"cards": [...]} 이고, 아직 Contoso 문구가 아닌 임시 문구 분야에는 "provisional": true가 붙는다.
엑셀에서 온 분야는 항상 Contoso 문구라 provisional 없이 쓴다. 기본(교체) 모드는 엑셀에 없는 임시 문구 분야를 현재 JSON에서 남기고
(엑셀이 덮어쓰기 전까지 임시 문구가 사라지지 않게), 엑셀에 없는 확정 분야는 뺀다. --merge는 확정 분야도 남긴다.

사용법:
  python backend/build_growth_paths.py "<성장경로 카드 문구 엑셀 경로>"
  python backend/build_growth_paths.py "<경로>" --sheet "카드 문구"
  python backend/build_growth_paths.py "<경로>" --merge     # 엑셀에 없는 분야는 확정·임시 모두 현재 JSON의 것을 남긴다
  python backend/build_growth_paths.py "<경로>" --check     # 쓰지 않고 현재 JSON과 같은지만 확인(같은 규칙으로 비교)
  python backend/build_growth_paths.py --status             # 엑셀 없이 현재 JSON의 Contoso 문구·임시 문구·데이터 없음 현황만 본다
"""
import argparse
import json
import re
import sys
from pathlib import Path
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT = ROOT / "src" / "data" / "growthPaths.json"
SCHEMA_VERSION = 3

# src/domain/fields.ts의 표준 기술분야명(결과지 상단·02 태그에 쓰는 27개)과 같은 이름·순서. 테스트가 TS와 같은지 확인한다
STANDARD_FIELDS = (
    "SW(WEB)", "SW(APP)", "SW(BA)", "PM",
    "ERP(FI)", "ERP(CO)", "ERP(MM)", "ERP(SD)", "ERP(PP)",
    "Security(네트워크/클라우드)", "Security(보안진단/침투테스트)", "Security(PC/서버/내부정보)", "Security(개인정보/컴플라이언스)",
    "QA", "TA", "AA", "DBA(Oracle)", "DBA(MSSQL)", "DA",
    "AI(언어)", "AI(비전)", "AI(MLOps)", "DS", "DE", "Infra", "Cloud", "N/W",
)
PATH_LETTERS = ("A", "B")
# 카드에 그리는 내용 칸. 모두 빈 행은 카드를 뺀 행이다(J114). 배지·배지 종류는 남아 있어도 된다
CONTENT_COLUMNS = ("title", "subtitle", "description", "examples", "reason")
# v7.3에서 2 → 3 (J111, 새 열 「주요 업무 예시 3」)
MAX_EXAMPLES = 3
# src/domain/growthPathData.ts의 TEXT_LIMITS와 같은 값. 강조 표기(**)를 뺀 글자 수 기준
TEXT_LIMITS = {"badge": 24, "title": 50, "subtitle": 30, "description": 200, "example": 50, "reason": 150}

# 열 머리글 별칭. 괄호 설명과 공백·기호를 뺀 뒤 소문자로 비교한다(예: "Path(A/B)" → "path", "주요 업무 예시 1" → "주요업무예시1").
# 별칭에 없으면 끝의 숫자를 떼고 한 번 더 찾는다. 주요 업무 예시만 여러 열을 받고, 머리글 끝 번호 순서로 잇는다(번호가 없는 열은 왼쪽부터)
COLUMN_ALIASES = {
    "field": ("출발기술분야", "분야", "기술분야", "표준분야", "표준분야명", "field"),
    "path": ("path", "경로", "패스"),
    "badge": ("배지", "뱃지", "badge"),
    "badgeTone": ("배지종류", "배지색", "뱃지종류", "badgetone"),
    "title": ("목표기술분야명", "목표기술분야", "제목", "카드제목", "title"),
    "subtitle": ("부제", "부제목", "역할명", "subtitle"),
    "description": ("기술분야설명", "설명", "description"),
    "examples": ("주요업무예시", "업무예시", "예시", "examples"),
    "reason": ("지금의경험과맞닿은점", "맞닿은점", "reason"),
}
COLUMN_LABELS = {
    "field": "출발 기술분야", "path": "Path", "badge": "배지", "badgeTone": "배지 종류", "title": "목표 기술분야명",
    "subtitle": "부제", "description": "기술분야 설명", "examples": "주요 업무 예시", "reason": "지금의 경험과 맞닿은 점",
}
MULTI_COLUMNS = ("examples",)
# 카드 문구집의 관리용 열. 읽지 않고 「무시한 열」에도 적지 않는다
SILENT_HEADERS = ("no", "번호", "키", "영역")
REQUIRED_COLUMNS = ("field", "path", "title", "description", "examples", "reason")
HEADER_SEARCH_ROWS = 10

EMPHASIS = re.compile(r"\*{2,}")
BULLET = re.compile(r"^\s*(?:[•●○▪■□◦·]\s*|[-–—*]\s+)")
# 가운뎃점 변형(ㆍ ・ ∙ ‧ ⋅)은 시안과 같은 ·(U+00B7)로 통일한다
MIDDLE_DOTS = "\u318d\u30fb\u2219\u2027\u22c5"


class GrowthPathError(Exception):
    """엑셀을 못 읽었거나 규칙에 어긋난다. problems에 고칠 곳을 줄마다 담는다."""

    def __init__(self, problems):
        super().__init__("; ".join(problems))
        self.problems = list(problems)


def _header_key(text):
    text = re.sub(r"[(（][^)）]*[)）]", "", text)
    return re.sub(r"[\s_\-/·.:]+", "", text).lower()


def _squash(text):
    return re.sub(r"\s+", "", text.replace("（", "(").replace("）", ")")).lower()


COLUMN_BY_HEADER = {_header_key(alias): key for key, aliases in COLUMN_ALIASES.items() for alias in aliases}
STANDARD_BY_KEY = {_squash(name): name for name in STANDARD_FIELDS}


def _cell_text(value):
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        value = int(value)
    text = str(value).replace("\r\n", "\n").replace("\r", "\n").replace("\xa0", " ").replace("\u200b", "")
    for dot in MIDDLE_DOTS:
        text = text.replace(dot, "·")
    return text.strip()


def _lines(text):
    return [line.strip() for line in text.split("\n") if line.strip()]


def _one_line(text):
    return " ".join(_lines(EMPHASIS.sub("", text)))


def _read_rows(worksheet):
    """병합 셀은 왼쪽 위 값을 병합 범위 전체에 채워 (행 번호, 값 목록)으로 돌려준다."""
    grid = {}
    for row in worksheet.iter_rows():
        for cell in row:
            if cell.value is not None:
                grid[(cell.row, cell.column)] = cell.value
    for merged in worksheet.merged_cells.ranges:
        top_left = grid.get((merged.min_row, merged.min_col))
        if top_left is None:
            continue
        for r in range(merged.min_row, merged.max_row + 1):
            for c in range(merged.min_col, merged.max_col + 1):
                grid.setdefault((r, c), top_left)
    if not grid:
        return []
    last_row = max(r for r, _ in grid)
    last_col = max(c for _, c in grid)
    return [(r, [grid.get((r, c)) for c in range(1, last_col + 1)]) for r in range(1, last_row + 1)]


def _scan_header(rows):
    """머리글 행을 찾는다. 필수 열이 다 있는 첫 행을 돌려주고, 없으면 가장 비슷한 행으로 부족한 열을 알려 준다."""
    best = None
    for index, (_, cells) in enumerate(rows[:HEADER_SEARCH_ROWS]):
        columns, ignored, numbers = {}, [], {}
        for column, value in enumerate(cells):
            text = _cell_text(value)
            if not text:
                continue
            header = _header_key(text)
            number = re.search(r"\d+$", header)
            key = COLUMN_BY_HEADER.get(header) or COLUMN_BY_HEADER.get(re.sub(r"\d+$", "", header))
            if key in MULTI_COLUMNS:
                columns.setdefault(key, []).append(column)
                numbers[column] = int(number.group()) if number else 0
            elif key and key not in columns:
                columns[key] = [column]
            elif header not in SILENT_HEADERS:
                ignored.append(text)
        for key in MULTI_COLUMNS:
            if key in columns:
                columns[key].sort(key=lambda column: (numbers[column], column))
        complete = all(name in columns for name in REQUIRED_COLUMNS)
        if complete:
            return index, columns, ignored, True
        if best is None or len(columns) > len(best[1]):
            best = (index, columns, ignored, False)
    return best


def load_cards(source, sheet=None):
    """엑셀에서 카드 행을 읽는다. (행 목록, 무시한 열 이름, 시트 이름)을 돌려준다. source는 경로 또는 파일 객체."""
    try:
        workbook = load_workbook(source, data_only=True)
    except (OSError, ValueError, BadZipFile, InvalidFileException) as error:
        raise GrowthPathError([f"엑셀(.xlsx)을 열 수 없습니다: {error}"]) from error
    if sheet is not None and sheet not in workbook.sheetnames:
        raise GrowthPathError([f"시트 「{sheet}」가 없습니다 (있는 시트: {', '.join(workbook.sheetnames)})"])
    sheets = [workbook[sheet]] if sheet is not None else workbook.worksheets
    problems = []
    for worksheet in sheets:
        rows = _read_rows(worksheet)
        found = _scan_header(rows)
        if found is None:
            problems.append(f"시트 「{worksheet.title}」가 비어 있습니다")
            continue
        index, columns, ignored, complete = found
        if not complete:
            missing = ", ".join(COLUMN_LABELS[name] for name in REQUIRED_COLUMNS if name not in columns)
            problems.append(f"시트 「{worksheet.title}」에서 필수 열을 찾지 못했습니다: {missing} (머리글은 첫 {HEADER_SEARCH_ROWS}행 안에 있어야 합니다)")
            continue
        cards, last_field = [], ""
        for number, cells in rows[index + 1:]:
            card = {
                name: "\n".join(text for text in (_cell_text(cells[c]) if c < len(cells) else "" for c in indexes) if text)
                for name, indexes in columns.items()
            }
            if card.get("field"):
                last_field = card["field"]
            # 분야만 적힌 행은 건너뛰고, 분야 칸이 빈 카드 행은 바로 위 분야를 이어받는다(병합 셀과 같은 효과)
            if not any(card.get(name) for name in COLUMN_ALIASES if name != "field"):
                continue
            card["field"] = card.get("field") or last_field
            cards.append({"row": number, **{name: card.get(name, "") for name in COLUMN_ALIASES}})
        return cards, ignored, worksheet.title
    raise GrowthPathError(problems or ["엑셀에 읽을 시트가 없습니다"])


def _path_letter(text):
    match = re.fullmatch(r"(?:path|경로)?([ab12])", re.sub(r"[\s_\-]+", "", text).lower())
    if not match:
        return None
    return {"1": "A", "2": "B"}.get(match.group(1), match.group(1).upper())


def _entry(card, letter, where, problems):
    """카드 한 장을 JSON 칸으로 바꾼다. 규칙에 어긋나면 problems에 담고 None을 돌려준다."""
    own = []

    def check(label, size, limit):
        if size > limit:
            own.append(f"{where}: {label} {size}자 (최대 {limit}자)")

    title = _one_line(card["title"])
    reason = _one_line(card["reason"])
    for label, text in (("목표 기술분야명", title), ("지금의 경험과 맞닿은 점", reason)):
        if not text:
            own.append(f"{where}: {label}이(가) 비어 있습니다")
    check("목표 기술분야명", len(title), TEXT_LIMITS["title"])
    check("지금의 경험과 맞닿은 점", len(reason), TEXT_LIMITS["reason"])

    description_lines = _lines(card["description"])
    if not description_lines:
        own.append(f"{where}: 기술분야 설명이 비어 있습니다")
    check("기술분야 설명", sum(len(EMPHASIS.sub("", line)) for line in description_lines), TEXT_LIMITS["description"])

    examples = [BULLET.sub("", EMPHASIS.sub("", line)).strip() for line in _lines(card["examples"])]
    examples = [example for example in examples if example]
    if not 1 <= len(examples) <= MAX_EXAMPLES:
        own.append(f"{where}: 주요 업무 예시는 1~{MAX_EXAMPLES}개여야 합니다 (현재 {len(examples)}개)")
    for example in examples:
        check("주요 업무 예시", len(example), TEXT_LIMITS["example"])

    badge, subtitle = _one_line(card["badge"]), _one_line(card["subtitle"])
    check("배지", len(badge), TEXT_LIMITS["badge"])
    check("부제", len(subtitle), TEXT_LIMITS["subtitle"])

    tone_text = card["badgeTone"].strip().lower()
    if not tone_text:
        # 「같은 기술분야 · 연관 영역」(v7) / 「동일 기술분야 내 연관 모듈」(v6)
        tone = "same" if "동일" in badge or "같은" in badge else "related"
    elif tone_text in ("same", "동일"):
        tone = "same"
    elif tone_text in ("related", "연관"):
        tone = "related"
    else:
        tone = "related"
        own.append(f"{where}: 배지 종류는 same(동일) 또는 related(연관)여야 합니다 「{card['badgeTone']}」")

    problems.extend(own)
    if own:
        return None
    entry = {"path": letter}
    if badge:
        entry["badge"] = badge
    if tone == "same":
        entry["badgeTone"] = "same"
    entry["title"] = title
    if subtitle:
        entry["subtitle"] = subtitle
    entry["description"] = "\n".join(description_lines)
    entry["examples"] = examples
    entry["reason"] = reason
    return entry


def build_catalog(cards, source_name, notes=None):
    """카드 행 → growthPaths.json 내용. 규칙에 어긋나는 곳이 하나라도 있으면 GrowthPathError.
    내용 칸이 모두 빈 행은 카드에서 빼고 그 사실을 notes(목록을 주면)에 담는다."""
    problems = []
    grouped, blank = {}, {}
    for card in cards:
        row = card["row"]
        if not card["field"]:
            problems.append(f"{row}행: 분야가 비어 있습니다")
            continue
        field = STANDARD_BY_KEY.get(_squash(card["field"]))
        if field is None:
            problems.append(f"{row}행: 표준 기술분야명이 아닙니다 「{card['field']}」")
            continue
        letter = _path_letter(card["path"])
        if not any(card[name].strip() for name in CONTENT_COLUMNS):
            blank.setdefault(field, []).append(row)
            label = f"Path {letter}" if letter else f"Path 「{card['path']}」" if card["path"].strip() else "Path 칸 빔"
            if notes is not None:
                notes.append(f"{row}행 {field} {label}: 내용 칸이 모두 비어 있어 카드에서 뺐습니다")
            continue
        if letter is None:
            problems.append(f"{row}행 {field}: Path는 {', '.join(PATH_LETTERS)} 중 하나여야 합니다 「{card['path']}」")
            grouped.setdefault(field, []).append((row, None, None))
            continue
        entry = _entry(card, letter, f"{row}행 {field} Path {letter}", problems)
        grouped.setdefault(field, []).append((row, letter, entry))
    for field in [*grouped, *(name for name in blank if name not in grouped)]:
        items = grouped.get(field, [])
        if not 1 <= len(items) <= len(PATH_LETTERS):
            rows = ", ".join(f"{row}행" for row, _, _ in items) or f"내용 칸이 모두 빈 {', '.join(f'{row}행' for row in blank[field])}만 있습니다"
            problems.append(f"{field}: 경로는 1~{len(PATH_LETTERS)}개(Path {'/'.join(PATH_LETTERS)} 중 하나씩)여야 합니다 (현재 {len(items)}개: {rows})")
        for letter in PATH_LETTERS:
            rows = [row for row, found, _ in items if found == letter]
            if len(rows) > 1:
                problems.append(f"{field}: Path {letter}가 두 번 이상 있습니다 ({', '.join(str(row) + '행' for row in rows)})")
    if problems:
        raise GrowthPathError(problems)
    fields = {
        field: {"cards": [entry for letter in PATH_LETTERS for _, found, entry in grouped[field] if found == letter]}
        for field in STANDARD_FIELDS if field in grouped
    }
    return {"version": SCHEMA_VERSION, "source": f"{source_name} (backend/build_growth_paths.py)", "fields": fields}


def render(catalog):
    """UTF-8 바이트(줄바꿈은 항상 LF)."""
    return (json.dumps(catalog, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def convert(source, sheet=None, notes=None):
    """엑셀 → (growthPaths.json 내용, 무시한 열, 시트 이름). notes(목록)를 주면 카드에서 뺀 빈 행 알림을 담는다."""
    cards, ignored, sheet_name = load_cards(source, sheet)
    if not cards:
        raise GrowthPathError([f"시트 「{sheet_name}」에 카드 행이 없습니다"])
    name = Path(source).name if isinstance(source, (str, Path)) else "(메모리)"
    return build_catalog(cards, name, notes), ignored, sheet_name


def _current_fields(data):
    """현재 JSON의 fields → {분야: {"provisional": true, "cards": [...]} 또는 {"cards": [...]}}. 예전 배열 형식은 확정 문구로 읽는다."""
    raw = data.get("fields") if isinstance(data, dict) else None
    if not isinstance(raw, dict):
        raise ValueError("fields 객체가 없습니다")
    fields = {}
    for field, value in raw.items():
        if isinstance(value, list):
            fields[field] = {"cards": value}
        elif isinstance(value, dict) and isinstance(value.get("cards"), list) and value.get("provisional", True) is True:
            fields[field] = {"provisional": True, "cards": value["cards"]} if "provisional" in value else {"cards": value["cards"]}
        else:
            raise ValueError(f"{field}: 분야 값은 cards 배열을 가진 객체여야 하고 provisional은 true일 때만 적습니다")
    return fields


def read_current(path, consequence):
    """현재 출력 JSON의 분야별 내용. 파일이 없으면 None, 읽을 수 없으면 GrowthPathError(consequence: 그래서 못 하는 일)."""
    if not path.is_file():
        return None
    try:
        return _current_fields(json.loads(path.read_text(encoding="utf-8")))
    except (OSError, ValueError) as error:
        raise GrowthPathError([f"{path.name}을(를) 읽을 수 없어 {consequence}: {error}"]) from error


def combine(catalog, current, merge, source_name):
    """엑셀(Contoso 문구)에 현재 JSON의 분야를 더한다. 엑셀에 있는 분야는 항상 엑셀 내용이고 임시 표시가 없다.
    엑셀에 없는 분야는 교체(기본)에서는 임시 문구만, 병합(merge)에서는 확정 문구도 현재 JSON에서 남긴다."""
    kept = {
        field: value for field, value in (current or {}).items()
        if field not in catalog["fields"] and (merge or value.get("provisional"))
    }
    if current is None or not (merge or kept):
        return catalog
    merged = {**kept, **catalog["fields"]}
    fields = {field: merged[field] for field in STANDARD_FIELDS if field in merged}
    fields.update({field: value for field, value in merged.items() if field not in fields})
    note = "기존 JSON에 병합" if merge else "기존 JSON의 임시 문구 유지"
    return {**catalog, "source": f"{source_name} (backend/build_growth_paths.py, {note})", "fields": fields}


def status_lines(fields):
    """분야별 현황. 표준 분야 27개가 Contoso 문구·임시 문구·데이터 없음으로 나뉜다. 카드가 1장인 분야는 따로 적는다(J114)."""
    provisional = [field for field in STANDARD_FIELDS if fields.get(field, {}).get("provisional")]
    confirmed = [field for field in STANDARD_FIELDS if field in fields and field not in provisional]
    missing = [field for field in STANDARD_FIELDS if field not in fields]
    listed = f"({', '.join(provisional)})" if provisional else ""
    lines = [f"Contoso 문구 {len(confirmed)}개 분야 · 임시 문구 {len(provisional)}개 분야{listed} · 데이터 없음 {len(missing)}개"]
    if missing:
        lines.append(f"성장경로 데이터 없음 {len(missing)}개 분야(결과지 03②를 그리지 않음): {', '.join(missing)}")
    single = [
        f"{field}(Path {cards[0].get('path', '?') if isinstance(cards[0], dict) else '?'})"
        for field in STANDARD_FIELDS for cards in [fields.get(field, {}).get("cards", [])] if len(cards) == 1
    ]
    if single:
        lines.append(f"카드 1장 분야 {len(single)}개(결과지 03②에 카드 1장, 왼쪽 칸): {', '.join(single)}")
    return lines


def changed_fields(fields, current):
    """현재 JSON과 비교해 결과지 03②에 그리는 카드가 달라진 분야(새로 생기거나 빠진 분야 포함, 표준 분야 순서). 임시 표시·source는 보지 않는다."""
    names = [*STANDARD_FIELDS, *(name for name in [*fields, *current] if name not in STANDARD_FIELDS)]
    return [name for name in dict.fromkeys(names) if fields.get(name, {}).get("cards") != current.get(name, {}).get("cards")]


def summarize(catalog, read_fields, ignored, sheet_name, notes=(), current=None):
    lines = [f"시트 「{sheet_name}」 → 엑셀 분야 {read_fields}개 (분야마다 Path {'/'.join(PATH_LETTERS)} 중 1~{len(PATH_LETTERS)}개)", *status_lines(catalog["fields"])]
    if ignored:
        lines.append(f"알아보지 못해 무시한 열: {', '.join(ignored)}")
    lines.extend(f"[알림] {note}" for note in notes)
    if current is not None:
        changed = changed_fields(catalog["fields"], current)
        if changed:
            # 앱은 카드가 v19 결과지와 다른 분야 응시자의 PDF만 낡은 것으로 본다(src/data/reportPdfPolicy.ts GROWTH_PATH_PDF_BASELINE)
            lines.append(f"지금 JSON과 카드가 달라진 분야 {len(changed)}개: {', '.join(changed)} — 배포하면 이 분야 응시자의 결과지 PDF만 다시 만듭니다")
        else:
            lines.append("지금 JSON과 카드가 달라진 분야 없음")
    return lines


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        if hasattr(stream, "reconfigure"):
            stream.reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("source", type=Path, nargs="?", help="성장경로 카드 문구 xlsx 경로(원본은 저장소에 복사하지 않는다). --status에서는 쓰지 않는다")
    parser.add_argument("--sheet", help="읽을 시트 이름(기본: 필수 열 머리글이 있는 첫 시트)")
    parser.add_argument("--output", type=Path, default=DEFAULT_OUTPUT, help="출력 JSON 경로(기본: src/data/growthPaths.json)")
    parser.add_argument("--merge", action="store_true", help="엑셀에 없는 분야는 확정·임시 문구 모두 현재 출력 JSON의 것을 남긴다(기본: 엑셀 분야 + 엑셀에 없는 임시 문구 분야만)")
    parser.add_argument("--check", action="store_true", help="파일을 쓰지 않고 현재 출력 JSON이 원본에서 만든 결과(같은 규칙)와 같은지만 확인")
    parser.add_argument("--status", action="store_true", help="엑셀 없이 현재 출력 JSON의 Contoso 문구·임시 문구·데이터 없음 현황만 본다")
    args = parser.parse_args(argv)
    try:
        if args.status:
            if args.source or args.merge or args.check or args.sheet:
                raise GrowthPathError(["--status는 엑셀 경로·--sheet·--merge·--check 없이 혼자 씁니다"])
            if not args.output.is_file():
                raise GrowthPathError([f"{args.output.name}을(를) 찾을 수 없습니다"])
            for line in status_lines(read_current(args.output, "현황을 알 수 없습니다")):
                print(line)
            return 0
        if args.source is None:
            raise GrowthPathError(["엑셀 경로가 필요합니다 (엑셀 없이 현황만 보려면 --status)"])
        notes = []
        catalog, ignored, sheet_name = convert(args.source, args.sheet, notes)
        read_fields = len(catalog["fields"])
        current = read_current(args.output, "병합하지 못합니다" if args.merge else "임시 문구 분야를 유지하지 못합니다")
        catalog = combine(catalog, current, args.merge, args.source.name)
    except GrowthPathError as error:
        print(f"[실패] {len(error.problems)}건", file=sys.stderr)
        for problem in error.problems:
            print(f"  - {problem}", file=sys.stderr)
        return 2
    content = render(catalog)
    for line in summarize(catalog, read_fields, ignored, sheet_name, notes, current):
        print(line)
    if args.check:
        # Windows 체크아웃(autocrlf)의 CRLF도 같은 내용으로 본다
        current_bytes = args.output.read_bytes().replace(b"\r\n", b"\n") if args.output.is_file() else None
        if current_bytes != content:
            print(f"[불일치] {args.output.name}이(가) 원본에서 만든 결과와 다릅니다. 다시 만드세요.", file=sys.stderr)
            return 1
        print(f"[일치] {args.output.name}")
        return 0
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_bytes(content)
    print(f"[완료] {args.output.name} {len(content)}바이트")
    return 0


if __name__ == "__main__":
    sys.exit(main())
