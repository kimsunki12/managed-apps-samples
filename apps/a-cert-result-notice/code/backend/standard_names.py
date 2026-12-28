"""Contoso 표준 이름(기술분야 · Monito 결과 파일 · 문항 Word 코드)의 파이썬 거울.

앱(src/domain/fields.ts, src/domain/sourceBoard.ts)이 쓰는 표와 분류 규칙을 같은 값으로 한 곳에 둔다.
변환기(convert_real_inputs.py)와 모의 자료 생성기(generate_standard_mock_inputs.py)가 함께 쓴다.
같은 표가 앱과 여기, 두 곳에 있으므로 고칠 때는 둘을 같이 고친다.
test_standard_names.py가 표를 앱 소스와 글자 단위로 맞춰 보고, node가 있으면 앱의 classify와 판정까지 맞춰 본다.

Monito 결과 파일 이름은 「{연도} 기술인증제 {표준 이름}_quiz_and_essay_results」 규칙을 따른다(Contoso 11/3 회신,
실제 결과 55세트로 확인). 앱과 마찬가지로 이름만 보고 분야를 짐작해 넣지 않는다.
이 모듈은 파이썬 3.9에서도 읽히는 문법만 쓴다.
"""
import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache

# src/domain/fields.ts STD_FIELDS: (표준 이름, 사내 공지 기술분야)
STD_FIELDS = (
    ("SW(WEB)", "SW"), ("SW(APP)", "SW"), ("SW(BA)", "SW"),
    ("PM", "PM"),
    ("ERP(FI)", "ERP"), ("ERP(CO)", "ERP"), ("ERP(MM)", "ERP"), ("ERP(SD)", "ERP"), ("ERP(PP)", "ERP"),
    ("Security(네트워크/클라우드)", "Security"), ("Security(보안진단/침투테스트)", "Security"),
    ("Security(PC/서버/내부정보)", "Security"), ("Security(개인정보/컴플라이언스)", "Security"),
    ("QA", "QA"), ("TA", "TA"), ("AA", "AA"),
    ("DBA(Oracle)", "DB"), ("DBA(MSSQL)", "DB"),
    ("DA", "DA"),
    ("AI(언어)", "AI"), ("AI(비전)", "AI"), ("AI(MLOps)", "AI"),
    ("DS", "DS"), ("DE", "DE"), ("Infra", "Infra"),
    ("Cloud", "Cloud"), ("N/W", "N/W"),
)
NOTICE_OF = dict(STD_FIELDS)

