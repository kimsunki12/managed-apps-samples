"""표준 이름 24개 모의 자료 한 벌을 만든다 (Wave 2 · C5).

변환기(convert_real_inputs.py)가 받는 Contoso 원본 자료의 모양을 합성 값으로 흉내 낸다. 파일 이름은 앱의 표준 이름
(standard_names.py = src/domain/sourceBoard.ts의 거울)과 글자까지 같고, 개인정보처럼 보이는 실제 값은 쓰지 않는다
(이메일은 example.com, 이름은 「모의 응시자 …」, 정오답 링크는 mock-monito.example.com).

--output 폴더 아래에 만드는 것:
  01_기준/        인사기본사항 · 기준 정보 통합파일 · 문항별 핵심스킬 매핑 · 핵심스킬 정의
  02_문항/        문항 Word (표준 코드 24개. PM · SW(BA) · SW(WEB)은 Set01·Set02)
  03_Monito/      Monito 내보내기. 표준 이름 24개 × 3종(quiz_and_essay_results · results · result_links)
  99_표준이름_밖/ 표준 이름에 맞지 않아 변환기가 쓰지 않고 목록으로 알려야 하는 파일 (--no-out-of-rule로 뺀다)

자료에 일부러 넣은 것(변환기 · 채점 스크립트 점검용):
  - 분야마다 신청자가 있고, 응시 안 한 신청자 · 진행중인 응시자가 있다. SW(BA) · PM · AI(언어) · DS는 오프라인과 온라인이 따로다.
  - 바이브 대상 분야 SW(WEB) · SW(APP)에는 바이브 값이 있고(응시자 한 명은 값이 비어 MISSING_VIBE_STATUS), 나머지 분야는 바이브 값이 없다.
  - 자격증 가점: 인사 파일 「자격증 가점 여부」 O와 「가점 반영 자격증」(인정 자격증 이름, 둘이면 "; "로 구분)이 있는 사람.
    인정되지 않는 자격증 · 비슷한 이름만 가진 사람은 두 열이 비어 가점이 없다 (J98, 가점표로 판정하지 않는다).
  - 2025년 결과(History), 어느 차수의 25년 분야 쌍에도 없는 2025년 결과.
  - 총점이 문항별 점수 합과 다른 행(TOTAL_SCORE_MISMATCH) · 원점수가 다른 행(COMPARISON_TOTAL_MISMATCH).
  - 결과 파일 이름이 없는 분야(QA · TA · AA · Infra · Cloud · N/W · Security 2종)의 신청자, 변환 대상이 아닌 분야(SW(SE)),
    해당 차수가 없는 신청차수(PM 2차), 이메일이 빈 행.
  - --over-limit: 한 차수(SW(WEB) 1차)에 검토 대상 100명 상한을 넘는 응시자(총점 불일치 102명).
  - --include-not-applied: 인사 파일에 「26년 신청여부」가 X인 사람 4명(신청 분야가 있는 사람 · 차수가 빈 사람 · 분야가 빈 사람 ·
    결과 파일 이름이 없는 분야의 사람)과 신청여부가 빈 칸인 사람 1명을 더한다. 변환기는 X인 사람을 NotApplied 시트에만 넣는다.
  모든 응시자에게 정오답 확인 링크(Monito 개인 링크)가 있다. 링크는 mock-monito.example.com 아래의 모의 주소다.

가정: Monito 파일 이름의 접미사(_results · _result_links), 차수 이름과 문항 Set 번호의 대응, 분야별 인정 자격증 · 핵심스킬 이름은
Contoso 확인 전 모의 값이다. 표준 이름 24개 중 실제 Contoso 파일로 확인된 것은 PM_1차수와 SW(BA)_1차수뿐이다.
이 모듈은 기존 generate_mock_inputs.py(public/mock-inputs의 2030년 데모 묶음용)를 바꾸지 않고, 변환기에 넣는 원본 모양을 따로 만든다.

사용: python generate_standard_mock_inputs.py --output <빈 폴더>
"""

import sys

if sys.version_info < (3, 9):
    sys.exit(f"[실패] 파이썬 3.9 이상이 필요합니다 (지금 {sys.version_info[0]}.{sys.version_info[1]}). "
             "https://www.python.org/downloads/ 에서 설치한 뒤 다시 실행해 주세요.")

import argparse
import hashlib
import json
from datetime import date, datetime, time, timedelta
from pathlib import Path

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.append(str(HERE))

try:
    from docx import Document
    from openpyxl import Workbook
except ImportError as error:
    if __name__ != "__main__":
        raise
    sys.exit(f"[실패] 필요한 파이썬 패키지({error.name})가 설치돼 있지 않습니다. "
             "아래를 실행해 설치한 뒤 다시 시도해 주세요:  python -m pip install openpyxl python-docx")

import standard_names as std

YEAR = 2026
DEFAULT_PARTICIPANTS = 6
MAX_PARTICIPANTS = 1000
# 검토 대상 100명 상한(채점 스크립트 REVIEW_LIMIT)을 넘기는 모의 응시 집단. 상한은 차수(출력 폴더) 하나에 적용된다
OVER_LIMIT_SITTING = "SW(WEB)"
OVER_LIMIT_PARTICIPANTS = 105
# 앱의 바이브 대상(src/domain/vibeFields.ts VIBE_FIELDS) 중 결과 파일 이름이 있는 분야. AA는 2026-11-03 실제 결과 파일로 이름이 생겼지만 모의 자료에서는 바이브 값을 두지 않는다(앱 기본 목록에는 AA가 있다). SW(BA)는 대상이 아니다(J69)
VIBE_FIELDS = ("SW(WEB)", "SW(APP)")
FIRST_EXAM_DAY = date(2026, 10, 5)

