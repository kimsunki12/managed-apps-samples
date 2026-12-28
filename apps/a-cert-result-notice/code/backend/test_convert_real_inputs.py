import ast
import base64
import contextlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import tokenize
import unicodedata
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest import mock

from docx import Document
from openpyxl import Workbook, load_workbook

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import convert_real_inputs as convert
from vibe_on_for_tests import vibe_on

processing = convert.load_processing()


def setUpModule():
    # 이 모듈의 합성 자료는 2026년 이름이고 바이브 동작을 본다. 2026년은 바이브를 반영하지 않으므로(결정기록 J73) 모듈 동안 켠다.
    # 끈 상태의 동작은 VibeOffYearTests가 본다
    global restore_vibe
    restore_vibe = vibe_on()


def tearDownModule():
    restore_vibe()


def question_table(document, label, title, kind, answer_label="정답"):
    table = document.add_table(rows=0, cols=4)
    for cells in [
        ["출제자", "출제위원회", "출제위원회", "출제위원회"],
        ["문제제목", title, "문제 유형", kind],
        [label, "문항 본문", "문항 본문", "문항 본문"],
        [answer_label, "3", "3", "3"],
        ["해설", "해설 본문", "해설 본문", "해설 본문"],
    ]:
        row = table.add_row().cells
        for cell, value in zip(row, cells):
            cell.text = value


HR_NAME = "(Contoso) BA_PM_응시자_인사기본사항_261026.xlsx"
CRITERIA_NAME = "[Contoso] 기술인증제 및 기준 정보 통합파일_261016.xlsx"
MAPPING_NAME = "(Contoso)(공유) 기술인증제 문항별_핵심스킬매핑_261022_최종.xlsx"
# 인사기본사항 261026의 열 이름(줄바꿈·앞 공백 포함)과, 합성 인사 행에서 그 열을 채우는 키
HR_LAYOUT = [
    ("회사", "company"), ("인사영역명", "area"), ("하위영역명", "subarea"), ("부서", "dept"), ("직급", "rank"),
    ("포지션", "position"), ("성명", "name"), ("25년 응시여부", "took25"), ("25년 기술분야", "field25"),
    ("25년 세부분야", "detail25"), ("25년 점수", "score25"), ("3. 25년 등급", "grade25"), ("직군", "group"),
    ("기술인증제 대상여부\n(직군,직무분류)", "target"), ("26년 신청 분야", "track"), ("신청차수", "round"),
    (" 26년 신청여부", "applied"), ("전자 메일 주소", "email"), ("자격증 가점 여부", "bonus_mark"), ("가점 반영 자격증", "bonus_names"),
    ("바이브코딩진단 응시 여부", "vibe_answer"), ("바이브코딩 점수(MOCKUP)", "vibe_score"), ("리더 해당여부", "leader"),
]
SKILLS = ["스킬 가", "스킬 나", "스킬 다", "스킬 라"]
EXAM_DAYS = {"PM": datetime(2026, 10, 13, 10, 0), "SW(BA)": datetime(2026, 10, 8, 10, 0)}
# 이 합성 입력은 표준 이름 24개 중 PM_1차수·SW(BA)_1차수 두 개만 만든다. monito는 Monito 결과 파일 이름의 분야 부분, mapping은 매핑 파일의 시트 이름이다
LEGACY_TRACKS = {"PM": {"monito": "PM", "mapping": "PM_Set01"}, "SW(BA)": {"monito": "SW(BA)", "mapping": "BA_Set01"}}


def person(email, track, **values):
    return {"company": "예시회사", "area": "예시영역", "subarea": "예시하위", "dept": "예시부서", "rank": "Professional",
            "position": "예시포지션", "name": f"예시 {str(email).split('@')[0]}", "took25": "X", "group": "예시직군",
            "target": "Y", "applied": "Y", "leader": "N", "round": 1, "vibe_answer": "X",
            "email": email, "track": track, **values}


# exam = (5점 문항 정답 수, 서술형 점수). 본진단 = 5 × 정답 수 + 서술형
PEOPLE = [
    person("Pm.One@Example.com", "PM", rank="KGP", exam=(12, 10)),
    person(" PM.Two@example.com ", "PM", exam=(16, 20)),
    person("pm.three@example.com", "PM", round=2, exam=(8, 0)),
    person("Ba.One@Example.com", "SW(BA)", bonus_mark="O", bonus_names="정보처리기사; SQLD", vibe_answer="O", vibe_score=15, exam=(12, 20),
           took25="O", field25="SW", detail25="BA", score25=70, grade25="Basic"),
    person("ba.two@example.com", "SW(BA)", vibe_answer="O", vibe_score=17, exam=(10, 20)),
    person("ba.three@example.com", "SW(BA)", vibe_answer="O", vibe_score=19, exam=(15, 20)),
    person("ba.four@example.com", "SW(BA)", vibe_answer="O", vibe_score=18, unfinished=True),
    person("ba.five@example.com", "SW(BA)", exam=(9, 15)),
    person("se.one@example.com", "SW(SE)", round=5, vibe_answer="O", vibe_score=16),
    person(None, "PM", name="이메일 없는 행"),
]


def save_workbook(path, sheets):
    book = Workbook()
    book.remove(book.active)
    for name, rows in sheets.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(row)
    book.save(path)


def titles_of(track):
    return [f"{track} 선다 문항 {number:02d}" for number in range(1, 17)] + [f"{track} 서술 문항"]


def write_hr(path, people, layout=HR_LAYOUT):
    rows = [[header for header, _ in layout]]
    for entry in people:
        rows.append([entry.get(key) for _, key in layout])
    save_workbook(path, {"BA_PM_인사_자격사항": rows})


def write_monito(folder, people):
    for track, config in LEGACY_TRACKS.items():
        prefix = f"2026 기술인증제 {config['monito']}_1차수_"
        titles = titles_of(track)
        quiz = [["이메일", "상태", *[f"[점수] - {title}" for title in titles]]]
        results, links = [["이메일", "시작시간", "총점", "원점수"]], [["이메일", "URL"]]
        for entry in people:
            if entry["track"] != track or not entry["email"]:
                continue
            email = entry["email"].strip().lower()
            if "exam" in entry:
                correct, essay = entry["exam"]
                scores = [5] * correct + [0] * (16 - correct) + [essay]
                quiz.append([email, "완료", *scores])
                results.append([email, EXAM_DAYS[track], float(sum(scores)), float(sum(scores))])
                links.append([email, f"https://monito.example.com/result/{email.split('@')[0]}"])
            elif entry.get("unfinished"):
                quiz.append([email, "진행중", *[None] * len(titles)])
        save_workbook(folder / f"{prefix}quiz_and_essay_results_비식별 (1).xlsx", {"Sheet1": quiz})
        save_workbook(folder / f"{prefix}results_비식별 (1).xlsx", {"Sheet1": results})
        save_workbook(folder / f"{prefix}result_links_비식별 (1).xlsx", {"Sheet1": links})


def write_word(path, track, titles=None):
    document = Document()
    titles = titles or titles_of(track)
    for number, title in enumerate(titles, 1):
        essay = number == len(titles)
        question_table(document, f"문제 {number}", title, "서술형" if essay else "선다형", "주관식\n정답" if essay else "정답")
    document.save(path)


def make_inputs(base, people=PEOPLE, layout=HR_LAYOUT):
    """Contoso 최종 폴더(인사·기준·Monito·Word)와 기준 폴더(핵심스킬 매핑)를 합성 값으로 만든다."""
    received, reference = base / "최종", base / "01_기준"
    (received / "문항").mkdir(parents=True)
    reference.mkdir()
    write_hr(received / HR_NAME, people, layout)
    save_workbook(received / CRITERIA_NAME, {"직무별 가점자격증": [
        ["구분", "기술 분야", "인정 자격증"], [1, "PM", "PMP,정보시스템감리사"], [2, "SW", "정보처리기사,정보보안기사"]]})
    write_monito(received, people)
    write_word(received / "문항" / "CONTOSO_PM_Set01_V3.0 (1).docx", "PM")
    write_word(received / "문항" / "CONTOSO_BA_Set01_V3.0 (1).docx", "SW(BA)")
    save_workbook(reference / MAPPING_NAME, {
        config["mapping"]: [["문항번호", "문제제목", "표준핵심스킬"],
                            *[[number, title, SKILLS[number % len(SKILLS)]] for number, title in enumerate(titles_of(track), 1)]]
        for track, config in LEGACY_TRACKS.items()})
    return received, reference


def key_of(email):
    return processing.person_key(convert.email_of(email))


def sheet_rows(path, sheet="Data"):
    book = load_workbook(path, read_only=True, data_only=True)
    try:
        return [list(row) for row in book[sheet].iter_rows(values_only=True)]
    finally:
        book.close()


def convert_all(base, people=PEOPLE, layout=HR_LAYOUT, tracks=None, vibe_tracks=(), recipients=None, history_date=None, edit=None):
    """합성 입력을 만들고(edit가 있으면 변환 전에 (최종 폴더, 기준 폴더)로 고친다) 변환해 {분야: (변환 결과, 출력 폴더)}를 돌려준다."""
    received, reference = make_inputs(base, people, layout)
    if edit:
        edit(received, reference)
    roots = [received.resolve(), reference.resolve()]
    hr_path = convert.find_file(roots, convert.HR_PATTERN, "인사기본사항")
    hr = convert.load_hr(hr_path)
    shared = {"hr": hr_path, "mapping": convert.find_file(roots, convert.MAPPING_PATTERN, "핵심스킬 매핑"),
              "criteria": convert.find_file(roots, convert.CRITERIA_PATTERN, "기준 정보")}
    converted = {}
    for track in tracks or LEGACY_TRACKS:
        built = convert.build_track(track, {**shared, **convert.track_files(track, roots)}, hr,
                                    history_date, recipients, frozenset(vibe_tracks))
        converted[track] = (built, convert.write_track(base / "출력", track, built))
    return converted


def candidates_of(directory):
    """변환 결과를 받은 채점 스크립트로 처리해 {식별 키: 후보}로 돌려준다."""
    result = processing.process(directory, "2026-1", "test")
    return {candidate["id"]: candidate for candidate in result["candidates"]}


REPEATED_TITLE = "SAP S/4 HANA CLOUD 문제 유형 단답형"


def repeated_title_layout():
    """ERP(FI) 11/3 실자료 꼴(J79)의 (Word, 매핑, Monito 열 이름) 문항 제목. 15·16번은 제목이 같고(Monito는 잘린 같은 이름 두 열),
    13번은 Word·매핑에만 쉼표가 있고, 14번은 매핑에만 쉼표가 있다."""
    word = titles_of("SW(BA)")
    word[12] = "ERP의 목적/특징, 비즈니스 프로세스 기반 구조 문제 유형 선다형"
    word[13] = "시스템 전환/보안 SAP BTP 문제 유형 선다형"
    word[14] = word[15] = REPEATED_TITLE
    mapping, monito = list(word), list(word)
    mapping[13] = "시스템 전환/보안, SAP BTP 문제 유형 선다형"
    monito[12], monito[13] = "ERP의 목적/특징 비즈니스 프로세스 기반 구조", "시스템 전환/보안 SAP BTP"
    monito[14] = monito[15] = "SAP S/4 HANA CLOUD"
    return word, mapping, monito


def use_repeated_titles(received, reference):
    """SW(BA) 입력의 문항 제목을 repeated_title_layout으로 바꾸고, 같은 제목 두 열의 점수가 사람마다 다르게 한다(합계는 그대로)."""
    word, mapping, monito = repeated_title_layout()
    write_word(received / "문항" / "CONTOSO_BA_Set01_V3.0 (1).docx", "SW(BA)", word)
    path = reference / MAPPING_NAME
    book = load_workbook(path)
    for number, title in enumerate(mapping, 2):
        book["BA_Set01"].cell(number, 2, title)
    book.save(path)
    path = received / "2026 기술인증제 SW(BA)_1차수_quiz_and_essay_results_비식별 (1).xlsx"
    book = load_workbook(path)
    sheet = book.worksheets[0]
    for index, title in enumerate(monito):
        sheet.cell(1, 3 + index, f"[점수] - {title}")
    # ba.one은 15번만, ba.two는 16번만 맞힌다 (맞힌 문항과 틀린 문항의 점수를 맞바꾼다)
    swaps = {"ba.one@example.com": (11, 14), "ba.two@example.com": (9, 15)}
    for row in sheet.iter_rows(min_row=2):
        if row[0].value in swaps:
            first, second = (row[2 + index] for index in swaps[row[0].value])
            first.value, second.value = second.value, first.value
    book.save(path)