# src/domain/sourceBoard.ts RESULT_FILES: 표준 이름 → 결과 파일 이름(차수 목록). 글자 그대로가 규칙이다
# (마침표 · 공백 · 밑줄 · SECU 약어 · 차수 번호 없음까지). Contoso가 2026-11-03에 보낸 Monito 결과 55세트 그대로다.
# 예외: AA는 차수가 없어 1차수로, DS_온라인은 1차수로 본다. 문자열이면 Contoso 목록에 파일 이름이 아직 없는 분야다(지금은 없음)
RESULT_FILES = {
    "SW(WEB)": ("SW(WEB)_1차수", "SW(WEB)_2차수", "SW(WEB)_3차수", "SW(WEB)_4차수", "SW(WEB)_5차수"), "SW(APP)": ("SW(APP)_1차수",),
    "SW(BA)": ("SW(BA)_1차수", "SW(BA)_1차수 온라인", "SW(BA)_2차수", "SW(BA)_2차수_온라인"),
    "PM": ("PM_1차수", "PM_1차수_온라인", "PM_2차수", "PM_2차수_온라인"),
    "ERP(FI)": ("ERP(FI)_1차수", "ERP(FI)_2차수"), "ERP(CO)": ("ERP(CO)_1차수", "ERP(CO)_2차수"),
    "ERP(MM)": ("ERP(MM)_1차수", "ERP(MM)_2차수"), "ERP(SD)": ("ERP(SD)_1차수", "ERP(SD)_2차수", "ERP(SD)_2차수_온라인"),
    "ERP(PP)": ("ERP(PP)_2차수", "ERP(PP)_2차수_온라인"),
    "Security(네트워크/클라우드)": ("SECU(네트워크클라우드)_2차수",), "Security(보안진단/침투테스트)": ("SECU(보안진단침투테스트)_2차수",),
    "Security(PC/서버/내부정보)": ("SECU(PC서버내부정보)_1차수", "SECU(PC서버내부정보)_2차수"),
    "Security(개인정보/컴플라이언스)": ("SECU(개인정보컴플라이언스)_1차수",),
    "QA": ("QA_2차수",), "TA": ("TA_1차수", "TA_2차수", "TA_2차수_온라인"), "AA": ("AA",),
    "DBA(Oracle)": ("DBA(Oracle)_1차수", "DBA(Oracle)_2차수"), "DBA(MSSQL)": ("DBA(MSSQL)_1차수", "DBA(MSSQL)_2차수"), "DA": ("DA_1차수",),
    "AI(언어)": ("AI(언어)_1차수.", "AI(언어)_1차수_온라인"), "AI(비전)": ("AI(비전)_1차수.",), "AI(MLOps)": ("AI(MLOps)_1차수.",),
    "DS": ("DS_1차수", "DS_온라인"), "DE": ("DE_1차수", "DE_2차수"),
    "Infra": ("Infra_1차수", "Infra_2차수"), "Cloud": ("Cloud_2차수", "Cloud_2차수_온라인", "Cloud_2차수_온라인_별도응시"),
    "N/W": ("NW_1차수", "NW_2차수"),
}
# 따로 차수를 만들지 않고 다른 결과 파일에 행을 덧붙여 한 차수로 처리하는 결과 파일 이름 → 합칠 결과 파일 이름.
# 가정(Contoso 확인 전): 「Cloud_2차수_온라인_별도응시」는 Cloud 2차수 온라인과 같은 차수로 합친다. 긴 이름부터 맞추므로 짧은 이름이 가져가지 않는다
MERGED_BASES = {"Cloud_2차수_온라인_별도응시": "Cloud_2차수_온라인"}
# src/domain/sourceBoard.ts WORD_CODES: 문항 Word(CONTOSO_<코드>_Set01…) 파일 이름의 코드. 매핑 통합문서의 시트 이름과 같다
WORD_CODES = {
    "SW(WEB)": "SWE(WEB)", "SW(APP)": "SWE(APP)", "SW(BA)": "BA", "PM": "PM",
    "ERP(FI)": "ERP(FI)", "ERP(CO)": "ERP(CO)", "ERP(MM)": "ERP(MM)", "ERP(SD)": "ERP(SD)", "ERP(PP)": "ERP(PP)",
    "Security(네트워크/클라우드)": "SEC(네트워크클라우드)", "Security(보안진단/침투테스트)": "SEC(보안진단침투테스트)",
    "Security(PC/서버/내부정보)": "SEC(PC서버내부정보)", "Security(개인정보/컴플라이언스)": "SEC(개인정보)",
    "QA": "QA", "TA": "TA", "AA": "AA", "DBA(Oracle)": "DBA(Oracle)", "DBA(MSSQL)": "DBA(MSSQL)", "DA": "DA",
    "AI(언어)": "AI(언어)", "AI(비전)": "AI(비전)", "AI(MLOps)": "AI(MLOps)", "DS": "DS", "DE": "DE",
    "Infra": "Infra", "Cloud": "Cloud", "N/W": "N-W",
}
# 예전 · 다른 표기의 Word · 매핑 시트 코드(받은 파일에 남아 있을 수 있다) → 표준 분야.
# J113: Contoso 12/2 문항파일 15종의 ERP Word 이름은 괄호 없이 「CONTOSO_ERPFI_Set01…」이다 (매핑 시트는 그대로 「ERP(FI)_Set01」)
LEGACY_WORD_CODES = {
    "SEC(PC서버)": "Security(PC/서버/내부정보)",
    "ERPFI": "ERP(FI)", "ERPCO": "ERP(CO)", "ERPMM": "ERP(MM)", "ERPSD": "ERP(SD)", "ERPPP": "ERP(PP)",
}
# src/domain/noticeScope.ts FIELD_CODE_SUFFIX와 같은 표: 회차 키 「연도-차수-분야」의 분야 조각(영문 대문자 · 숫자 · 밑줄). 키는 SharePoint 폴더 · OData 값에 그대로 들어가므로 한글 · 괄호를 쓰지 않는다
KEY_SLUG = {
    "SW(WEB)": "SW_WEB", "SW(APP)": "SW_APP", "SW(BA)": "SW_BA", "PM": "PM",
    "ERP(FI)": "ERP_FI", "ERP(CO)": "ERP_CO", "ERP(MM)": "ERP_MM", "ERP(SD)": "ERP_SD", "ERP(PP)": "ERP_PP",
    "Security(네트워크/클라우드)": "SEC_NETWORK", "Security(보안진단/침투테스트)": "SEC_PENTEST",
    "Security(PC/서버/내부정보)": "SEC_PCSERVER", "Security(개인정보/컴플라이언스)": "SEC_PRIVACY",
    "QA": "QA", "TA": "TA", "AA": "AA",
    "DBA(Oracle)": "DBA_ORACLE", "DBA(MSSQL)": "DBA_MSSQL", "DA": "DA",
    "AI(언어)": "AI_LANGUAGE", "AI(비전)": "AI_VISION", "AI(MLOps)": "AI_MLOPS",
    "DS": "DS", "DE": "DE", "Infra": "INFRA", "Cloud": "CLOUD", "N/W": "NW",
}
ONLINE_KEY_SLUG = "_ON"
BATCH_KEY_PATTERN = re.compile(r"^([0-9]{4})-([1-5])(?:-([A-Z0-9]+(?:_[A-Z0-9]+)*))?\Z")
MONITO_SUFFIX = {"quiz": "_quiz_and_essay_results", "results": "_results", "links": "_result_links"}
MONITO_KINDS = ("quiz", "results", "links")
# J110(Contoso 고객 담당자 11/30): 메일의 개인 결과지 링크는 Monito 「_invitation_links」 파일에서 가져온다. 예전 「_result_links」도 계속 받는다.
# 같은 차수에 둘 다 있으면 invitation_links를 쓴다(convert_real_inputs.prefer_invitation_links)
INVITATION_LINKS_SUFFIX = "_invitation_links"
LINK_SUFFIXES = (INVITATION_LINKS_SUFFIX, MONITO_SUFFIX["links"])
MONITO_SUFFIXES = (MONITO_SUFFIX["quiz"], MONITO_SUFFIX["results"], *LINK_SUFFIXES)
# 앱이 맞춰 보는 순서(quiz → links → results). 종류마다 접미사가 달라 순서가 결과를 바꾸지는 않는다
CLASSIFY_ORDER = ("quiz", "links", "results")