CHOICE_QUESTIONS, CHOICE_POINTS, ESSAY_POINTS = 16, 5, 20
# 응시자 순번에 따라 돌려 쓰는 (선다형 정답 수, 서술형 점수). 합계 100 · 90 · 80 · 70 · 55 · 35로 모든 등급 구간을 지난다
TIERS = ((16, 20), (14, 20), (13, 15), (11, 15), (9, 10), (6, 5))
# Monito는 긴 문항 제목을 열 이름에서 잘라 낸다. 변환기는 잘린 열 이름도 제목에 맞춘다
LONG_TITLE_TAIL = " (제목이 마흔 글자를 넘으면 Monito가 열 이름을 잘라 낸다)"
HEADER_TITLE_LIMIT = 40

BASE_FOLDER, WORD_FOLDER, MONITO_FOLDER, OUTSIDE_FOLDER = "01_기준", "02_문항", "03_Monito", "99_표준이름_밖"
MONITO_TAIL, WORD_TAIL = "_비식별 (1)", "_V3.0 (1)"
HR_NAME = "(모의회사) 모의_응시자_인사기본사항_261026.xlsx"
CRITERIA_NAME = "[모의회사] 기술인증제 및 기준 정보 통합파일_261016.xlsx"
MAPPING_NAME = "(모의회사)(공유) 기술인증제 문항별_핵심스킬매핑_261022_최종.xlsx"
DEFINITIONS_NAME = "(모의회사)(공유)기술분야별 핵심스킬 정의_261026.xlsx"

# 인사기본사항 261026의 열 이름(줄바꿈 · 앞 공백 포함)과, 합성 인사 행에서 그 열을 채우는 키. 사번 열은 실제 파일에 없어 만들지 않는다
HR_LAYOUT = (
    ("회사", "company"), ("인사영역명", "area"), ("하위영역명", "subarea"), ("부서", "dept"), ("직급", "rank"),
    ("포지션", "position"), ("성명", "name"), ("25년 응시여부", "took25"), ("25년 기술분야", "field25"),
    ("25년 세부분야", "detail25"), ("25년 점수", "score25"), ("3. 25년 등급", "grade25"), ("직군", "group"),
    ("기술인증제 대상여부\n(직군,직무분류)", "target"), ("26년 신청 분야", "track"), ("신청차수", "round"),
    (" 26년 신청여부", "applied"), ("전자 메일 주소", "email"), ("자격증 가점 여부", "bonus_mark"), ("가점 반영 자격증", "bonus_names"),
    ("바이브코딩진단 응시 여부", "vibe_answer"), ("바이브코딩 점수(MOCKUP)", "vibe_score"), ("리더 해당여부", "leader"),
)
RANKS = ("KGP", "KGS", "KGJ", "KGA", "Professional")

# 기준 정보 통합파일 「직무별 가점자격증」: 사내 공지 기술분야 → 인정 자격증 2개 (실제 자격증 이름이 아니면 (모의)를 붙였다).
# 변환기는 이 표로 가점을 판정하지 않는다(J98). 모의 인사 파일 「가점 반영 자격증」에 적을 이름을 여기서 고른다
RECOGNIZED = {
    "SW": ("정보처리기사", "SQLD"), "PM": ("PMP", "정보시스템감리사"), "ERP": ("SAP 인증 컨설턴트(모의)", "정보관리기술사(모의)"),
    "Security": ("정보보안기사", "CISSP"), "QA": ("ISTQB CTFL", "소프트웨어품질관리사(모의)"),
    "TA": ("TOGAF 인증(모의)", "정보관리기술사(모의)"), "AA": ("애플리케이션 아키텍트(모의)", "정보관리기술사(모의)"),
    "DB": ("SQLD", "SQLP"), "DA": ("DAsP", "SQLP"), "AI": ("빅데이터분석기사", "ADsP"), "DS": ("빅데이터분석기사", "ADsP"),
    "DE": ("빅데이터분석기사", "SQLD"), "Infra": ("리눅스마스터 1급", "CCNA"),
    "Cloud": ("AWS Solutions Architect", "Azure Administrator"), "N/W": ("CCNA", "네트워크관리사 1급"),
}
# 아래 세 이름은 모의 인물이 가진 것으로 치는 자격증이다. 인사 파일에는 가점 대상(인정 자격증)만 「자격증 가점 여부」 O와
# 「가점 반영 자격증」 이름으로 적고, 나머지는 두 열을 비운다(J98)
NOT_RECOGNIZED_CERT = "컴퓨터활용능력 1급"
# 인정 자격증 「정보처리기사」와 띄어쓰기만 다르다. 가점 대상으로 보고 「가점 반영 자격증」에는 인정 자격증 이름으로 적는다
SPACED_CERT = "정보처리 기사"
# 인정 자격증 「정보처리기사」가 이름 안에 들어 있지만 인정 자격증이 아니다. 가점 대상이 아니므로 두 열을 비운다
NEAR_CERT = "정보처리기사 필기"