class VibeOffYearTests(unittest.TestCase):
    """결정기록 J73: 바이브코딩을 반영하지 않는 연도(2026)에는 바이브 분야를 넘겨도 어느 분야에도 바이브를 넣지 않고, 채점도 본진단 100%다."""

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.root = Path(temp.name).resolve()
        with mock.patch.object(processing, "VIBE_OFF_YEARS", (convert.YEAR,)):
            cls.converted = convert_all(cls.root / "직접", vibe_tracks={"SW(BA)"}, history_date=date(2025, 10, 1))
            cls.candidates = {track: candidates_of(directory) for track, (_, directory) in cls.converted.items()}
            received, reference = make_inputs(cls.root / "명령")
            cls.stdout, cls.stderr = io.StringIO(), io.StringIO()
            with contextlib.redirect_stdout(cls.stdout), contextlib.redirect_stderr(cls.stderr):
                cls.code = convert.main([str(a) for a in ("--input-dir", received, "--mapping-file", reference / MAPPING_NAME,
                                                           "--output", cls.root / "변환", "--track", "SW(BA)", "--vibe-tracks", "SW(BA)")])
            cls.cli_report = json.loads((cls.root / "변환" / "SW_BA_변환보고.json").read_text(encoding="utf-8"))

    def test_vibe_values_in_hr_reach_no_track_and_the_main_exam_is_100_percent(self):
        for track, (built, directory) in self.converted.items():
            with self.subTest(track=track):
                self.assertFalse(built["report"]["vibe"]["isTarget"])
                self.assertEqual([["직무분야", "본진단가중치", "바이브대상"], [convert.sitting_for(track).field, 1, False]],
                                 sheet_rows(directory / "08_운영기준표.xlsx", "Tracks"))
                for candidate in self.candidates[track].values():
                    self.assertEqual((False, None, "해당없음"), (candidate["isVibeTrack"], candidate["vibeConverted"], candidate["vibeStatus"]))
                    self.assertEqual(candidate["mainExamRaw"], candidate["mainExamWeighted"])
        # 바이브를 켠 연도에는 84점(본진단 80% + 바이브 15 + 가점 5)이던 사람이 본진단 80 + 가점 5 = 85점이다
        self.assertEqual((80, 80, 85), tuple(self.candidates["SW(BA)"][key_of("ba.one@example.com")][key]
                                             for key in ("mainExamRaw", "mainExamWeighted", "finalScore")))

    def test_the_report_says_vibe_is_not_reflected_and_vibe_tracks_option_is_ignored_with_a_warning(self):
        self.assertEqual((0, ""), (self.code, self.stderr.getvalue()))
        self.assertTrue(any(f"{convert.YEAR}년은 바이브코딩을 반영하지 않아" in note for note in self.cli_report["assumptions"]))
        self.assertTrue(any("--vibe-tracks로 지정한 분야(SW(BA))에도 바이브를 넣지 않았다" in warning for warning in self.cli_report["warnings"]))
        self.assertFalse(self.cli_report["vibe"]["isTarget"])


class TempDirectoryCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()


class FindFileTests(TempDirectoryCase):
    def touch(self, relative, content=b""):
        path = self.root / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return path

    def find(self, pattern=convert.HR_PATTERN, label="인사기본사항", exclude=()):
        return convert.find_file([self.root], pattern, label, exclude)

    def test_file_date_uses_last_valid_yymmdd(self):
        ordinal = lambda *parts: date(*parts).toordinal()
        self.assertEqual(ordinal(2026, 10, 26), convert.file_date(Path("(Contoso) 인사기본사항_261026.xlsx")))
        self.assertEqual(ordinal(2026, 10, 26), convert.file_date(Path("a_261301_261026.xlsx")))
        self.assertEqual(ordinal(2026, 10, 26), convert.file_date(Path("a_261026_261301.xlsx")))
        for name in ("a.xlsx", "a_2610.xlsx", "a_20261026.xlsx", "a_261301.xlsx"):
            self.assertEqual(0, convert.file_date(Path(name)), name)

    def test_newest_date_in_file_name_wins_across_subfolders(self):
        self.touch("받은자료/(Contoso) BA_PM_응시자_인사기본사항_261016.xlsx", b"old")
        newest = self.touch("받은자료/수정본/하위/(Contoso) BA_PM_응시자_인사기본사항_261026.xlsx", b"new")
        self.assertEqual(newest, self.find())

    def test_tie_with_different_content_is_an_error(self):
        self.touch("가/인사기본사항_261026.xlsx", b"one")
        self.touch("나/인사기본사항_261026 (1).xlsx", b"two")
        with self.assertRaises(convert.ConversionError) as raised:
            self.find()
        self.assertIn("여러 개", str(raised.exception))
        self.assertIn("(1)", str(raised.exception))

    def test_identical_copies_count_as_one_file(self):
        self.touch("가/인사기본사항_261026.xlsx", b"same")
        self.touch("나/인사기본사항_261026.xlsx", b"same")
        self.assertEqual("인사기본사항_261026.xlsx", self.find().name)

    def test_missing_file_names_the_pattern(self):
        self.touch("가/다른파일.xlsx")
        with self.assertRaises(convert.ConversionError) as raised:
            self.find()
        self.assertIn(convert.HR_PATTERN, str(raised.exception))
        self.assertIn("인사기본사항", str(raised.exception))

    def test_excel_lock_files_are_ignored(self):
        self.touch("~$인사기본사항_261030.xlsx")
        wanted = self.touch("인사기본사항_261026.xlsx", b"x")
        self.assertEqual(wanted, self.find())

    def test_extension_case_and_decomposed_hangul_names_match(self):
        self.touch("인사기본사항_261016.XLSX", b"upper-case extension")
        self.assertEqual("인사기본사항_261016.XLSX", self.find().name)
        decomposed = unicodedata.normalize("NFD", "(Contoso) 인사기본사항_261026.xlsx")
        self.touch(decomposed, b"mac-style name")
        self.assertEqual(unicodedata.normalize("NFC", decomposed), unicodedata.normalize("NFC", self.find().name))

    def test_contoso_file_names_match_the_search_patterns(self):
        for pattern, name in ((convert.HR_PATTERN, HR_NAME), (convert.MAPPING_PATTERN, MAPPING_NAME),
                              (convert.CRITERIA_PATTERN, CRITERIA_NAME)):
            with self.subTest(pattern=pattern):
                self.touch(name, name.encode())
                self.assertEqual(name, self.find(pattern, name).name)

    def test_core_skill_names_match_regardless_of_spacing_and_never_mix(self):
        # J113: Contoso 12/2 실제 파일 이름은 「핵심스킬정의」(띄어쓰기 없음). 정의와 매핑은 서로 섞이지 않는다
        core, mapping = convert.CORE_SKILLS_PATTERN, convert.MAPPING_PATTERN
        exclude = convert.CORE_SKILLS_EXCLUDE
        cases = {
            "핵심스킬정의_261026_최종_1202.xlsx": "core",
            "(Contoso)(공유)기술분야별 핵심스킬 정의_261026.xlsx": "core",
            unicodedata.normalize("NFD", "핵심스킬정의_261026_최종_1202.xlsx"): "core",
            "문항_핵심스킬매핑_261110_최종_1202.xlsx": "mapping",
            "문항_핵심스킬 매핑_261110.xlsx": "mapping",
            "핵심스킬 정의 매핑.xlsx": None,
            "'26년 기술인증제_핵심스킬정의.xlsx": None,
            "~$핵심스킬정의_261026_최종_1202.xlsx": None,
        }
        for name, role in cases.items():
            with self.subTest(name=name):
                self.assertEqual(role == "core", convert.matches_pattern(name, core, exclude))
                self.assertEqual(role == "mapping", convert.matches_pattern(name, mapping))
                self.assertEqual(role, convert.role_of_name(name))

    def test_core_skill_definition_is_found_next_to_the_mapping_file(self):
        wanted = self.touch("받은자료/핵심스킬정의_261026_최종_1202.xlsx", b"definition")
        mapping = self.touch("받은자료/문항_핵심스킬매핑_261110_최종_1202.xlsx", b"mapping")
        self.touch("받은자료/'26년 기술인증제_핵심스킬정의.xlsx", b"legacy")
        self.assertEqual(wanted, self.find(convert.CORE_SKILLS_PATTERN, "핵심스킬 정의", convert.CORE_SKILLS_EXCLUDE))
        self.assertEqual(mapping, self.find(convert.MAPPING_PATTERN, "핵심스킬 매핑"))

    def test_track_files_do_not_cross_match_monito_exports(self):
        kinds = ("quiz_and_essay_results", "results", "result_links")
        for monito in ("PM", "SW(BA)"):
            for kind in kinds:
                self.touch(f"2026 기술인증제 {monito}_1차수_{kind}_비식별 (1).xlsx", f"{monito}{kind}".encode())
        self.touch("문항/CONTOSO_PM_Set01_V3.0 (1).docx", b"pm")
        self.touch("문항/CONTOSO_BA_Set01_V3.0 (1).docx", b"ba")
        found = convert.track_files("SW(BA)", [self.root])
        self.assertEqual({
            "word": "CONTOSO_BA_Set01_V3.0 (1).docx",
            "quiz": "2026 기술인증제 SW(BA)_1차수_quiz_and_essay_results_비식별 (1).xlsx",
            "results": "2026 기술인증제 SW(BA)_1차수_results_비식별 (1).xlsx",
            "links": "2026 기술인증제 SW(BA)_1차수_result_links_비식별 (1).xlsx",
        }, {key: path.name for key, path in found.items()})


class FindHeaderTests(unittest.TestCase):
    def test_exact_name_wins_over_a_longer_name(self):
        self.assertEqual("성명", convert.find_header(["성명(영문)", "성명"], ("성명",)))

    def test_unnumbered_name_is_preferred_and_numbered_name_is_the_fallback(self):
        target = convert.PROFILE["기술인증제대상여부"]
        both = ["1. 기술인증제 대상여부", "기술인증제 대상여부 (직군,직무분류)"]
        self.assertEqual("기술인증제 대상여부 (직군,직무분류)", convert.find_header(both, target))
        self.assertEqual("1. 기술인증제 대상여부", convert.find_header(both[:1], target))
        self.assertEqual("4. 26년 신청여부", convert.find_header(["4. 26년 신청여부"], convert.PROFILE["26년신청여부"]))
        self.assertEqual("3. 25년 등급", convert.find_header(["3. 25년 등급"], convert.HR_COLUMNS["25년등급"]))
        self.assertEqual("바이브코딩 점수(MOCKUP)", convert.find_header(["바이브코딩 점수(MOCKUP)"], convert.HR_COLUMNS["바이브점수"]))

    def test_missing_column_is_none(self):
        self.assertIsNone(convert.find_header(["성명", "부서"], convert.HR_COLUMNS["사번"]))