PENDING_FIELDS = {field: note for field, note in RESULT_FILES.items() if isinstance(note, str)}
KNOWN_BASES = tuple(base for bases in RESULT_FILES.values() if not isinstance(bases, str) for base in bases)
KIND_LABEL = {"quiz": "문항별 점수(quiz_and_essay_results)", "results": "최종 점수(results)", "links": "정오답 링크(invitation_links · result_links)"}


def norm(value):
    """앱의 norm과 같다: 호환 정규화(NFKC) 뒤 공백을 하나로 줄이고 앞뒤를 자른다."""
    text = unicodedata.normalize("NFKC", value)
    return re.sub(r"[\s\ufeff]+", " ", text).strip()


def stem(name):
    """확장자를 뗀 파일 이름. 파일명 꼬리(_비식별 (1) 등)는 그대로 둔다."""
    return re.sub(r"\.[^.]+$", "", norm(name))


def monito_file_name(base, kind, year, tail=""):
    """표준 Monito 파일 이름: 「{연도} 기술인증제 {표준 이름}{접미사}{꼬리}.xlsx」."""
    return "{} 기술인증제 {}{}{}.xlsx".format(year, base, MONITO_SUFFIX[kind], tail)


def word_file_name(code, set_number, tail="", extension=".docx"):
    """문항 Word 파일 이름: 「CONTOSO_{코드}_Set{번호 두 자리}{꼬리}.docx」."""
    return "CONTOSO_{}_Set{:02d}{}{}".format(code, set_number, tail, extension)