# 문항 Word 파일 이름의 코드 → Set 수. 나머지 코드는 Set01 하나다 (차수와 Set의 대응은 가정)
WORD_SETS = {"BA": 2, "PM": 2, "SWE(WEB)": 2}
# 정의에는 있으나 Set01 문항이 연결하지 않는 스킬 수 (요구사항 §8의 「문항 없는 스킬」 사례를 흉내 냄)
MISSING_SKILLS = {("PM", 1): 1, ("SW(BA)", 1): 2}

DOT = "\u318d"
MARK = "(선택) ※ 우측 선택 분야에 따라 응시 내용이 상이합니다."
OPTION_NOTE = "{count}가지 영역 중 택1. Monito 파일은 응시 분야별로 구분 가능함"
CIRCLED = "①②③④⑤"
# 핵심스킬 정의: (정의 분야, 상세 시트의 분야 이름, 공통 스킬 수, 택1 방식(row=행 단위 · skill=스킬 단위), 옵션, 행 단위 묶음 이름)
DEFINITIONS = (
    ("DS", "Data Science", 2, None, (), ""),
    ("DE", "Data Engineer", 2, None, (), ""),
    ("SW(SE)", "SW-SE", 2, "row", ("웹 기반 개발자(SQL)", "앱기반 개발자"), "개발자"),
    ("SW(BA)", "SW-BA", 3, None, (), ""),
    ("QA", "QA", 2, None, (), ""),
    ("TA", "TA", 2, None, (), ""),
    ("AA", "AA", 2, None, (), ""),
    ("PM", "PM", 4, None, (), ""),
    ("Infra", "Infra", 2, None, (), ""),
    ("Security", "Security", 2, "skill", ("네트워크 / 클라우드", "보안진단 / 침투테스트", "PC / 서버 / 내부정보", "개인정보 / 컴플라이언스"), ""),
    ("AI", "AI", 2, "row", ("언어 AI엔지니어링", "비전 AI엔지니어링", "MLOps 엔지니어링"), "언어, 비전, MLOps"),
    ("Cloud", "Cloud", 2, None, (), ""),
    ("ERP", "ERP", 2, "skill", ("FI (모의 영역)", "CO (모의 영역)", "MM (모의 영역)", "SD (모의 영역)", "PP (모의 영역)"), ""),
    ("N/W", "Network", 2, None, (), ""),
    ("DB", "DB Architect", 2, "row", (f"DB{DOT}오라클", f"DB{DOT}MSSQL"), "운영관리"),
    ("DA", "Data Architect", 2, None, (), ""),
)
SKILL_KEYS = {"DS": "DS", "DE": "DE", "SW(SE)": "SWSE", "SW(BA)": "SWBA", "QA": "QA", "TA": "TA", "AA": "AA", "PM": "PM",
              "Infra": "Infra", "Security": "SEC", "AI": "AI", "Cloud": "Cloud", "ERP": "ERP", "N/W": "NW", "DB": "DB", "DA": "DA"}
# 표준 분야 → (정의 분야, 옵션 순번). 여기에 없으면 표준 분야 이름이 정의 분야 이름과 같다
OPTION_OF = {
    "SW(WEB)": ("SW(SE)", 0), "SW(APP)": ("SW(SE)", 1),
    "ERP(FI)": ("ERP", 0), "ERP(CO)": ("ERP", 1), "ERP(MM)": ("ERP", 2), "ERP(SD)": ("ERP", 3), "ERP(PP)": ("ERP", 4),
    "Security(네트워크/클라우드)": ("Security", 0), "Security(보안진단/침투테스트)": ("Security", 1),
    "Security(PC/서버/내부정보)": ("Security", 2), "Security(개인정보/컴플라이언스)": ("Security", 3),
    "DBA(Oracle)": ("DB", 0), "DBA(MSSQL)": ("DB", 1),
    "AI(언어)": ("AI", 0), "AI(비전)": ("AI", 1), "AI(MLOps)": ("AI", 2),
}
DEFINITION_OF = {spec[0]: spec for spec in DEFINITIONS}


def out_of_rule_files():
    """표준 이름에 맞지 않아 변환기가 쓰지 않아야 하는 파일 (파일 이름, 종류). 종류: xlsx · docx · lock(Office 임시 파일).

    docs/아키텍처_미완성항목_1차_보고.md §1.3의 「일부러 분류하지 않는 이름」과 같은 사례에, 없는 차수(6차수) · 표준 이름과 다른 분야 이름 ·
    임시 파일 · 다른 연도 · 대소문자만 다른 이름 · 접미사가 틀린 이름 · 코드를 모르는 Word 파일을 더했다.
    """
    prefix = "{} 기술인증제 ".format(YEAR)
    quiz = "_quiz_and_essay_results" + MONITO_TAIL + ".xlsx"
    return (
        (prefix + "AI(언어)_1차수" + quiz, "xlsx"),
        (prefix + "SW(BA)_1차수_온라인" + quiz, "xlsx"),
        (prefix + "PM_1차수 온라인" + quiz, "xlsx"),
        (prefix + "DS_1차수_온라인" + quiz, "xlsx"),
        (prefix + "Security(PC서버내부정보)_1차수" + quiz, "xlsx"),
        (prefix + "ERP(PP)_6차수" + quiz, "xlsx"),
        (prefix + "SW(WEB)_6차수" + quiz, "xlsx"),
        (prefix + "QA_0차수" + quiz, "xlsx"),
        ("~$" + prefix + "PM_1차수_results" + MONITO_TAIL + ".xlsx", "lock"),
        ("{} 기술인증제 PM_1차수".format(YEAR - 1) + quiz, "xlsx"),
        (prefix + "pm_1차수" + quiz, "xlsx"),
        (prefix + "PM_1차수_quiz_results" + MONITO_TAIL + ".xlsx", "xlsx"),
        (std.word_file_name("XYZ", 1, WORD_TAIL), "docx"),
        ("CONTOSO_PM_초안.docx", "docx"),
    )