class LoadHrTests(TempDirectoryCase):
    def load(self, people=PEOPLE, layout=HR_LAYOUT):
        path = self.root / HR_NAME
        write_hr(path, people, layout)
        return convert.load_hr(path)

    def test_reads_261026_style_headers(self):
        hr = self.load()
        # 사람 9명 + 이메일이 빈 행 1건 (사람마다 한 행)
        self.assertEqual(10, hr["rows"])
        self.assertEqual(9, len(hr["groups"]))
        self.assertEqual((False, True), (hr["hasEmployeeNo"], hr["hasVibe"]))
        rows = hr["groups"]["ba.one@example.com"]
        self.assertEqual({"bonus": True, "names": ["정보처리기사", "SQLD"]}, hr["bonus"]["ba.one@example.com"])
        self.assertEqual({"bonus": False, "names": []}, hr["bonus"]["ba.two@example.com"])
        self.assertEqual(("SW(BA)", "O", 15), (rows[0]["신청분야"], rows[0]["바이브응시"], rows[0]["바이브점수"]))
        self.assertEqual({"직군": "예시직군", "기술인증제대상여부": "Y", "26년신청여부": "Y"},
                         {key: rows[0]["profile"][key] for key in ("직군", "기술인증제대상여부", "26년신청여부")})

    def test_people_outside_the_target_tracks_are_skipped_with_counted_warnings(self):
        warnings = self.load()["warnings"]
        self.assertTrue(any("1명(SW(SE) 1명)" in warning and "건너뛰었다" in warning for warning in warnings), warnings)
        self.assertTrue(any("1명은 인사 파일에 바이브코딩 값이 있으나" in warning for warning in warnings), warnings)
        self.assertTrue(any("이메일이 비어 있는 인사 행 1건" in warning for warning in warnings), warnings)
        self.assertNotIn("@", " ".join(warnings))
        self.assertFalse(any("사번" in warning for warning in warnings))

    def test_rows_of_one_person_merge_by_normalized_email(self):
        hr = self.load([person("Long.Name@Example.com", "PM", name="가"), person(" long.name@example.com ", "PM", name="가")])
        self.assertEqual(["long.name@example.com"], list(hr["groups"]))
        self.assertEqual(2, len(hr["groups"]["long.name@example.com"]))

    def test_conflicting_rows_of_one_person_stop_the_conversion(self):
        with self.assertRaises(convert.ConversionError) as raised:
            self.load([person("long.name@example.com", "PM", name="가"), person("LONG.NAME@example.com", "PM", name="나")])
        self.assertIn("성명", str(raised.exception))
        self.assertNotIn("long.name", str(raised.exception))

    def test_missing_required_columns_are_named(self):
        layout = [item for item in HR_LAYOUT if item[1] not in ("name", "track")]
        with self.assertRaises(convert.ConversionError) as raised:
            self.load(layout=layout)
        self.assertIn("성명", str(raised.exception))
        self.assertIn("신청분야", str(raised.exception))
        self.assertIn("26년 신청 분야", str(raised.exception), "찾아야 할 열 이름을 알려 준다")

    def test_invalid_email_is_rejected_only_for_target_tracks(self):
        with self.assertRaises(convert.ConversionError) as raised:
            self.load([person("not-an-email", "PM")])
        self.assertIn("이메일 형식", str(raised.exception))
        self.assertIn("not-an-email", self.load([person("not-an-email", "SW(SE)")])["groups"])

    def test_missing_optional_columns_are_warned(self):
        layout = [item for item in HR_LAYOUT if item[1] not in ("group", "vibe_score")]
        hr = self.load(layout=layout)
        self.assertTrue(any("결과 테이블용 열" in warning and "직군" in warning for warning in hr["warnings"]), hr["warnings"])
        self.assertTrue(any("빈 값으로 두었다" in warning and "바이브점수" in warning for warning in hr["warnings"]), hr["warnings"])
        self.assertTrue(any("열 이름 「바이브코딩 점수」" in warning for warning in hr["warnings"]), "찾아야 할 열 이름을 알려 준다")
        self.assertFalse(hr["hasVibe"])

    def test_old_numbered_headers_are_still_found(self):
        renamed = {"기술인증제 대상여부\n(직군,직무분류)": "1. 기술인증제 대상여부", " 26년 신청여부": "4. 26년 신청여부"}
        hr = self.load(layout=[(renamed.get(header, header), key) for header, key in HR_LAYOUT])
        profile = hr["groups"]["pm.one@example.com"][0]["profile"]
        self.assertEqual(("Y", "Y"), (profile["기술인증제대상여부"], profile["26년신청여부"]))
        self.assertFalse(any("결과 테이블용 열" in warning for warning in hr["warnings"]))

    def test_employee_number_column_is_optional(self):
        hr = self.load([person("a.one@example.com", "PM", employee_no=100234.0)], [*HR_LAYOUT, ("사번", "employee_no")])
        self.assertTrue(hr["hasEmployeeNo"])
        self.assertEqual("100234", convert.plain(hr["groups"]["a.one@example.com"][0]["사번"]))

    def test_application_round(self):
        for value, expected in ((1, 1), ("1", 1), (1.0, 1), (None, 1), ("", 1), (5, 5), ("2", 2)):
            self.assertEqual(expected, convert.application_round(value), value)
        with self.assertRaises(convert.ConversionError):
            convert.application_round("가")

    def test_email_normalization_matches_the_app(self):
        for value in ("Ba.One@Example.com", " pm.two@example.com ", "A @ B.com", "ＡＢ@Example.com", "a\u00a0b@example.com", "", None):
            with self.subTest(value=value):
                self.assertEqual(processing.normalize_email(value), convert.email_of(value))


class CertificateBonusTests(TempDirectoryCase):
    """J98(Contoso 고객 담당자 11-18): 자격증 가점은 인사 파일 「자격증 가점 여부」 · 「가점 반영 자격증」 두 열로만 정한다."""

    HINT = ("자격증 가점은 「자격증 가점 여부」(O면 +5점)와 「가점 반영 자격증」(결과지에 보일 자격증 이름, 여러 개면 ;로 구분) 두 열로만 정하므로 "
            "두 열이 모두 있어야 합니다(열 위치는 상관없고 열 이름이 같아야 합니다).")

    def load(self, people, layout=HR_LAYOUT):
        path = self.root / HR_NAME
        write_hr(path, people, layout)
        return convert.load_hr(path)

    def marked(self, local, mark, names=None):
        return person(f"{local}@example.com", "PM", name=f"예시 {local.lower()}", bonus_mark=mark, bonus_names=names)

    def mismatch_lines(self, hr):
        return [warning for warning in hr["warnings"] if "자격증 가점 두 열" in warning]

    def test_each_missing_bonus_column_stops_the_conversion_with_the_rule(self):
        for key, header in (("bonus_names", "가점 반영 자격증"), ("bonus_mark", "자격증 가점 여부")):
            with self.subTest(header):
                with self.assertRaises(convert.ConversionError) as raised:
                    self.load([self.marked("a", "O", "PMP")], [item for item in HR_LAYOUT if item[1] != key])
                self.assertEqual(f"인사 파일에서 필수 열을 찾지 못했습니다: {header}. 첫 행의 열 이름이 안내와 같은지 확인해 주세요. " + self.HINT,
                                 str(raised.exception))

    def test_other_missing_columns_do_not_explain_the_bonus_rule(self):
        with self.assertRaises(convert.ConversionError) as raised:
            self.load([self.marked("a", "O", "PMP")], [item for item in HR_LAYOUT if item[1] != "name"])
        self.assertEqual("인사 파일에서 필수 열을 찾지 못했습니다: 성명. 첫 행의 열 이름이 안내와 같은지 확인해 주세요.", str(raised.exception))

    def test_o_is_read_loosely_and_x_or_blank_is_zero_without_a_warning(self):
        hr = self.load([self.marked("a", " o ", " PMP ;; 정보시스템감리사 ; PMP"), self.marked("b", "X", None), self.marked("c", "x", None),
                        self.marked("d", None, None), self.marked("e", "#N/A", "#N/A")])
        self.assertEqual({"bonus": True, "names": ["PMP", "정보시스템감리사"]}, hr["bonus"]["a@example.com"])
        for email in ("b@example.com", "c@example.com", "d@example.com", "e@example.com"):
            self.assertEqual({"bonus": False, "names": []}, hr["bonus"][email], email)
        self.assertEqual([], self.mismatch_lines(hr))

    def test_columns_that_disagree_are_counted_in_one_warning_after_the_blank_email_line(self):
        hr = self.load([self.marked("e1", "O", None), self.marked("f1", None, "SQLD"), self.marked("g1", "○", "정보처리기사"),
                        self.marked("g2", "Y", None), self.marked("g3", "○", None), self.marked("ok", "O", "PMP"),
                        person(None, "PM", name="이메일 없는 행")])
        self.assertEqual({"bonus": True, "names": []}, hr["bonus"]["e1@example.com"])
        self.assertEqual({"bonus": False, "names": ["SQLD"]}, hr["bonus"]["f1@example.com"])
        self.assertEqual({"bonus": False, "names": ["정보처리기사"]}, hr["bonus"]["g1@example.com"])
        self.assertIn("이메일이 비어 있는 인사 행 1건", hr["warnings"][-2])
        self.assertEqual("인사 파일의 자격증 가점 두 열(「자격증 가점 여부」·「가점 반영 자격증」)이 서로 맞지 않는 5명: "
                         "⚠ 자격증명 누락 1명(가점 여부 O인데 가점 반영 자격증이 빈칸 → +5점, 결과지에는 「가점 자격증 보유」), "
                         "⚠ O 표시 없음 (자격증명만 있음) 1명(가점 0점, 결과지에는 「해당 없음」), "
                         "⚠ 가점 여부 값 확인 (O·빈칸 외 값) 3명(값: Y 1명, ○ 2명 → 가점 0점). "
                         "인사 파일을 확인한다 (X는 빈칸과 같이 0점으로 보고 알리지 않는다 · Contoso 확인 11-19)", hr["warnings"][-1])

    def test_only_the_parts_that_occur_are_listed(self):
        self.assertEqual(["인사 파일의 자격증 가점 두 열(「자격증 가점 여부」·「가점 반영 자격증」)이 서로 맞지 않는 1명: "
                          "⚠ O 표시 없음 (자격증명만 있음) 1명(가점 0점, 결과지에는 「해당 없음」). "
                          "인사 파일을 확인한다 (X는 빈칸과 같이 0점으로 보고 알리지 않는다 · Contoso 확인 11-19)"],
                         self.mismatch_lines(self.load([self.marked("f1", "", "SQLD")])))

    def test_rows_of_one_person_merge_the_two_columns(self):
        hr = self.load([self.marked("a", None, "SQLD"), self.marked("A", "O", "PMP; SQLD"), self.marked("b", "X", None),
                        self.marked("b", "○", None)])
        self.assertEqual({"bonus": True, "names": ["SQLD", "PMP"]}, hr["bonus"]["a@example.com"])
        self.assertEqual({"bonus": False, "names": []}, hr["bonus"]["b@example.com"])
        self.assertIn("값: ○ 1명", self.mismatch_lines(hr)[0])
        self.assertIn("서로 맞지 않는 1명", self.mismatch_lines(hr)[0])

    def test_certificate_rows_follow_the_hr_columns_and_are_all_recognized(self):
        changes = {"ba.one@example.com": ("O", "정보보안기사; SQLD ;; ADsP"), "ba.two@example.com": (" o ", None),
                   "ba.three@example.com": ("○", "정보처리기사"), "ba.five@example.com": (None, "정보처리기사")}
        people = []
        for entry in PEOPLE:
            mark, names = changes.get(convert.email_of(entry["email"]), (entry.get("bonus_mark"), entry.get("bonus_names")))
            people.append({**entry, "bonus_mark": mark, "bonus_names": names})
        built, directory = convert_all(self.root, people, tracks=["SW(BA)"], history_date=date(2025, 10, 1))["SW(BA)"]
        self.assertEqual([["이메일", "자격증명", "취득일"], ["ba.one@example.com", "정보보안기사", None], ["ba.one@example.com", "SQLD", None],
                          ["ba.one@example.com", "ADsP", None], ["ba.two@example.com", convert.HR_BONUS_CERT, None]],
                         sheet_rows(directory / "06_GHR자격증.xlsx"))
        recognized = ["ADsP", "SQLD", convert.HR_BONUS_CERT, "정보보안기사"]
        self.assertEqual([["직무분야", "자격증명"], *[["SW(BA)", name] for name in recognized]],
                         sheet_rows(directory / "08_운영기준표.xlsx", "RecognizedCertificates"))
        report = built["report"]
        self.assertEqual((4, recognized, [], [], []), (report["certificates"], report["recognizedCertificates"], report["certificateNamesNormalized"],
                                                     report["certificateNamesByAlias"], report["certificatePatternNames"]))
        self.assertEqual(1, sum("자격증 가점 두 열" in warning for warning in report["warnings"]), "인사 경고는 차수 보고서에도 실린다")
        candidates = candidates_of(directory)
        one, two, three = (candidates[key_of(f"ba.{name}@example.com")] for name in ("one", "two", "three"))
        self.assertEqual([("정보보안기사", True), ("SQLD", True), ("ADsP", True)], [(c["name"], c["recognized"]) for c in one["certificates"]])
        self.assertEqual((5, 5, 0), (one["certBonus"], two["certBonus"], three["certBonus"]))
        self.assertNotIn("CERTIFICATE_NAME_MISMATCH", json.dumps([one, two, three], ensure_ascii=False, default=str))

    def test_the_run_assumption_states_the_rule(self):
        self.assertEqual("자격증 가점은 인사 파일 「자격증 가점 여부」가 O(앞뒤 공백·대소문자 무시)인 사람만 +5점이고, 결과지의 자격증 이름은 "
                         "「가점 반영 자격증」 열(;로 구분, 적힌 순서)을 그대로 쓴다. 기준 정보 통합파일의 가점표나 자격명·취득일로는 판정하지 않는다 "
                         "(Contoso 고객 담당자 11-18). X는 빈칸과 같이 0점으로 본다 (Contoso 고객 담당자 11-19 확인)", convert.cert_assumption(convert.load_aliases()))