# 모든 분야가 받는 차수(신청차수와 같은 범위). BATCH_KEY_PATTERN의 [1-5]와 같다
RESULT_ROUNDS = (1, 2, 3, 4, 5)


def _round_of_base(base):
    """결과 파일 이름의 (차수, 온라인 여부). 「_N차수」가 없으면 1차수(AA, DS_온라인)."""
    number = re.search(r"(\d+)차수", base)
    return (int(number.group(1)) if number else 1), "온라인" in base


# 분야의 결과 파일 이름 머리(파일 코드) = Contoso 목록 첫 이름의 「_」 앞(끝 마침표 뗌). 예: SECU(PC서버내부정보), NW, AA
FILE_CODE = {field: bases[0].split("_")[0].rstrip(".") for field, bases in RESULT_FILES.items() if not isinstance(bases, str)}


def _generic_names(code, round_number, online):
    """어느 분야든 받는 이름 꼴: 「코드_N차수」, 온라인은 「코드_N차수_온라인」과 「코드_N차수 온라인」(띄어쓰기) 둘 다."""
    head = "{}_{}차수".format(code, round_number)
    return [head + "_온라인", head + " 온라인"] if online else [head]


@dataclass(frozen=True)
class ResultName:
    """받는 결과 파일 이름 하나. name = 파일 이름에 들어가는 글자, base = 그 이름이 속한 차수의 대표 이름.
    listed = Contoso 11/03 목록에 있는 이름(그 밖은 「코드_N차수」 꼴로 만든 이름)."""
    field: str
    name: str
    base: str
    listed: bool


def _build_result_names():
    names = []
    for field, bases in RESULT_FILES.items():
        if isinstance(bases, str):
            continue
        covered = set()
        for base in bases:
            names.append(ResultName(field, base, base, True))
            if base not in MERGED_BASES:
                covered.add(_round_of_base(base))
        # 목록에 이미 있는 (차수, 온라인)은 목록 이름만 받는다(다른 철자는 지금처럼 「규칙 밖 이름」으로 남긴다)
        for round_number in RESULT_ROUNDS:
            for online in (False, True):
                if (round_number, online) in covered:
                    continue
                generic = _generic_names(FILE_CODE[field], round_number, online)
                names.extend(ResultName(field, name, generic[0], False) for name in generic)
    return tuple(names)


RESULT_NAMES = _build_result_names()


@lru_cache(maxsize=8)
def _monito_table(year):
    prefix = "{} 기술인증제 ".format(year)
    pairs = list(RESULT_NAMES)
    # 긴 이름부터 맞춰야 「PM_1차수」가 「PM_1차수_온라인」 파일을 가져가지 않는다 (같은 길이는 표 순서 그대로)
    pairs.sort(key=lambda item: -len(item.name))
    return tuple((kind, item.field, item.base, norm(prefix + item.name + suffix))
                 for kind in CLASSIFY_ORDER for suffix in (LINK_SUFFIXES if kind == "links" else (MONITO_SUFFIX[kind],)) for item in pairs)


def is_invitation_links(name):
    """링크 파일 가운데 「_invitation_links」 이름인지(같은 차수에 result_links가 함께 있으면 이쪽을 쓴다)."""
    return INVITATION_LINKS_SUFFIX in stem(name).lower()