def mock_link(email):
    """모의 Monito 개인 링크. 호스트는 예약 도메인(example.com)이고 경로는 이메일에서 만든 의미 없는 토큰이다."""
    token = hashlib.sha256(email.encode("utf-8")).hexdigest()[:16]
    return "https://mock-monito.example.com/result/mock-" + token


def field_skills(field):
    """표준 분야의 핵심스킬 이름: 정의의 공통 스킬 + (택1 분야면) 고른 옵션. 핵심스킬 정의 로더의 skills_for_standard_field와 같다."""
    name, option = OPTION_OF.get(field, (field, None))
    spec = DEFINITION_OF[name]
    skills = common_skills(spec)
    return skills + ([spec[4][option]] if option is not None else [])


def common_skills(spec):
    return ["{} 영역 {}".format(SKILL_KEYS[spec[0]], number) for number in range(1, spec[2] + 1)]


def question_titles(code, set_number):
    """한 Word 파일의 문항 제목 17개(선다형 16 + 서술형 1). 제목은 Word마다 다르고 번호가 앞쪽에 있어 잘려도 겹치지 않는다."""
    stem = "{} Set{:02d} ".format(code, set_number)
    titles = ["{}모의 문항 {:02d}".format(stem, number) for number in range(1, CHOICE_QUESTIONS + 1)]
    titles[4] += LONG_TITLE_TAIL
    return titles + [stem + "모의 서술 문항"]


def mapped_skill(field, set_number, question):
    skills = field_skills(field)
    used = len(skills) - MISSING_SKILLS.get((field, set_number), 0)
    name = skills[(question - 1) % used]
    # DA는 핵심스킬 정의와 띄어쓰기만 다르게 적어 변환기가 정의의 표기로 바꾸는 경로를 지나게 한다
    return name.replace(" ", "") if field == "DA" else name


def scores_for(email, tier):
    """한 응시자의 문항별 점수 17개(선다형 16 + 서술형). 어느 문항을 틀리는지는 이메일에서 정해져 늘 같다."""
    correct, essay = TIERS[tier % len(TIERS)]
    order = sorted(range(CHOICE_QUESTIONS), key=lambda number: hashlib.sha256("{}|{}".format(email, number).encode("utf-8")).hexdigest())
    wrong = set(order[:CHOICE_QUESTIONS - correct])
    return [0 if number in wrong else CHOICE_POINTS for number in range(CHOICE_QUESTIONS)] + [essay]


def shifted(total):
    """문항별 점수 합과 다르게 보이도록 5점 어긋낸 합계 (0~100 안에 둔다)."""
    return total - CHOICE_POINTS if total >= 40 else total + CHOICE_POINTS


def exam_day(index):
    return FIRST_EXAM_DAY + timedelta(days=(index * 3) % 20)


def grade_of(score):
    return "Expert" if score >= 90 else "Advanced" if score >= 75 else "Basic" if score >= 60 else "무등급"


def vibe_values(number):
    """바이브 대상 분야 신청자의 (응시 여부, 20점 만점 점수). 응시 안 함(X)은 점수가 비어 있다."""
    kind = number % 3
    if kind == 0:
        return "O", 12 + number % 9
    if kind == 1:
        return "O", 20 - number % 7
    return "X", None


def certificates(notice, number):
    first, second = RECOGNIZED[notice]
    return {1: [first, second], 2: [first], 4: [NOT_RECOGNIZED_CERT], 5: [first]}.get(number % 6, [])


def history_of(sitting, index):
    field25, detail25 = sorted(sitting.history)[0]
    score = 55 + (index * 7) % 31
    return {"took25": "O", "field25": field25, "detail25": detail25, "score25": score, "grade25": grade_of(score)}


# 어느 차수의 25년 분야 쌍에도 없는 2025년 결과. 변환기는 History에 넣지 않고 건수만 경고한다
OUTSIDE_HISTORY = {"took25": "O", "field25": "SI", "detail25": "개발", "score25": 62, "grade25": "Basic"}


def base_person(group, number, field, round_number, label="응시자"):
    return {
        "email": "g{:02d}p{:03d}@example.com".format(group, number), "name": "모의 {} {:02d}-{:03d}".format(label, group, number),
        "field": field, "round": round_number, "number": number, "rank": RANKS[number % len(RANKS)],
        "dept": "모의부서 " + "ABC"[number % 3], "leader": "Y" if number % 5 == 0 else "N",
        "vibe": vibe_values(number) if field in VIBE_FIELDS else ("X", None),
        "certs": certificates(std.NOTICE_OF[field], number) if field in std.NOTICE_OF else [], "history": None,
        "ps": None, "total_mismatch": False, "comparison_mismatch": False,
    }


