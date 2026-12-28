"""Contoso에서 받은 원본(Monito 결과·인사기본사항·문항 Word·핵심스킬 매핑)을 contoso-source-v2 입력으로 바꾼다.

표준 결과 파일 이름(「2026 기술인증제 {분야}_{차수}_quiz_and_essay_results·_results·_invitation_links(또는 _result_links)」) 24개 가운데
입력 폴더에 있는 것을 모두 변환한다. 받은 채점 스크립트(process_inputs.py)는 입력 묶음 하나에 응시일 하나만 받으므로
표준 이름 하나(= 분야·차수·온라인 여부가 같은 응시)마다 묶음을 따로 만든다. 출력에는 고객 자료가 들어가므로 저장소 밖에 둔다.
이름 규칙에 맞지 않아 쓰지 않은 엑셀·Word 파일은 조용히 넘기지 않고 이유와 함께 [경고]로 알리고 변환요약.json에도 싣는다.
표준 이름 24개는 앱(sourceBoard)과 글자까지 같다 (backend/standard_names.py). 한 응시를 실패해도 나머지는 계속 변환하고 마지막에 실패를 요약한다.

--input-dir(여러 번 지정 가능) 아래를 하위 폴더까지 파일 이름 패턴으로 찾는다. 같은 종류의 파일이 여럿이면
이름 끝 날짜(YYMMDD)가 가장 최신인 것을 쓴다. 폴더에 없는 파일은 --hr-file·--mapping-file·--criteria-file로 지정한다.
사람의 식별은 인사 파일의 이메일(전달 주소)로 하고, 사번 열이 있으면 선택 속성으로만 싣는다.
바이브코딩은 인사 파일의 20점 만점 값을 환산 없이 쓰며, 기본으로 앱의 바이브 대상 중 변환하는 분야(SW(WEB)·SW(APP))에 넣고 --vibe-tracks로 지정한 분야를 더한다.
단 바이브코딩을 반영하지 않는 연도(2026년, Contoso 결정 · 결정기록 J73)에는 어느 분야에도 넣지 않고, --vibe-tracks를 주면 쓰지 않았다고 경고한다.
기술분야별 핵심스킬 정의 파일(--core-skills-file, 없으면 입력 폴더에서 이름으로 찾는다)이 있으면 운영 기준표에 CoreSkills 시트로 싣고
문항의 핵심스킬명을 정의의 표기로 맞춘다. 정의에 없는 스킬명은 변환을 멈추고, 정의 파일을 못 찾으면 경고만 하고 정의 없이 변환한다.
운영 기준표 Settings의 기준 버전(criteria_version)에는 앱이 실행 행에 적는 값(APP_CRITERIA_VERSION)을 싣는다. 결과 파일의 값이 실행 행과 다르면
앱이 「실행·회차·기준 불일치」로 결과를 막으므로, --criteria-version은 앱의 값을 바꿨을 때만 지정한다.
"""

import sys

if sys.version_info < (3, 9):
    sys.exit(f"[실패] 파이썬 3.9 이상이 필요합니다 (지금 {sys.version_info[0]}.{sys.version_info[1]}). "
             "https://www.python.org/downloads/ 에서 설치한 뒤 다시 실행해 주세요.")

import argparse
import contextlib
import fnmatch
import functools
import hashlib
import importlib.util
import json
import re
import traceback
import unicodedata
import zipfile
from collections import Counter
from datetime import date, datetime
from pathlib import Path

# 같은 폴더의 도우미 모듈(generate_mock_inputs·link_rule·standard_names)을 어디서 실행하든 찾도록 한다
HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.append(str(HERE))

try:
    from docx import Document
    from docx.opc.exceptions import PackageNotFoundError
    from docx.shared import Pt
    from openpyxl import load_workbook
    from openpyxl.utils.exceptions import InvalidFileException
except ImportError as error:
    if __name__ != "__main__":
        raise
    sys.exit(f"[실패] 필요한 파이썬 패키지({error.name})가 설치돼 있지 않습니다. "
             "아래를 실행해 설치한 뒤 다시 시도해 주세요:  python -m pip install openpyxl python-docx")

import name_aliases
import standard_names as std
from generate_mock_inputs import spreadsheet
from link_rule import link_problem

APP = Path(__file__).resolve().parents[1]
SCRIPTS = APP / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
# 스킬 묶음 안에서는 변환기와 채점 스크립트가 같은 폴더(scripts)에 나란히 있다
if (HERE / "process_inputs.py").is_file():
    SCRIPTS = HERE
# 연도는 표준 결과 파일 이름의 「2026 기술인증제」에 박혀 있다. ROUND는 인사 파일의 신청차수가 빈 사람을 보는 차수다
YEAR, ROUND = 2026, 1
# 2025년 결과의 응시일은 받은 자료에 없다. --history-date를 주지 않으면 이 값을 가정해 쓰고, 유효기간은 응시일 +2년으로 가정한다
DEFAULT_HISTORY_DATE = date(2025, 10, 13)
HISTORY_VALID_YEARS = 2
# 앱이 업로드할 때 실행 행(CONTOSO_Runs)과 회차 행에 적는 기준 버전이다. src/data/sharepoint.ts의 CRITERIA와 글자까지 같아야 하며(test_criteria_version이 맞춰 본다),
# 결과 파일의 기준 버전이 이 값과 다르면 앱이 결과를 「실행·회차·기준 불일치」로 막는다
APP_CRITERIA_VERSION = "DEMO-NOT-CUSTOMER-APPROVED-v1"

# 입력 폴더에서 파일 이름으로 찾는 패턴(대소문자 · 띄어쓰기 무시, matches_pattern)
HR_PATTERN = "*인사기본사항*.xlsx"
# 띄어쓰기를 보지 않으므로 「핵심스킬매핑」·「핵심스킬 매핑」 모두 찾는다
MAPPING_PATTERN = "*핵심스킬매핑*.xlsx"
# 「핵심스킬 정의」·「핵심스킬정의」 모두 찾는다(J113: Contoso 12/2 정의 파일 이름은 「핵심스킬정의_261026_최종_1202.xlsx」로 띄어 쓰지 않았다).
# 이름에 「매핑」이 든 파일과, 시트 형식이 다른 옛 정의 파일(「'26년 기술인증제_핵심스킬정의.xlsx」, 분야별 시트)은 뺀다
CORE_SKILLS_PATTERN = "*핵심스킬 정의*.xlsx"
CORE_SKILLS_EXCLUDE = ("매핑", "기술인증제_핵심스킬정의")
CRITERIA_PATTERN = "*기술인증제 및 기준 정보 통합파일*.xlsx"
# 위 네 가지는 따로 찾는 공용 파일이다. 폴더를 훑을 때 표준 이름 밖 파일로 세지 않도록 같은 패턴(과 뺄 낱말)을 모아 둔다
SHARED_PATTERNS = ((HR_PATTERN, ()), (MAPPING_PATTERN, ()), (CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE), (CRITERIA_PATTERN, ()))
# 표준 이름이 아니어도 「이 폴더의 문서 파일인데 쓰지 않았다」고 알려 줄 확장자. 그 밖의 파일(pdf·png 등)은 개수만 센다
DOCUMENT_EXTENSIONS = (".xlsx", ".xls", ".xlsm", ".csv", ".docx", ".doc")
LISTED_LIMIT = 20
UNRELATED_LISTED = 50
# 「26년 신청 분야」가 빈 사람을 경고와 보고서에 적을 때 쓰는 표시
EMPTY_FIELD = "(비어 있음)"
# 인사 파일 「26년 신청여부」의 표기. O·X는 Contoso 답변(10/26 고객 담당자: 응시 여부 = 26년 신청여부)의 값이고, ○·Y와 ×·N은 같은 뜻으로 받는 우리 쪽 가정이다 (Contoso 확인 전)
APPLIED_MARKS = frozenset({"O", "○", "◯", "Y"})
NOT_APPLIED_MARKS = frozenset({"X", "×", "✕", "✗", "N"})
# 사람마다 정하는 신청 상태: 신청 O / 신청 X / 빈 칸이거나 O·X로 읽을 수 없음(신청자로 두고 알린다)
APPLIED, NOT_APPLIED, UNCONFIRMED = "applied", "notApplied", "unconfirmed"
# 신청 X인 사람만 담는 신청정보 파일의 추가 시트(약속 F). Data에는 넣지 않는다
NOT_APPLIED_SHEET = "NotApplied"
NOT_APPLIED_COLUMNS = ["이메일", "성명", "부서", "직급", "직무분야", "리더여부"]
SUMMARY_NAME = "변환요약.json"
# 같은 분야·차수의 결과 파일이 둘 이상일 때 응시하지 않은 신청자를 넣을 묶음을 고르는 순서(표준 이름 순서: 오프라인이 온라인보다 앞)
SITTING_ORDER = {label: index for index, label in enumerate(std.ALL_SITTINGS)}
# 오류 문구의 가린 이메일(ab***@도메인)이 요약 파일에 남지 않게 하는 패턴
MASKED_EMAIL = re.compile(r"\S{0,2}\*\*\*@[A-Za-z0-9.\-]+")
# 기준 정보 통합파일: 선다·단답 16문항 각 5점, 서술형 1문항 20점
POINTS = {"서술형": 20}
DEFAULT_POINTS = 5
# 가정(Contoso 확인 전): 문항 Word 표에 핵심스킬(출제영역)이 적힌 행의 왼쪽 칸 이름. 이 행이 모든 문항에 있으면 매핑 Excel 없이 변환한다
SKILL_ROW_KEYS = frozenset({"핵심스킬", "표준핵심스킬", "출제영역", "핵심스킬(출제영역)"})
# 실제 Word(PM·BA 2026 V3.0 확인): 문항 표에 「출제영역(난이도)」 행이 있고, 값은 한 칸에 「영역 > 세부 항목(난이도: 중)」이다. 핵심스킬 이름이 아니다
AREA_ROW_PREFIX = "출제영역"
AREA_VALUE = re.compile(r"^(?P<area>.+?)\s*>\s*(?P<detail>.+?)\s*(?:\(\s*난이도\s*:\s*(?P<level>[상중하])\s*\))?\s*$")
MIN_MATCH_KEY = 3
# 02 질문목록 E3: 인사 파일의 직급 코드
RANK_CODES = {"KGP": "Professional", "KGS": "Specialist", "KGJ": "Jr.Specialist", "KGA": "Associate"}
CLASSIFICATION = "customer-local-only"
# 인사기본사항에서 읽는 열. 번호 없는 이름을 먼저 찾고 옛 번호 이름은 대체 후보로 찾는다
HR_COLUMNS = {
    "이메일": ("전자 메일 주소", "전자메일 주소", "전자메일주소"),
    "성명": ("성명",), "부서": ("부서",), "직급": ("직급",),
    "신청분야": ("26년 신청 분야",), "신청차수": ("신청차수",),
    "25년응시": ("25년 응시여부",), "25년기술분야": ("25년 기술분야",), "25년세부분야": ("25년 세부분야",),
    "25년점수": ("25년 점수",), "25년등급": ("25년 등급", "3. 25년 등급"),
    "리더여부": ("리더 해당여부", "리더여부"),
    "사번": ("사번", "사원번호"),
    "바이브응시": ("바이브코딩진단 응시 여부", "바이브코딩진단 응시여부"), "바이브점수": ("바이브코딩 점수",),
    # J98(Contoso 고객 담당자 11-18): 자격증 가점은 이 두 열로만 정한다(자격명 · 취득일 · 가점표 판정 없음). 열 이름으로 찾고 위치는 상관없다
    "자격증 가점 여부": ("자격증 가점 여부", "자격증 가점여부"),
    "가점 반영 자격증": ("가점 반영 자격증",),
}
BONUS_COLUMNS = ("자격증 가점 여부", "가점 반영 자격증")
HR_REQUIRED = ("이메일", "성명", "부서", "직급", "신청분야", *BONUS_COLUMNS)
# 「자격증 가점 여부」에서 O(+5점) 말고도 알리지 않고 0점으로 보는 값(빈칸은 늘 0점). X를 빈칸과 같이 본다는 것은 Contoso 확인(고객 담당자 11-19 Teams, J98 · J100)
BONUS_ZERO_MARKS = ("X",)
# 인사 파일 「자격증 가점 여부」가 O인데 「가점 반영 자격증」이 빈 사람에게 넣는 자격증 행의 이름.
# 결과지에는 이 이름 대신 「가점 자격증 보유」로 보인다(src/domain/fromCandidate.ts)
HR_BONUS_CERT = "자격증 가점 대상(인사 정보)"
# 인사 파일의 Excel 오류값(#N/A 등)은 빈 칸으로 본다 (앱 crConstants.ts의 EXCEL_ERROR와 같다)
EXCEL_ERROR = re.compile(r"#(N/A|VALUE!|REF!|DIV/0!|NAME\?|NULL!|NUM!|SPILL!|CALC!)", re.IGNORECASE)
# 두 가점 열이 서로 맞지 않는 종류의 표시(앱 crPeople.ts의 BONUS_WARNING과 같은 글)
BONUS_WARNING = {"E": "⚠ 자격증명 누락", "F": "⚠ O 표시 없음 (자격증명만 있음)", "G": "⚠ 가점 여부 값 확인 (O·빈칸 외 값)"}
# 같은 사람의 여러 행에서 값이 같아야 하는 열 (가점 두 열은 행마다 달라도 합친다)
HR_PERSON_COLUMNS = ("성명", "부서", "직급", "신청분야", "신청차수", "25년점수", "25년등급", "사번", "바이브응시", "바이브점수")
# 결과 테이블(01_요구사항 4절)용 인사 열: 입력 열 이름 → 원본 인사기본사항 열 이름 후보
PROFILE = {
    "회사": ("회사",), "인사영역명": ("인사영역명",), "하위영역명": ("하위영역명",), "포지션": ("포지션",), "직군": ("직군",),
    "기술인증제대상여부": ("기술인증제 대상여부", "1.기술인증제 대상여부", "1. 기술인증제 대상여부"),
    "26년신청여부": ("26년 신청여부", "4. 26년 신청여부"),
}


class ConversionError(Exception):
    """변환을 멈추는 오류. fault는 실패 지점이 아는 원인 파일 · 종류({"kind", "topic", "files"})이고, 모르면 None이다.
    src/engine/convert/errors.ts의 FaultHint와 같은 모양이다."""

    def __init__(self, message="", fault=None):
        super().__init__(message)
        self.fault = fault


class MissingFileError(ConversionError):
    """입력 폴더에 찾는 파일이 없다. 여러 후보가 겹치는 경우와 구분해 선택 입력의 경고 처리에 쓴다."""


class MissingSheetError(ConversionError):
    """이름으로 찾는 시트가 파일에 없다. 매핑 시트처럼 다른 파일(Word Set)이 시트를 정할 때 원인을 두 파일로 바꾸는 데 쓴다."""


# 실패 원인. kind: single(그 파일 하나만 고치면 된다) · cross(두 파일 이상이 서로 맞지 않는다).
# topic: open · shape · value · missing · duplicate · roster · set · questions · mapping · skills · name.
# files의 항목은 {"role": 역할, "name": 파일 이름} 중 아는 것만 담는다. 역할은 quiz · results · links · word · hr · mapping · criteria · core · alias
def single(topic, *files):
    return {"kind": "single", "topic": topic, "files": list(files)}


def cross(topic, *files):
    return {"kind": "cross", "topic": topic, "files": list(files)}


@contextlib.contextmanager
def with_fault(fault):
    """원인 정보가 아직 없는 ConversionError에만 원인을 붙인다(안쪽 실패 지점이 붙인 더 정확한 원인을 덮지 않는다)."""
    try:
        yield
    except ConversionError as error:
        if getattr(error, "fault", None) is None:
            error.fault = fault
        raise


def text(value):
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", str(value if value is not None else ""))).strip()


# 보안(민감도) 레이블로 암호화된 .xlsx·.docx는 zip이 아니라 OLE 복합 문서로 저장되고 EncryptedPackage·DRMEncrypted 스트림을 담는다
# (스트림 이름은 UTF-16LE). 앱의 src/domain/encryptedOffice.ts와 같은 규칙·문구다.
OLE_SIGNATURE = bytes.fromhex("D0CF11E0A1B11AE1")
ENCRYPTED_OFFICE_MESSAGE = "보안(민감도) 레이블로 암호화된 파일이라 읽을 수 없습니다. 레이블을 암호화 없는 등급으로 바꿔 저장한 뒤 다시 올리세요."
OLE_OFFICE_MESSAGE = ("암호화됐거나 예전 Office 형식(.xls·.doc)으로 저장된 파일이라 읽을 수 없습니다. 보안(민감도) 레이블이 붙어 있으면 "
                      "암호화 없는 등급으로 바꾸고, .xlsx·.docx로 다시 저장한 뒤 올리세요.")
_ENCRYPTION_MARKERS = tuple(marker.encode(codec) for marker in ("EncryptedPackage", "DRMEncrypted") for codec in ("utf-16-le", "ascii"))


def encrypted_office_problem(path):
    """zip이 아닌 Office 파일을 읽을 수 없는 이유. OLE 서명으로 시작하지 않으면(보통의 .xlsx·.docx) None."""
    try:
        data = Path(path).read_bytes()
    except OSError:
        return None
    if not data.startswith(OLE_SIGNATURE):
        return None
    return ENCRYPTED_OFFICE_MESSAGE if any(marker in data for marker in _ENCRYPTION_MARKERS) else OLE_OFFICE_MESSAGE


def open_workbook(path):
    """엑셀 파일을 읽기 전용으로 연다. 못 열면 무엇을 고칠지 적은 ConversionError를 낸다."""
    name = Path(path).name
    fault = single("open", {"name": name})
    try:
        return load_workbook(path, read_only=True, data_only=True)
    except InvalidFileException:
        raise ConversionError(f"{name}: 엑셀(.xlsx) 파일이 아닙니다. 엑셀에서 .xlsx로 다시 저장한 파일을 넣어 주세요.", fault) from None
    except zipfile.BadZipFile:
        locked = encrypted_office_problem(path)
        if locked:
            raise ConversionError(f"{name}: {locked}", fault) from None
        raise ConversionError(f"{name}: 엑셀 파일을 열 수 없습니다. 손상됐거나 암호·문서보안(DRM)이 걸려 있을 수 있습니다. "
                              "암호를 풀어 .xlsx로 다시 저장한 파일을 넣어 주세요.", fault) from None
    except PermissionError:
        raise ConversionError(f"{name}: 파일을 읽을 권한이 없거나 다른 프로그램(엑셀 등)이 쓰는 중입니다. "
                              "파일을 닫거나 복사해 둔 뒤 다시 실행해 주세요.", fault) from None
    except OSError as error:
        raise ConversionError(f"{name}: 파일을 읽지 못했습니다 ({error.strerror or type(error).__name__}).", fault) from None