class VibeEntryTests(unittest.TestCase):
    def read(self, answer, score):
        return convert.vibe_entry({"바이브응시": answer, "바이브점수": score}, "long.name@example.com")

    def test_hr_value_is_used_without_conversion(self):
        for score in (0, 14, 15, 16, 17, 18, 19, 20, 14.5):
            with self.subTest(score=score):
                self.assertEqual(("응시완료", score), self.read("O", score))
        self.assertEqual(("응시완료", 17), self.read("o", " 17.0 "))
        self.assertIsInstance(self.read("O", 17.0)[1], int)

    def test_not_taken_and_blank_values(self):
        self.assertEqual(("미진행", None), self.read("X", None))
        self.assertEqual(("미진행", None), self.read("x", 0))
        self.assertIsNone(self.read(None, None))
        self.assertIsNone(self.read("", ""))

    def test_inconsistent_or_out_of_range_values_are_rejected(self):
        cases = (("O", None, "점수가 비어"), ("X", 5, "미응시(X)인데 점수"), (None, 10, "비어 있는데 점수"),
                 ("Y", None, "O 또는 X"), ("O", 21, "0~20점"), ("O", 92, "20점 만점"), ("O", -1, "0~20점"),
                 ("O", "nan", "0~20점"), ("O", "만점", "숫자"))
        for answer, score, message in cases:
            with self.subTest(answer=answer, score=score):
                with self.assertRaises(convert.ConversionError) as raised:
                    self.read(answer, score)
                self.assertIn(message, str(raised.exception))
                self.assertNotIn("long.name", str(raised.exception))