def shape_taker(person, sitting, index, ps, over_limit):
    """응시자 한 명에게 차수 안의 순번(ps)에 따른 2025년 결과 · 점검용 행을 정한다."""
    person["ps"] = ps
    if ps == 0:
        person["history"] = history_of(sitting, index)
    person["total_mismatch"] = (ps == 1 and index % 4 == 1) or (over_limit and sitting.label == OVER_LIMIT_SITTING and ps >= 3)
    person["comparison_mismatch"] = ps == 2 and index % 6 == 2
    if sitting.label == "PM" and ps == 0:
        person["vibe"] = ("O", 15)
    if sitting.label == "SW(BA)" and ps == 3:
        person["certs"] = [NEAR_CERT]
    if sitting.label == "SW(BA)" and ps == 4:
        person["certs"] = [SPACED_CERT]
    if sitting.label == "PM" and ps == 5:
        person["history"] = OUTSIDE_HISTORY
    if sitting.label == OVER_LIMIT_SITTING and ps == 3:
        person["vibe"] = (None, None)


def word_set_of(sitting):
    if sitting.word_code in ("BA", "PM") and sitting.online:
        return 2
    return 2 if sitting.word_code == "SWE(WEB)" and sitting.round == 2 else 1


def plan_people(participants, over_limit):
    """HR 신청 집단((분야, 신청차수))마다 사람을 만들고, 차수(Sitting)마다 응시자 · 진행중 응시자를 정한다."""
    groups = {}
    for sitting in std.SITTINGS.values():
        groups.setdefault((sitting.field, sitting.round), []).append(sitting)
    labels = list(std.SITTINGS)
    people, bundles = [], []
    for group, ((field, round_number), sittings) in enumerate(groups.items()):
        members, made = [], []
        for sitting in sittings:
            index = labels.index(sitting.label)
            count = OVER_LIMIT_PARTICIPANTS if over_limit and sitting.label == OVER_LIMIT_SITTING else participants
            takers = []
            for ps in range(count):
                person = base_person(group, len(members), field, round_number)
                shape_taker(person, sitting, index, ps, over_limit)
                members.append(person)
                takers.append(person)
            made.append({"sitting": sitting, "index": index, "set": word_set_of(sitting), "date": exam_day(index),
                         "takers": takers, "unfinished": []})
        # 한 차수뿐인 집단은 번갈아 「진행중」 또는 「응시 기록 없음」 한 명, 오프라인 · 온라인이 따로인 집단은 둘 다 한 명씩
        if len(sittings) > 1 or group % 2 == 1:
            person = base_person(group, len(members), field, round_number)
            members.append(person)
            made[0]["unfinished"].append(person)
        if len(sittings) > 1 or group % 2 == 0:
            members.append(base_person(group, len(members), field, round_number))
        people.extend(members)
        bundles.extend(made)
    return people, bundles, len(groups)


def special_people(group, include_not_applied=False):
    """결과 파일로 변환되지 않는 HR 행: 결과 파일 이름이 없는 분야 · 변환 대상이 아닌 분야 · 없는 신청차수 · 이메일 없는 행.

    include_not_applied가 참이면 맨 뒤에 「26년 신청여부」가 X인 사람과 빈 칸인 신청자를 더한다. 앞의 사람은 그대로이다.
    """
    people = []

    def add(field, round_number=1, **values):
        person = base_person(group, len(people), field, round_number, "대기자")
        person.update(values)
        people.append(person)

    for field in std.PENDING_FIELDS:
        add(field)
        add(field, vibe=("O", 14) if field == "AA" else ("X", None))
    add("PM", 2)
    add("SW(SE)", 1, vibe=("O", 16), certs=[])
    add("PM", 1, email=None, name="이메일 없는 행", certs=[])
    if include_not_applied:
        # 신청 X: 신청 분야가 있는 사람(여러 차수 분야 · 차수가 빈 사람), 분야도 차수도 빈 사람, 결과 파일 이름이 없는 분야의 사람.
        # 신청여부가 빈 칸인 사람은 신청자로 남아 변환기가 「신청여부 미확인」으로 알린다
        add("SW(WEB)", 2, applied="X", vibe=("X", None), certs=[])
        add("PM", None, applied="X", vibe=("X", None), certs=[])
        add(None, None, applied="X", vibe=("X", None), certs=[])
        add("QA", 1, applied="X", vibe=("X", None), certs=[])
        add("SW(APP)", 1, applied=None, vibe=("X", None), certs=[])
    return people


def email_cell(person):
    """HR의 이메일 칸. 대소문자 · 앞뒤 공백이 섞여 있어도 변환기가 같은 사람으로 묶는지 본다 (Monito 파일에는 소문자로 적는다)."""
    email = person["email"]
    if email is None:
        return None
    if person["number"] % 4 == 1:
        email = email.upper()
    if person["number"] % 5 == 2:
        email = "  {} ".format(email)
    return email