def classify_monito(name, year):
    """Monito 결과 파일 이름이면 (종류, 분야, 표준 파일 이름), 아니면 None. 대소문자까지 앱과 똑같이 맞춘다."""
    text = stem(name)
    for kind, field, base, expected in _monito_table(year):
        if text.startswith(expected):
            return kind, field, base
    return None


_WORD_NAME = re.compile(r"^CONTOSO_(.+?)_Set(\d+)", re.IGNORECASE)
_FIELD_OF_CODE = {code.lower(): field for field, code in WORD_CODES.items()}
_FIELD_OF_CODE.update({code.lower(): field for code, field in LEGACY_WORD_CODES.items()})


def word_parts(name):
    """CONTOSO_<코드>_Set<번호> 모양이면 (코드 원문, 번호 글자). .docx가 아니어도 모양만 본다."""
    found = _WORD_NAME.match(stem(name))
    return (found.group(1), found.group(2)) if found else None


def classify_word(name):
    """문항 Word 파일이면 (분야, 코드, 번호 글자), 아니면 None. 코드는 대소문자를 가리지 않는다."""
    parts = word_parts(name)
    if not parts or not re.search(r"\.docx\Z", name, re.IGNORECASE):
        return None
    field = _FIELD_OF_CODE.get(parts[0].lower())
    return (field, parts[0], parts[1]) if field else None


def classify(name, year):
    """앱의 classify와 같은 판정: (종류, 분야, 표준 파일 이름) 또는 None. 인사 · 매핑은 분야 없이 종류만."""
    text = stem(name)
    if re.search("인사기본사항", text):
        return "hr", None, None
    if re.search(r"핵심스킬\s?매핑|문항별_핵심스킬", text):
        return "mapping", None, None
    found = classify_monito(name, year)
    if found:
        return found
    word = classify_word(name)
    return ("word", word[0], None) if word else None


@dataclass(frozen=True)
class Sitting:
    """한 번의 응시 단위 = 표준 결과 파일 이름 하나(분야 + 차수 + 온라인 여부).

    label은 사람이 읽는 이름이다. 1차수 오프라인은 분야 이름 그대로라 「PM」 · 「SW(BA)」로 보인다.
    slug는 출력 파일 · 폴더 이름에 쓴다.
    """
    label: str
    slug: str
    field: str
    base: str
    round: int
    online: bool
    word_code: str
    cert_field: str
    history: frozenset
    # Contoso 11/03 목록에 있는 차수인지(아니면 「코드_N차수」 꼴로 만든 차수). 목록 차수만 「결과 파일이 없어 건너뛴 표준 이름」으로 센다
    listed: bool = True


def _slug_text(text):
    return re.sub(r"_+", "_", re.sub(r"[^0-9A-Za-z가-힣._-]", "_", text)).strip("_")


def _history_pairs(field):
    """인사 파일의 (25년 기술분야, 25년 세부분야) 쌍. PM · SW(BA)만 실제 파일로 확인했고 나머지는 가정이다."""
    head, _, rest = field.partition("(")
    inner = rest[:-1] if rest.endswith(")") else ""
    return frozenset({(NOTICE_OF[field], inner), (head, inner)})


def _make_sitting(field, base, listed):
    round_number, online = _round_of_base(base)
    label = field + (" {}차수".format(round_number) if round_number != 1 else "") + (" 온라인" if online else "")
    slug = _slug_text(field) + ("_{}차수".format(round_number) if round_number != 1 else "") + ("_온라인" if online else "")
    return Sitting(label, slug, field, base, round_number, online, WORD_CODES[field], NOTICE_OF[field], _history_pairs(field), listed)


def _add_sitting(sittings, sitting):
    if sitting.label in sittings or any(other.slug == sitting.slug for other in sittings.values()):
        raise ValueError("차수 이름이 겹친다: {}".format(sitting.label))
    sittings[sitting.label] = sitting