def rows_of(path, sheet=None):
    name = Path(path).name
    fault = single("shape", {"name": name})
    book = open_workbook(path)
    try:
        if sheet and sheet not in book.sheetnames:
            raise MissingSheetError(f"{name}: 「{sheet}」 시트가 없습니다. 있는 시트: {', '.join(book.sheetnames) or '(없음)'}", fault)
        if not sheet and not book.worksheets:
            raise ConversionError(f"{name}: 시트가 하나도 없는 파일입니다.", fault)
        ws = book[sheet] if sheet else book.worksheets[0]
        rows = [row for row in ws.iter_rows(values_only=True) if any(v is not None for v in row)]
    finally:
        book.close()
    if not rows:
        raise ConversionError(f"{name}: {f'「{sheet}」' if sheet else '첫'} 시트가 비어 있습니다. 첫 행에 열 이름이 있는 파일인지 확인해 주세요.", fault)
    header = [text(v) for v in rows[0]]
    return header, rows[1:]


def sheet_rows(path, required=(), sheet=None):
    """(열 이름 목록, 행 딕셔너리 목록, 원래 행 목록). 이름이 같은 열은 딕셔너리에 마지막 열만 남으므로 그런 열은 원래 행에서 위치로 읽는다.
    required 열이 없으면 무엇이 없는지 알려 주는 ConversionError를 낸다."""
    header, rows = rows_of(path, sheet)
    missing = [name for name in required if name not in header]
    if missing:
        present = ", ".join(name for name in header if name)
        raise ConversionError(f"{Path(path).name}: 필요한 열이 없습니다 - {', '.join(missing)}. 첫 행의 열 이름이 안내와 같은지 확인해 주세요"
                              f"(지금 있는 열: {present[:150] + '…' if len(present) > 150 else present or '(없음)'}).",
                              single("shape", {"name": Path(path).name}))
    return header, [{name: value for name, value in zip(header, row) if name} for row in rows], rows


def sheet_table(path, required=(), sheet=None):
    """(열 이름 목록, 행 딕셔너리 목록). required 열이 없으면 무엇이 없는지 알려 주는 ConversionError를 낸다."""
    header, table, _ = sheet_rows(path, required, sheet)
    return header, table


def records(path, sheet=None, required=()):
    return sheet_table(path, required, sheet)[1]


def unique_cells(row):
    values = []
    for cell in row.cells:
        value = cell.text.strip()
        if not values or values[-1] != value:
            values.append(value)
    return values


# 정답 칸이 그림뿐일 때 정답 값으로 넣는 글자. 정답은 있는지만 보고 결과지에는 해설만 나간다
IMAGE_ANSWER = "[그림]"


def is_answer_key(key):
    """왼쪽 칸 이름(공백 뺀)에 「정답」이 들어가면 정답 줄이다(정답, 주관식 정답, 단답식 정답 …). 응시자가 쓰는 「답안」 줄은 뺀다."""
    return "정답" in key and "답안" not in key


def has_image(cell):
    """칸 안 어디에든 그림(w:drawing, 옛 VML w:pict, 붙여 넣은 개체 w:object)이 있는지."""
    return bool(cell._tc.xpath(".//w:drawing|.//w:pict|.//w:object"))


def word_gaps_message(track, gaps):
    """정답·해설이 빈 Word 문항을 한 번에 모아 알린다(「서술형/주관식」 칸 이름을 요구하는 것으로 읽히지 않게)."""
    return (f"{track}: Word 문항 {len(gaps)}개에 정답이나 해설이 비어 있습니다 - {', '.join(gaps)}. "
            "문항 표마다 왼쪽 칸 이름에 「정답」이 들어간 줄(정답, 주관식 정답, 단답식 정답 등)과 「해설」 줄의 오른쪽 칸을 채워 주세요. 정답 칸은 그림만 있어도 됩니다.")


def word_skipped_tables_warning(track, skipped):
    return (f"{track}: Word에서 「문제제목」 줄이 없는 문항 표 {len(skipped)}개({', '.join(skipped)})를 건너뛰었다. "
            "문항이 빠졌다면 그 표에 「문제제목」 줄을 넣어야 한다")


def parse_question_doc(path, skipped=None):
    """문항 표마다 제목·유형·정답·해설을 꺼낸다. 예비 문항은 뺀다.

    skipped(list)를 주면 「문제제목」 줄이 없어 건너뛴 문항 같은 표(정답·해설 줄이나 「문제N」 칸이 있는 표)를 「표 N(문제N)」으로 담는다."""
    questions, spares = [], []
    fault = single("open", {"name": Path(path).name})
    try:
        document = Document(path)
    except (PackageNotFoundError, zipfile.BadZipFile, KeyError):
        locked = encrypted_office_problem(path)
        if locked:
            raise ConversionError(f"{Path(path).name}: {locked}", fault) from None
        raise ConversionError(f"{Path(path).name}: Word 파일을 열 수 없습니다. 손상됐거나 암호·문서보안(DRM)이 걸려 있을 수 있습니다. "
                              ".docx로 다시 저장한 파일을 넣어 주세요.", fault) from None
    except PermissionError:
        raise ConversionError(f"{Path(path).name}: 파일을 읽을 권한이 없거나 다른 프로그램(Word 등)이 쓰는 중입니다. "
                              "파일을 닫거나 복사해 둔 뒤 다시 실행해 주세요.", fault) from None
    for table_index, table in enumerate(document.tables):
        fields, label, question_like = {}, "", False
        for row in table.rows:
            cells = unique_cells(row)
            key = re.sub(r"\s+", "", cells[0])
            if key == "문제제목" and len(cells) >= 2:
                fields["title"] = text(cells[1])
                if len(cells) >= 4 and re.sub(r"\s+", "", cells[2]) == "문제유형":
                    fields["type"] = text(cells[3])
            elif re.match(r"^(문제|예비)\d+", key):
                label = key
                question_like = True
            elif is_answer_key(key):
                question_like = True
                answer = cells[1].strip() if len(cells) >= 2 else ""
                if not answer and any(has_image(cell) and cell.text.strip() != cells[0] for cell in row.cells):
                    answer = IMAGE_ANSWER
                # 정답 줄이 여럿이면 뒤의 빈 줄이 앞에서 채운 값을 지우지 않는다
                if answer or "answer" not in fields:
                    fields["answer"] = answer
            elif key == "해설" and len(cells) >= 2:
                question_like = True
                fields["explanation"] = cells[1].strip()
            elif key in SKILL_ROW_KEYS and len(cells) >= 2 and text(cells[1]):
                fields["skill"] = text(cells[1])
            elif key.startswith(AREA_ROW_PREFIX) and len(cells) >= 2 and text(cells[1]):
                found = AREA_VALUE.match(text(cells[1]))
                if found:
                    fields["area"] = {"area": found["area"].strip(), "detail": found["detail"].strip(), "level": found["level"] or ""}
        if "title" not in fields:
            if question_like and skipped is not None:
                skipped.append(f"표 {table_index + 1}" + (f"({label})" if label else ""))
            continue
        if label.startswith("예비") or fields["title"].startswith("[예비]"):
            spares.append(fields["title"])
            continue
        questions.append({**fields, "label": label, "max": POINTS.get(fields.get("type"), DEFAULT_POINTS)})
    return questions, spares


def resolve_word_skills(questions, skills):
    """Word의 「출제영역」 값(area)으로 아직 핵심스킬이 없는 문항의 스킬을 정한다. 정의(skills)에서 이름이 같으면 그 스킬(byName),
    아니면 세부 항목이 정의의 구성요소 하나에만 겹칠 때 그 스킬(byDetail, 짐작). 둘 이상이거나 없으면 그대로 두어 매핑 파일로 넘긴다."""
    core = load_core_skills()
    by_name = {core.name_key(skill["name"]): skill["name"] for skill in skills}
    done = {"byName": 0, "byDetail": 0}
    for question in questions:
        area = question.get("area")
        if question.get("skill") or not area:
            continue
        name = by_name.get(core.name_key(area["area"]))
        if name:
            question["skill"], question["skillFrom"] = name, "name"
            done["byName"] += 1
            continue
        detail = core.name_key(area["detail"])
        hits = set()
        for skill in skills:
            for component in skill["components"]:
                for part in re.split(r"[,，、]", component["name"]):
                    key = core.name_key(part)
                    if len(key) >= MIN_MATCH_KEY and len(detail) >= MIN_MATCH_KEY and (key in detail or detail in key):
                        hits.add(skill["name"])
        if len(hits) == 1:
            question["skill"], question["skillFrom"] = next(iter(hits)), "detail"
            done["byDetail"] += 1
    return done


def title_key(value):
    """제목 보조 비교 키: 공백과 구두점(쉼표·빗금·괄호 등)을 뺀 글자. Monito 열 이름은 제목의 줄바꿈을 공백으로 바꾸고,
    매핑·Word에는 그 자리에 쉼표가 있는 것처럼 표기만 다른 제목을 잇는 데 쓴다."""
    return "".join(ch for ch in text(value) if ch != " " and not unicodedata.category(ch).startswith("P"))


TYPE_TAIL = re.compile(r"\s+문제\s*유형\s+\S.*\Z", re.S)


def without_type_tail(title):
    """매핑의 문제제목은 Word 「문제제목」 칸 뒤에 「문제 유형」 칸을 이어 적은 꼴이다(「지능형 ERP 문제 유형 선다형」). 그 꼬리를 뗀 제목. 꼬리가 없으면 ""."""
    bare = TYPE_TAIL.sub("", title, count=1)
    return "" if bare == title else bare


def _typed_equal(wanted, title):
    return wanted != "" and without_type_tail(title) == wanted


def _loose_equal(wanted, title):
    key = title_key(wanted)
    return key != "" and title_key(title) == key


def _loose_typed_equal(wanted, title):
    key, bare = title_key(wanted), without_type_tail(title)
    return key != "" and bare != "" and title_key(bare) == key


def _loose_prefix(wanted, title):
    key, other = title_key(wanted), title_key(title)
    return key != "" and other != "" and (other.startswith(key) or key.startswith(other))


# 제목 비교 단계: 정확 일치 → 「문제 유형」 꼬리를 뗀 일치 → 앞부분 일치(Monito 열 이름은 제목을 40자 안팎에서 자른다)
# → 공백·구두점을 뺀 일치 → 그 꼬리를 뗀 일치 → 그 앞부분 일치.
# 꼬리를 뗀 일치의 후보는 늘 바로 뒤 앞부분 일치 후보의 일부라, 앞부분 일치로 하나로 맞던 제목은 그대로이고
# 「지능형 ERP」처럼 앞부분이 같은 제목(「지능형 ERP(RAP 이벤트 발행) …」)이 있어 갈리던 제목만 하나로 모인다.
TITLE_TESTS = (
    lambda wanted, title: title == wanted,
    _typed_equal,
    lambda wanted, title: title.startswith(wanted) or wanted.startswith(title),
    _loose_equal,
    _loose_typed_equal,
    _loose_prefix,
)


def match_titles(wanted, titles):
    """wanted 제목마다 titles 안의 위치(못 찾으면 None). 후보가 나온 첫 단계만 보고, 후보 제목이 하나로 모일 때만 잇는다.
    같은 제목이 여러 번 나오면 순서로 잇는다: 같은 제목의 k번째 ↔ 후보의 k번째(후보가 모자라면 마지막 후보). 빈 제목은 후보로 보지 않는다."""
    shown = [text(title) for title in titles]
    groups = {}
    for index, value in enumerate(wanted):
        groups.setdefault(text(value), []).append(index)
    found = [None] * len(wanted)
    for key, members in groups.items():
        for test in TITLE_TESTS:
            hits = [index for index, title in enumerate(shown) if title != "" and test(key, title)]
            if not hits:
                continue
            if len({shown[index] for index in hits}) == 1:
                for order, member in enumerate(members):
                    found[member] = hits[min(order, len(hits) - 1)]
            break
    return found


def match_title(header_title, titles):
    """제목 하나를 match_titles 규칙으로 잇는다. 맞는 제목이 없거나 둘 이상으로 갈리면 None."""
    index = match_titles([header_title], titles)[0]
    return None if index is None else titles[index]


def parse_mapping(path, sheet):
    """매핑 시트 → [(문제 제목, 표준 핵심스킬)] 목록(시트 순서). 같은 제목의 행도 모두 남겨 순서로 잇는다."""
    header, rows = rows_of(path, sheet)
    missing = [name for name in ("문항번호", "문제제목", "표준핵심스킬") if name not in header]
    if missing:
        raise ConversionError(f"{Path(path).name}: 「{sheet}」 시트에 {', '.join(missing)} 열이 없습니다. "
                              "열 이름이 문항번호·문제제목·표준핵심스킬인 매핑 시트인지 확인해 주세요.", single("shape", {"name": Path(path).name}))
    mapping = []
    for row in rows:
        item = dict(zip(header, row))
        # 예비 문항(「예비 1」)과 아래쪽 스킬 정의 표는 건너뛴다
        if not re.fullmatch(r"\d+(\.0)?", text(item.get("문항번호"))):
            continue
        mapping.append((text(item["문제제목"]), text(item["표준핵심스킬"])))
    return mapping