def bonus_cells(person):
    """인사 파일 가점 두 열(J98)의 값. 인정 자격증을 가진 사람만 「자격증 가점 여부」 O와 그 이름(가진 순서, "; "로 구분)을 적는다.

    띄어쓰기만 다른 이름은 인정 자격증 이름으로 적는다. 인정 자격증이 없으면(인정되지 않는 자격증 · 비슷한 이름뿐) 두 칸을 비운다.
    """
    recognized = RECOGNIZED.get(std.NOTICE_OF.get(person["field"]), ())
    names = [name for cert in person["certs"] for name in recognized if name.replace(" ", "") == cert.replace(" ", "")]
    names = list(dict.fromkeys(names))
    return ("O", "; ".join(names)) if names else (None, None)


def hr_rows(people):
    """인사 행은 사람마다 한 행이다. 자격증 가점은 「자격증 가점 여부」 · 「가점 반영 자격증」 두 열에 적는다(J98)."""
    rows = [[header for header, _key in HR_LAYOUT]]
    for person in people:
        history = person["history"] or {}
        vibe_answer, vibe_score = person["vibe"]
        bonus_mark, bonus_names = bonus_cells(person)
        values = {
            "company": "모의회사", "area": "모의영역", "subarea": "모의하위", "dept": person["dept"], "rank": person["rank"],
            "position": "모의포지션", "name": person["name"], "took25": history.get("took25", "X"), "field25": history.get("field25"),
            "detail25": history.get("detail25") or None, "score25": history.get("score25"), "grade25": history.get("grade25"),
            "group": "모의직군", "target": "Y", "track": person["field"], "round": person["round"], "applied": person.get("applied", "Y"),
            "email": email_cell(person), "bonus_mark": bonus_mark, "bonus_names": bonus_names,
            "vibe_answer": vibe_answer, "vibe_score": vibe_score, "leader": person["leader"],
        }
        rows.append([values[key] for _header, key in HR_LAYOUT])
    return rows


def save_workbook(path, sheets):
    book = Workbook()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    book.save(path)


def question_table(document, label, title, kind, answer_label="정답"):
    table = document.add_table(rows=0, cols=4)
    for cells in (
        ["출제자", "모의 출제위원회", "모의 출제위원회", "모의 출제위원회"],
        ["문제제목", title, "문제 유형", kind],
        [label, "모의 문항 본문", "모의 문항 본문", "모의 문항 본문"],
        [answer_label, "3", "3", "3"],
        ["해설", "모의 해설 본문", "모의 해설 본문", "모의 해설 본문"],
    ):
        row = table.add_row().cells
        for cell, value in zip(row, cells):
            cell.text = value


def write_word(path, code, set_number):
    document = Document()
    titles = question_titles(code, set_number)
    for number, title in enumerate(titles, 1):
        essay = number == len(titles)
        question_table(document, "문제 {}".format(number), title, "서술형" if essay else "선다형", "주관식\n정답" if essay else "정답")
    question_table(document, "예비 1", "{} Set{:02d} 예비 문항".format(code, set_number), "선다형")
    if set_number == 2:
        # 라벨은 일반 문항이지만 제목이 [예비]로 시작하는 문항. 변환기는 제목으로도 예비를 가려낸다
        question_table(document, "문제 {}".format(len(titles) + 1), "[예비] {} Set02 모의 문항".format(code), "선다형")
    document.save(path)


def write_mapping(path):
    sheets = {}
    for field, code in std.WORD_CODES.items():
        for set_number in range(1, WORD_SETS.get(code, 1) + 1):
            titles = question_titles(code, set_number)
            rows = [["문항번호", "문제제목", "표준핵심스킬"]]
            rows += [[number, title, mapped_skill(field, set_number, number)] for number, title in enumerate(titles, 1)]
            rows.append(["예비 1", "{} Set{:02d} 예비 문항".format(code, set_number), mapped_skill(field, set_number, 1)])
            sheets["{}_Set{:02d}".format(code, set_number)] = rows
    save_workbook(path, sheets)


def write_criteria(path):
    rows = [["구분", "기술 분야", "인정 자격증"]]
    for number, notice in enumerate(dict.fromkeys(std.NOTICE_OF.values()), 1):
        rows.append([number, notice, ",".join(RECOGNIZED[notice])])
    save_workbook(path, {"직무별 가점자격증": rows})


def definition_blocks(spec):
    """상세 시트의 핵심스킬 블록: (스킬 이름, [(구성요소, 세부 설명, 선택 표시)], E열 병합 여부). 공통 스킬 먼저, 옵션은 그 뒤."""
    name, _detail, _count, kind, options, group = spec
    blocks = [(skill, [("{0}{1} 구성 가\n{0}{1} 구성 나".format(DOT, skill), skill + " 설명", False)], False) for skill in common_skills(spec)]
    if kind == "row":
        blocks.append((group, [("{} {}".format(CIRCLED[number], option), option + " 설명", True) for number, option in enumerate(options)], False))
    elif kind == "skill":
        for option in options:
            if name == "Security":
                rows = [("1. 인프라 방어", option + " 설명 1", True), ("2. 점검 절차", option + " 설명 2", True)]
            else:
                rows = [("{}{} 구성".format(DOT, option), option + " 설명", True)]
            blocks.append((option, rows, name == "Security"))
    return blocks