class ConvertRealInputsTests(unittest.TestCase):
    def test_match_title_accepts_truncated_monito_header(self):
        titles = ["FP(Function Point)와 M/M(Man-Month) 추정의 차이", "이해관계자 식별 및 관리"]
        self.assertEqual(convert.match_title("FP(Function Point)와 M/M(Man-Month", titles), titles[0])
        self.assertEqual(convert.match_title("이해관계자 식별 및 관리 ", titles), titles[1])

    def test_match_title_rejects_ambiguous_prefix(self):
        self.assertIsNone(convert.match_title("데이터", ["데이터 반정규화", "데이터 품질 오류 조치"]))

    def test_match_titles_pairs_repeated_titles_by_order(self):
        # ERP(FI) Set01 15·16번처럼 제목이 같은 문항: Monito 열 이름도 둘 다 같고, 같은 제목 안의 순서로 잇는다 (J79)
        titles = ["회계 문항", "SAP S/4 HANA CLOUD 문제 유형 단답형", "SAP S/4 HANA CLOUD 문제 유형 단답형", "서술 문항"]
        self.assertEqual([1, 2], convert.match_titles(["SAP S/4 HANA CLOUD", "SAP S/4 HANA CLOUD"], titles))
        self.assertEqual([0, 1, 2, 3], convert.match_titles(titles, titles))
        self.assertEqual([1, 1], convert.match_titles(["같은 제목", "같은 제목"], ["다른 제목", "같은 제목"]), "후보가 모자라면 마지막 후보")

    def test_match_titles_ignores_commas_and_spaces_only_when_one_title_fits(self):
        # ERP(FI) Set02: 매핑에는 쉼표가 있고 Monito 열 이름(원본은 줄바꿈)에는 없다 (J79)
        titles = ["시스템 전환/보안, SAP BTP 문제 유형 선다형", "ERP의 목적/특징, 비즈니스 프로세스 기반 구조 문제 유형 선다형",
                  "비즈니스 프로세스 기반 구조, SAP ERP AX 문제 유형 선다형"]
        self.assertEqual([0, 1, 2], convert.match_titles(
            ["시스템 전환/보안 SAP BTP", "ERP의 목적/특징 비즈니스 프로세스 기반 구조", "비즈니스 프로세스 기반 구조, SAP ERP AX"], titles))
        self.assertEqual([0], convert.match_titles(["시스템 전환/보안 SAP BTP 문제 유형 선다형"], titles), "Word에 쉼표가 없어도 잇는다")
        self.assertEqual("시스템전환보안SAPBTP", convert.title_key(" 시스템 전환/보안, SAP BTP "))
        self.assertEqual([None], convert.match_titles(["A B"], ["A, B 하나", "A/B 둘"]), "구두점을 빼고 둘 이상이 맞으면 잇지 않는다")
        self.assertEqual([1], convert.match_titles(["A B"], ["A, B", "A B"]), "정확히 맞는 제목이 있으면 그것을 쓴다")
        self.assertEqual([None], convert.match_titles([", "], ["가", "나"]), "구두점만 있는 제목은 보조 비교로 잇지 않는다")

    def test_match_titles_compares_word_title_with_mapping_title_without_type_tail(self):
        # 11/3 ERP(FI) Set01: Word 「지능형 ERP」의 매핑 후보는 「지능형 ERP …」로 시작하는 두 행이라 앞부분 일치로는 갈린다 (J79)
        same = "SAP S/4 HANA CLOUD 문제 유형 단답형"
        mapping = ["지능형 ERP(RAP 이벤트 발행) 문제 유형 선다형", "지능형 ERP 문제 유형 선다형", same, same]
        self.assertEqual([0, 1, 2, 3], convert.match_titles(["지능형 ERP(RAP 이벤트 발행)", "지능형 ERP", "SAP S/4 HANA CLOUD", "SAP S/4 HANA CLOUD"], mapping))
        self.assertEqual([1], convert.match_titles(["지능형, ERP"], mapping), "쉼표 · 공백만 다른 Word 제목도 꼬리를 뗀 제목으로 하나만 맞으면 잇는다")
        self.assertEqual("지능형 ERP", convert.without_type_tail("지능형 ERP 문제 유형 선다형(복수정답)"))
        self.assertEqual("", convert.without_type_tail("지능형 ERP"), "꼬리가 없으면 빈 글자")
        self.assertEqual([None], convert.match_titles(["지능형 ERP"], ["지능형 ERP(RAP 이벤트 발행) 문제 유형 선다형", "지능형 ERP 운영 문제 유형 선다형"]),
                         "꼬리를 떼도 같은 제목이 없으면 예전처럼 앞부분 일치가 갈려 잇지 않는다")
        self.assertEqual([0], convert.match_titles(["지능형"], ["지능형 ERP 문제 유형 선다형"]), "앞부분 일치로 하나만 맞던 제목은 그대로 잇는다")

    def test_score_columns_keep_repeated_titles_apart(self):
        header = ["이메일", "상태", "[점수] - 회계 문항", "[점수] - SAP S/4 HANA CLOUD", "[점수] - SAP S/4 HANA CLOUD", "[점수] - 서술 문항"]
        titles = ["회계 문항", "SAP S/4 HANA CLOUD 문제 유형 단답형", "SAP S/4 HANA CLOUD 문제 유형 단답형", "서술 문항"]
        self.assertEqual([(2, 0), (3, 1), (4, 2), (5, 3)], convert.score_columns_of(header, titles, "ERP(FI)"))
        with self.assertRaises(convert.ConversionError) as raised:
            convert.score_columns_of(header, ["회계 문항", "SAP S/4 HANA CLOUD 문제 유형 단답형", "서술 문항"], "ERP(FI)")
        self.assertIn("겹침: ['SAP S/4 HANA CLOUD 문제 유형 단답형']", str(raised.exception))
        with self.assertRaises(convert.ConversionError) as raised:
            convert.score_columns_of(header[:4] + header[5:], titles, "ERP(FI)")
        self.assertIn("점수 열 없음: ['SAP S/4 HANA CLOUD 문제 유형 단답형']", str(raised.exception))

    def test_repeated_titles_get_numbers_in_question_order(self):
        questions = [{"title": "가"}, {"title": "같은 제목"}, {"title": "나"}, {"title": "같은 제목"}]
        self.assertEqual([("같은 제목", 2)], convert.number_repeated_titles(questions, "ERP(FI)"))
        self.assertEqual(["가", "같은 제목 (1)", "나", "같은 제목 (2)"], [question["title"] for question in questions])
        self.assertEqual([], convert.number_repeated_titles([{"title": "가"}, {"title": "나"}], "ERP(FI)"))
        with self.assertRaises(convert.ConversionError) as raised:
            convert.number_repeated_titles([{"title": "같은 제목"}, {"title": "같은 제목"}, {"title": "같은 제목 (1)"}], "ERP(FI)")
        self.assertIn("겹칩니다", str(raised.exception))

    def test_mapping_keeps_rows_with_the_same_title(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "mapping.xlsx"
            save_workbook(path, {"ERP(FI)_Set01": [["문항번호", "문제제목", "표준핵심스킬"], [1, "회계 문항", "스킬 가"],
                                                   [2, "같은 제목", "스킬 나"], [3, "같은 제목", "스킬 다"], ["예비 1", "예비", "스킬 라"]]})
            self.assertEqual([("회계 문항", "스킬 가"), ("같은 제목", "스킬 나"), ("같은 제목", "스킬 다")],
                             convert.parse_mapping(path, "ERP(FI)_Set01"))

    def test_test_address_keeps_people_distinct(self):
        boxes = ["contoso-test01@example.com", "contoso-test02@example.com"]
        first = convert.test_address("pm-001@masked.invalid", 0, boxes)
        third = convert.test_address("pm-003@masked.invalid", 2, boxes)
        self.assertEqual(first, "contoso-test01+pm-001@example.com")
        self.assertEqual(third, "contoso-test01+pm-003@example.com")
        self.assertNotEqual(first, third)

    def test_question_doc_skips_spares_and_scores_essay_20(self):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "set.docx"
            document = Document()
            document.add_table(rows=1, cols=1).cell(0, 0).text = "표지"
            question_table(document, "문제 1", "선다 문항", "선다형")
            question_table(document, "문제 17", "서술 문항", "서술형", "주관식\n정답")
            question_table(document, "예비 1", "[예비] 예비 문항", "선다형")
            document.save(path)
            questions, spares = convert.parse_question_doc(path)
        self.assertEqual([q["title"] for q in questions], ["선다 문항", "서술 문항"])
        self.assertEqual([q["max"] for q in questions], [5, 20])
        self.assertEqual(questions[1]["answer"], "3")
        self.assertEqual(spares, ["[예비] 예비 문항"])

    def test_question_doc_reads_answer_label_variants_and_image_answers(self):
        png = base64.b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==")
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "set.docx"
            document = Document()
            document.add_table(rows=1, cols=1).cell(0, 0).text = "표지"
            question_table(document, "문제 1", "단답 문항", "단답형", "단답식 정답")
            question_table(document, "문제 2", "그림 문항", "선다형")
            for cell in document.tables[-1].rows[3].cells[1:]:
                cell.text = ""
            document.tables[-1].rows[3].cells[1].paragraphs[0].add_run().add_picture(io.BytesIO(png))
            question_table(document, "문제 3", "두 줄 문항", "선다형")
            extra = document.tables[-1].add_row().cells
            extra[0].text = "주관식 정답"
            untitled = document.add_table(rows=0, cols=2)
            for label, value in (("문제 4", "본문"), ("정답", "1"), ("해설", "해설")):
                cells = untitled.add_row().cells
                cells[0].text, cells[1].text = label, value
            document.save(path)
            skipped = []
            questions, _spares = convert.parse_question_doc(path, skipped)
        self.assertEqual([(q["title"], q["answer"]) for q in questions],
                         [("단답 문항", "3"), ("그림 문항", convert.IMAGE_ANSWER), ("두 줄 문항", "3")])
        self.assertEqual(skipped, ["표 5(문제4)"])


class ConversionTests(unittest.TestCase):
    """HR 20점 바이브 값을 켠 합성 입력을 변환하고 받은 채점 스크립트까지 통과시킨다."""

    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        cls.converted = convert_all(Path(temp.name), vibe_tracks={"SW(BA)"}, history_date=date(2025, 10, 1))
        cls.candidates = {track: candidates_of(directory) for track, (_, directory) in cls.converted.items()}

    def report(self, track):
        return self.converted[track][0]["report"]

    def sheet(self, track, name, sheet="Data"):
        return sheet_rows(self.converted[track][1] / name, sheet)

    def test_hr_vibe_value_reaches_the_final_score_without_conversion(self):
        # (이메일, HR의 20점 값, 본진단 합계, 본진단 80%, 최종 점수). 15·17·19는 옛 환산표 구간에 없는 값이고 첫 사람은 자격증 가점 5가 붙는다
        for email, vibe, main, weighted, final in (("ba.one@example.com", 15, 80, 64, 84), ("ba.two@example.com", 17, 70, 56, 73),
                                                    ("ba.three@example.com", 19, 95, 76, 95)):
            with self.subTest(email=email):
                candidate = self.candidates["SW(BA)"][key_of(email)]
                self.assertEqual((main, weighted, vibe, final),
                                 (candidate["mainExamRaw"], candidate["mainExamWeighted"], candidate["vibeConverted"], candidate["finalScore"]))
                self.assertEqual((None, "응시완료", True), (candidate["vibeRaw"], candidate["vibeStatus"], candidate["isVibeTrack"]))

    def test_vibe_target_who_did_not_take_it_scores_zero(self):
        candidate = self.candidates["SW(BA)"][key_of("ba.five@example.com")]
        self.assertEqual(("미진행", 0, 48, "무등급"), (candidate["vibeStatus"], candidate["vibeConverted"], candidate["finalScore"], candidate["finalGrade"]))

    def test_track_without_vibe_ignores_it(self):
        by_key = self.candidates["PM"]
        self.assertEqual({key_of("pm.one@example.com"), key_of("pm.two@example.com"), key_of("pm.three@example.com")}, set(by_key))
        for email, final in (("pm.one@example.com", 70), ("pm.two@example.com", 100), ("pm.three@example.com", 40)):
            candidate = by_key[key_of(email)]
            self.assertEqual((False, None, "해당없음", final), (candidate["isVibeTrack"], candidate["vibeConverted"], candidate["vibeStatus"], candidate["finalScore"]))

    def test_candidate_id_is_derived_from_the_email_only(self):
        for by_key in self.candidates.values():
            for key, candidate in by_key.items():
                self.assertEqual(key_of(candidate["email"]), key)
                self.assertRegex(key, r"^P[0-9a-f]{16}$")
                self.assertNotIn("employeeNo", candidate)

    def test_email_matching_ignores_case_and_spaces(self):
        self.assertEqual("pm.two@example.com", self.candidates["PM"][key_of("pm.two@example.com")]["email"])
        candidate = self.candidates["SW(BA)"][key_of("Ba.One@Example.com")]
        self.assertEqual("ba.one@example.com", candidate["email"])
        self.assertEqual([("정보처리기사", True), ("SQLD", True)], [(c["name"], c["recognized"]) for c in candidate["certificates"]])
        self.assertEqual(5, candidate["certBonus"])

    def test_rank_codes_and_unnumbered_profile_columns(self):
        candidate = self.candidates["PM"][key_of("pm.one@example.com")]
        self.assertEqual("Professional", candidate["rank"])
        self.assertEqual({"KGP": 1}, self.report("PM")["rankCodesNormalized"])
        self.assertEqual(("예시직군", "Y"), (candidate["profile"]["직군"], candidate["profile"]["기술인증제대상여부"]))

    def test_applicant_who_did_not_take_the_exam_has_no_candidate(self):
        report = self.report("SW(BA)")
        self.assertEqual((5, 4, 1), (report["applicants"], report["participants"], report["notTaken"]))
        self.assertNotIn(key_of("ba.four@example.com"), self.candidates["SW(BA)"])

    def test_a_completer_with_another_application_round_follows_the_result_round_and_out_of_scope_people_are_skipped(self):
        # J91: 신청차수가 2인 pm.three는 PM 1차수 Monito 응시를 마쳐 1차수로 처리하고, 경고 대신 안내 한 줄로 알린다
        report = self.report("PM")
        self.assertEqual((3, 3), (report["applicants"], report["participants"]))
        self.assertIn(key_of("pm.three@example.com"), self.candidates["PM"])
        self.assertEqual(["PM: 인사 파일의 신청차수가 1이 아닌 Monito 응시 완료자 1명은 Monito 결과 차수(1차수)로 처리했다"], report["notices"])
        warnings = " ".join(report["warnings"])
        for expected in ("SW(SE) 1명", "이메일이 비어 있는 인사 행 1건"):
            self.assertIn(expected, warnings)
        for gone in ("신청차수가 1이 아닌", "Monito 완료자 중"):
            self.assertNotIn(gone, warnings)

    def test_history_is_added_with_the_history_date(self):
        candidate = self.candidates["SW(BA)"][key_of("ba.one@example.com")]
        self.assertEqual([(2025, "Basic"), (2026, "Advanced")], [(item["year"], item["grade"]) for item in candidate["yearlyTrend"]])
        report = self.report("SW(BA)")
        self.assertEqual((1, 1), (report["history"], report["historyCandidates"]))

    def test_reports_hold_no_personal_data(self):
        for track in self.converted:
            text = json.dumps(self.report(track), ensure_ascii=False, default=str).lower()
            for leak in ("@", "pm.one", "ba.one", "se.one"):
                self.assertNotIn(leak, text)

    def test_output_sheets_follow_the_email_contract(self):
        hr = self.sheet("SW(BA)", "04_GHR인사.xlsx")
        self.assertEqual(["이메일", "성명", "부서", "직급", "사번", "비식별이메일", "리더여부", *convert.PROFILE], hr[0])
        self.assertEqual({"ba.one@example.com", "ba.two@example.com", "ba.three@example.com", "ba.four@example.com", "ba.five@example.com"},
                         {row[0] for row in hr[1:]})
        self.assertTrue(all(not row[4] for row in hr[1:]), "인사 파일에 사번 열이 없으면 사번은 빈 값")
        vibe = self.sheet("SW(BA)", "07_바이브코딩.xlsx")
        self.assertEqual(["이메일", "바이브점수", "진행상태"], vibe[0])
        self.assertEqual({"ba.one@example.com": (15, "응시완료"), "ba.two@example.com": (17, "응시완료"), "ba.three@example.com": (19, "응시완료"),
                          "ba.four@example.com": (18, "응시완료"), "ba.five@example.com": (None, "미진행")},
                         {row[0]: (row[1], row[2]) for row in vibe[1:]})

    def test_criteria_declare_the_vibe_track_without_a_conversion_table(self):
        criteria = "08_운영기준표.xlsx"
        for track, vibe_tracks, tracks_row in (("SW(BA)", "SW(BA)", ["SW(BA)", 0.8, True]), ("PM", "", ["PM", 1, False])):
            with self.subTest(track=track):
                settings = {row[0]: row[1] for row in self.sheet(track, criteria, "Settings")[1:]}
                self.assertEqual(vibe_tracks, settings["vibe_tracks"] or "")
                self.assertEqual([["직무분야", "본진단가중치", "바이브대상"], tracks_row], self.sheet(track, criteria, "Tracks"))
                book = load_workbook(self.converted[track][1] / criteria, read_only=True)
                try:
                    self.assertNotIn("VibeBands", book.sheetnames)
                finally:
                    book.close()

    def test_converted_input_declares_source_schema_v2(self):
        for track in self.converted:
            meta = {row[0]: row[1] for row in self.sheet(track, "01_응시자.xlsx", "Meta")[1:]}
            self.assertEqual(("contoso-source-v2", "customer-local-only", "2026-1"),
                             (meta["schema_version"], meta["data_classification"], meta["batch_key"]))


class ConversionScenarioTests(TempDirectoryCase):
    def test_hr_vibe_values_are_left_out_for_tracks_the_app_does_not_target(self):
        built, directory = convert_all(self.root, tracks=("SW(BA)",))["SW(BA)"]
        report = built["report"]
        self.assertEqual(1, len(sheet_rows(directory / "07_바이브코딩.xlsx")), "머리글만 있어야 한다")
        self.assertEqual({"isTarget": False, "included": 0, "taken": 0, "notTaken": 0, "blankSkipped": 0, "notTargetWithValues": 4}, report["vibe"])
        warning = next(text for text in report["warnings"] if "바이브 대상 직무" in text)
        self.assertIn("4명", warning)
        self.assertIn('--vibe-tracks "SW(BA)"', warning)
        by_key = candidates_of(directory)
        for email, final in (("ba.one@example.com", 85), ("ba.two@example.com", 70), ("ba.three@example.com", 95), ("ba.five@example.com", 60)):
            candidate = by_key[key_of(email)]
            self.assertEqual((False, None, "해당없음", final), (candidate["isVibeTrack"], candidate["vibeConverted"], candidate["vibeStatus"], candidate["finalScore"]))

    def test_blank_hr_vibe_value_of_a_target_track_is_left_to_the_app_review(self):
        people = [person("ba.blank@example.com", "SW(BA)", vibe_answer=None, exam=(12, 20)),
                  person("ba.taken@example.com", "SW(BA)", vibe_answer="O", vibe_score=16, exam=(12, 20))]
        built, directory = convert_all(self.root, people, tracks=("SW(BA)",), vibe_tracks={"SW(BA)"})["SW(BA)"]
        self.assertEqual(1, built["report"]["vibe"]["blankSkipped"])
        self.assertTrue(any("빈 1명" in warning for warning in built["report"]["warnings"]))
        by_key = candidates_of(directory)
        candidate = by_key[key_of("ba.blank@example.com")]
        self.assertEqual(("미확인", 0), (candidate["vibeStatus"], candidate["vibeConverted"]))
        self.assertEqual(["MISSING_VIBE_STATUS"], [reason["code"] for reason in candidate["review"]["reasons"]])
        self.assertEqual(16, by_key[key_of("ba.taken@example.com")]["vibeConverted"])

    def test_old_raw_vibe_scores_are_rejected_instead_of_converted(self):
        people = [person("ba.old@example.com", "SW(BA)", vibe_answer="O", vibe_score=92, exam=(12, 20))]
        with self.assertRaises(convert.ConversionError) as raised:
            convert_all(self.root, people, tracks=("SW(BA)",), vibe_tracks={"SW(BA)"})
        self.assertIn("20점 만점", str(raised.exception))
        self.assertNotIn("ba.old", str(raised.exception))

    def test_employee_number_is_an_optional_attribute_and_never_the_key(self):
        numbered = [{**entry, "employee_no": 100000 + index} for index, entry in enumerate(PEOPLE)]
        numbered[3]["employee_no"] = 100003.0
        numbered[4]["employee_no"] = " 100004 "
        built, directory = convert_all(self.root, numbered, [*HR_LAYOUT, ("사번", "employee_no")],
                                       tracks=("SW(BA)",), vibe_tracks={"SW(BA)"})["SW(BA)"]
        by_key = candidates_of(directory)
        self.assertEqual({key_of(f"ba.{name}@example.com") for name in ("one", "two", "three", "five")}, set(by_key))
        self.assertEqual("100003", by_key[key_of("ba.one@example.com")]["employeeNo"])
        self.assertEqual("100004", by_key[key_of("ba.two@example.com")]["employeeNo"])
        self.assertIn("사번 열 값을 선택 속성으로만", " ".join(built["report"]["assumptions"]))

    def test_test_mailbox_mode_uses_the_delivery_address_as_identity(self):
        boxes = ["contoso-test01@example.com", "contoso-test02@example.com", "contoso-test03@example.com"]
        built, directory = convert_all(self.root, tracks=("SW(BA)",), vibe_tracks={"SW(BA)"}, recipients=boxes)["SW(BA)"]
        self.assertTrue(built["report"]["testRecipients"])
        hr = sheet_rows(directory / "04_GHR인사.xlsx")[1:]
        sent_to = [row[0] for row in hr]
        for address in sent_to:
            self.assertRegex(address, r"^contoso-test0[1-3]\+[a-z0-9-]+@example\.com$")
        self.assertEqual(len(sent_to), len(set(sent_to)))
        originals = {row[0]: row[5] for row in hr}
        self.assertEqual({f"ba.{name}@example.com" for name in ("one", "two", "three", "four", "five")}, set(originals.values()))
        taken = {address: original for address, original in originals.items() if original != "ba.four@example.com"}
        by_key = candidates_of(directory)
        self.assertEqual({key_of(address) for address in taken}, set(by_key))
        for address, original in taken.items():
            self.assertEqual(address, by_key[key_of(address)]["email"])
            self.assertNotEqual(key_of(original), key_of(address), "운영 식별 키와 테스트 식별 키는 달라야 한다")

    def test_delivery_address_collision_stops_the_conversion(self):
        people = [person("a.b@example.com", "SW(BA)", exam=(12, 20)), person("ab@example.com", "SW(BA)", exam=(12, 20))]
        with self.assertRaises(convert.ConversionError) as raised:
            convert_all(self.root, people, tracks=("SW(BA)",), recipients=["contoso-test01@example.com"])
        self.assertIn("전달 주소가 같아집니다", str(raised.exception))

    def test_repeated_titles_and_comma_variants_become_separate_scored_questions(self):
        # J79: 같은 제목 2문항(ERP(FI) 1차수)은 순서로 Monito 열 · 매핑 행과 잇고 결과에서 (1)·(2)로 따로 보인다. 쉼표만 다른 제목(2차수)도 잇는다
        built, directory = convert_all(self.root, tracks=("SW(BA)",), edit=use_repeated_titles)["SW(BA)"]
        first, second = f"{REPEATED_TITLE} (1)", f"{REPEATED_TITLE} (2)"
        questions = built["questions"]
        self.assertEqual(17, len(questions))
        self.assertEqual([first, second], [question["title"] for question in questions[14:16]])
        # 매핑 행 13~16의 스킬(SKILLS[번호 % 4]): 같은 제목의 두 행도 각자의 스킬을 받는다
        self.assertEqual(["스킬 나", "스킬 다", "스킬 라", "스킬 가"], [question["skill"] for question in questions[12:16]])
        self.assertTrue(any(f"「{REPEATED_TITLE}」 2개" in warning for warning in built["report"]["warnings"]))
        scores = {(row[0], row[1]): row[2] for row in sheet_rows(directory / "02_문항별성적.xlsx")[1:]}
        self.assertEqual(17 * 4, len(scores), "응시 완료 4명 × 17문항이 모두 따로 있다")
        self.assertEqual((5, 0), (scores[("ba.one@example.com", first)], scores[("ba.one@example.com", second)]))
        self.assertEqual((0, 5), (scores[("ba.two@example.com", first)], scores[("ba.two@example.com", second)]))
        self.assertEqual(5, scores[("ba.three@example.com", questions[12]["title"])])
        document = Document(directory / "03_해설지_SW_BA.docx")
        headings = [paragraph.text for paragraph in document.paragraphs if paragraph.style.name == "Heading 1"]
        self.assertEqual([f"15. {first}", f"16. {second}"], headings[14:16])
        by_key = candidates_of(directory)
        skills = {skill["title"]: skill for skill in by_key[key_of("ba.one@example.com")]["skills"]}
        self.assertIn(first, skills["스킬 라"]["correctQuestions"])
        self.assertIn(second, skills["스킬 가"]["wrongQuestions"])
        skills = {skill["title"]: skill for skill in by_key[key_of("ba.two@example.com")]["skills"]}
        self.assertIn(first, skills["스킬 라"]["wrongQuestions"])
        self.assertIn(second, skills["스킬 가"]["correctQuestions"])
        for email, final in (("ba.one@example.com", 85), ("ba.two@example.com", 70), ("ba.three@example.com", 95), ("ba.five@example.com", 60)):
            self.assertEqual(final, by_key[key_of(email)]["finalScore"], email)


class CommandLineTests(TempDirectoryCase):
    def run_cli(self, *args):
        self.stdout, self.stderr = io.StringIO(), io.StringIO()
        with mock.patch.object(sys, "argv", ["convert_real_inputs.py", *map(str, args)]), \
                contextlib.redirect_stdout(self.stdout), contextlib.redirect_stderr(self.stderr):
            return convert.main()

    def test_converts_and_verifies_from_input_folders_and_a_mapping_file_elsewhere(self):
        received, reference = make_inputs(self.root)
        output = self.root / "변환"
        code = self.run_cli("--input-dir", received, "--mapping-file", reference / MAPPING_NAME,
                            "--output", output, "--vibe-tracks", "SW(BA)", "--verify")
        stdout = self.stdout.getvalue()
        self.assertEqual((0, ""), (code, self.stderr.getvalue()))
        self.assertIn("[완료] PM: 응시자 3명", stdout)
        self.assertIn("[안내] PM: 인사 파일의 신청차수가 1이 아닌 Monito 응시 완료자 1명은 Monito 결과 차수(1차수)로 처리했다", stdout)
        self.assertIn("[완료] SW(BA): 응시자 4명", stdout)
        self.assertEqual(1, stdout.count("SW(SE) 1명"), "같은 경고는 한 번만 출력한다")
        self.assertNotIn("@", stdout)
        reports = {name: json.loads((output / f"{name}_변환보고.json").read_text(encoding="utf-8")) for name in ("PM", "SW_BA")}
        self.assertEqual((3, {"해당없음": 3}, {"Basic": 1, "Expert": 1, "무등급": 1}),
                         tuple(reports["PM"]["verify"][key] for key in ("candidates", "vibeStatus", "grades")))
        self.assertEqual((4, {"응시완료": 3, "미진행": 1}, {"Advanced": 1, "Basic": 1, "Expert": 1, "무등급": 1}),
                         tuple(reports["SW_BA"]["verify"][key] for key in ("candidates", "vibeStatus", "grades")))
        self.assertNotIn("@", json.dumps(reports, ensure_ascii=False))

    def test_two_input_folders_find_the_mapping_file_by_name(self):
        received, reference = make_inputs(self.root)
        code = self.run_cli("--input-dir", received, "--input-dir", reference, "--output", self.root / "변환", "--track", "SW(BA)")
        self.assertEqual(0, code, self.stderr.getvalue())
        # SW(BA)는 바이브 대상이 아니라(결정기록 J69) 합성 인사 파일의 바이브 값은 넣지 않고 --vibe-tracks로 켜라고 안내한다
        self.assertIn('--vibe-tracks "AA,SW(APP),SW(BA),SW(WEB)"', self.stdout.getvalue())
        self.assertTrue((self.root / "변환" / "SW_BA" / "07_바이브코딩.xlsx").is_file())
        self.assertFalse((self.root / "변환" / "PM").exists())

    def test_explicit_hr_file_replaces_the_name_search(self):
        received, reference = make_inputs(self.root)
        moved = (received / HR_NAME).replace(self.root / HR_NAME)
        base = ["--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", self.root / "변환", "--track", "PM"]
        self.assertEqual(1, self.run_cli(*base))
        self.assertIn("인사기본사항", self.stderr.getvalue())
        self.assertEqual(0, self.run_cli(*base, "--hr-file", moved), self.stderr.getvalue())

    def test_missing_input_files_fail_with_a_clear_message_before_writing(self):
        (self.root / "빈폴더").mkdir()
        self.assertEqual(1, self.run_cli("--input-dir", self.root / "빈폴더", "--output", self.root / "변환"))
        self.assertIn("[실패]", self.stderr.getvalue())
        self.assertIn("인사기본사항", self.stderr.getvalue())
        self.assertFalse((self.root / "변환").exists())

    def test_hr_without_vibe_columns_cannot_enable_vibe_tracks(self):
        layout = [item for item in HR_LAYOUT if item[1] not in ("vibe_answer", "vibe_score")]
        received, reference = make_inputs(self.root, layout=layout)
        base = ["--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", self.root / "변환", "--track", "SW(BA)"]
        self.assertEqual(1, self.run_cli(*base, "--vibe-tracks", "SW(BA)"))
        self.assertIn("바이브코딩 열", self.stderr.getvalue())
        # SW(BA)는 바이브 대상이 아니라(결정기록 J69) 옵션이 없으면 바이브 열 없이 그대로 변환한다
        self.assertEqual(0, self.run_cli(*base), self.stderr.getvalue())
        self.assertIn("바이브응시", self.stdout.getvalue())

    def test_invalid_arguments_stop_before_writing(self):
        received, reference = make_inputs(self.root)
        base = ["--input-dir", received, "--mapping-file", reference / MAPPING_NAME]
        cases = {
            "repository output": ([*base, "--output", convert.APP / "산출물"], "저장소 밖"),
            "unknown vibe track": ([*base, "--output", self.root / "변환", "--vibe-tracks", "SW(SE)"], "--vibe-tracks"),
            "missing input folder": (["--input-dir", self.root / "없음", "--output", self.root / "변환"], "--input-dir"),
            "missing hr file": ([*base, "--output", self.root / "변환", "--hr-file", self.root / "없음.xlsx"], "지정한 파일이 없습니다"),
        }
        for name, (args, message) in cases.items():
            with self.subTest(name):
                with self.assertRaises(SystemExit) as raised:
                    self.run_cli(*args)
                self.assertEqual(2, raised.exception.code)
                self.assertIn(message, self.stderr.getvalue())
        self.assertFalse((self.root / "변환").exists())
        self.assertFalse((convert.APP / "산출물").exists())


def run_main(*args):
    """convert.main()을 인자와 함께 실행해 (종료 코드, 표준 출력, 표준 오류)를 돌려준다. argparse 오류는 SystemExit로 올라온다."""
    stdout, stderr = io.StringIO(), io.StringIO()
    with mock.patch.object(sys, "argv", ["convert_real_inputs.py", *map(str, args)]), \
            contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            code = convert.main()
        finally:
            run_main.stdout, run_main.stderr = stdout.getvalue(), stderr.getvalue()
    return code, stdout.getvalue(), stderr.getvalue()


def run_ba(root, *extra, link_rows=None):
    """합성 입력으로 SW(BA)만 CLI로 변환한다. link_rows가 있으면 SW(BA)의 result_links 파일을 그 행들로 바꾼다."""
    received, reference = make_inputs(root)
    if link_rows is not None:
        save_workbook(received / "2026 기술인증제 SW(BA)_1차수_result_links_비식별 (1).xlsx", {"Sheet1": [["이메일", "URL"], *link_rows]})
    output = root / "변환"
    code, stdout, stderr = run_main("--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", output,
                                    "--track", "SW(BA)", "--vibe-tracks", "SW(BA)", *extra)
    report_path = output / "SW_BA_변환보고.json"
    report = json.loads(report_path.read_text(encoding="utf-8")) if report_path.is_file() else None
    return code, stdout, stderr, report, output


class HistoryDateTests(TempDirectoryCase):
    """--history-date 기본값(가정값 2025-10-13)과 지정값 우선."""

    def convert_ba(self, *extra):
        code, stdout, stderr, report, output = run_ba(self.root, *extra)
        history = sheet_rows(output / "SW_BA" / "05_신청정보_과거성적.xlsx", "History") if report else None
        return code, stdout, stderr, report, history

    def test_default_date_is_used_marked_as_assumed_and_accepted_by_the_scoring_script(self):
        code, stdout, stderr, report, history = self.convert_ba("--verify")
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual([["이메일", "직무분야", "응시일", "점수", "등급", "유효만료일"],
                          ["ba.one@example.com", "SW(BA)", "2025-10-13", 70.0, "Basic", "2027-10-13"]], history)
        self.assertEqual(("2025-10-13", True, 1), (report["historyDate"], report["historyDateAssumed"], report["history"]))
        self.assertTrue(any("가정값" in text and "2025-10-13" in text for text in report["assumptions"]), report["assumptions"])
        self.assertIn("가정값 사용", stdout)
        self.assertIn("2025-10-13", stdout)
        self.assertEqual(4, report["verify"]["candidates"])

    def test_explicit_date_wins_and_is_not_called_an_assumption(self):
        code, stdout, stderr, report, history = self.convert_ba("--history-date", "2025-10-01", "--verify")
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual(["ba.one@example.com", "SW(BA)", "2025-10-01", 70.0, "Basic", "2027-10-01"], history[1])
        self.assertEqual(("2025-10-01", False), (report["historyDate"], report["historyDateAssumed"]))
        self.assertNotIn("가정값", stdout)
        self.assertFalse(any("가정값" in text for text in report["assumptions"]), report["assumptions"])

    def test_malformed_date_is_rejected_with_the_expected_format(self):
        received, reference = make_inputs(self.root)
        for value in ("2025/10/13", "13-10-2025", "내일", ""):
            with self.subTest(value=value):
                with self.assertRaises(SystemExit) as raised:
                    run_main("--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", self.root / "변환",
                             "--history-date", value)
                self.assertEqual(2, raised.exception.code)
                self.assertIn("YYYY-MM-DD", run_main.stderr)
        self.assertFalse((self.root / "변환").exists())

    def test_date_not_before_the_exam_day_stops_with_a_fix(self):
        code, stdout, stderr, report, history = self.convert_ba("--history-date", "2026-10-08")
        self.assertEqual(1, code)
        self.assertIn("[실패] SW(BA)", stderr)
        self.assertIn("--history-date", stderr)
        self.assertIn("2026-10-08", stderr)

    def test_expiry_is_two_years_later_and_survives_a_leap_day(self):
        self.assertEqual(date(2027, 10, 13), convert.history_expiry(date(2025, 10, 13)))
        self.assertEqual(date(2026, 2, 28), convert.history_expiry(date(2024, 2, 29)))
        self.assertEqual(date(2028, 2, 28), convert.history_expiry(date(2026, 2, 28)))


class MonitoLinkTests(TempDirectoryCase):
    """정오답(Monito) 개인 링크를 앱이 받는지 미리 본다. 경고에는 인원 수만 적고 링크·이메일은 적지 않는다."""

    def test_every_participant_with_an_accepted_link_gives_no_warning(self):
        code, stdout, stderr, report, output = run_ba(self.root)
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual({"participants": 4, "valid": 4, "missing": 0, "invalid": 0, "conflicting": 0}, report["monitoLinks"])
        self.assertNotIn("Monito 개인 링크", " ".join(report["warnings"]))
        links = {row[0]: row[3] for row in sheet_rows(output / "SW_BA" / "01_응시자.xlsx")[1:]}
        self.assertEqual("https://monito.example.com/result/ba.five", links["ba.five@example.com"])

    def test_missing_invalid_and_conflicting_links_are_counted_not_named(self):
        rows = [["ba.two@example.com", "http://monito.example.com/two"], ["ba.three@example.com", "https://monito/three"],
                ["ba.five@example.com", "https://monito.example.com/five-a"], ["ba.five@example.com", "https://monito.example.com/five-b"]]
        code, stdout, stderr, report, output = run_ba(self.root, link_rows=rows)
        self.assertEqual((0, ""), (code, stderr))
        self.assertEqual({"participants": 4, "valid": 1, "missing": 1, "invalid": 2, "conflicting": 1}, report["monitoLinks"])
        warnings = " ".join(report["warnings"])
        for expected in ("링크(invitation_links · result_links)가 없는 응시자 1명", "앱이 받지 않는 주소인 응시자 2명", "서로 다른 주소로 여러 번 있는 응시자 1명"):
            self.assertIn(expected, warnings)
        for text_ in (warnings, stdout):
            for leak in ("@", "monito.example.com", "ba.one", "ba.two"):
                self.assertNotIn(leak, text_)
        links = {row[0]: row[3] for row in sheet_rows(output / "SW_BA" / "01_응시자.xlsx")[1:]}
        self.assertEqual("https://monito.example.com/five-b", links["ba.five@example.com"], "겹치면 마지막 줄을 쓴다")
        self.assertFalse(links["ba.one@example.com"], "링크가 없는 사람은 빈 칸")

    def test_a_blank_url_row_does_not_erase_an_earlier_link(self):
        rows = [["ba.one@example.com", "https://monito.example.com/one"], ["ba.one@example.com", None]]
        code, stdout, stderr, report, output = run_ba(self.root, link_rows=rows)
        self.assertEqual(0, code)
        links = {row[0]: row[3] for row in sheet_rows(output / "SW_BA" / "01_응시자.xlsx")[1:]}
        self.assertEqual("https://monito.example.com/one", links["ba.one@example.com"])
        self.assertEqual((1, 3, 0), (report["monitoLinks"]["valid"], report["monitoLinks"]["missing"], report["monitoLinks"]["conflicting"]))

    def test_invitation_links_win_over_result_links_of_the_same_sitting(self):
        """J110: 같은 차수에 invitation_links와 result_links가 함께 있으면 invitation_links만 쓰고 result_links는 쓰지 않은 파일로 알린다."""
        prefix = f"{convert.YEAR} 기술인증제 PM_1차수"
        for name in (f"{prefix}_result_links.xlsx", f"{prefix}_invitation_links.xlsx", f"{prefix}_온라인_result_links.xlsx"):
            (self.root / name).write_bytes(b"")
        inventory = convert.scan_inputs([self.root])
        self.assertEqual([f"{prefix}_invitation_links.xlsx"], [path.name for path in inventory["monito"][("PM_1차수", "links")]])
        self.assertEqual([f"{prefix}_온라인_result_links.xlsx"], [path.name for path in inventory["monito"][("PM_1차수_온라인", "links")]])
        self.assertEqual([(f"{prefix}_result_links.xlsx",
                           f"Monito 정오답 링크(invitation_links · result_links): 같은 차수에 invitation_links 파일({prefix}_invitation_links.xlsx)이 있어 그 파일을 썼다")],
                         inventory["superseded"])


BACKEND = Path(__file__).resolve().parent


def ba_file(received, kind):
    return received / f"2026 기술인증제 SW(BA)_1차수_{kind}_비식별 (1).xlsx"


class OutputGuardTests(TempDirectoryCase):
    """출력 폴더 검사: 이 저장소와 .git이 있는 폴더(어느 컴퓨터·어느 위치에 받아도)만 막고 나머지는 막지 않는다."""

    def setUp(self):
        super().setUp()
        if convert.inside_git_work_tree(self.root):
            self.skipTest("임시 폴더가 git 저장소 안이라 이 검사를 따로 떼어 볼 수 없다")

    def fake_repo(self, name="작업", as_file=False):
        repo = self.root / name
        repo.mkdir()
        if as_file:
            (repo / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")
        else:
            (repo / ".git").mkdir()
        return repo

    def test_blocks_this_repository_and_any_git_work_tree(self):
        self.assertIn("저장소", convert.output_problem(convert.APP / "산출물"))
        self.assertIn("git 저장소", convert.output_problem(self.fake_repo() / "하위" / "출력"))
        self.assertIn("git 저장소", convert.output_problem(self.fake_repo("워크트리", as_file=True) / "출력"))

    def test_allows_other_places_even_right_next_to_the_repository(self):
        # 저장소가 드라이브 루트 바로 아래(C:\repo, /app)여도 같은 드라이브의 다른 폴더를 막지 않는다
        repo = self.root / "repo"
        repo.mkdir()
        with mock.patch.object(convert, "APP", repo):
            self.assertIsNone(convert.output_problem(self.root / "출력"))
            self.assertIsNone(convert.output_problem(self.root / "다른" / "깊은" / "출력"))
            self.assertIsNotNone(convert.output_problem(repo / "출력"))

    def test_command_line_refuses_a_git_work_tree_before_writing(self):
        repo = self.fake_repo()
        (self.root / "입력").mkdir()
        with self.assertRaises(SystemExit) as raised:
            run_main("--input-dir", self.root / "입력", "--output", repo / "출력")
        self.assertEqual(2, raised.exception.code)
        self.assertIn("저장소 밖", run_main.stderr)
        self.assertFalse((repo / "출력").exists())

    def test_output_that_is_a_file_is_rejected(self):
        (self.root / "입력").mkdir()
        target = self.root / "파일.txt"
        target.write_text("x", encoding="utf-8")
        with self.assertRaises(SystemExit) as raised:
            run_main("--input-dir", self.root / "입력", "--output", target)
        self.assertEqual(2, raised.exception.code)
        self.assertIn("폴더가 아니라 파일", run_main.stderr)

    def test_input_folder_with_a_stray_quote_explains_the_trailing_backslash(self):
        with self.assertRaises(SystemExit):
            run_main("--input-dir", str(self.root / "없는폴더") + '"', "--output", self.root / "변환")
        self.assertIn("--input-dir 폴더가 없습니다", run_main.stderr)
        self.assertIn("끝의 \\를 빼", run_main.stderr)


class UnreadableInputTests(TempDirectoryCase):
    """못 읽는 파일은 traceback 대신 파일 이름과 고칠 방법을 담은 ConversionError가 된다."""

    def error_of(self, call, *args):
        with self.assertRaises(convert.ConversionError) as raised:
            call(*args)
        return str(raised.exception)

    def test_encrypted_or_broken_workbook(self):
        for name, content in {"깨진.xlsx": b"not a workbook", "암호.xlsx": bytes.fromhex("D0CF11E0A1B11AE1") + bytes(512)}.items():
            with self.subTest(name):
                (self.root / name).write_bytes(content)
                message = self.error_of(convert.rows_of, self.root / name)
                self.assertIn(name, message)
                self.assertIn("보안(민감도) 레이블" if name == "암호.xlsx" else "암호·문서보안", message)

    def test_file_that_is_not_xlsx(self):
        path = self.root / "표.csv"
        path.write_text("a,b\n", encoding="utf-8")
        self.assertIn("엑셀(.xlsx) 파일이 아닙니다", self.error_of(convert.rows_of, path))

    def test_missing_and_empty_sheets(self):
        path = self.root / "표.xlsx"
        save_workbook(path, {"시트1": [["a"], [1]], "빈시트": []})
        message = self.error_of(convert.rows_of, path, "없는시트")
        self.assertIn("「없는시트」 시트가 없습니다", message)
        self.assertIn("시트1, 빈시트", message)
        self.assertIn("「빈시트」 시트가 비어 있습니다", self.error_of(convert.rows_of, path, "빈시트"))

    def test_missing_required_columns_are_listed_without_row_values(self):
        path = self.root / "표.xlsx"
        save_workbook(path, {"S": [["이메일", "점수"], ["someone@example.com", 1]]})
        message = self.error_of(convert.sheet_table, path, ("이메일", "상태", "URL"))
        self.assertIn("필요한 열이 없습니다 - 상태, URL", message)
        self.assertIn("지금 있는 열: 이메일, 점수", message)
        self.assertNotIn("someone", message)

    def test_mapping_without_columns(self):
        path = self.root / "표.xlsx"
        save_workbook(path, {"S": [["문항번호", "제목"], [1, "x"]]})
        self.assertIn("문제제목, 표준핵심스킬 열이 없습니다", self.error_of(convert.parse_mapping, path, "S"))

    def test_unreadable_word_file(self):
        path = self.root / "문항.docx"
        path.write_bytes(b"not a docx")
        message = self.error_of(convert.parse_question_doc, path)
        self.assertIn("문항.docx", message)
        self.assertIn("Word 파일을 열 수 없습니다", message)


class CommandLineFailureTests(TempDirectoryCase):
    """입력이 잘못됐을 때 CLI는 [실패] 한 줄로 알리고 고객 자료를 화면에 싣지 않는다."""

    def run_ba_with(self, change=None, *extra):
        received, reference = make_inputs(self.root)
        if change:
            change(received, reference)
        return run_main("--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", self.root / "변환",
                        "--track", "SW(BA)", *extra)

    def assert_clean_failure(self, result, *fragments):
        code, stdout, stderr = result
        self.assertEqual(1, code, stderr)
        self.assertIn("[실패]", stderr)
        self.assertNotIn("Traceback", stderr)
        self.assertNotIn("SW(BA): SW(BA)", stderr, "분야 이름이 두 번 나오지 않는다")
        for address in ("ba.one", "ba.two", "pm.one"):
            self.assertNotIn(address, stderr + stdout, "이메일은 앞 두 글자와 도메인만 보여 준다")
        for fragment in fragments:
            self.assertIn(fragment, stderr)

    def test_corrupt_hr_file(self):
        self.assert_clean_failure(self.run_ba_with(lambda received, reference: (received / HR_NAME).write_bytes(b"broken")),
                                  HR_NAME, "열 수 없습니다")

    def test_unreadable_start_time(self):
        def change(received, reference):
            save_workbook(ba_file(received, "results"), {"S": [["이메일", "시작시간", "총점", "원점수"], ["ba.one@example.com", "언젠가", 80, 80]]})
        self.assert_clean_failure(self.run_ba_with(change), "SW(BA)", "시작시간을 날짜로 읽을 수 없습니다", "ba***@example.com")

    def test_results_file_without_a_required_column(self):
        def change(received, reference):
            save_workbook(ba_file(received, "results"), {"S": [["이메일", "시작시간", "원점수"], ["ba.one@example.com", "2026-10-08", 80]]})
        self.assert_clean_failure(self.run_ba_with(change), "results", "필요한 열이 없습니다 - 총점")

    def test_a_score_that_is_not_a_number(self):
        def change(received, reference):
            quiz = ba_file(received, "quiz_and_essay_results")
            header = [cell.value for cell in next(load_workbook(quiz).worksheets[0].iter_rows(min_row=1, max_row=1))]
            save_workbook(quiz, {"S": [header, ["ba.one@example.com", "완료", "만점", *[5] * (len(header) - 3), 20]]})
        self.assert_clean_failure(self.run_ba_with(change), "점수 값을 숫자로 읽을 수 없습니다", "「SW(BA) 선다 문항 01」")

    def test_no_completed_participants(self):
        def change(received, reference):
            quiz = ba_file(received, "quiz_and_essay_results")
            header = [cell.value for cell in next(load_workbook(quiz).worksheets[0].iter_rows(min_row=1, max_row=1))]
            save_workbook(quiz, {"S": [header, ["ba.one@example.com", "진행중", *[None] * (len(header) - 2)]]})
        self.assert_clean_failure(self.run_ba_with(change), "변환할 응시자가 없습니다", "진행중")

    def test_mapping_workbook_without_the_sheet(self):
        def change(received, reference):
            save_workbook(reference / MAPPING_NAME, {"다른시트": [["문항번호", "문제제목", "표준핵심스킬"]]})
        self.assert_clean_failure(self.run_ba_with(change), "SW(BA)", "「BA_Set01」 시트가 없습니다", "다른시트")

    def test_word_questions_without_answer_or_explanation_are_reported_together(self):
        def change(received, reference):
            path = received / "문항" / "CONTOSO_BA_Set01_V3.0 (1).docx"
            document = Document(path)
            for table, label in ((document.tables[2], "해설"), (document.tables[4], "정답")):
                for row in table.rows:
                    if row.cells[0].text == label:
                        for cell in row.cells[1:]:
                            cell.text = ""
            document.save(path)
        self.assert_clean_failure(self.run_ba_with(change), "Word 문항 2개에 정답이나 해설이 비어 있습니다",
                                  "「SW(BA) 선다 문항 03」(해설)", "「SW(BA) 선다 문항 05」(정답)", "그림만 있어도 됩니다")

    def test_unexpected_errors_name_only_the_kind_unless_debug(self):
        with mock.patch.object(convert, "build_track", side_effect=RuntimeError("비밀-셀값")):
            code, stdout, stderr = self.run_ba_with()
        self.assertEqual(1, code)
        for fragment in ("[실패]", "RuntimeError", "--debug"):
            self.assertIn(fragment, stderr)
        for leak in ("비밀-셀값", "Traceback"):
            self.assertNotIn(leak, stderr)
        self.setUp()
        with mock.patch.object(convert, "build_track", side_effect=RuntimeError("비밀-셀값")):
            code, stdout, stderr = self.run_ba_with(None, "--debug")
        self.assertEqual(1, code)
        self.assertIn("Traceback", stderr)
        self.assertIn("비밀-셀값", stderr)

    def test_interrupt_exits_with_130(self):
        with mock.patch.object(convert, "build_track", side_effect=KeyboardInterrupt):
            code, stdout, stderr = self.run_ba_with()
        self.assertEqual(130, code)
        self.assertIn("[중단]", stderr)


class ConsoleTests(unittest.TestCase):
    def narrow_console(self):
        raw = io.BytesIO()
        return raw, io.TextIOWrapper(raw, encoding="ascii", newline="\n")

    def test_a_console_that_cannot_hold_korean_does_not_stop_the_output(self):
        raw, stream = self.narrow_console()
        with mock.patch.object(sys, "stdout", stream), mock.patch.object(sys, "stderr", io.StringIO()):
            convert.configure_console()
            print("한글 안내")
            stream.flush()
        self.assertEqual(b"?? ??\n", raw.getvalue())

    def test_help_prints_on_a_narrow_console(self):
        raw, stream = self.narrow_console()
        with mock.patch.object(sys, "stdout", stream), mock.patch.object(sys, "argv", ["convert_real_inputs.py", "--help"]):
            with self.assertRaises(SystemExit) as raised:
                convert.main()
        stream.flush()
        self.assertEqual(0, raised.exception.code)
        self.assertIn(b"--input-dir", raw.getvalue())
        self.assertIn(b"--history-date", raw.getvalue())


class ScriptRunTests(TempDirectoryCase):
    """저장소 안 어느 폴더에서든, 모듈로든 스크립트로든 같은 결과가 나온다."""

    def setUp(self):
        super().setUp()
        if convert.inside_git_work_tree(self.root):
            self.skipTest("임시 폴더가 git 저장소 안이라 출력 폴더 검사에 걸린다")
        self.script = Path(convert.__file__).resolve()

    def python(self, *args, cwd, env=None):
        merged = {key: value for key, value in os.environ.items() if key not in ("PYTHONUTF8", "PYTHONIOENCODING")}
        merged.update({"PYTHONUTF8": "1"} if env is None else env)
        done = subprocess.run([sys.executable, "-B", *map(str, args)], cwd=cwd, env=merged, capture_output=True, timeout=300)
        return done.returncode, done.stdout.decode("utf-8", "replace"), done.stderr.decode("utf-8", "replace")

    def convert_args(self):
        received, reference = make_inputs(self.root)
        return ["--input-dir", received, "--mapping-file", reference / MAPPING_NAME, "--output", self.root / "변환", "--track", "PM"]

    def test_runs_as_a_script_from_an_unrelated_folder(self):
        elsewhere = self.root / "다른 곳"
        elsewhere.mkdir()
        code, stdout, stderr = self.python(self.script, *self.convert_args(), cwd=elsewhere)
        self.assertEqual((0, ""), (code, stderr))
        self.assertIn("[완료] PM: 응시자 3명", stdout)
        self.assertTrue((self.root / "변환" / "PM" / "01_응시자.xlsx").is_file())

    def test_runs_as_a_module_from_the_repository_root(self):
        code, stdout, stderr = self.python("-m", "backend.convert_real_inputs", "--help", cwd=convert.APP)
        self.assertEqual((0, ""), (code, stderr))
        self.assertIn("--input-dir", stdout)

    def test_a_narrow_console_encoding_does_not_crash_the_run(self):
        code, stdout, stderr = self.python(self.script, *self.convert_args(), cwd=self.root, env={"PYTHONIOENCODING": "ascii"})
        self.assertEqual((0, ""), (code, stderr))
        self.assertIn("PM", stdout)

    def test_missing_package_gets_an_install_instruction(self):
        launcher = ("import runpy, sys; sys.modules['openpyxl'] = None; "
                    f"runpy.run_path({str(self.script)!r}, run_name='__main__')")
        code, stdout, stderr = self.python("-c", launcher, cwd=self.root)
        self.assertEqual(1, code)
        self.assertIn("python -m pip install openpyxl python-docx", stderr)
        self.assertNotIn("Traceback", stderr)

    def test_old_python_gets_a_clear_message(self):
        launcher = ("import runpy, sys; sys.version_info = (3, 8, 0); "
                    f"runpy.run_path({str(self.script)!r}, run_name='__main__')")
        code, stdout, stderr = self.python("-c", launcher, cwd=self.root)
        self.assertEqual(1, code)
        self.assertIn("파이썬 3.9 이상이 필요합니다 (지금 3.8)", stderr)


PORTABLE_SOURCES = ("convert_real_inputs.py", "link_rule.py", "standard_names.py", "name_aliases.py", "generate_standard_mock_inputs.py", "intake_plan.py")


def nested_same_quote_fstrings(source):
    """f-string 안에 같은 따옴표 문자열을 넣은 줄 번호들. 파이썬 3.12(PEP 701)부터 되지만 3.9~3.11에서는 문법 오류다.
    ast의 feature_version은 이 차이를 못 잡아서 3.12 토크나이저로 찾는다(3.11 이하에서는 읽는 것 자체가 실패해 이 확인이 필요 없다)."""
    if not hasattr(tokenize, "FSTRING_START"):
        return []

    def delimiter(text):
        body = text.lstrip("fFrRbBuU")
        return body[:3] if body[:3] in ('"""', "'''") else body[:1]

    found, open_quotes = [], []
    for token in tokenize.generate_tokens(io.StringIO(source).readline):
        if token.type == tokenize.FSTRING_START:
            if delimiter(token.string) in open_quotes:
                found.append(token.start[0])
            open_quotes.append(delimiter(token.string))
        elif token.type == tokenize.FSTRING_END:
            open_quotes.pop()
        elif token.type == tokenize.STRING and delimiter(token.string) in open_quotes:
            found.append(token.start[0])
    return found


class SourceCompatibilityTests(unittest.TestCase):
    def test_backend_tools_use_only_python_3_9_syntax(self):
        for name in PORTABLE_SOURCES:
            with self.subTest(name):
                ast.parse((BACKEND / name).read_text(encoding="utf-8"), feature_version=(3, 9))

    @unittest.skipUnless(hasattr(tokenize, "FSTRING_START"), "3.12 미만에서는 중첩 따옴표 f-string을 읽을 수 없어 위 문법 확인이 대신한다")
    def test_backend_tools_do_not_nest_the_same_quote_inside_an_fstring(self):
        for name in PORTABLE_SOURCES:
            with self.subTest(name):
                self.assertEqual([], nested_same_quote_fstrings((BACKEND / name).read_text(encoding="utf-8")))

    @unittest.skipUnless(hasattr(tokenize, "FSTRING_START"), "3.12 미만에서는 해당 없음")
    def test_the_nested_quote_check_finds_only_what_older_pythons_reject(self):
        self.assertEqual([1], nested_same_quote_fstrings('x = f"{d["k"]}"\n'))
        self.assertEqual([1], nested_same_quote_fstrings("x = f'{d['k']}'\n"))
        self.assertEqual([1], nested_same_quote_fstrings('x = f"{f"{1}"}"\n'))
        self.assertEqual([], nested_same_quote_fstrings("x = f'{d[\"k\"]}'\n"))
        self.assertEqual([], nested_same_quote_fstrings('x = f"""{d["k"]}"""\n'))
        self.assertEqual([], nested_same_quote_fstrings('x = f"{d}" + "k"\n'))


if __name__ == "__main__":
    unittest.main()