def _build_sittings():
    """Contoso 11/03 목록의 차수(54개)."""
    sittings = {}
    for field, _notice in STD_FIELDS:
        bases = RESULT_FILES[field]
        if isinstance(bases, str):
            continue
        for base in bases:
            if base not in MERGED_BASES:
                _add_sitting(sittings, _make_sitting(field, base, True))
    return sittings


def _build_all_sittings(listed):
    """목록 차수에 「코드_N차수」 꼴 차수(N=1~5, 오프라인·온라인)를 더한 전부. 분야 안에서 (차수, 오프라인 먼저) 순서라 목록 차수끼리의 순서는 그대로다."""
    sittings = {}
    for field, _notice in STD_FIELDS:
        items = [sitting for sitting in listed.values() if sitting.field == field]
        for item in RESULT_NAMES:
            if item.field == field and item.name == item.base and item.base not in MERGED_BASES and not any(s.base == item.base for s in items):
                items.append(_make_sitting(field, item.base, False))
        items.sort(key=lambda sitting: (sitting.round, sitting.online))
        for sitting in items:
            _add_sitting(sittings, sitting)
    return sittings


def _group_by_field(sittings):
    groups = {}
    for sitting in sittings.values():
        groups.setdefault(sitting.field, []).append(sitting)
    return {field: tuple(items) for field, items in groups.items()}


SITTINGS = _build_sittings()
# 변환 · 확인표가 쓰는 차수 전부(목록 차수 + 「코드_N차수」 꼴 차수). SITTINGS의 Sitting과 같은 객체를 쓴다
ALL_SITTINGS = _build_all_sittings(SITTINGS)
# 받는 이름(띄어쓰기 온라인 · 별도응시 포함) → 그 이름이 들어가는 차수
SITTING_OF_BASE = {sitting.base: sitting for sitting in ALL_SITTINGS.values()}
SITTING_OF_BASE.update({item.name: SITTING_OF_BASE[MERGED_BASES.get(item.base, item.base)] for item in RESULT_NAMES})
# 차수의 결과 파일 이름 → 그 차수에 행을 덧붙이는 결과 파일 이름들(MERGED_BASES를 뒤집은 것)
EXTRA_BASES_OF = {}
for _extra, _into in MERGED_BASES.items():
    EXTRA_BASES_OF.setdefault(_into, []).append(_extra)
SITTINGS_OF_FIELD = _group_by_field(SITTINGS)
ALL_SITTINGS_OF_FIELD = _group_by_field(ALL_SITTINGS)
# 결과 파일 이름이 있는 분야(변환 대상). 인사 파일에서 이 분야의 신청자만 변환한다
TARGET_FIELDS = tuple(field for field, _notice in STD_FIELDS if field in SITTINGS_OF_FIELD)


def batch_key(year, round_number, field=None, online=False):
    """회차 키. 분야가 없으면 옛 키 「연도-차수」, 있으면 「연도-차수-분야」(온라인이면 분야 조각 뒤에 _ON)."""
    key = "{}-{}".format(year, round_number)
    if field is None:
        return key
    return "{}-{}{}".format(key, KEY_SLUG[field], ONLINE_KEY_SLUG if online else "")


def sitting_batch_key(sitting, year):
    return batch_key(year, sitting.round, sitting.field, sitting.online)


def split_batch_key(key):
    """회차 키 → (연도, 차수, 분야 조각 또는 None). 형식이 아니면 None."""
    found = BATCH_KEY_PATTERN.match(key) if isinstance(key, str) else None
    return (int(found.group(1)), int(found.group(2)), found.group(3)) if found else None