@functools.lru_cache(maxsize=None)
def load_processing():
    """받은 채점 스크립트. 바이브 대상 직무 기본값과 20점 상한은 여기서 가져와 두 곳에 적지 않는다."""
    require_scripts()
    spec = importlib.util.spec_from_file_location("process_inputs", SCRIPTS / "process_inputs.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@functools.lru_cache(maxsize=None)
def load_core_skills():
    """핵심스킬 정의 로더. 채점 스크립트와 같은 모듈 객체를 쓰도록 스크립트 폴더를 import 경로에 둔다."""
    require_scripts()
    if str(SCRIPTS) not in sys.path:
        sys.path.append(str(SCRIPTS))
    import core_skill_definitions
    return core_skill_definitions


def require_scripts():
    if not (SCRIPTS / "process_inputs.py").is_file():
        raise ConversionError(f"채점 스크립트를 찾지 못했습니다 ({SCRIPTS}). 변환기는 저장소 전체를 받은 폴더에서 "
                              "backend 폴더의 convert_real_inputs.py로 실행해야 합니다.")


def email_of(value):
    """앱의 사람 식별 기준과 같은 정규화: 공백을 모두 지우고 소문자로 맞춘다."""
    return "".join(text(value).split()).lower()


def email_shaped(email):
    """채점 스크립트(identity_email)와 같은 최소 이메일 꼴: 가운데 @가 있고 공백이 없다."""
    return re.fullmatch(r"[^@\s]+@[^@\s]+", email) is not None


def shown(email):
    """오류 문구에 쓰는 이메일. 앞 두 글자와 도메인만 보여 준다."""
    local, _, domain = email.partition("@")
    return f"{local[:2]}***@{domain}"


def plain(value):
    """셀 값을 문자열로. 정수로 읽힌 실수(12.0)는 소수점을 뗀다."""
    return text(int(value) if isinstance(value, float) and value.is_integer() else value)


def few(items, limit=3):
    """경고 문구에 보여 줄 예시: 글자순으로 앞의 limit개와, 더 있으면 「등」."""
    ordered = sorted(items)
    return ", ".join(f"「{item}」" for item in ordered[:limit]) + (" 등" if len(ordered) > limit else "")


def find_header(headers, names):
    """names 순서대로 열 이름을 찾는다. 이름과 같은 열을 먼저, 없으면 이름으로 시작하는 열(뒤에 설명이 붙은 열)."""
    for name in names:
        found = next((h for h in headers if h == name), None) or next((h for h in headers if h.startswith(name)), None)
        if found:
            return found
    return None


def column_label(key, names):
    """오류·경고 문구에 적을 열 표시. 내부 이름(key)이 인사 파일의 열 이름과 다르면 찾아야 할 열 이름을 괄호로 덧붙인다."""
    return key if key == names[0] else f"{key}(열 이름 「{names[0]}」)"


def file_date(path):
    """파일 이름 속 마지막 YYMMDD. 날짜가 없으면 0."""
    for stamp in reversed(re.findall(r"(?<!\d)(\d{6})(?!\d)", path.stem)):
        try:
            return datetime.strptime(stamp, "%y%m%d").toordinal()
        except ValueError:
            continue
    return 0


def compact_name(text):
    """한글 조합 방식(NFC) · 대소문자를 맞추고 띄어쓰기(공백 문자 전부)를 지운 이름. 공용 파일 이름 무늬는 이것끼리 맞춘다 (J113)."""
    return re.sub(r"\s+", "", unicodedata.normalize("NFC", text).casefold())


def matches_pattern(name, pattern, exclude=()):
    """파일 이름이 패턴에 맞는지(대소문자·한글 조합 방식·띄어쓰기 무시). 엑셀 임시 파일(~$)은 맞지 않는다. exclude는 이름에 들어 있으면 뺄 낱말."""
    if unicodedata.normalize("NFC", name).casefold().startswith("~$"):
        return False
    lowered = compact_name(name)
    return fnmatch.fnmatchcase(lowered, compact_name(pattern)) and not any(compact_name(word) in lowered for word in exclude)


def pick_latest(paths, label, passed_over=None):
    """같은 종류의 후보 중 이름 끝 날짜(YYMMDD)가 가장 최신인 파일 하나. 같은 내용을 복사해 둔 것은 하나로 본다. 최신이 여럿이면 ConversionError.

    passed_over가 리스트면 날짜가 더 오래돼 쓰지 않은 파일을 (파일 이름, 이유)로 덧붙여, 호출한 쪽이 조용히 넘기지 않고 알릴 수 있게 한다.
    """
    newest = max(file_date(path) for path in paths)
    latest = {hashlib.sha256(path.read_bytes()).hexdigest(): path for path in paths if file_date(path) == newest}
    if len(latest) > 1:
        ordered = sorted(path.name for path in latest.values())
        raise ConversionError(f"{label}: 가장 최신인 후보가 여러 개입니다 ({', '.join(ordered)}). 하나만 남기거나 직접 지정해 주세요.",
                              single("duplicate", *[{"name": name} for name in ordered]))
    chosen = next(iter(latest.values()))
    if passed_over is not None:
        passed_over.extend((path.name, f"{label}: 같은 종류가 여럿이라 이름 속 날짜(YYMMDD)가 가장 최신인 「{chosen.name}」을 썼다")
                           for path in paths if file_date(path) != newest)
    return chosen


def find_file(roots, pattern, label, exclude=(), option=None, passed_over=None):
    """입력 폴더(하위 폴더 포함)에서 이름이 패턴에 맞는 파일 하나. 여럿이면 이름 속 날짜가 가장 최신인 것. exclude는 이름에 들어 있으면 뺄 낱말.

    option은 파일이 없을 때 안내할 직접 지정 옵션 이름(예: --hr-file)이다. passed_over는 pick_latest와 같다.
    """
    found, scanned = {}, 0
    for root in roots:
        for path in root.rglob("*"):
            if not path.is_file():
                continue
            scanned += 1
            if matches_pattern(path.name, pattern, exclude):
                found[path.resolve()] = path
    if not found:
        seen = f"입력 폴더 {len(roots)}곳에서 파일 {scanned}개를 확인했습니다" + ("; 폴더가 비어 있습니다" if not scanned else "")
        how = "하위 폴더까지 찾으니 --input-dir 경로가 맞는지 확인해 주세요" + (f". 다른 곳에 있으면 {option}으로 직접 지정할 수 있습니다" if option else "")
        raise MissingFileError(f"{label}: 입력 폴더에서 이름이 「{pattern}」인 파일을 찾지 못했습니다 ({seen}). {how}.")
    return pick_latest(list(found.values()), label, passed_over)


def sitting_for(label):
    """차수 이름(예: PM, PM 온라인, SW(WEB) 2차수) → 표준 결과 파일 이름 하나에 해당하는 std.Sitting. 표준 이름 24개 밖이면 ConversionError."""
    try:
        return std.ALL_SITTINGS[label]
    except KeyError:
        raise ConversionError(f"「{label}」은(는) 표준 차수 이름이 아닙니다 (표준 이름: {', '.join(std.SITTINGS)})") from None


def classify_input(inventory, path):
    """표준 이름 규칙으로 파일 하나를 나눠 인벤토리에 넣는다 (규칙은 앱의 파일 분류와 같다)."""
    name, extension = path.name, path.suffix.lower()
    found = std.classify_monito(name, YEAR)
    if found:
        kind, _field, base = found
        if extension == ".xlsx":
            inventory["monito"].setdefault((base, kind), []).append(path)
        else:
            inventory["outOfRule"].append((name, f"이름은 표준 이름({std.monito_file_name(base, kind, YEAR)})과 맞지만 확장자가 .xlsx가 아니다. "
                                                 "엑셀에서 .xlsx로 다시 저장한 파일을 넣어 주세요"))
        return
    word = std.classify_word(name)
    if word:
        field, _code, number = word
        if field in std.SITTINGS_OF_FIELD:
            inventory["word"].setdefault(field, {}).setdefault(number, []).append(path)
        else:
            inventory["unused"].append((name, f"「{field}」 분야는 Monito 결과 파일 이름이 아직 정해지지 않아 변환하지 않았다"))
        return
    if extension in DOCUMENT_EXTENSIONS:
        inventory["outOfRule"].append((name, std.explain_unclassified(name, YEAR)))
    else:
        inventory["unrelated"].append(name)


def scan_inputs(roots, explicit=(), skip=()):
    """입력 폴더를 하위 폴더까지 한 번 훑어 표준 이름에 맞는 Monito·Word 파일을 모으고, 맞지 않아 쓰지 않는 파일은 이유와 함께 적어 둔다.

    explicit: 직접 지정한 공용 파일. skip: 훑지 않을 폴더(출력 폴더). 인사·매핑·기준 정보·핵심스킬 정의 파일은 따로 찾으므로 세지 않는다.
    monito {(표준 이름, 종류): [경로]} · word {분야: {Set 번호 글자: [경로]}} · outOfRule/unused [(이름, 이유)] · unrelated [이름] · temp 개수 · scanned 개수.
    """
    inventory = {"monito": {}, "word": {}, "outOfRule": [], "unused": [], "unrelated": [], "temp": 0, "scanned": 0, "superseded": []}
    chosen = {Path(path).resolve() for path in explicit if path}
    ignored = [Path(folder).resolve() for folder in skip]
    seen = {}
    for root in roots:
        for path in root.rglob("*"):
            if path.is_file():
                seen.setdefault(path.resolve(), path)
    for resolved, path in sorted(seen.items(), key=lambda item: (unicodedata.normalize("NFC", item[1].name).casefold(), str(item[0]))):
        if any(folder == resolved or folder in resolved.parents for folder in ignored):
            continue
        inventory["scanned"] += 1
        if path.name.startswith("~$"):
            inventory["temp"] += 1
        elif resolved not in chosen and not any(matches_pattern(path.name, pattern, exclude) for pattern, exclude in SHARED_PATTERNS):
            classify_input(inventory, path)
    prefer_invitation_links(inventory)
    return inventory


def prefer_invitation_links(inventory):
    """J110: 한 차수에 invitation_links와 result_links가 함께 있으면 invitation_links만 쓰고, result_links는 쓰지 않은 파일로 알린다."""
    for key, paths in inventory["monito"].items():
        if key[1] != "links":
            continue
        invitation = [path for path in paths if std.is_invitation_links(path.name)]
        if not invitation or len(invitation) == len(paths):
            continue
        names = ", ".join(path.name for path in invitation)
        for path in paths:
            if path not in invitation:
                inventory["superseded"].append((path.name, f"Monito {std.KIND_LABEL['links']}: 같은 차수에 invitation_links 파일({names})이 있어 그 파일을 썼다"))
        inventory["monito"][key] = invitation


def score_columns_of(header, titles, label):
    """Monito 문항별 결과의 「[점수] - 제목」 열 → Word 문항. (열 위치, 문항 위치) 쌍을 열 순서로 돌려준다.
    같은 제목의 문항이 여럿이면 열 순서와 문항 순서로 잇는다. 열과 문항이 1:1로 맞지 않으면 ConversionError."""
    columns, wanted = [], []
    for index, column in enumerate(header):
        found = re.match(r"^\[점수\]\s*-\s*(.*)$", column)
        if found:
            columns.append(index)
            wanted.append(found.group(1))
    matched = match_titles(wanted, titles)
    pairs = []
    for column, question in zip(columns, matched):
        if question is None:
            raise ConversionError(f"{label}: Monito 열 「{header[column]}」에 맞는 Word 문항이 없습니다.",
                                  cross("questions", {"role": "quiz"}, {"role": "word"}))
        pairs.append((column, question))
    used = Counter(question for _, question in pairs)
    if any(used[index] != 1 for index in range(len(titles))):
        missing = [title for index, title in enumerate(titles) if not used[index]]
        doubled = sorted({title for index, title in enumerate(titles) if used[index] > 1})
        raise ConversionError(f"{label}: Monito 점수 열과 Word 문항이 1:1로 맞지 않습니다. 점수 열 없음: {missing}, 겹침: {doubled}",
                              cross("questions", {"role": "quiz"}, {"role": "word"}))
    return pairs


def number_repeated_titles(questions, label):
    """같은 제목의 문항이 둘 이상이면 「제목 (1)」·「제목 (2)」처럼 문항 순서대로 번호를 붙인다
    (채점은 문항 제목으로 문항을 가리므로 결과에서 따로 보이게 한다). 바꾼 (원래 제목, 문항 수) 목록을 돌려준다."""
    counts = Counter(question["title"] for question in questions)
    repeated = [(title, count) for title, count in counts.items() if count > 1]
    if not repeated:
        return []
    seen = Counter()
    for question in questions:
        title = question["title"]
        if counts[title] < 2:
            continue
        seen[title] += 1
        question["title"] = f"{title} ({seen[title]})"
    titles = [question["title"] for question in questions]
    clash = sorted({title for index, title in enumerate(titles) if titles.index(title) != index})
    if clash:
        raise ConversionError(f"{label}: 제목이 같은 문항에 번호를 붙인 제목이 다른 문항 제목과 겹칩니다 ({clash}). "
                              "Word의 문항 제목을 확인해 주세요.", single("value", {"role": "word"}))
    return repeated


def choose_word(sitting, inventory, quiz_path):
    """이 차수의 문항 Word. 같은 코드의 Set이 하나면 이름만 보고 정하고, 여러 개면 Monito 문항 제목과 맞는 Set을 고른다."""
    groups = inventory["word"].get(sitting.field, {})
    if not groups:
        sample = std.word_file_name(sitting.word_code, 1)
        raise MissingFileError(f"문항 Word: 이름이 「{sample}」 꼴(코드 {sitting.word_code}, 뒤에 _V3.0 같은 꼬리는 있어도 됩니다)인 파일을 "
                               f"입력 폴더에서 찾지 못했습니다 (파일 {inventory['scanned']}개를 확인했습니다). "
                               "이름의 코드·Set 번호가 맞는지, --input-dir 경로가 맞는지 확인해 주세요.", single("missing", {"role": "word"}))
    latest = {number: pick_latest(paths, f"문항 Word(Set{number})", inventory["superseded"]) for number, paths in sorted(groups.items())}
    if len(latest) == 1:
        return next(iter(latest.values()))
    header = rows_of(quiz_path)[0]
    fits, reasons = [], []
    for number, path in latest.items():
        try:
            score_columns_of(header, [question["title"] for question in parse_question_doc(path)[0]], f"Set{number}")
            fits.append(number)
        except ConversionError as error:
            reasons.append(str(error))
    if len(fits) == 1:
        return latest[fits[0]]
    if fits:
        raise ConversionError(f"문항 Word: Monito 문항 제목과 맞는 Set이 여러 개입니다 ({', '.join('Set' + number for number in fits)}). "
                              "Set마다 문항 제목이 달라야 어느 Set인지 가릴 수 있습니다.",
                              cross("set", {"role": "quiz", "name": quiz_path.name}, *[{"role": "word", "name": latest[number].name} for number in fits]))
    raise ConversionError(f"문항 Word: Monito 문항 제목과 맞는 Set이 없습니다 ({len(latest)}개 Set을 비교) - {' / '.join(reasons)}",
                          cross("set", {"role": "quiz", "name": quiz_path.name}, *[{"role": "word", "name": path.name} for path in latest.values()]))


def track_files(label, roots, inventory=None):
    """한 차수(표준 결과 파일 이름 하나)의 문항 Word와 Monito 결과 3종. inventory는 scan_inputs 결과이고, 없으면 roots를 새로 훑는다."""
    sitting = sitting_for(label)
    inventory = inventory or scan_inputs(roots)
    monito = {}
    for kind in std.MONITO_KINDS:
        found = inventory["monito"].get((sitting.base, kind))
        if not found:
            raise MissingFileError(f"{std.KIND_LABEL[kind]}: 표준 이름 「{std.monito_file_name(sitting.base, kind, YEAR)}」"
                                   f"(뒤에 _비식별 (1) 같은 꼬리는 있어도 됩니다)인 파일을 입력 폴더에서 찾지 못했습니다 "
                                   f"(파일 {inventory['scanned']}개를 확인했습니다). 이름의 대소문자·띄어쓰기·마침표가 표준 이름과 같은지, "
                                   "--input-dir 경로가 맞는지 확인해 주세요.", single("missing", {"role": kind}))
        monito[kind] = pick_latest(found, f"Monito {std.KIND_LABEL[kind]}", inventory["superseded"])
    return {"word": choose_word(sitting, inventory, monito["quiz"]), **monito}


MAPPING_SHEET_NAME = re.compile(r"(.+)_Set(\d+)\Z")
# 분야 → 매핑 시트 코드로 쓰였거나 쓰이는 이름(문항 Word 코드표와 따로 둔다). 옛 「기술인증제 문항별_핵심스킬매핑_261022」와
# 새 「전체문항_핵심스킬매핑_261103」는 모양이 같고 Security 코드만 바뀌었다(SEC(PC서버) → SEC(PC서버내부정보)). src/engine/convert/mappingNames.ts와 같다
MAPPING_CODE_ALIASES = {
    "Security(PC/서버/내부정보)": ("SEC(PC서버내부정보)", "SEC(PC서버)"),
    "Security(네트워크/클라우드)": ("SEC(네트워크클라우드)",),
    "Security(보안진단/침투테스트)": ("SEC(보안진단침투테스트)",),
    "AA": ("AA",),
}


def _code_key(code):
    return std.norm(code).casefold()


def _set_key(number):
    return std.norm(number).lstrip("0")


def _field_of_code(code):
    """시트 코드가 가리키는 분야: 문항 Word 코드표(classify_word)가 아는 코드면 그 분야, 아니면 MAPPING_CODE_ALIASES."""
    known = std.classify_word(std.word_file_name(code, 1))
    if known:
        return known[0]
    return next((field for field, codes in MAPPING_CODE_ALIASES.items() if any(_code_key(alias) == _code_key(code) for alias in codes)), None)


def mapping_sheet_parts(name):
    """매핑 시트 이름 「{코드}_Set{번호}」 → (분야, Set 번호). 이 꼴이 아니거나 모르는 코드면 None."""
    found = MAPPING_SHEET_NAME.match(std.norm(name))
    field = _field_of_code(found.group(1)) if found else None
    return (field, int(found.group(2))) if field else None


def pick_mapping_sheet(names, word_name, sitting):
    """시트 이름 목록에서 이 Word의 시트. ① 「{코드}_Set{번호}」(대소문자 무시) ② 없으면 같은 분야 · 같은 Set 번호인 다른 코드의 시트
    (옛 SEC(PC서버) ↔ 새 SEC(PC서버내부정보)). 둘 다 없으면 ①의 이름을 돌려 parse_mapping이 알리게 한다."""
    parts = std.classify_word(word_name)
    raw = std.word_parts(word_name)
    number = parts[2] if parts else (raw[1] if raw else "01")
    wanted = f"{parts[1]}_Set{number}" if parts else f"{sitting.word_code}_Set{number}"
    exact = next((name for name in names if _code_key(name) == _code_key(wanted)), None)
    if exact is not None:
        return exact
    field = parts[0] if parts else sitting.field
    preferred = [_code_key(code) for code in (sitting.word_code, *MAPPING_CODE_ALIASES.get(field, ())) if code]
    candidates = []
    for name in names:
        found = MAPPING_SHEET_NAME.match(std.norm(name))
        if not found or _set_key(found.group(2)) != _set_key(number) or _field_of_code(found.group(1)) != field:
            continue
        rank = preferred.index(_code_key(found.group(1))) if _code_key(found.group(1)) in preferred else len(preferred)
        candidates.append((rank, name))
    candidates.sort(key=lambda item: item[0])
    return candidates[0][1] if candidates else wanted


def mapping_sheet(path, word_path, sitting):
    """매핑 파일에서 이 Word의 시트(이름 「{코드}_Set{번호}」, 대소문자 무시. 없으면 같은 분야 · Set 번호의 옛/새 코드 시트).
    그래도 없으면 이름을 그대로 돌려 parse_mapping이 고칠 방법을 알리게 한다."""
    book = open_workbook(path)
    try:
        names = list(book.sheetnames)
    finally:
        book.close()
    return pick_mapping_sheet(names, word_path.name, sitting)


def application_round(value):
    try:
        return int(float(text(value))) if text(value) else ROUND
    except (ValueError, OverflowError):
        raise ConversionError(f"신청차수를 숫자로 읽을 수 없습니다: {text(value)!r}", single("value", {"role": "hr"})) from None


def subject_particle(number):
    """숫자 뒤에 붙는 주격 조사(1→이, 2→가). 차수 문구가 어색하지 않게 한다."""
    return "가" if number in (2, 4, 5, 9) else "이"


def has_vibe_value(person):
    return text(person["바이브응시"]).upper() == "O" or text(person["바이브점수"]) != ""


def vibe_entry(person, email):
    """인사 파일의 바이브코딩 값을 (진행상태, 점수)로 읽는다. 점수는 20점 만점 값이라 환산하지 않는다. 값이 모두 비면 None."""
    limit = load_processing().VIBE_MAX
    fault = single("value", {"role": "hr"})
    answer, raw = text(person["바이브응시"]).upper(), text(person["바이브점수"])
    if answer not in ("", "O", "X"):
        raise ConversionError(f"{shown(email)}: 바이브코딩진단 응시 여부는 O 또는 X여야 합니다.", fault)
    score = None
    if raw:
        try:
            score = float(raw)
        except ValueError:
            raise ConversionError(f"{shown(email)}: 바이브코딩 점수를 숫자로 읽을 수 없습니다.", fault) from None
        if not 0 <= score <= limit:
            raise ConversionError(f"{shown(email)}: 바이브코딩 점수는 0~{limit}점(20점 만점 값)이어야 합니다.", fault)
        score = int(score) if score.is_integer() else score
    if answer == "O":
        if score is None:
            raise ConversionError(f"{shown(email)}: 바이브 응시(O)인데 점수가 비어 있습니다.", fault)
        return "응시완료", score
    if answer == "X":
        if score:
            raise ConversionError(f"{shown(email)}: 바이브 미응시(X)인데 점수가 있습니다.", fault)
        return "미진행", None
    if score is not None:
        raise ConversionError(f"{shown(email)}: 바이브 응시 여부가 비어 있는데 점수가 있습니다.", fault)
    return None


def load_aliases(path=None):
    """별칭표(JSON)를 읽는다. 읽을 수 없거나 규칙에 맞지 않으면 고칠 곳을 적은 ConversionError."""
    try:
        return name_aliases.load(path)
    except name_aliases.AliasFileError as error:
        raise ConversionError(str(error), single("value", {"role": "alias"})) from None


def application_state(rows):
    """사람 한 명(행 여럿)의 「26년 신청여부」를 읽는다 → (상태, 값이 모두 빈 칸인가).

    행마다 값이 다르면 빈 칸은 건너뛴다. 신청 O로만(O·○·Y) 또는 X로만(X·×·N) 적혔으면 그 상태이고, 모두 비었거나
    O와 X가 섞였거나 O·X가 아닌 값이 있으면 미확인이다. 미확인은 신청자로 두므로 신청 O인 사람이 조용히 사라지지 않는다.
    """
    marks = {text(row["profile"]["26년신청여부"]).upper() for row in rows} - {""}
    if not marks:
        return UNCONFIRMED, True
    if marks <= APPLIED_MARKS:
        return APPLIED, False
    if marks <= NOT_APPLIED_MARKS:
        return NOT_APPLIED, False
    return UNCONFIRMED, False


def track_roster(hr, field, round_number, done_emails, strict_application=False):
    """차수 하나의 대상 명단을 가린다. build_track과 원본 확인표(intake_plan)가 같은 규칙을 쓰도록 한 곳에 둔다.

    신청여부는 신청차수보다 먼저 가른다: 신청 X는 신청차수가 비어 있어도 「차수가 달라 건너뜀」 속으로 사라지지 않고 NotApplied 시트로 간다.
    기본 규칙에서는 신청 X여도 Monito 응시를 마친 사람은 실제 결과를 따라 신청자로 남긴다. strict_application이면 O가 아닌 사람은 모두 뺀다(barred).
    이 차수 Monito 응시를 마친 사람은 신청차수와 관계없이 결과 파일의 차수로 넣고, 응시하지 않은 사람만 신청차수로 가른다 (고객 담당자 11/11 · J91).
    → notApplied · barred(이메일 집합), scoped {이메일: 인사 행들}(이 분야의 대상), trackPeople(그중 이 차수), otherRound(그중 다른 차수),
      byResultRound(trackPeople 가운데 신청차수가 이 차수가 아닌 응시 완료자)
    """
    groups, status = hr["groups"], hr["status"]
    not_applied = {email for email, state in status.items() if state == NOT_APPLIED}
    barred = {email for email, state in status.items() if state != APPLIED} if strict_application else set()
    scoped = {email: rows for email, rows in groups.items()
              if text(rows[0]["신청분야"]) == field and email not in barred and (email not in not_applied or email in done_emails)}
    track_people, by_result_round = {}, set()
    for email, rows in scoped.items():
        if email in done_emails:
            try:
                applied_here = application_round(rows[0]["신청차수"]) == round_number
            except ConversionError:
                applied_here = False
            track_people[email] = rows[0]
            if not applied_here:
                by_result_round.add(email)
        elif application_round(rows[0]["신청차수"]) == round_number:
            track_people[email] = rows[0]
    return {"notApplied": not_applied, "barred": barred, "scoped": scoped, "trackPeople": track_people,
            "otherRound": scoped.keys() - track_people.keys(), "byResultRound": by_result_round}


def summarize_field_names(groups, status):
    """사람(첫 행 기준)마다 「26년 신청 분야」 표기를 세어 보고서에 싣는 꼴로 정리한다. 사람 이름 · 이메일은 싣지 않는다.

    converted: 표준 이름과 글자가 달라 바꾼 표기(원문 → 표준 이름), unknown: 표준 이름도 별칭도 아니어서 변환하지 않는 값,
    pending: 표준 분야이지만 결과 파일 이름이 아직 정해지지 않은 분야. 신청여부가 X인 사람의 빈 분야는 분야 미정이 정상이라 unknown에 세지 않는다.
    """
    converted, unknown, pending = Counter(), Counter(), Counter()
    for email, people in groups.items():
        raw, field = people[0]["신청분야원문"], text(people[0]["신청분야"])
        if field not in std.NOTICE_OF:
            if raw or status[email] != NOT_APPLIED:
                unknown[raw or EMPTY_FIELD] += 1
            continue
        if raw != field:
            converted[(raw, field)] += 1
        if field in std.PENDING_FIELDS:
            pending[field] += 1
    return {"converted": [{"value": value, "standard": standard, "people": count} for (value, standard), count in sorted(converted.items())],
            "unknown": [{"value": value, "people": count} for value, count in sorted(unknown.items())],
            "pending": [{"value": value, "people": count} for value, count in sorted(pending.items())]}


def field_mismatch_hint(rows, field, aliases):
    """Monito 완료자의 인사 신청 분야가 이 차수의 분야와 다를 때 오류 문구에 덧붙일 원인. 인사 파일에 없는 사람이면 빈 문자열."""
    if not rows:
        return ""
    raw, mapped = rows[0]["신청분야원문"], text(rows[0]["신청분야"])
    if mapped in std.NOTICE_OF:
        shown_as = mapped if raw == mapped else f"{raw}({mapped})"
        return f" 인사 파일의 「26년 신청 분야」는 「{shown_as}」로 이 차수의 분야({field})와 다릅니다."
    return (f" 인사 파일의 「26년 신청 분야」 값 「{raw or EMPTY_FIELD}」이(가) 표준 분야 이름도 별칭표({aliases.source})에 적힌 표기도 아니어서 "
            f"{field}로 보지 못했습니다. 인사 파일을 고치거나 별칭표에 더합니다(docs/변환기_사용법.md의 「별칭표」 절).")


def bonus_names(value):
    """「가점 반영 자격증」 칸: ;로 나눠 앞뒤 공백을 빼고, 빈 항목은 버리고, 적힌 순서대로(같은 이름은 처음 것만). Excel 오류값은 빈칸."""
    raw = text(value)
    if EXCEL_ERROR.fullmatch(raw):
        return []
    return list(dict.fromkeys(name for name in (text(part) for part in raw.split(";")) if name))


def bonus_of(people):
    """사람(같은 이메일의 행들)의 가점 정보와 두 열이 맞지 않는 종류: E(O인데 이름 없음) · F(이름만 있음) · G(O · 빈칸 · X 외의 값).
    돌려주는 값은 (가점 여부, 이름 목록, 종류, G의 첫 값)이다. 여러 행이면 하나라도 O면 O이고 이름은 행 순서대로 합친다."""
    marks = ["" if EXCEL_ERROR.fullmatch(text(person["자격증 가점 여부"])) else text(person["자격증 가점 여부"]) for person in people]
    names = list(dict.fromkeys(name for person in people for name in bonus_names(person["가점 반영 자격증"])))
    bonus = any(mark.upper() == "O" for mark in marks)
    odd = next((mark for mark in marks if mark and mark.upper() != "O" and mark.upper() not in BONUS_ZERO_MARKS), "")
    mismatch = "G" if odd else "F" if not bonus and names else "E" if bonus and not names else ""
    return bonus, names, mismatch, odd


def load_hr(path, aliases=None):
    """인사기본사항은 보통 사람마다 한 행이다(같은 이메일의 행이 여럿이면 합친다). 쓰는 열을 찾아 이메일(전달 주소)로 사람을 묶는다.

    「26년 신청 분야」는 별칭표(aliases, 기본은 backend/name_aliases.json)로 표준 분야 이름에 맞춘다.
    맞춘 값이 신청분야이고 파일에 적힌 값은 신청분야원문에 남는다. 맞출 수 없는 값은 그대로 두어 변환 대상에서 빠지고 보고서에 적힌다.
    「26년 신청여부」는 사람마다 신청(O) · 미신청(X) · 미확인(빈 칸 등)으로 읽어 status에 담고, build_track이 미신청을 신청 정보에서 뺀다.
    자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(;로 구분한 이름) 두 열로만 정해 bonus에 담는다(J98).
    """
    if aliases is None:
        aliases = load_aliases()
    header, lines = rows_of(path)
    headers = [name for name in header if name]
    columns = {key: find_header(headers, names) for key, names in HR_COLUMNS.items()}
    missing = [key for key in HR_REQUIRED if not columns[key]]
    if missing:
        bonus_hint = (" 자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(결과지에 보일 자격증 이름, 여러 개면 ;로 구분) 두 열로만 정하므로 "
                      "두 열이 모두 있어야 합니다(열 위치는 상관없고 열 이름이 같아야 합니다)." if any(key in BONUS_COLUMNS for key in missing) else "")
        raise ConversionError("인사 파일에서 필수 열을 찾지 못했습니다: " + ", ".join(column_label(key, HR_COLUMNS[key]) for key in missing)
                              + ". 첫 행의 열 이름이 안내와 같은지 확인해 주세요." + bonus_hint, single("shape", {"role": "hr", "name": Path(path).name}))
    profile = {key: find_header(headers, names) for key, names in PROFILE.items()}
    warnings = []
    lacking = [column_label(key, HR_COLUMNS[key]) for key, name in columns.items() if not name and key != "사번"]
    if lacking:
        warnings.append(f"인사 파일에서 열을 찾지 못해 빈 값으로 두었다: {', '.join(lacking)}")
    lacking = [column_label(key, PROFILE[key]) for key, name in profile.items() if not name]
    if lacking:
        warnings.append(f"인사 파일에서 결과 테이블용 열을 찾지 못해 빈 값으로 두었다: {', '.join(lacking)}")

    groups, without_email = {}, 0
    for values in lines:
        row = dict(zip(header, values))
        email = email_of(row.get(columns["이메일"]))
        if not email:
            without_email += 1
            continue
        person = {key: row.get(name) if name else None for key, name in columns.items()}
        person["profile"] = {key: text(row.get(name)) if name else "" for key, name in profile.items()}
        person["신청분야원문"] = text(person["신청분야"])
        person["신청분야"] = aliases.field_name(person["신청분야원문"]) or person["신청분야"]
        groups.setdefault(email, []).append(person)
    target = set(std.TARGET_FIELDS)
    states = {email: application_state(people) for email, people in groups.items()}
    status = {email: state for email, (state, _) in states.items()}
    blank_status = {email for email, (_, blank) in states.items() if blank}
    for email, people in groups.items():
        for key in HR_PERSON_COLUMNS:
            if len({plain(person[key]) for person in people}) > 1:
                raise ConversionError(f"{shown(email)}: 같은 사람의 행끼리 「{key}」 값이 다릅니다.", single("value", {"role": "hr", "name": Path(path).name}))
        # 신청 X인 사람은 이메일이 이메일 꼴이 아니어도 변환을 멈추지 않는다(신청자가 아니어서 메일을 받지 않는다). 그 사람은 build_track이 건너뛰고 알린다
        if text(people[0]["신청분야"]) in target and status[email] != NOT_APPLIED and not email_shaped(email):
            raise ConversionError(f"{shown(email)}: 이메일 형식이 아닙니다.", single("value", {"role": "hr", "name": Path(path).name}))

    field_names = {"aliasFile": aliases.source, **summarize_field_names(groups, status)}
    if field_names["converted"]:
        detail = ", ".join(f"{item['value']} → {item['standard']} {item['people']}명" for item in field_names["converted"])
        warnings.append(f"인사 파일 {len(groups)}명 중 {sum(item['people'] for item in field_names['converted'])}명({detail})의 「26년 신청 분야」를 "
                        f"별칭표({aliases.source})의 규칙으로 표준 분야 이름에 맞춰 변환했다. 별칭표의 규칙은 Contoso 회신(2026-11-03 「1_인사기본사항」 분야 표기 변환표)을 따른다")
    # 신청여부 X인 사람은 분야와 상관없이 NotApplied 시트로 가므로 아래 「건너뛰었다」 목록에 세지 않는다
    with_field = Counter(text(people[0]["신청분야"]) for email, people in groups.items() if status[email] == NOT_APPLIED and text(people[0]["신청분야"]))
    if with_field:
        detail = ", ".join(f"{name} {count}명" for name, count in sorted(with_field.items()))
        warnings.append(f"인사 파일 {len(groups)}명 중 신청여부가 X인데 「26년 신청 분야」가 적힌 {sum(with_field.values())}명({detail})은 신청여부를 따라 "
                        f"신청 정보(Data)에 넣지 않고 {NOT_APPLIED_SHEET} 시트에만 넣는다 (변환 대상 분야 이름이면 그 분야 묶음에만, 아니면 모든 묶음에 넣는다. "
                        "Monito 응시를 마친 사람은 실제 결과를 따른다). 신청여부와 신청 분야가 서로 맞는지 인사 파일을 확인한다")
    outside = {email: people[0] for email, people in groups.items() if text(people[0]["신청분야"]) not in target and status[email] != NOT_APPLIED}
    if outside:
        # 결과 파일 이름이 아직 없는 표준 분야(QA·TA·AA 등)와 표준 분야 이름이 아닌 값(오타·옛 이름·빈 칸)은 고칠 곳이 달라 따로 알린다
        pending = {email: person for email, person in outside.items() if text(person["신청분야"]) in std.PENDING_FIELDS}
        unknown = {email: person for email, person in outside.items() if email not in pending}
        if unknown:
            fields = Counter(text(person["신청분야"]) or EMPTY_FIELD for person in unknown.values())
            detail = ", ".join(f"{name} {count}명" for name, count in sorted(fields.items()))
            warnings.append(f"인사 파일 {len(groups)}명 중 {len(unknown)}명({detail})은 변환 대상 분야가 아니어서 건너뛰었다 "
                            f"(「26년 신청 분야」가 표준 분야 이름이거나 별칭표({aliases.source})에 적힌 표기여야 변환한다. "
                            "표준 이름은 docs/변환기_사용법.md의 표, 별칭 추가 방법은 같은 문서의 「별칭표」 절 참고)")
        if pending:
            fields = Counter(text(person["신청분야"]) for person in pending.values())
            detail = ", ".join(f"{name} {count}명" for name, count in sorted(fields.items()))
            warnings.append(f"인사 파일 {len(groups)}명 중 {len(pending)}명({detail})은 Monito 결과 파일 이름이 아직 정해지지 않은 분야라 변환하지 않았다")
        with_vibe = sum(1 for person in outside.values() if has_vibe_value(person))
        if with_vibe:
            warnings.append(f"건너뛴 사람 중 {with_vibe}명은 인사 파일에 바이브코딩 값이 있으나 변환 대상 분야가 아니라 vibe 시트에 넣지 않았다")
    if without_email:
        warnings.append(f"이메일이 비어 있는 인사 행 {without_email}건은 사람을 식별할 수 없어 건너뛰었다")
    # 자격증 가점(J98): 이메일이 있는 모든 사람의 두 열을 읽고, 서로 맞지 않는 사람은 종류별로 세어 한 줄로 알린다
    bonus, mismatches, odd_values = {}, Counter(), Counter()
    for email, people in groups.items():
        has_bonus, names, mismatch, odd = bonus_of(people)
        bonus[email] = {"bonus": has_bonus, "names": names}
        if mismatch:
            mismatches[mismatch] += 1
        if mismatch == "G":
            odd_values[odd] += 1
    if mismatches:
        parts = []
        if mismatches["E"]:
            parts.append(f"{BONUS_WARNING['E']} {mismatches['E']}명(가점 여부 O인데 가점 반영 자격증이 빈칸 → +5점, 결과지에는 「가점 자격증 보유」)")
        if mismatches["F"]:
            parts.append(f"{BONUS_WARNING['F']} {mismatches['F']}명(가점 0점, 결과지에는 「해당 없음」)")
        if mismatches["G"]:
            values = ", ".join(f"{value} {count}명" for value, count in sorted(odd_values.items()))
            parts.append(f"{BONUS_WARNING['G']} {mismatches['G']}명(값: {values} → 가점 0점)")
        warnings.append(f"인사 파일의 자격증 가점 두 열(「자격증 가점 여부」·「가점 반영 자격증」)이 서로 맞지 않는 {sum(mismatches.values())}명: "
                        f"{', '.join(parts)}. 인사 파일을 확인한다 (X는 빈칸과 같이 0점으로 보고 알리지 않는다 · Contoso 확인 11-19)")
    counts = Counter(status.values())
    undetermined = sum(1 for email, state in status.items() if state == NOT_APPLIED and text(groups[email][0]["신청분야"]) not in target)
    application = {"applied": counts[APPLIED], "notApplied": counts[NOT_APPLIED], "unconfirmed": counts[UNCONFIRMED],
                   "notAppliedFieldUndetermined": undetermined}
    return {"groups": groups, "rows": len(lines), "warnings": warnings, "hasEmployeeNo": bool(columns["사번"]),
            "hasVibe": bool(columns["바이브응시"] and columns["바이브점수"]), "aliases": aliases, "fieldNames": field_names,
            "status": status, "statusBlank": blank_status, "application": application, "bonus": bonus}


def test_address(original, index, recipients):
    base = recipients[index % len(recipients)]
    local, _, domain = base.partition("@")
    tag = re.sub(r"[^a-z0-9-]", "", original.split("@")[0].lower())
    return email_of(f"{local}+{tag}@{domain}")


def exam_day(value):
    if isinstance(value, datetime):
        return value.date()
    try:
        return date.fromisoformat(text(value)[:10])
    except ValueError:
        raise ConversionError(f"시작시간을 날짜로 읽을 수 없습니다 ({text(value) or '비어 있음'}). YYYY-MM-DD로 시작하는 값이어야 합니다.") from None


def number(value, what):
    """셀 값을 숫자로. 비었거나 숫자가 아니면 무엇이 문제인지 알려 준다."""
    try:
        return float(value)
    except (TypeError, ValueError):
        raise ConversionError(f"{what} 값을 숫자로 읽을 수 없습니다 ({text(value) or '비어 있음'}).") from None


def history_date_arg(value):
    """--history-date 값. YYYY-MM-DD만 받고, 틀리면 무엇을 고칠지 알려 준다."""
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise argparse.ArgumentTypeError(f"날짜는 YYYY-MM-DD 형식으로 적습니다 (예: {DEFAULT_HISTORY_DATE.isoformat()}). 받은 값: {value!r}") from None


def criteria_version_arg(value):
    """--criteria-version 값. 채점 스크립트가 Settings에서 읽는 것과 같게(NFKC·앞뒤 공백 제거) 다듬고, 빈 값은 받지 않는다."""
    cleaned = unicodedata.normalize("NFKC", value).strip()
    if not cleaned:
        raise argparse.ArgumentTypeError(f"기준 버전이 비었습니다. 앱이 실행 행에 적는 값(기본값 {APP_CRITERIA_VERSION})을 적습니다. 받은 값: {value!r}")
    return cleaned


def history_expiry(day):
    """2025년 결과의 유효만료일: 응시일 +2년. 2월 29일은 2월 28일로 맞춘다."""
    try:
        return day.replace(year=day.year + HISTORY_VALID_YEARS)
    except ValueError:
        return date(day.year + HISTORY_VALID_YEARS, 2, 28)


def align_skill_names(questions, defined_names):
    """매핑의 스킬명이 정의의 스킬명과 괄호 설명만 다를 때(「SAP ERP 공통사항」 ↔ 「SAP ERP 공통사항 (전략, 아키텍처, …)」,
    「AX 역량 (SE 및 BA 공통)」 ↔ 「AX 역량」) 정의의 표기로 바꾼다. 공백 · 대소문자만 다른 이름은 그대로 두고(뒤에서 맞춘다),
    후보가 둘 이상이면 바꾸지 않는다. 바꾼 문항 수를 돌려준다. src/engine/convert/mappingNames.ts와 같다."""
    core = load_core_skills()

    def bare_key(name):
        return core.name_key(core.chart_label(name))

    exact = {core.name_key(name) for name in defined_names}
    renamed = 0
    for question in questions:
        key = core.name_key(question["skill"])
        if key in exact:
            continue
        bare = bare_key(question["skill"])
        hits = [name for name in defined_names
                if (bare_key(name) == key and core.name_key(name) != key) or (core.name_key(name) == bare and bare != key)]
        if len(hits) == 1:
            question["skill"] = hits[0]
            renamed += 1
    return renamed


def apply_core_definitions(track, questions, catalog, label=None, mapping_mode=False):
    """문항의 핵심스킬명을 핵심스킬 정의의 표기로 맞춘다. 정의에 없는 이름이 있으면 변환을 멈춘다.

    track은 표준 분야 이름(정의의 분야), label은 메시지에 쓸 차수 이름(없으면 track)이다.
    mapping_mode(J113, uses_mapping_skills)면 정의의 구성요소 표시명도 스킬 이름으로 받는다(mapping_skills_for_standard_field).
    표준 분야명이 아닌 트랙에는 정의를 적용하지 않는다(None). 그 밖에는 변환 보고에 싣는 비교 결과를 돌려준다.
    """
    label = label or track
    core = load_core_skills()
    try:
        entry = core.standard_entry(catalog, track)
    except core.CoreSkillDefinitionError:
        return None
    if mapping_mode:
        skills = core.mapping_skills_for_standard_field(catalog, track)
        compare = core.compare_mapping_skill_names
    else:
        skills = core.skills_for_standard_field(catalog, track)
        compare = core.compare_skill_names
    renamed = align_skill_names(questions, [skill["name"] for skill in skills])
    compared = compare(catalog, track, [question["skill"] for question in questions])
    if compared["notInDefinition"]:
        unknown = ", ".join("「" + name + "」" for name in compared["notInDefinition"])
        defined = ", ".join("「" + skill["name"] + "」" for skill in skills)
        kind = "스킬(핵심스킬명 · 구성요소 표시명)" if mapping_mode else "스킬"
        raise ConversionError(f"{label}: 문항별 핵심스킬 매핑의 스킬명이 핵심스킬 정의에 없습니다 - {unknown}. "
                              f"정의의 {track} {kind}: {defined}. 매핑 파일의 스킬명을 정의와 맞춰 주세요.",
                              cross("skills", {"role": "mapping"}, {"role": "core"}))
    names = {core.name_key(skill["name"]): skill["name"] for skill in skills}
    for question in questions:
        fixed = names[core.name_key(question["skill"])]
        renamed += fixed != question["skill"]
        question["skill"] = fixed
    return {"field": entry["field"], "matched": compared["matched"], "withoutQuestions": compared["withoutQuestions"],
            "renamedQuestions": renamed, "mappingSkills": mapping_mode}


def build_track(track, files, hr, history_date=None, recipients=None, vibe_tracks=frozenset(), core_catalog=None, history_assumed=False,
                completed_elsewhere=frozenset(), include_non_takers=True, criteria_version=APP_CRITERIA_VERSION, strict_application=False,
                taken_elsewhere=frozenset(), results_elsewhere=frozenset()):
    """차수(표준 결과 파일 이름) 하나를 입력 묶음 하나로 바꾼다. track은 차수 이름(예: PM, PM 온라인, SW(WEB) 2차수)이다.

    같은 분야·차수에 결과 파일이 둘 이상(오프라인·온라인)이면 응시하지 않은 신청자는 어느 쪽 응시자인지 알 수 없으므로
    include_non_takers가 참인 한 묶음에만 넣고, 다른 쪽에서 응시를 마친 사람(completed_elsewhere)은 이 묶음에서 뺀다.
    criteria_version은 운영 기준표 Settings에 싣는 기준 버전이다. 앱의 실행 행과 같아야 앱이 결과를 받는다.
    strict_application이 참이면 「26년 신청여부」가 O가 아닌 사람(X · 빈 칸 · 읽을 수 없는 값)은 Monito 응시를 마쳤어도 대상에서 뺀다
    (옛 엄격 규칙, 결정기록 J32 ③). 앱 · 스킬은 11/9 요청서에 따라 J76부터 끈 채로 쓴다: 응시를 마친 사람은 신청여부와 관계없이 응시자다.
    results_elsewhere는 다른 묶음에서 결과를 받는 신청 X 응시자로, NotApplied 시트에만 쓴다 (not_applied_results).
    """
    sitting = sitting_for(track)
    field, round_number = sitting.field, sitting.round
    vibe_on = load_processing().vibe_enabled(YEAR)
    # 바이브를 반영하지 않는 연도(결정기록 J73)에는 넘겨받은 바이브 분야가 있어도 바이브 대상으로 보지 않는다
    is_vibe = vibe_on and field in vibe_tracks
    employee_note = ("사번은 인사 파일의 사번 열 값을 선택 속성으로만 싣는다 (식별에는 쓰지 않는다)" if hr["hasEmployeeNo"]
                     else "인사 파일에 사번 열이 없어 사번은 비워 둔다 (식별에는 쓰지 않는다)")
    report = {"track": track, "sitting": {"field": field, "round": round_number, "online": sitting.online, "base": sitting.base, "slug": sitting.slug},
              "files": {key: path.name for key, path in files.items() if path is not None}, "warnings": list(hr["warnings"]), "notices": [], "assumptions": [
        "문항 배점은 Word에 없어 기준 정보 통합파일(선다·단답 5점, 서술형 20점)로 정했다",
        f"사람은 인사 파일의 이메일(전달 주소)로 식별하고 앱 내부 식별 키는 앱이 이메일에서 만든다. {employee_note}",
        "스킬 구간 강점 75 이상·보완 50 이상은 앱 certRules.skillLevel 값을 따랐다",
        ("바이브코딩은 인사 파일의 20점 만점 값을 환산 없이 쓴다 (앱의 바이브 대상 직무만)" if vibe_on
         else f"{YEAR}년은 바이브코딩을 반영하지 않아(Contoso 결정) 인사 파일의 바이브코딩 값을 어느 분야에도 넣지 않았다"),
        f"Monito 응시를 마친 사람은 인사 파일의 「신청차수」와 관계없이 결과 파일 이름의 차수({round_number}차수)로 처리했다. "
        f"응시하지 않은 신청자는 「신청차수」가 {round_number}인 사람만 이 차수에 넣었다 (비어 있으면 {ROUND}차수). "
        "「26년 신청 분야」는 표준 분야 이름(대소문자·띄어쓰기는 가리지 않는다)이거나 별칭표에 적힌 표기일 때만 그 분야로 봤다. "
        "비슷한 이름으로 분야를 짐작하지 않는다",
        "「26년 신청여부」는 O(○·Y)를 신청, X(×·N)를 미신청으로 읽었다 (Contoso 10/26 고객 담당자: 응시 여부 = 26년 신청여부. ○·Y와 ×·N은 같은 뜻으로 받는 가정). "
        "빈 칸이거나 O·X로 읽을 수 없는 값은 신청자로 두고 「신청여부 미확인」으로 알린다. 미신청은 신청 정보(Data)와 인사 시트에 넣지 않고 "
        f"신청정보 파일의 {NOT_APPLIED_SHEET} 시트에만 넣는다 (신청 차수는 보지 않는다. Monito 응시를 마친 사람은 실제 결과를 따라 신청자로 둔다)",
    ]}
    report["fieldNames"] = dict(hr["fieldNames"])
    if history_assumed and history_date:
        report["assumptions"].append(
            f"2025년 결과의 응시일은 받은 자료에 없어 --history-date 미지정 기본값 {history_date.isoformat()}을 썼다 (가정값). "
            f"유효만료일은 응시일 +{HISTORY_VALID_YEARS}년으로 가정했다")

    skipped_tables = []
    questions, spares = parse_question_doc(files["word"], skipped_tables)
    if skipped_tables:
        report["warnings"].append(word_skipped_tables_warning(track, skipped_tables))
    report["spareQuestionsExcluded"] = len(spares)
    report["spareQuestionTitles"] = list(spares)
    mapping = []
    from_area = {"byName": 0, "byDetail": 0}
    standard_field = core_catalog is not None and field in {entry["standard"] for entry in core_catalog["standardFields"]}
    # J113(Contoso 12/2 메일 1번): 매핑 판정 분야의 2026년 회차는 Word의 출제영역 · 핵심스킬 줄을 보지 않고 매핑 파일로만 정한다
    #   (정의 파일이 없어도 Word 줄은 보지 않는다. 구성요소 표시명을 스킬 이름으로 받는 것은 정의 파일이 있을 때만이다)
    mapping_mode = load_core_skills().uses_mapping_skills(field, YEAR)
    if mapping_mode:
        for question in questions:
            question.pop("skill", None)
    elif standard_field:
        from_area = resolve_word_skills(questions, load_core_skills().skills_for_standard_field(core_catalog, field))
    from_word = sum(1 for question in questions if question.get("skill"))
    if from_word < len(questions):
        if files.get("mapping") is None:
            reason = (f"{YEAR}년 {field}는 핵심스킬을 매핑 파일로 정하므로(J113)" if mapping_mode else
                      "Word의 출제영역으로 핵심스킬을 정할 수 없어(출제영역 행이 없거나 핵심스킬 이름과 맞지 않음)")
            raise MissingFileError(f"{track}: 문항 {len(questions) - from_word}개는 {reason} 문항별 핵심스킬 매핑 파일이 필요합니다. "
                                   "입력 폴더에 이름에 「핵심스킬매핑」이 든 파일을 넣거나 --mapping-file로 지정해 주세요.",
                                   cross("mapping", {"role": "word"}, {"role": "mapping"}))
        sheet_name = mapping_sheet(files["mapping"], files["word"], sitting)
        try:
            mapping = parse_mapping(files["mapping"], sheet_name)
        except MissingSheetError as error:
            # Word Set이 매핑 시트를 정하므로 시트가 없으면 두 파일이 서로 맞지 않는 것이다
            error.fault = cross("mapping", {"role": "word"}, {"role": "mapping", "name": Path(files["mapping"]).name})
            raise
    report["skillsFromWord"] = from_word
    report["skillsFromWordArea"] = from_area
    if from_area["byDetail"]:
        report["warnings"].append(f"{track}: 문항 {from_area['byDetail']}개는 Word 출제영역의 세부 항목이 핵심스킬 정의의 구성요소와 겹쳐 스킬을 짐작했다(Contoso 확인 필요)")
    unmapped, gaps = [], []
    # 같은 제목의 문항도 매핑 행과 순서로 맞도록 Word 문항 전체를 한꺼번에 잇는다
    mapped_at = match_titles([question["title"] for question in questions], [title for title, _ in mapping])
    for question, at in zip(questions, mapped_at):
        if not question.get("skill"):
            question["skill"] = None if at is None else mapping[at][1]
            if not question["skill"]:
                unmapped.append(question["title"])
        empty = [label for name, label in (("answer", "정답"), ("explanation", "해설")) if not question.get(name)]
        if empty:
            gaps.append(f"「{question['title']}」({'·'.join(empty)})")
    if gaps:
        raise ConversionError(word_gaps_message(track, gaps), single("value", {"role": "word"}))
    report["questionCount"] = len(questions)
    report["questionPointsTotal"] = sum(q["max"] for q in questions)
    report["unmappedQuestions"] = unmapped
    if unmapped:
        raise ConversionError(f"{track}: 매핑 안 된 문항 {len(unmapped)}건: {unmapped}", cross("mapping", {"role": "word"}, {"role": "mapping"}))
    core_summary = apply_core_definitions(field, questions, core_catalog, track, mapping_mode) if core_catalog is not None else None
    report["coreSkills"] = {"file": core_catalog["source"] if core_catalog is not None else None,
                            "applied": core_summary is not None, **(core_summary or {})}
    if core_summary and core_summary["renamedQuestions"]:
        report["warnings"].append(f"{track}: 문항 {core_summary['renamedQuestions']}개의 핵심스킬명이 정의와 표기만 달라 정의의 표기로 바꿨다")
    if core_summary and core_summary["withoutQuestions"]:
        report["warnings"].append(
            f"{track}: 핵심스킬 정의에는 있으나 문항이 없는 스킬 {len(core_summary['withoutQuestions'])}개"
            f"({', '.join(core_summary['withoutQuestions'])})는 후보 스킬에서 빠진다. 출제하지 않은 영역인지 Contoso 확인이 필요하다")
    total_points = sum(q["max"] for q in questions)
    if total_points != 100:
        hint = f" 「문제제목」 줄이 없어 건너뛴 Word 표가 있습니다: {', '.join(skipped_tables)}." if skipped_tables else ""
        raise ConversionError(f"{track}: 문항 배점 합계가 {total_points}점입니다.{hint}", single("value", {"role": "word"}))

    quiz_header, quiz, quiz_cells = sheet_rows(files["quiz"], ("이메일", "상태"))
    if not any(column.startswith("[점수]") for column in quiz_header):
        raise ConversionError(f"{track}: {files['quiz'].name}에 「[점수] - 문항제목」 열이 없습니다. Monito 문항별 결과(quiz_and_essay_results) 파일이 맞는지 확인해 주세요.",
                              single("shape", {"role": "quiz", "name": files["quiz"].name}))
    results = {email_of(r["이메일"]): r for r in records(files["results"], required=("이메일", "시작시간", "총점", "원점수"))}
    links, link_conflicts = {}, set()
    for r in records(files["links"], required=("이메일", "URL")):
        email, url = email_of(r["이메일"]), text(r["URL"])
        if url and links.get(email) and links[email] != url:
            link_conflicts.add(email)
        if url or email not in links:
            links[email] = url
    statuses = Counter(text(r.get("상태")) for r in quiz)
    report["monitoStatuses"] = dict(statuses)
    done = [r for r in quiz if text(r.get("상태")) == "완료"]
    # 점수는 열 이름이 같은 열(같은 제목의 문항)도 따로 읽도록 원래 행에서 열 위치로 읽는다
    done_cells = [cells for r, cells in zip(quiz, quiz_cells) if text(r.get("상태")) == "완료"]

    # 이 차수(결과 파일 이름의 N차수) Monito 응시를 마친 사람은 신청차수와 관계없이 이번 변환 대상이다 (고객 담당자 11/11 · J91).
    # 응시하지 않은 신청자만 신청차수가 N인 사람을 이 차수의 미응시자로 넣는다.
    # 신청여부는 차수보다 먼저 가른다: 신청 X는 신청차수가 비어 있어도 「차수가 달라 건너뜀」 속으로 사라지지 않고 NotApplied 시트로 간다.
    # 신청 X여도 Monito 응시를 마친 사람은 실제 결과를 따라 신청자로 남긴다.
    groups, status = hr["groups"], hr["status"]
    done_emails = {email_of(r["이메일"]) for r in done}
    roster = track_roster(hr, field, round_number, done_emails, strict_application)
    not_applied, barred, scoped = roster["notApplied"], roster["barred"], roster["scoped"]
    track_people, other_round = roster["trackPeople"], roster["otherRound"]
    if other_round:
        report["warnings"].append(f"{track}: 신청차수가 {round_number}{subject_particle(round_number)} 아닌 {len(other_round)}명은 "
                                  f"{round_number}차수 변환 대상이 아니어서 건너뛰었다 (이 차수 Monito 응시를 마치지 않은 사람만 센다)")
    known_rounds = sorted({sibling.round for sibling in std.ALL_SITTINGS_OF_FIELD[field]})
    stray_rounds = Counter(application_round(scoped[email][0]["신청차수"]) for email in other_round)
    stray_rounds = {number_: count for number_, count in stray_rounds.items() if number_ not in known_rounds}
    if stray_rounds:
        listed = ", ".join(f"{number_}차수 {count}명" for number_, count in sorted(stray_rounds.items()))
        report["warnings"].append(f"{field}: 신청차수가 표준 결과 파일 이름에 없는 사람이 있다 ({listed}). 이 분야의 표준 이름에 있는 차수는 "
                                  f"{', '.join(str(r) + '차수' for r in known_rounds)}뿐이라 변환하지 않았다")

    titles = [q["title"] for q in questions]
    score_columns = score_columns_of(quiz_header, titles, track)
    repeated = number_repeated_titles(questions, track)
    if repeated:
        report["warnings"].append(f"{track}: Word에 제목이 같은 문항이 있어({', '.join(f'「{title}」 {count}개' for title, count in repeated)}) "
                                  "결과에서 따로 보이도록 제목 뒤에 문항 순서대로 (1)·(2)를 붙였다. Monito 점수 열과 핵심스킬 매핑 행은 같은 제목 안의 순서로 맞췄다")

    if roster["byResultRound"]:
        report["notices"].append(f"{track}: 인사 파일의 신청차수가 {round_number}{subject_particle(round_number)} 아닌 Monito 응시 완료자 "
                                 f"{len(roster['byResultRound'])}명은 Monito 결과 차수({round_number}차수)로 처리했다")
    skipped = set()
    barred_done = done_emails & barred
    if barred_done:
        report["warnings"].append(f"{track}: 신청여부가 O가 아닌(X · 빈 칸 · 읽을 수 없는 값) Monito 완료자 {len(barred_done)}명은 제외했다. "
                                  "신청여부가 맞는지 인사 파일을 확인한다")
        skipped = skipped | barred_done
    twice = done_emails & completed_elsewhere
    # 신청 분야가 이 분야가 아닌(표준 분야이거나 빈 칸) 응시 완료자는 응시한 분야(이 차수)로 결과를 만든다 (Contoso 11/9 회신 · J72). Case는 판정 규칙이 정한다
    cross_takers = {}
    for email in done_emails:
        rows = groups.get(email)
        if email in skipped or not rows or email in barred:
            continue
        applied = text(rows[0]["신청분야"])
        if applied != field and (applied == "" or applied in std.NOTICE_OF):
            cross_takers[email] = rows[0]
    if cross_takers:
        report["warnings"].append(f"{track}: 인사 파일의 신청 분야가 {field}가 아닌 Monito 응시 완료자 {len(cross_takers)}명은 응시한 분야({field})로 결과를 만들었다 "
                                  "(Contoso 11/9 회신). Case는 주 기술분야·응시 분야로 판정한다")
    # 인사 파일에 없거나 신청 분야 표기를 읽을 수 없는 응시 완료자는 변환을 멈추지 않고 빼서 알린다(검토 대상)
    outsiders = {email for email in done_emails if email not in skipped and email not in cross_takers
                 and (email not in groups or text(groups[email][0]["신청분야"]) != field)}
    absent = unreadable = 0
    if outsiders:
        absent = sum(1 for email in outsiders if email not in groups)
        unreadable = len(outsiders) - absent
        report["warnings"].append(f"{track}: Monito 응시 완료자 중 인사 파일에 없는 {absent}명 · 신청 분야 표기를 읽을 수 없는 {len(outsiders) - absent}명은 결과를 만들지 않고 제외했다. "
                                  "인사 파일과 Monito 결과를 검토한다")
        skipped = skipped | outsiders
    if twice:
        report["warnings"].append(f"{track}: 같은 분야·차수의 다른 결과 파일에서도 응시를 마친 사람 {len(twice)}명은 두 묶음에 모두 들어간다. "
                                  "한 사람이 두 번 응시한 것이 맞는지 확인한다")
    members = track_people.keys() - completed_elsewhere - taken_elsewhere if include_non_takers else frozenset()
    people = sorted((done_emails - skipped) | members)
    # NotApplied 시트에는 신청 X 가운데 분야가 이 묶음의 분야인 사람과, 분야가 비었거나 변환 대상 분야가 아니어서 어느 묶음에도 속하지 않는 사람
    # (모든 묶음에 같은 목록)을 넣는다. 어느 결과 파일에서든 응시를 마친 사람은 실제 결과가 있어 넣지 않는다 (같은 분야 다른 차수에서 결과를 받은 사람 포함 · J76)
    sheet_emails = sorted(email for email in not_applied - (set() if strict_application else done_emails | taken_elsewhere | results_elsewhere) - completed_elsewhere
                          if text(groups[email][0]["신청분야"]) == field or text(groups[email][0]["신청분야"]) not in std.TARGET_FIELDS)
    unaddressable = [email for email in sheet_emails if not email_shaped(email)]
    if unaddressable:
        sheet_emails = [email for email in sheet_emails if email_shaped(email)]
        report["warnings"].append(f"{track}: 신청여부가 X인 사람 중 이메일이 이메일 형식이 아닌 {len(unaddressable)}명은 {NOT_APPLIED_SHEET} 시트에 넣지 않았다. "
                                  "인사 파일의 이메일을 확인한다")
    address = {email: (test_address(email, i, recipients) if recipients else email) for i, email in enumerate([*people, *sheet_emails])}
    if len(set(address.values())) != len(address):
        raise ConversionError(f"{track}: 서로 다른 사람의 전달 주소가 같아집니다. 테스트 사서함 주소를 확인하세요.")
    bundle = {email: person for email, person in track_people.items() if email in address}
    bundle.update(cross_takers)
    for email in bundle:
        if not email_shaped(email):
            raise ConversionError(f"{shown(email)}: 이메일 형식이 아닙니다.", single("value", {"role": "hr"}))
    report["hrRowsMerged"] = (sum(len(rows) - 1 for email, rows in scoped.items() if email in bundle)
                              + sum(len(groups[email]) - 1 for email in cross_takers))
    # 신청 상태별 인원. 신청정보(Data)에 넣은 사람 = 신청 O + 신청여부 미확인 + 신청 X인데 응시를 마친 사람
    state_counts = Counter(status[email] for email in bundle)
    unconfirmed_blank = sum(1 for email in bundle if status[email] == UNCONFIRMED and email in hr["statusBlank"])
    if state_counts[UNCONFIRMED]:
        report["warnings"].append(
            f"{track}: 신청여부 미확인 {state_counts[UNCONFIRMED]}명 - 「26년 신청여부」가 비었거나(빈 칸 {unconfirmed_blank}명) O·X로 읽을 수 없어"
            f"(그 밖의 값 {state_counts[UNCONFIRMED] - unconfirmed_blank}명) 신청 여부를 알 수 없다. 신청자로 두고 변환했다. 인사 파일의 값을 확인한다")
    if state_counts[NOT_APPLIED]:
        report["warnings"].append(
            f"{track}: 신청여부가 X인데 Monito 응시를 마친 {state_counts[NOT_APPLIED]}명은 실제 결과를 따라 신청자·응시자로 넣었다 "
            f"({NOT_APPLIED_SHEET} 시트에는 넣지 않는다). 신청여부가 맞는지 인사 파일을 확인한다")

    dates = Counter()
    link_counts = Counter()
    participants = [["이메일", "응시일", "본진단총점", "Monito개인링크"]]
    responses = [["이메일", "문항제목", "획득점수", "정오답"]]
    comparison = [["이메일", "본진단총점"]]
    for row, cells in zip(done, done_cells):
        email = email_of(row["이메일"])
        if email in skipped:
            continue
        if email not in bundle:
            raise ConversionError(f"{track}: 응시자 {shown(email)}의 인사 정보 또는 신청 분야가 맞지 않습니다."
                                  + field_mismatch_hint(groups.get(email), field, hr["aliases"]), cross("roster", {"role": "quiz"}, {"role": "hr"}))
        result = results.get(email)
        if not result:
            raise ConversionError(f"{track}: results 파일에 {shown(email)}이 없습니다.", cross("roster", {"role": "quiz"}, {"role": "results"}))
        try:
            day = exam_day(result["시작시간"])
            total, raw_total = number(result["총점"], "총점"), number(result["원점수"], "원점수")
        except ConversionError as error:
            raise ConversionError(f"{track}: 응시자 {shown(email)}의 results 값 - {error}", single("value", {"role": "results"})) from None
        dates[day] += 1
        link = links.get(email, "")
        link_counts["missing" if not link else "invalid" if link_problem(link) else "valid"] += 1
        link_counts["conflicting"] += email in link_conflicts
        participants.append([address[email], day.isoformat(), total, link])
        comparison.append([address[email], raw_total])
        for column, at in score_columns:
            question = questions[at]
            value = cells[column] if column < len(cells) else None
            if value is None:
                raise ConversionError(f"{track}: {shown(email)} 「{question['title']}」 점수가 비었습니다.", single("value", {"role": "quiz"}))
            with with_fault(single("value", {"role": "quiz"})):
                score = number(value, f"{track}: {shown(email)} 「{question['title']}」 점수")
            responses.append([address[email], question["title"], score, "정답" if score == question["max"] else "오답"])
    if not dates:
        # 제외 까닭별 인원을 따로 센다(J92). 신청차수가 다른 완료자는 결과 차수로 처리하므로(J91) 까닭에 없다
        raise ConversionError(f"{track}: 변환할 응시자가 없습니다 (Monito 상태별 인원 {dict(statuses)}, 인사 정보가 맞지 않아 제외한 완료자 {len(skipped)}명 - "
                              f"인사 파일에 없는 완료자 {absent}명 / 신청 분야를 읽을 수 없는 완료자 {unreadable}명 / "
                              f"신청여부가 O가 아닌 완료자 {len(barred_done)}명). "
                              "파일이 이 분야·차수의 것이 맞는지, Monito 응시 완료자가 인사 파일에 있고 신청 분야·신청여부가 맞는지 확인해 주세요. "
                              + ("인사 파일에 없는 완료자가 있으면 올린 인사 파일이 최신인지, 그 사람들이 들어 있는지 확인해 주세요. " if absent else "")
                              + "응시를 마친 사람은 인사 파일의 신청차수와 관계없이 결과 파일 이름의 차수로 처리한다.",
                              cross("roster", {"role": "quiz"}, {"role": "hr"}))
    if len(dates) != 1:
        days = ", ".join(f"{day.isoformat()} {count}명" for day, count in sorted(dates.items()))
        raise ConversionError(f"{track}: 응시일이 여러 날입니다 ({days}). 받은 채점 스크립트는 회차 묶음 하나에 응시일 하나만 받습니다. "
                              "Monito results의 시작시간이 맞는지 확인하고, 실제로 응시일이 나뉜 회차라면 응시일별로 나눈 자료를 따로 변환해 주세요.",
                              single("value", {"role": "results"}))
    exam_date = next(iter(dates))
    report["monitoLinks"] = {"participants": len(participants) - 1, **{key: link_counts[key] for key in ("valid", "missing", "invalid", "conflicting")}}
    if link_counts["missing"]:
        report["warnings"].append(
            f"{track}: Monito 개인 링크(invitation_links · result_links)가 없는 응시자 {link_counts['missing']}명. 그 사람의 결과 메일에서는 정오답 확인 칸이 회색 「링크 준비 중」 상자로 나간다. "
            "링크 파일(invitation_links 또는 result_links)에 그 이메일과 URL이 있는지 확인한다")
    if link_counts["invalid"]:
        report["warnings"].append(
            f"{track}: Monito 개인 링크가 앱이 받지 않는 주소인 응시자 {link_counts['invalid']}명. 그 사람의 메일에서는 정오답 확인 칸이 회색 「링크 준비 중」 상자로 나간다. "
            "https://호스트.도메인/… 꼴(공백·역슬래시 없음)로 고친다")
    if link_counts["conflicting"]:
        report["warnings"].append(
            f"{track}: 링크 파일에 같은 이메일이 서로 다른 주소로 여러 번 있는 응시자 {link_counts['conflicting']}명. 마지막 줄의 주소를 썼다")

    # 자격증 가점(J98, Contoso 고객 담당자 11-18): 인사 파일 두 열로만 정한다. 가점 대상(O)인 사람만 06 시트에 「가점 반영 자격증」 이름마다 한 행을
    # 적힌 순서대로 넣고, 이름이 비었으면 HR_BONUS_CERT 한 행을 넣는다. 기준 정보 통합파일의 가점표와 자격명 · 취득일은 보지 않는다
    hr_bonus = hr["bonus"]
    hr_sheet = [["이메일", "성명", "부서", "직급", "사번", "비식별이메일", "리더여부", *PROFILE]]
    applications = [["이메일", "직무분야", "신청연도", "회차"]]
    history = [["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"]]
    certificates = [["이메일", "자격증명", "취득일"]]
    vibe = [["이메일", "바이브점수", "진행상태"]]
    history_candidates, history_elsewhere, rank_codes, vibe_counts = 0, 0, Counter(), Counter()
    for email, person in sorted(bundle.items()):
        rank = text(person["직급"])
        if rank in RANK_CODES:
            rank_codes[rank] += 1
            rank = RANK_CODES[rank]
        hr_sheet.append([address[email], text(person["성명"]), text(person["부서"]), rank, plain(person["사번"]), email,
                         text(person["리더여부"]), *[person["profile"][key] for key in PROFILE]])
        applications.append([address[email], field, YEAR, round_number])
        if text(person["25년응시"]) == "O":
            if (text(person["25년기술분야"]), text(person["25년세부분야"])) in sitting.history:
                history_candidates += 1
                if history_date and person["25년점수"] is not None and text(person["25년등급"]):
                    expires = history_expiry(history_date)
                    history.append([address[email], field, history_date.isoformat(),
                                    number(person["25년점수"], f"{shown(email)}의 25년 점수"),
                                    text(person["25년등급"]), expires.isoformat()])
            else:
                history_elsewhere += 1
        info = hr_bonus.get(email) or {"bonus": False, "names": []}
        if info["bonus"]:
            certificates.extend([address[email], name, None] for name in info["names"] or [HR_BONUS_CERT])
        # 바이브코딩: 인사 파일의 20점 만점 값을 환산 없이 옮기고, 앱의 바이브 대상 직무가 아니면 넣지 않는다
        if is_vibe:
            entry = vibe_entry(person, email)
            if entry:
                vibe.append([address[email], entry[1], entry[0]])
                vibe_counts[entry[0]] += 1
            else:
                vibe_counts["blank"] += 1
        elif has_vibe_value(person):
            vibe_counts["notTarget"] += 1
    recognized_names = sorted({row[1] for row in certificates[1:]})
    if vibe_counts["notTarget"] and not vibe_on:
        report["warnings"].append(
            f"{track}: 인사 파일에 바이브코딩 값이 있는 {vibe_counts['notTarget']}명은 {YEAR}년에 바이브코딩을 반영하지 않아(Contoso 결정) vibe 시트에 넣지 않았다")
    elif vibe_counts["notTarget"]:
        # 이 실행에서 바이브를 넣는 분야는 기본값(채점 스크립트)과 --vibe-tracks를 합친 vibe_tracks다. 기본값만 적으면 --vibe-tracks로 켠 분야가 빠져 헷갈린다
        turned_on = ", ".join(sorted(vibe_tracks)) or "없음"
        report["warnings"].append(
            f"{track}: 인사 파일에 바이브코딩 값이 있는 {vibe_counts['notTarget']}명은 이번 실행의 바이브 대상 직무({turned_on})가 아니어서 vibe 시트에 넣지 않았다. "
            f"대상으로 확정되면 --vibe-tracks \"{','.join(sorted(vibe_tracks | {field}))}\"로 켠다")
    if vibe_counts["blank"]:
        report["warnings"].append(f"{track}: 바이브 대상 직무인데 인사 파일의 바이브코딩 값이 빈 {vibe_counts['blank']}명은 "
                                  "vibe 시트에 넣지 않았다 (앱이 MISSING_VIBE_STATUS 검토 사유로 처리한다)")
    if history_elsewhere:
        pairs = " 또는 ".join(sorted(f"{area}/{detail}" if detail else area for area, detail in sitting.history))
        report["warnings"].append(f"{track}: 인사 파일에 2025년 응시(O)로 적혀 있으나 25년 기술분야·세부분야가 이 차수의 표기({pairs})와 달라 "
                                  f"과거 성적(History)에 넣지 않은 {history_elsewhere}명. 표기가 다른 것이 아니라 다른 분야 응시라면 정상이다")
    if len(history) > 1 and history_date >= exam_date:
        raise ConversionError(f"{track}: --history-date({history_date.isoformat()})가 이번 응시일({exam_date.isoformat()})과 같거나 늦습니다. "
                              "2025년 결과의 응시일은 이번 응시일보다 앞선 날짜로 지정해 주세요.")
    # 신청 X인 사람은 이름·부서·직급·리더 여부만 NotApplied 시트로 넘긴다. 직급은 인사 시트와 같은 코드로 맞추고, 직무분야는 별칭표로 표준 이름에
    # 맞춘 값(맞출 수 없으면 인사 파일의 값 그대로, 비었으면 빈 칸)이다. 응시 결과·점수는 없다
    not_applied_rows = [list(NOT_APPLIED_COLUMNS)]
    for email in sheet_emails:
        person = groups[email][0]
        rank, leader = text(person["직급"]), text(person["리더여부"]).upper()
        not_applied_rows.append([address[email], text(person["성명"]), text(person["부서"]), RANK_CODES.get(rank, rank),
                                 text(person["신청분야"]), "Y" if leader in ("Y", "O") else "N" if leader in ("N", "X") else ""])
    report.update({
        "criteriaVersion": criteria_version,
        "historyDate": history_date.isoformat() if history_date else None, "historyDateAssumed": bool(history_assumed and history_date),
        "examDate": exam_date.isoformat(), "participants": len(participants) - 1, "applicants": len(applications) - 1,
        "notTaken": len(applications) - len(participants), "responses": len(responses) - 1,
        "applicationStatus": {
            "applied": state_counts[APPLIED], "unconfirmed": state_counts[UNCONFIRMED], "notAppliedButTook": state_counts[NOT_APPLIED],
            "notApplied": len(not_applied_rows) - 1,
            "notAppliedFieldUndetermined": sum(1 for email in sheet_emails if text(groups[email][0]["신청분야"]) not in std.TARGET_FIELDS)},
        "certificates": len(certificates) - 1, "recognizedCertificates": recognized_names,
        "certificateNamesNormalized": [], "certificateNamesByAlias": [],
        "certificatePatternNames": [], "rankCodesNormalized": dict(rank_codes),
        "history": len(history) - 1, "historyCandidates": history_candidates, "historyOtherFieldPair": history_elsewhere,
        "testRecipients": bool(recipients),
        "vibe": {"isTarget": is_vibe, "included": len(vibe) - 1, "taken": vibe_counts["응시완료"],
                 "notTaken": vibe_counts["미진행"], "blankSkipped": vibe_counts["blank"],
                 "notTargetWithValues": vibe_counts["notTarget"]},
    })
    if history_candidates and not history_date:
        report["warnings"].append(f"2025년 결과 {history_candidates}건은 응시일이 없어 History에 넣지 않았다 (--history-date로 지정)")

    settings = [
        ["key", "value"],
        ["criteria_version", criteria_version],
        ["demo_only", False],
        ["year", YEAR], ["round", round_number], ["exam_date", exam_date.isoformat()],
        ["missing_vibe_contribution", 0], ["rounding", "ROUND_HALF_UP"], ["decimal_places", 2],
        ["certificate_bonus", 5], ["score_cap", 100], ["skill_strength_min", 75], ["skill_focus_min", 50],
        ["vibe_tracks", field if is_vibe else ""],
        *([["core_skills_file", core_catalog["source"]], ["core_skills_schema", core_catalog["schemaVersion"]]] if core_summary else []),
        ["warning", "원본 변환본. 배점·스킬 구간은 변환기 가정값이다."],
    ]
    sheets = {
        "01_응시자.xlsx": ("participants", {"Data": participants}),
        "02_문항별성적.xlsx": ("responses", {"Data": responses}),
        "04_GHR인사.xlsx": ("hr", {"Data": hr_sheet}),
        "05_신청정보_과거성적.xlsx": ("applications", {"Data": applications, "History": history,
                                                 # 신청 X가 없으면 시트를 만들지 않아 ExpectedRows에도 오르지 않고 출력이 이전과 같다
                                                 **({NOT_APPLIED_SHEET: not_applied_rows} if len(not_applied_rows) > 1 else {})}),
        "06_GHR자격증.xlsx": ("certificates", {"Data": certificates}),
        "07_바이브코딩.xlsx": ("vibe", {"Data": vibe}),
        "09_results_대조전용.xlsx": ("comparison", {"Data": comparison}),
    }
    expected = [["source_type", "sheet", "row_count"]]
    for source_type, data in sheets.values():
        for sheet, rows in data.items():
            expected.append([source_type, sheet, len(rows) - 1])
    criteria_sheets = {
        "Settings": settings,
        "Tracks": [["직무분야", "본진단가중치", "바이브대상"], [field, 0.8 if is_vibe else 1, is_vibe]],
        "Grades": [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]],
        # 06 시트에 넣은 자격증 이름은 모두 인정 자격증이다(가점 여부는 인사 파일이 이미 정했다). 채점 스크립트가 같은 이름을 알아보도록 그대로 싣는다
        "RecognizedCertificates": [["직무분야", "자격증명"], *[[field, name] for name in recognized_names]],
    }
    if core_summary:
        # 로더가 읽은 정의 전체(16개 분야)를 평탄 행으로 싣는다. 채점 스크립트가 같은 구조로 복원해 표준 분야 트랙에 적용한다
        core = load_core_skills()
        flat = core.to_flat_rows(core_catalog)
        criteria_sheets["CoreSkills"] = [list(core.FLAT_COLUMNS), *[[row[column] for column in core.FLAT_COLUMNS] for row in flat]]
        expected.append(["criteria", "CoreSkills", len(flat)])
    criteria_sheets["ExpectedRows"] = expected
    sheets["08_운영기준표.xlsx"] = ("criteria", criteria_sheets)
    return {"sheets": sheets, "questions": questions, "report": report}