def write_definitions(path):
    book = Workbook()
    overview = book.active
    overview.title = "개요"
    detail = book.create_sheet("기술분야별 핵심스킬 정의")
    overview["B6"], overview["C6"], overview["D6"] = "{}개 기술분야".format(len(DEFINITIONS)), "핵심스킬 개수", "표준 핵심스킬명"
    row = 7
    for spec in DEFINITIONS:
        name, _detail, common, _kind, options, _group = spec
        first = row
        for skill in common_skills(spec):
            overview.cell(row, 4, skill)
            row += 1
        for option in options:
            overview.cell(row, 4, option)
            overview.cell(row, 5, OPTION_NOTE.format(count=len(options)))
            row += 1
        overview.cell(first, 2, name)
        overview.cell(first, 3, "{} ({} +특화영역1)".format(common + 1, common) if options else str(common))
        if row - first > 1:
            for column in (2, 3):
                overview.merge_cells(start_row=first, start_column=column, end_row=row - 1, end_column=column)
    for column, title in enumerate(["기술분야", "핵심스킬", "핵심스킬 구성요소", "세부 설명"], start=1):
        detail.cell(1, column, title)
    row = 2
    for spec in DEFINITIONS:
        first = row
        for skill, rows, merge_mark in definition_blocks(spec):
            top = row
            for component, description, marked in rows:
                detail.cell(row, 3, component)
                detail.cell(row, 4, description)
                if marked:
                    detail.cell(row, 5, MARK)
                row += 1
            detail.cell(top, 2, skill)
            if row - top > 1:
                detail.merge_cells(start_row=top, start_column=2, end_row=row - 1, end_column=2)
                if merge_mark:
                    detail.merge_cells(start_row=top, start_column=5, end_row=row - 1, end_column=5)
        detail.cell(first, 1, spec[1])
        if row - first > 1:
            detail.merge_cells(start_row=first, start_column=1, end_row=row - 1, end_column=1)
    book.save(path)


def write_monito_files(folder, bundle):
    sitting = bundle["sitting"]
    titles = question_titles(sitting.word_code, bundle["set"])
    quiz = [["이메일", "상태", *["[점수] - " + title[:HEADER_TITLE_LIMIT] for title in titles]]]
    results, links = [["이메일", "시작시간", "총점", "원점수"]], [["이메일", "URL"]]
    for person in bundle["takers"]:
        scores = scores_for(person["email"], person["ps"])
        total = sum(scores)
        started = datetime.combine(bundle["date"], time(9 + person["ps"] % 8, (person["ps"] * 7) % 60))
        quiz.append([person["email"], "완료", *scores])
        results.append([person["email"], started, float(shifted(total) if person["total_mismatch"] else total),
                        float(shifted(total) if person["comparison_mismatch"] else total)])
        links.append([person["email"], mock_link(person["email"])])
    for person in bundle["unfinished"]:
        quiz.append([person["email"], "진행중", *[None] * len(titles)])
    for kind, rows in (("quiz", quiz), ("results", results), ("links", links)):
        save_workbook(folder / std.monito_file_name(sitting.base, kind, YEAR, MONITO_TAIL), {"Sheet1": rows})


def write_out_of_rule(folder):
    for name, kind in out_of_rule_files():
        path = folder / name
        if kind == "xlsx":
            save_workbook(path, {"Sheet1": [["이메일", "상태"]]})
        elif kind == "docx":
            document = Document()
            document.add_paragraph("표준 이름에 맞지 않는 모의 파일")
            document.save(path)
        else:
            path.write_bytes(b"\x00" * 16)


def build_standard_inputs(output, participants=DEFAULT_PARTICIPANTS, over_limit=False, include_out_of_rule=True, include_definitions=True,
                          include_not_applied=False):
    """모의 자료 한 벌을 output 폴더에 만들고, 무엇을 만들었는지 담은 사전(manifest)을 돌려준다. 출력 폴더는 비어 있어야 한다."""
    if not 1 <= participants <= MAX_PARTICIPANTS:
        raise ValueError("--participants는 1~{} 사이 숫자여야 합니다 (받은 값 {}).".format(MAX_PARTICIPANTS, participants))
    output = Path(output)
    if output.exists() and (not output.is_dir() or any(output.iterdir())):
        raise ValueError("출력 폴더가 비어 있지 않습니다: {}. 옛 모의 자료와 섞이지 않게 빈 폴더(또는 없는 폴더)를 지정해 주세요.".format(output))
    people, bundles, groups = plan_people(participants, over_limit)
    people += special_people(groups, include_not_applied)
    folders = {name: output / name for name in (BASE_FOLDER, WORD_FOLDER, MONITO_FOLDER, OUTSIDE_FOLDER)}
    for name, folder in folders.items():
        if name != OUTSIDE_FOLDER or include_out_of_rule:
            folder.mkdir(parents=True, exist_ok=True)
    base = folders[BASE_FOLDER]
    save_workbook(base / HR_NAME, {"BA_PM_인사_자격사항": hr_rows(people)})
    write_criteria(base / CRITERIA_NAME)
    write_mapping(base / MAPPING_NAME)
    if include_definitions:
        write_definitions(base / DEFINITIONS_NAME)
    words = []
    for field, code in std.WORD_CODES.items():
        for set_number in range(1, WORD_SETS.get(code, 1) + 1):
            name = std.word_file_name(code, set_number, WORD_TAIL)
            write_word(folders[WORD_FOLDER] / name, code, set_number)
            words.append(name)
    for bundle in bundles:
        write_monito_files(folders[MONITO_FOLDER], bundle)
    if include_out_of_rule:
        write_out_of_rule(folders[OUTSIDE_FOLDER])
    sittings = [{
        "label": bundle["sitting"].label, "slug": bundle["sitting"].slug, "field": bundle["sitting"].field,
        "round": bundle["sitting"].round, "online": bundle["sitting"].online, "base": bundle["sitting"].base,
        "wordCode": bundle["sitting"].word_code, "set": bundle["set"], "examDate": bundle["date"].isoformat(),
        "participants": len(bundle["takers"]), "unfinished": len(bundle["unfinished"]),
        "totalMismatches": sum(1 for person in bundle["takers"] if person["total_mismatch"]),
        "comparisonMismatches": sum(1 for person in bundle["takers"] if person["comparison_mismatch"]),
    } for bundle in bundles]
    return {
        "year": YEAR, "participantsPerSitting": participants, "overLimit": over_limit, "vibeFields": list(VIBE_FIELDS),
        "includeNotApplied": include_not_applied,
        "notApplied": {"x": sum(1 for person in people if person.get("applied", "Y") == "X"),
                       "blank": sum(1 for person in people if "applied" in person and person["applied"] is None)},
        "hr": {"file": HR_NAME, "people": len(people), "rows": len(hr_rows(people)) - 1},
        "files": {
            "criteria": CRITERIA_NAME, "mapping": MAPPING_NAME, "definitions": DEFINITIONS_NAME if include_definitions else None,
            "words": words, "monito": sorted(path.name for path in folders[MONITO_FOLDER].iterdir()),
            "outOfRule": [name for name, _kind in out_of_rule_files()] if include_out_of_rule else [],
        },
        "sittings": sittings,
        "noResultFileFields": list(std.PENDING_FIELDS),
    }