def resolve_track(text):
    """--track 값 → 차수(Sitting) 목록. 분야 이름이면 그 분야의 모든 차수, 아니면 차수 이름(label)이나
    표준 파일 이름(마침표 유무 무관). 대소문자는 가리지 않는다. 찾지 못하면 빈 목록."""
    key = norm(text).casefold()
    for field, items in ALL_SITTINGS_OF_FIELD.items():
        if field.casefold() == key:
            return list(items)
    return [sitting for sitting in ALL_SITTINGS.values()
            if key in (sitting.label.casefold(), sitting.base.casefold(), sitting.base.rstrip(".").casefold())
            or any(item.base == sitting.base and item.name.casefold() == key for item in RESULT_NAMES)]


# --- 분류하지 못한 파일의 이유 (앱의 explainUnclassified와 같은 가름) ---

def _squash(value):
    return "".join(ch for ch in norm(value).lower() if unicodedata.category(ch)[0] in "LN")


def _is_letter_or_number(ch):
    return bool(ch) and unicodedata.category(ch)[0] in "LN"


def _edit_distance(a, b):
    row = list(range(len(b) + 1))
    for i in range(1, len(a) + 1):
        diagonal = row[0]
        row[0] = i
        for j in range(1, len(b) + 1):
            above = row[j]
            row[j] = min(row[j] + 1, row[j - 1] + 1, diagonal + (0 if a[i - 1] == b[j - 1] else 1))
            diagonal = above
    return row[len(b)]


def _nearest_names(target, known):
    """글자 몇 개만 다른 이름(길이의 20% 이내, 최소 1글자). 문항 Word 코드처럼 짧은 이름용."""
    a = norm(target).lower()
    best = None
    found = []
    for name in known:
        b = norm(name).lower()
        distance = _edit_distance(a, b)
        if distance > max(1, int(max(len(a), len(b)) * 0.2)):
            continue
        if best is None or distance < best:
            best, found = distance, [name]
        elif distance == best:
            found.append(name)
    return found


def _head_of(base):
    return re.split(r"[_\s]", norm(base).lower())[0]


def _same_head(a, b):
    """분야 부분이 같거나, 괄호 안이 같고 앞 단어가 줄임말 관계(Security↔SECU)면 같은 분야로 본다."""
    if a == b:
        return True
    pieces_a, pieces_b = a.split("("), b.split("(")
    word_a, in_a = pieces_a[0], (pieces_a[1] if len(pieces_a) > 1 else "")
    word_b, in_b = pieces_b[0], (pieces_b[1] if len(pieces_b) > 1 else "")
    return bool(in_a) and in_a == in_b and (word_a.startswith(word_b) or word_b.startswith(word_a))


def _same_field_bases(base):
    """같은 분야의 표준 이름을 글자가 비슷한 순서로. 다른 분야 이름은 돌려주지 않는다."""
    text = norm(base).lower()
    head = _head_of(base)
    same = [known for known in KNOWN_BASES if _same_head(_head_of(known), head)]
    return sorted(same, key=lambda known: _edit_distance(text, norm(known).lower()))


def _pending_field_of(base):
    """결과 파일 이름이 아직 없는 분야의 파일이면 (분야, 메모). 이름 앞부분이 분야 이름일 때만."""
    text = norm(base).lower()
    for field, note in PENDING_FIELDS.items():
        inner = re.search(r"\((.+)\)$", field)
        if inner:
            if _squash(inner.group(1)) in _squash(base):
                return field, note
            continue
        pattern = "[-_/ ]?".join(re.escape(part.lower()) for part in field.split("/"))
        found = re.match(pattern, text)
        if found and not _is_letter_or_number(text[found.end():found.end() + 1]):
            return field, note
    return None