def write_question_doc(path, track, questions, field=None, batch_key=None):
    """track은 제목에 쓸 차수 이름, field는 「직무분야:」 줄에 쓸 표준 분야 이름(없으면 track)이다."""
    document = Document()
    document.styles["Normal"].font.name = "맑은 고딕"
    document.styles["Normal"].font.size = Pt(11)
    batch_key = batch_key or f"{YEAR}-{ROUND}"
    document.add_heading(f"{track} 기술인증제 문항 해설 (원본 변환)", 0)
    document.add_paragraph(f"batch_key: {batch_key}")
    document.add_paragraph(f"직무분야: {field or track}")
    for index, question in enumerate(questions, 1):
        document.add_heading(f"{index}. {question['title']}", 1)
        table = document.add_table(rows=0, cols=2)
        table.style = "Table Grid"
        for key, value in [("문항 제목", question["title"]), ("핵심스킬", question["skill"]),
                           ("문항 유형", question.get("type", "")), ("배점", str(question["max"])),
                           ("정답", question["answer"]), ("해설", question["explanation"])]:
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
    document.save(path)


def sitting_key(sitting, keyed=False):
    """이 차수 묶음의 회차 키. keyed가 참이면 「연도-차수-분야」(원본 확인 흐름), 아니면 옛 키 「연도-차수」."""
    return std.sitting_batch_key(sitting, YEAR) if keyed else f"{YEAR}-{sitting.round}"