def parse_arguments(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--output", type=Path, required=True, help="모의 자료를 만들 폴더. 없으면 만들고, 있으면 비어 있어야 한다")
    parser.add_argument("--participants", type=int, default=DEFAULT_PARTICIPANTS, help="차수마다 응시 완료자 수 (기본 {})".format(DEFAULT_PARTICIPANTS))
    parser.add_argument("--over-limit", action="store_true",
                        help="{} 한 차수에 검토 대상 100명 상한을 넘는 응시자({}명)를 만든다".format(OVER_LIMIT_SITTING, OVER_LIMIT_PARTICIPANTS))
    parser.add_argument("--no-out-of-rule", action="store_true", help="99_표준이름_밖 폴더(표준 이름에 맞지 않는 파일)를 만들지 않는다")
    parser.add_argument("--no-definitions", action="store_true", help="핵심스킬 정의 파일을 만들지 않는다 (변환기가 정의 없이 변환하는 경로 확인용)")
    parser.add_argument("--include-not-applied", action="store_true",
                        help="인사 파일에 「26년 신청여부」가 X인 사람 4명과 빈 칸인 사람 1명을 더한다 (변환기의 NotApplied 시트 · 신청여부 미확인 경고 확인용)")
    parser.add_argument("--manifest", type=Path, help="만든 내용을 적은 JSON을 이 경로에 쓴다. 모의 자료 폴더 밖이어야 한다")
    args = parser.parse_args(argv)
    if args.manifest:
        manifest, output = args.manifest.resolve(), args.output.resolve()
        if manifest == output or output in manifest.parents:
            parser.error("--manifest는 모의 자료 폴더({}) 밖에 두어야 합니다. 변환기가 입력 폴더를 통째로 훑기 때문입니다.".format(args.output))
    return args


def main(argv=None):
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure:
            try:
                reconfigure(errors="replace")
            except (ValueError, OSError):
                pass
    args = parse_arguments(argv)
    try:
        manifest = build_standard_inputs(args.output, args.participants, args.over_limit, not args.no_out_of_rule, not args.no_definitions,
                                         args.include_not_applied)
    except ValueError as error:
        print("[실패] {}".format(error), file=sys.stderr)
        return 1
    if args.manifest:
        args.manifest.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    files = manifest["files"]
    print("[완료] 모의 자료를 만들었다 → {}".format(args.output))
    print("  - Monito 파일 {}개(표준 이름 {}개 × 3종), 문항 Word {}개, 인사 {}명({}행)".format(
        len(files["monito"]), len(std.SITTINGS), len(files["words"]), manifest["hr"]["people"], manifest["hr"]["rows"]))
    if files["outOfRule"]:
        print("  - 표준 이름에 맞지 않는 파일 {}개는 {} 폴더에 있다 (변환기가 쓰지 않고 목록으로 알려야 한다)".format(len(files["outOfRule"]), OUTSIDE_FOLDER))
    if manifest["includeNotApplied"]:
        print("  - 인사 파일에 신청여부가 X인 사람 {}명 · 빈 칸인 사람 {}명을 더했다 (변환기는 X인 사람을 NotApplied 시트에 넣고 빈 칸은 신청여부 미확인으로 알린다)".format(
            manifest["notApplied"]["x"], manifest["notApplied"]["blank"]))
    print("다음: python convert_real_inputs.py --input-dir \"{}\" --output <저장소 밖 폴더> --vibe-tracks \"{}\"".format(
        args.output, ",".join(manifest["vibeFields"])))
    return 0


if __name__ == "__main__":
    sys.exit(main())