def explain_unclassified(name, year):
    """표준 이름으로 분류하지 못한 이유와 고치는 방법. 이름으로 분야를 짐작해 넣지는 않는다."""
    text = stem(name)
    found = re.search(r"\.([^./\\]+)$", name.strip())
    extension = found.group(1).lower() if found else ""
    extension_note = ""
    if extension not in ("xlsx", "docx"):
        extension_note = " 확장자({})도 .xlsx(결과·인사·매핑)·.docx(문항)가 아닙니다.".format("." + extension if extension else "없음")
    if name.startswith("~$"):
        return "Office가 파일을 열어 둘 때 만드는 임시 파일(~$)입니다. 열어 둔 파일을 닫으면 사라지고 변환에는 쓰이지 않습니다."

    word = _WORD_NAME.match(text)
    if word:
        if extension != "docx":
            return "문항 Word는 .docx만 받습니다(지금 {}).".format("." + extension if extension else "확장자 없음")
        near = _nearest_names(word.group(1), list(WORD_CODES.values()))
        return "문항 Word 코드 「{}」는 표준 코드가 아닙니다. 코드는 「문항별_핵심스킬매핑」 시트 이름과 같아야 합니다.{}".format(
            word.group(1), " 가장 비슷한 코드: {}.".format(", ".join(near)) if near else "")
    if re.match(r"^CONTOSO_", text, re.IGNORECASE):
        return "문항 Word 파일명은 CONTOSO_<코드>_Set01…처럼 지어야 합니다.{}".format(extension_note)

    lower = text.lower()
    looks_like_result = any(suffix in lower for suffix in MONITO_SUFFIXES) or "기술인증제" in text
    head = re.match(r"^(\d{4}) 기술인증제 (.+)$", text)
    if looks_like_result and not head:
        return "파일명이 「{0} 기술인증제 」로 시작하지 않습니다. Contoso 결과 파일은 「{0} 기술인증제 PM_1차수_quiz_and_essay_results」처럼 시작합니다.{1}".format(year, extension_note)
    if head and int(head.group(1)) != year:
        return "파일명 앞의 연도({})가 이 회차의 연도({})와 다릅니다. 이 회차 폴더에는 {}년 파일만 둡니다.{}".format(head.group(1), year, year, extension_note)
    if head:
        rest = head.group(2)
        positions = [rest.lower().find(suffix) for suffix in MONITO_SUFFIXES]
        positions = [position for position in positions if position >= 0]
        if not positions:
            return "파일명 끝이 Monito 결과 파일 형식({})이 아닙니다.{}".format(" · ".join(MONITO_SUFFIXES), extension_note)
        base = rest[:min(positions)]
        pending = _pending_field_of(base)
        if pending:
            return ("「{}」 분야는 Contoso 결과 파일명 목록에 「{}」로 되어 있어 받을 이름이 없습니다(파일명 미정). "
                    "이름이 정해져 표준 이름 표(standard_names.py · src/domain/sourceBoard.ts)에 등록되기 전에는 이 파일을 쓰지 않습니다.{}").format(pending[0], pending[1], extension_note)
        same = _same_field_bases(base)
        if any(norm(known) == norm(base) for known in same):
            return "분야·차수(「{}」)는 맞지만 파일명 끝의 대소문자가 Monito 형식({})과 다릅니다.{}".format(base, " · ".join(MONITO_SUFFIXES), extension_note)
        if same:
            case_only = any(norm(known).lower() == norm(base).lower() for known in same)
            return ("「{}」는 표준 이름과 {}다릅니다. 같은 분야의 표준 이름(비슷한 순서): {}. 같은 파일이면 표준 이름 그대로(마침표·공백·밑줄 포함) 고쳐 둡니다. "
                    "변환기도 앱처럼 이름만 보고 짐작해 넣지 않습니다.{}").format(
                base, "대소문자만 " if case_only else "", " · ".join("「{}」".format(known) for known in same), extension_note)
        return "「{}」는 Contoso 결과 파일명 목록(표준 기술분야명·차수)에 없는 이름입니다.{}".format(base, extension_note)
    return ("결과 파일(「{0} 기술인증제 <분야>_<차수>_quiz_and_essay_results」 · _results · _invitation_links · _result_links) · 문항 Word(CONTOSO_<코드>_Set01) · "
            "인사기본사항 · 핵심스킬 매핑 어느 파일명 형식에도 맞지 않습니다.{1}").format(year, extension_note)