def write_track(output, track, built, keyed=False):
    sitting = sitting_for(track)
    key = sitting_key(sitting, keyed)
    directory = output / sitting.slug
    directory.mkdir(parents=True, exist_ok=True)
    for name, (source_type, sheets) in built["sheets"].items():
        spreadsheet(directory / name, sheets, source_type, YEAR, CLASSIFICATION, sitting.round, key)
    write_question_doc(directory / f"03_해설지_{sitting.slug}.docx", track, built["questions"], sitting.field, key)
    return directory


def verify(directory, batch_key=None):
    """받은 채점 스크립트로 바로 채점해 본다. batch_key는 이 묶음의 「연도-차수」(없으면 1차수)다."""
    result = load_processing().process(directory, batch_key or f"{YEAR}-{ROUND}", "local-verify")
    candidates = result["candidates"]
    return {
        "candidates": len(candidates),
        "grades": dict(Counter(c["finalGrade"] for c in candidates)),
        "reviewReasons": dict(Counter(r["code"] for c in candidates for r in c["review"]["reasons"])),
        "certBonus": sum(1 for c in candidates if c["certBonus"]),
        "vibeStatus": dict(Counter(str(c["vibeStatus"]) for c in candidates)),
        "validation": result["validation"],
        "sample": [{key: str(c[key]) for key in ("id", "mainExamRaw", "certBonus", "finalScore", "finalGrade", "correctRate")}
                   for c in candidates[:3]],
    }


def configure_console():
    """콘솔 인코딩(cp949·cp1252 등)이 한글을 못 담아도 UnicodeEncodeError로 멈추지 않게 한다. 글자가 깨져 보이면 PYTHONUTF8=1로 실행한다."""
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            try:
                reconfigure(errors="replace")
            except (ValueError, OSError):
                pass


def inside_git_work_tree(folder):
    """folder나 그 위 폴더 중 .git이 있는 폴더(저장소 루트). 없으면 None."""
    for candidate in (folder, *folder.parents):
        try:
            if (candidate / ".git").exists():
                return candidate
        except OSError:
            continue
    return None


def output_problem(output):
    """출력 폴더로 쓸 수 없는 이유. 쓸 수 있으면 None. 출력에는 고객 자료가 들어가므로 저장소 안은 막는다."""
    resolved = output.resolve()
    if resolved == APP or APP in resolved.parents:
        return f"이 저장소({APP}) 안입니다"
    root = inside_git_work_tree(resolved)
    return f"git 저장소({root}) 안입니다" if root else None


def requested_sittings(value):
    """--track 값 하나 → (차수 목록, 선택 여부). 분야 이름이면 그 분야의 차수 중 결과 파일이 있는 것만 변환하므로 선택(참)이고,
    차수 이름이나 표준 파일 이름·결과 파일이 하나뿐인 분야는 반드시 변환해야 하므로 거짓이다. 알 수 없는 값은 ConversionError."""
    found = std.resolve_track(value)
    if found:
        return found, len(found) > 1
    key = std.norm(value).casefold()
    pending = next((field for field in std.PENDING_FIELDS if field.casefold() == key), None)
    if pending:
        raise ConversionError(f"--track 「{pending}」: {std.PENDING_FIELDS[pending]}. 이 분야는 Monito 결과 파일 이름이 정해지지 않아 변환하지 않습니다 "
                              f"(변환할 수 있는 분야: {', '.join(std.TARGET_FIELDS)})")
    labels = [label for label in std.SITTINGS if label not in std.SITTINGS_OF_FIELD]
    raise ConversionError(f"--track 「{value}」은(는) 표준 분야·차수 이름이 아닙니다. 분야: {', '.join(std.TARGET_FIELDS)}. "
                          f"차수(분야 이름과 다른 것): {', '.join(labels)}. 표준 결과 파일 이름(예: PM_1차수)도 됩니다. "
                          "목록에 없는 차수도 「분야 N차수」(예: DA 2차수 · PM 3차수 온라인, N은 1~5)나 「코드_N차수」 파일 이름으로 지정할 수 있습니다")


def parse_arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--input-dir", type=Path, action="append", required=True,
                        help="받은 자료 폴더. 하위 폴더까지 파일 이름으로 찾는다. 여러 번 지정할 수 있다")
    parser.add_argument("--output", type=Path, required=True, help="출력 폴더. 저장소 밖에 둔다")
    parser.add_argument("--hr-file", type=Path, help="인사기본사항 파일. 없으면 입력 폴더에서 이름 끝 날짜가 가장 최신인 파일")
    parser.add_argument("--mapping-file", type=Path, help="문항별 핵심스킬 매핑 파일. 입력 폴더에 없으면 지정한다")
    parser.add_argument("--criteria-file", type=Path, help="기술인증제 및 기준 정보 통합파일. 없으면 입력 폴더에서 찾는다")
    parser.add_argument("--core-skills-file", type=Path,
                        help="기술분야별 핵심스킬 정의 파일. 없으면 입력 폴더에서 이름에 「핵심스킬 정의」(띄어쓰기 무관)가 든 파일을 찾고, 못 찾으면 경고만 하고 정의 없이 변환한다")
    parser.add_argument("--name-aliases", type=Path,
                        help=f"인사 파일의 신청분야 표기를 표준 분야 이름으로 맞추는 별칭표(JSON). 없으면 저장소의 backend/{name_aliases.ALIAS_FILE.name}을 쓴다")
    parser.add_argument("--track", action="append", metavar="이름",
                        help="변환할 분야나 차수. 분야 이름(예: PM, SW(WEB))은 그 분야의 차수 중 결과 파일이 입력 폴더에 있는 것을 모두, "
                             "차수 이름(예: \"PM 온라인\", \"SW(WEB) 2차수\")이나 표준 결과 파일 이름(예: PM_1차수)은 그 차수 하나만 변환한다. "
                             "여러 번 지정할 수 있고, 없으면 결과 파일이 입력 폴더에 있는 표준 이름 24개를 모두 변환한다")
    parser.add_argument("--vibe-tracks",
                        help="바이브코딩 점수를 넣을 분야. 쉼표로 나눈다. 앱의 바이브 대상 분야는 SW(WEB)·SW(APP)·AA라 보통 \"SW(WEB),SW(APP)\"로 지정한다. "
                             "채점 스크립트의 기본 바이브 대상 중 변환 대상 분야는 지정하지 않아도 들어간다. "
                             "바이브코딩을 반영하지 않는 연도(2026년)에는 지정해도 쓰지 않고 경고한다")
    parser.add_argument("--history-date", type=history_date_arg,
                        help=f"2025년 결과의 응시일(YYYY-MM-DD). 받은 자료에 날짜가 없어 지정하지 않으면 {DEFAULT_HISTORY_DATE.isoformat()}을 가정값으로 쓴다")
    parser.add_argument("--criteria-version", type=criteria_version_arg, default=APP_CRITERIA_VERSION,
                        help=f"운영 기준표 Settings에 싣는 기준 버전. 앱이 실행 행에 적는 값과 같아야 앱이 결과를 받는다. 지정하지 않으면 앱의 값({APP_CRITERIA_VERSION})을 쓴다")
    parser.add_argument("--test-recipients", help="쉼표로 나눈 테스트 사서함. 사람마다 +태그를 붙여 나눠 준다 (D2)")
    parser.add_argument("--keyed-batches", action="store_true",
                        help="회차 키를 「연도-차수-분야」(예: 2026-1-PM)로 적는다. 앱의 원본 확인 화면이 분야별로 회차를 만들 때 쓰는 키다. 없으면 옛 키 「연도-차수」")
    parser.add_argument("--strict-application", action="store_true",
                        help="옛 엄격 규칙(결정기록 J32 ③): 「26년 신청여부」가 O가 아닌 사람(X · 빈 칸 · 읽을 수 없는 값)을 Monito 응시를 마쳤어도 대상에서 뺀다. "
                             "11/9 요청서에 따라 앱 · 스킬은 J76부터 쓰지 않는다(되돌릴 때만 쓴다). 없으면 빈 칸은 신청자로 두고 X는 응시한 사람만 남긴다")
    parser.add_argument("--verify", action="store_true", help="변환 뒤 process_inputs로 채점해 본다")
    parser.add_argument("--debug", action="store_true",
                        help="예상하지 못한 오류가 났을 때 자세한 내용(traceback)을 보여 준다. 화면에 고객 자료가 보일 수 있으니 그대로 공유하지 않는다")
    args = parser.parse_args(argv)
    problem = output_problem(args.output)
    if problem:
        parser.error(f"출력 폴더({args.output})가 {problem}. 출력에는 고객 자료가 들어가 커밋될 수 있으니 저장소 밖 폴더를 지정해 주세요.")
    if args.output.exists() and not args.output.is_dir():
        parser.error(f"--output이 폴더가 아니라 파일입니다: {args.output}")
    for folder in args.input_dir:
        if not folder.is_dir():
            quote = " 따옴표 안에서 경로가 \\로 끝나면 따옴표가 경로에 섞입니다. 끝의 \\를 빼 보세요." if '"' in str(folder) else ""
            parser.error(f"--input-dir 폴더가 없습니다: {folder}.{quote}")
    for given in (args.hr_file, args.mapping_file, args.criteria_file, args.core_skills_file, args.name_aliases):
        if given and not given.is_file():
            parser.error(f"지정한 파일이 없습니다: {given}")
    args.extra_vibe = {name.strip() for name in (args.vibe_tracks or "").split(",") if name.strip()}
    unknown = args.extra_vibe - set(std.TARGET_FIELDS)
    if unknown:
        parser.error(f"--vibe-tracks에 변환 대상이 아닌 직무분야가 있습니다: {', '.join(sorted(unknown))} "
                     f"(변환 대상 분야: {', '.join(std.TARGET_FIELDS)}). 분야 이름은 표준 이름과 글자까지 같아야 합니다")
    args.requested = None
    if args.track:
        args.requested = []
        for value in args.track:
            try:
                sittings, optional = requested_sittings(value)
            except ConversionError as error:
                parser.error(str(error))
            args.requested.append((value, sittings, optional))
    return args


def main(argv=None):
    configure_console()
    args = parse_arguments(argv)
    known = {}
    try:
        return run(args, known)
    except KeyboardInterrupt:
        print("[중단] 사용자가 중단했습니다. 출력 폴더에 일부 파일만 남았을 수 있으니 지우고 다시 실행해 주세요.", file=sys.stderr)
        return 130
    except ConversionError as error:
        print(f"[실패] {error}", file=sys.stderr)
        cause = fault_line("", error, known)
        if cause:
            print(cause, file=sys.stderr)
        return 1
    except Exception as error:
        if args.debug:
            traceback.print_exc()
        # 예외 문구에는 셀 값(고객 자료)이 들어갈 수 있어 --debug 없이는 종류만 알린다
        print(f"[실패] 예상하지 못한 오류가 났습니다 ({type(error).__name__}). 입력 파일의 모양이 안내와 다른지 확인해 주세요. "
              + ("" if args.debug else "원인을 자세히 보려면 --debug를 붙여 다시 실행하세요."), file=sys.stderr)
        return 1


def failure_line(label, error):
    """[실패] 줄. 오류 문구가 이미 분야 이름으로 시작하면 이름을 한 번만 적는다."""
    message = str(error)
    return f"[실패] {message if message.startswith(f'{label}:') else f'{label}: {message}'}"


ROLE_PATTERNS = (("hr", HR_PATTERN, ()), ("mapping", MAPPING_PATTERN, ()), ("criteria", CRITERIA_PATTERN, ()),
                 ("core", CORE_SKILLS_PATTERN, CORE_SKILLS_EXCLUDE))


def role_of_name(name):
    """파일 이름 → 역할(quiz·results·links·word·hr·mapping·criteria·core). 이름 규칙에 맞지 않으면 None."""
    found = std.classify_monito(name, YEAR)
    if found:
        return found[0]
    if std.classify_word(name):
        return "word"
    for role, pattern, exclude in ROLE_PATTERNS:
        if matches_pattern(name, pattern, exclude):
            return role
    return None


def fault_files(fault, known):
    """원인 정보의 파일을 실제로 쓴 파일로 푼다 → [{"role", "name"}]. 이름만 있으면 역할을 찾고, 역할만 있으면 그 역할로 쓴 파일 이름(없으면 None)."""
    out = []
    for item in fault["files"]:
        role, name = item.get("role"), item.get("name")
        if name and not role:
            role = next((r for r, names in known.items() if name in names), None) or role_of_name(name)
        names = (known.get(role) or [None]) if role and not name else [name]
        for each in names:
            entry = {"role": role, "name": each}
            if entry not in out:
                out.append(entry)
    return out


def cause_line(label, fault, known):
    """[원인] 줄. 앱(TS)과 바이트까지 같게 키 순서 track·kind·topic·files로 적는다."""
    return "[원인] " + json.dumps({"track": label, "kind": fault["kind"], "topic": fault["topic"], "files": fault_files(fault, known)},
                                  ensure_ascii=False, separators=(",", ":"))


def fault_line(label, error, known):
    """오류에 원인 정보가 있으면 [원인] 줄, 없으면 None."""
    fault = getattr(error, "fault", None)
    if not fault:
        return None
    return cause_line(label, fault, known)


def has_monito_files(sitting, inventory):
    return any((sitting.base, kind) in inventory["monito"] for kind in std.MONITO_KINDS)


def plan_sittings(requested, inventory):
    """변환할 차수를 정한다 → (차수 목록, 결과 파일이 없어 건너뛴 차수 이름, 변환할 수 없는 --track 값 [(값, 이유)]).

    --track이 없으면 Monito 결과 파일이 하나라도 있는 표준 이름을 모두 고른다. 차수 이름(예: "PM 온라인")이나 표준 파일 이름으로 지정하면
    파일이 없어도 골라 두어 어느 파일이 없는지 알리게 하고, 차수가 여럿인 분야 이름(예: PM)으로 지정하면 결과 파일이 있는 차수만 고른다.
    """
    if requested is None:
        considered = [sitting for sitting in std.ALL_SITTINGS.values() if sitting.listed or has_monito_files(sitting, inventory)]
        picked = [sitting for sitting in considered if has_monito_files(sitting, inventory)]
    else:
        considered, picked = [], []
        for _value, sittings, by_field in requested:
            # 「코드_N차수」 꼴로 만든 차수는 파일이 있을 때만 센다(목록 밖 차수를 「건너뛴 표준 이름」으로 늘어놓지 않는다)
            considered.extend(sitting for sitting in sittings if not by_field or sitting.listed or has_monito_files(sitting, inventory))
            picked.extend(sitting for sitting in sittings if not by_field or has_monito_files(sitting, inventory))
    planned = list({sitting.label: sitting for sitting in picked}.values())
    chosen = {sitting.label for sitting in planned}
    unmatched = []
    for value, sittings, by_field in requested or ():
        if by_field and not any(sitting.label in chosen for sitting in sittings):
            listed = [sitting for sitting in sittings if sitting.listed]
            unmatched.append((value, f"입력 폴더에서 이 분야의 Monito 결과 파일을 찾지 못했습니다 (표준 이름 {', '.join(s.base for s in listed)}; "
                                     f"파일 {inventory['scanned']}개를 확인했습니다). 파일 이름은 「{std.monito_file_name(listed[0].base, 'quiz', YEAR)}」 꼴이어야 합니다"
                                     "(뒤에 _비식별 (1) 같은 꼬리는 있어도 됩니다). 이름의 대소문자·띄어쓰기·마침표와 --input-dir 경로를 확인해 주세요."))
    skipped = [label for label in dict.fromkeys(sitting.label for sitting in considered) if label not in chosen]
    return planned, skipped, unmatched


def completers(sitting, inventory):
    """이 차수 Monito 문항별 결과에서 상태가 「완료」인 이메일. 파일이 없거나 못 읽으면 빈 집합이다(그 오류는 변환할 때 알린다)."""
    found = inventory["monito"].get((sitting.base, "quiz"))
    if not found:
        return set()
    try:
        path = pick_latest(found, std.KIND_LABEL["quiz"])
        return {email_of(row["이메일"]) for row in records(path, required=("이메일", "상태")) if text(row.get("상태")) == "완료"}
    except ConversionError:
        return set()


def bundle_roles(planned, inventory):
    """같은 분야·차수에 변환할 결과 파일이 둘 이상(오프라인·온라인)이면 한 사람이 두 묶음에 겹쳐 들어가지 않게 나눈다.

    → ({차수 이름: 다른 묶음에서 응시를 마친 이메일 집합}, 응시하지 않은 신청자를 넣을 차수 이름 집합). 신청자가 어느 쪽에 응시할지는
    인사 파일에 없어서, 응시하지 않은 신청자는 표준 이름 순서로 가장 앞선 묶음(오프라인)에만 넣는다.
    """
    groups = {}
    for sitting in planned:
        groups.setdefault((sitting.field, sitting.round), []).append(sitting)
    elsewhere, holders = {}, set()
    for members in groups.values():
        holders.add(min(members, key=lambda sitting: SITTING_ORDER[sitting.label]).label)
        if len(members) > 1:
            done = {member.label: completers(member, inventory) for member in members}
            for member in members:
                elsewhere[member.label] = set().union(*(done[other.label] for other in members if other is not member))
    return elsewhere, holders


def field_completers(sittings, inventory):
    """분야별 Monito 응시 완료자 {분야: 이메일 집합}. 분야가 하나뿐이면 다른 분야 응시를 알 수 없어 읽지 않는다."""
    if len({sitting.field for sitting in sittings}) < 2:
        return {}
    by_field = {}
    for sitting in sittings:
        by_field.setdefault(sitting.field, set()).update(completers(sitting, inventory))
    return by_field


def completed_other_fields(by_field, field):
    """이 분야가 아닌 분야에서 응시를 마친 이메일 (J72: 응시한 분야로 결과를 받으니 신청 분야 묶음의 미응시자로 넣지 않는다)."""
    return frozenset().union(*(emails for other, emails in by_field.items() if other != field))


def not_applied_results(planned, inventory, hr):
    """신청 X인데 Monito 응시를 마쳐 그 차수 결과를 받는 사람 {차수 이름: 이메일 집합} (J76).

    NotApplied 시트는 신청 X를 분야 단위(분야가 비었으면 모든 묶음)로 싣는다. 같은 분야 다른 차수에서 결과를 받은 사람도 미응시로 남지 않게
    다른 묶음의 시트에서 뺀다. 결과를 받는 사람은 build_track과 같다: 신청 분야가 그 분야면 신청차수와 관계없이(J91), 아니면 빈 칸이거나 표준 분야일 때(J72).
    """
    if len(planned) < 2:
        return {}
    groups, status = hr["groups"], hr["status"]
    found = {}
    for sitting in planned:
        emails = set()
        for email in completers(sitting, inventory):
            if status.get(email) != NOT_APPLIED:
                continue
            applied = text(groups[email][0]["신청분야"])
            if applied == sitting.field or applied == "" or applied in std.NOTICE_OF:
                emails.add(email)
        found[sitting.label] = emails
    return found


def other_round_completers(planned, inventory):
    """{차수 이름: 같은 분야 다른 차수에서 Monito 응시를 마친 이메일} (J91).

    응시를 마친 사람은 응시한 차수로 결과를 받으니, 신청차수가 이 차수여도 이 차수의 미응시자로 넣지 않는다.
    같은 실행에 같은 분야의 다른 차수가 없으면 알 수 없어 읽지 않는다 (앱은 차수 하나씩 처리하므로 연간 대시보드가 겹침을 뺀다).
    """
    rounds_of = {}
    for sitting in planned:
        rounds_of.setdefault(sitting.field, set()).add(sitting.round)
    done = {sitting.label: completers(sitting, inventory) for sitting in planned if len(rounds_of[sitting.field]) > 1}
    return {sitting.label: frozenset().union(*(done[other.label] for other in planned
                                               if other.field == sitting.field and other.round != sitting.round))
            for sitting in planned if sitting.label in done}


def results_elsewhere(results, label):
    """다른 묶음에서 결과를 받는 신청 X 응시자 (not_applied_results 참고)."""
    return frozenset().union(*(emails for other, emails in results.items() if other != label))


def list_lines(pairs):
    """[(파일 이름, 이유)] → 콘솔에 보일 줄들. LISTED_LIMIT건을 넘기면 나머지는 개수만 적는다."""
    lines = [f"  - {name}: {reason}" for name, reason in pairs[:LISTED_LIMIT]]
    if len(pairs) > LISTED_LIMIT:
        lines.append(f"  … 외 {len(pairs) - LISTED_LIMIT}건 ({SUMMARY_NAME}에 전체 목록이 있다)")
    return lines


def superseded_files(inventory):
    """같은 종류가 여럿이어서 날짜가 더 오래돼 쓰지 않은 파일. 차수마다 같은 Word를 고르므로 겹치는 항목은 하나로 합친다."""
    return list(dict.fromkeys(inventory["superseded"]))


def announce_files(inventory, skipped):
    """쓰지 않은 파일과 결과 파일이 없는 표준 이름을 알린다. 이름 규칙에 맞지 않아 쓰지 않은 파일은 조용히 넘기지 않는다."""
    if inventory["outOfRule"]:
        print(f"[경고] 표준 이름에 맞지 않아 쓰지 않은 엑셀·Word 파일 {len(inventory['outOfRule'])}개 (이름을 표준에 맞게 고치면 변환 대상이 된다):")
        print("\n".join(list_lines(inventory["outOfRule"])))
    if inventory["unused"]:
        print(f"[안내] 변환 대상이 아니어서 쓰지 않은 파일 {len(inventory['unused'])}개:")
        print("\n".join(list_lines(inventory["unused"])))
    if inventory["temp"]:
        print(f"[안내] 엑셀·Word 임시 파일(~$로 시작) {inventory['temp']}개는 무시했다. 파일이 열려 있는 채로 복사됐다면 닫은 뒤 다시 받는다")
    if skipped:
        names = f" ({', '.join(skipped)})" if len(skipped) <= 5 else ""
        print(f"[안내] 입력 폴더에 결과 파일이 없는 표준 이름 {len(skipped)}개는 건너뛰었다{names} (전체 목록은 {SUMMARY_NAME})")


def optional_mapping(args, roots, passed_over=None):
    """문항별 핵심스킬 매핑 파일. Word에 핵심스킬(출제영역)이 모든 문항에 적혀 있으면 필요 없으므로, 못 찾으면 None으로 두고 필요한 차수에서만 멈춘다."""
    if args.mapping_file:
        return args.mapping_file
    try:
        return find_file(roots, MAPPING_PATTERN, "문항별 핵심스킬 매핑", option="--mapping-file", passed_over=passed_over)
    except MissingFileError:
        return None


def load_core(args, roots, passed_over=None):
    """핵심스킬 정의 → (파일, 정의, 경고). 정의 파일을 못 찾으면 경고만 하고 정의 없이 변환한다. 파일이 여럿이거나 못 읽으면 ConversionError."""
    try:
        path = args.core_skills_file or find_file(roots, CORE_SKILLS_PATTERN, "기술분야별 핵심스킬 정의", exclude=CORE_SKILLS_EXCLUDE, passed_over=passed_over)
    except MissingFileError as error:
        return None, None, (f"{error} 핵심스킬 정의 없이 변환한다(운영 기준표에 CoreSkills 시트 없음, 스킬명 검증·정의 순서 적용 안 함). "
                            "--core-skills-file로 지정할 수 있다")
    core = load_core_skills()
    try:
        return path, core.load_core_skill_definitions(path), ""
    except core.CoreSkillDefinitionError as error:
        raise ConversionError(f"핵심스킬 정의 {path.name}: {error}", single("shape", {"role": "core", "name": path.name})) from None


def output_failure(label, error):
    """출력 파일을 쓰다 난 OSError를 고칠 방법을 적은 ConversionError로 바꾼다."""
    where = f": {Path(error.filename).name}" if getattr(error, "filename", None) else ""
    return ConversionError(f"{label}: 출력 파일을 쓰지 못했습니다 ({error.strerror or type(error).__name__}{where}). 엑셀·Word에서 열려 있는 출력 파일이 있으면 "
                           "닫고, 출력 폴더의 쓰기 권한과 남은 디스크 공간을 확인한 뒤 다시 실행해 주세요.")


def verify_sitting(label, directory, sitting, debug, keyed=False):
    """--verify: 채점 스크립트가 변환 결과를 받는지 본다. 채점 스크립트가 받지 않으면 그 차수의 실패로 알린다(자세한 내용은 --debug)."""
    processing = load_processing()
    try:
        return verify(directory, sitting_key(sitting, keyed)), None
    except processing.InputError as error:
        # 오류 문구에는 셀 값이 들어갈 수 있어 --debug 없이는 코드만 알린다
        detail = f" - {error}" if debug else " 자세한 내용은 --debug로 다시 실행해 확인합니다."
        return {"error": error.code}, ConversionError(f"{label}: 변환한 파일을 채점 스크립트가 받지 않습니다 ({error.code}).{detail}")


def cert_assumption(aliases):
    """자격증 가점 규칙(J98)을 가정 한 줄로 적는다. 별칭표의 「자격증」 절은 더 쓰지 않으므로 aliases는 받기만 한다."""
    return ("자격증 가점은 인사 파일 「자격증 가점 여부」가 O(앞뒤 공백·대소문자 무시)인 사람만 +5점이고, 결과지의 자격증 이름은 「가점 반영 자격증」 열"
            "(;로 구분, 적힌 순서)을 그대로 쓴다. 기준 정보 통합파일의 가점표나 자격명·취득일로는 판정하지 않는다 (Contoso 고객 담당자 11-18). "
            "X는 빈칸과 같이 0점으로 본다 (Contoso 고객 담당자 11-19 확인)")


def run_assumptions(history_date, history_assumed, aliases=None):
    notes = [
        f"Monito 결과 파일 이름은 「{YEAR} 기술인증제 {{분야}}_{{차수}}_quiz_and_essay_results·_results·_invitation_links(또는 _result_links)」 규칙을 따른다고 가정했다 (Contoso 확인 전)",
        "표준 이름 24개는 앱(sourceBoard)과 대소문자·띄어쓰기·마침표까지 같게만 받는다. 비슷한 이름으로 분야를 짐작하지 않는다",
        "Monito 응시를 마친 사람은 결과 파일 이름의 차수로, 응시하지 않은 신청자는 인사 파일의 「신청차수」로 차수를 나눈다 (비어 있으면 1차수)",
        "같은 분야·차수에 결과 파일이 둘(오프라인·온라인)이면 응시하지 않은 신청자는 표준 이름 순서로 앞선 묶음에만 넣는다",
        "인사 파일의 「26년 신청여부」가 X(×·N)인 사람은 신청 정보(Data)에 넣지 않고 그 분야 묶음의 신청정보 파일 "
        f"{NOT_APPLIED_SHEET} 시트에만 넣는다. 신청 분야가 비었거나 변환 대상 분야가 아니면 모든 묶음에 같은 목록을 넣는다. "
        "빈 칸·O·X가 아닌 값은 신청자로 두고 알린다 (Contoso 확인 전의 기본값)",
    ]
    if aliases is not None:
        rules = ", ".join(f"{name} → {standard}" for standard, names in aliases.fields.items() for name in names)
        notes.append(f"인사 파일의 「26년 신청 분야」는 표준 분야 이름이거나 별칭표({aliases.source})에 적힌 표기"
                     + (f"({rules})" if rules else "") + "일 때만 그 분야로 본다. 별칭은 우리가 정한 규칙이며 Contoso 확인 전이다. "
                     "그 밖의 표기(예: SW(SE))는 짐작하지 않고 건너뛰며 개수와 값을 보고한다")
        notes.append(cert_assumption(aliases))
    if history_assumed:
        notes.append(f"--history-date 미지정이라 2025년 결과의 응시일을 {history_date.isoformat()}(가정값)으로 썼다")
    return notes


def run(args, known=None):
    """변환을 실행한다. known에는 알게 된 입력 파일 이름을 역할별로 채운다(실패 원인 줄이 역할을 파일 이름으로 풀 때 쓴다)."""
    known = {} if known is None else known
    # 결정기록 J73: 바이브코딩을 반영하지 않는 연도(2026)에는 어느 분야에도 바이브를 넣지 않는다. --vibe-tracks도 쓰지 않고 경고로 알린다
    vibe_on = load_processing().vibe_enabled(YEAR)
    vibe_tracks = (frozenset(name for name in load_processing().DEFAULT_VIBE_TRACKS if name in std.TARGET_FIELDS) | args.extra_vibe
                   if vibe_on else frozenset())
    vibe_off_warning = (f"{YEAR}년은 바이브코딩을 반영하지 않아(Contoso 결정) --vibe-tracks로 지정한 분야({', '.join(sorted(args.extra_vibe))})에도 바이브를 넣지 않았다"
                        if not vibe_on and args.extra_vibe else None)
    recipients = [a.strip() for a in args.test_recipients.split(",")] if args.test_recipients else None
    roots = [folder.resolve() for folder in args.input_dir]
    older = []
    with with_fault(single("missing", {"role": "hr"})):
        hr_path = args.hr_file or find_file(roots, HR_PATTERN, "인사기본사항", option="--hr-file", passed_over=older)
    known["hr"] = [hr_path.name]
    if args.name_aliases:
        known["alias"] = [Path(args.name_aliases).name]
    aliases = load_aliases(args.name_aliases)
    with with_fault(single("value", {"role": "hr", "name": hr_path.name})):
        hr = load_hr(hr_path, aliases)
    mapping_path = optional_mapping(args, roots, older)
    if mapping_path:
        known["mapping"] = [mapping_path.name]
    with with_fault(single("missing", {"role": "criteria"})):
        criteria_path = args.criteria_file or find_file(roots, CRITERIA_PATTERN, "기술인증제 및 기준 정보 통합파일", option="--criteria-file", passed_over=older)
    known["criteria"] = [criteria_path.name]
    shared = {"hr": hr_path, "mapping": mapping_path, "criteria": criteria_path}
    core_path, core_catalog, core_warning = load_core(args, roots, older)
    if core_path:
        known["core"] = [core_path.name]

    inventory = scan_inputs(roots, [*shared.values(), core_path], [args.output])
    inventory["superseded"][:0] = older
    planned, skipped, unmatched = plan_sittings(args.requested, inventory)
    wanted = vibe_tracks & {sitting.field for sitting in planned}
    if wanted and not hr["hasVibe"]:
        raise ConversionError(f"인사 파일에서 바이브코딩 열(응시 여부·점수)을 찾지 못해 {', '.join(sorted(wanted))}에 바이브를 넣을 수 없습니다.",
                              single("shape", {"role": "hr"}))
    history_date, history_assumed = args.history_date or DEFAULT_HISTORY_DATE, args.history_date is None
    if history_assumed:
        print(f"[가정] --history-date 미지정 → 2025년 결과의 응시일을 {history_date.isoformat()}로 가정한다 (가정값 사용). "
              f"유효만료일은 응시일 +{HISTORY_VALID_YEARS}년으로 가정한다. 실제 날짜를 알면 --history-date로 지정한다")
    criteria_warning = None
    if args.criteria_version != APP_CRITERIA_VERSION:
        criteria_warning = (f"--criteria-version으로 지정한 기준 버전이 이 변환기가 아는 앱의 값({APP_CRITERIA_VERSION})과 다르다. "
                            "앱이 실행 행에 적는 값과 다르면 앱이 결과를 「실행·회차·기준 불일치」로 막는다. 앱의 값을 바꿨을 때만 지정한다")
    announce_files(inventory, skipped)

    failures = []
    # 이름 규칙에 맞지 않아 쓰지 않은 파일이 있으면 그 파일이, 없으면 Monito 결과 파일 세 종류가 원인이다
    named = ([{"name": name} for name, _reason in inventory["outOfRule"]] if inventory["outOfRule"]
             else [{"role": kind} for kind in std.MONITO_KINDS])
    for value, message in unmatched:
        print(failure_line(value, message), file=sys.stderr)
        print(cause_line(value, cross("name", *named), known), file=sys.stderr)
        failures.append((value, message))
    if not planned and not unmatched:
        message = (f"변환할 Monito 결과 파일이 없습니다. 표준 이름(「{std.monito_file_name('PM_1차수', 'quiz', YEAR)}」 꼴)인 파일을 입력 폴더에서 하나도 찾지 못했습니다 "
                   f"(파일 {inventory['scanned']}개를 확인했고 이름 규칙에 맞지 않아 쓰지 않은 엑셀·Word는 {len(inventory['outOfRule'])}개입니다). "
                   "위 목록의 이름이 표준 이름과 같은지, --input-dir 경로가 맞는지 확인해 주세요.")
        print(f"[실패] {message}", file=sys.stderr)
        print(cause_line("", single("missing", *named), known), file=sys.stderr)
        failures.append(("", message))

    elsewhere, holders = bundle_roles(planned, inventory)
    by_field = field_completers(planned, inventory)
    other_rounds = other_round_completers(planned, inventory)
    results = {} if args.strict_application else not_applied_results(planned, inventory, hr)
    converted, printed = [], set()
    for sitting in planned:
        label = sitting.label
        files = None
        try:
            files = track_files(label, roots, inventory)
            built = build_track(label, {**shared, **files}, hr, history_date, recipients, vibe_tracks, core_catalog,
                                history_assumed, frozenset(elsewhere.get(label, ())), label in holders, criteria_version=args.criteria_version,
                                strict_application=args.strict_application,
                                taken_elsewhere=completed_other_fields(by_field, sitting.field) | other_rounds.get(label, frozenset()),
                                results_elsewhere=results_elsewhere(results, label))
            if core_warning:
                built["report"]["warnings"].append(core_warning)
            if criteria_warning:
                built["report"]["warnings"].append(criteria_warning)
            if vibe_off_warning:
                built["report"]["warnings"].append(vibe_off_warning)
            try:
                directory = write_track(args.output, label, built, args.keyed_batches)
            except OSError as error:
                raise output_failure(label, error) from None
            report, problem = built["report"], None
            if args.verify:
                report["verify"], problem = verify_sitting(label, directory, sitting, args.debug, args.keyed_batches)
            try:
                (args.output / f"{sitting.slug}_변환보고.json").write_text(json.dumps(report, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
            except OSError as error:
                raise output_failure(label, error) from None
            if problem:
                raise problem
        except ConversionError as error:
            print(failure_line(label, error), file=sys.stderr)
            track_known = {} if files is None else {kind: [files[kind].name] for kind in ("word", *std.MONITO_KINDS)}
            cause = fault_line(label, error, {**known, **track_known})
            if cause:
                print(cause, file=sys.stderr)
            failures.append((label, str(error)))
            continue
        converted.append((sitting, report))
        for warning in report["warnings"]:
            if warning not in printed:
                printed.add(warning)
                print(f"[경고] {warning}")
        for notice in report["notices"]:
            print(f"[안내] {notice}")
        print(f"[완료] {label}: 응시자 {report['participants']}명, 문항 {report['questionCount']}개 → {directory}")

    superseded = superseded_files(inventory)
    if superseded:
        print(f"[안내] 같은 종류의 파일이 여러 개여서 날짜가 더 오래된 쪽은 쓰지 않았다 {len(superseded)}개 (이름 끝 날짜가 가장 최신인 파일만 쓴다):")
        print("\n".join(list_lines(superseded)))
    if len(planned) > 1 and failures:
        print(f"[실패] 변환하지 못한 차수 {len(failures)}개({', '.join(label or '입력 없음' for label, _ in failures)}). "
              f"나머지 {len(converted)}개는 변환했다", file=sys.stderr)
    write_summary(args, roots, hr_path, hr, shared, core_path, inventory, history_date, history_assumed, converted, failures, skipped)
    print(f"[요약] 변환 {len(converted)}개, 실패 {len(failures)}개, 결과 파일이 없어 건너뛴 표준 이름 {len(skipped)}개 → {args.output / SUMMARY_NAME}")
    return 1 if failures else 0


def write_summary(args, roots, hr_path, hr, shared, core_path, inventory, history_date, history_assumed, converted, failures, skipped):
    """변환요약.json: 한눈에 볼 결과. 응시자 이메일·이름은 싣지 않는다."""
    summary = {
        "year": YEAR, "criteriaVersion": args.criteria_version, "historyDate": history_date.isoformat(), "historyDateAssumed": history_assumed,
        "inputFolders": len(roots), "scannedFiles": inventory["scanned"],
        "hr": {"file": hr_path.name, "people": len(hr["groups"]), "rows": hr["rows"]},
        "hrFieldNames": hr["fieldNames"],
        "hrApplication": hr["application"],
        "sharedFiles": {"mapping": shared["mapping"].name if shared["mapping"] else None, "criteria": shared["criteria"].name, "coreSkills": core_path.name if core_path else None},
        "sittings": [{"label": sitting.label, "slug": sitting.slug, "field": sitting.field, "round": sitting.round, "online": sitting.online,
                      "participants": report["participants"], "applicants": report["applicants"], "notTaken": report["notTaken"],
                      "examDate": report["examDate"], "warnings": len(report["warnings"]), "report": f"{sitting.slug}_변환보고.json"}
                     for sitting, report in converted],
        "failures": [{"label": label, "message": MASKED_EMAIL.sub("(이메일)", message)} for label, message in failures],
        "withoutFiles": skipped,
        "outOfRuleFiles": [{"file": name, "reason": reason} for name, reason in inventory["outOfRule"]],
        "unusedFiles": [{"file": name, "reason": reason} for name, reason in inventory["unused"]],
        "supersededFiles": [{"file": name, "reason": reason} for name, reason in superseded_files(inventory)],
        "unrelatedFiles": {"count": len(inventory["unrelated"]), "names": inventory["unrelated"][:UNRELATED_LISTED]},
        "temporaryFiles": inventory["temp"],
        "assumptions": run_assumptions(history_date, history_assumed, hr["aliases"]),
    }
    try:
        args.output.mkdir(parents=True, exist_ok=True)
        (args.output / SUMMARY_NAME).write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    except OSError as error:
        raise output_failure("변환 요약", error) from None


if __name__ == "__main__":
    sys.exit(main())
