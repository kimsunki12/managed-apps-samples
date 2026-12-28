"""Wave 3 변환기 시험: [예비] 문항 보고(C10) · 신청분야 표준명 변환(C8) · 신청여부(C7) · 자격증 이름 정리(C9).

기본값에 기대지 않는다. 바이브 대상 분야는 build_track의 vibe_tracks로 직접 지정하고, 입력은 합성 값이다.
"""
import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from docx import Document
from openpyxl import load_workbook

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import convert_real_inputs as convert
import generate_standard_mock_inputs as gen
import name_aliases
import standard_names as std
import test_convert_real_inputs as legacy

PM_WORD = "CONTOSO_PM_Set01_V3.0 (1).docx"
person = legacy.person


def convert_prepared(base, people=None, tracks=("PM",), prepare=None, vibe_tracks=(), recipients=None, history_date=None, aliases=None):
    """합성 입력을 만든 뒤 prepare(received, reference)로 파일을 바꾸고 변환해 {분야: (변환 결과, 출력 폴더)}를 돌려준다."""
    received, reference = legacy.make_inputs(base, legacy.PEOPLE if people is None else people)
    if prepare:
        prepare(received, reference)
    roots = [received.resolve(), reference.resolve()]
    hr_path = convert.find_file(roots, convert.HR_PATTERN, "인사기본사항")
    hr = convert.load_hr(hr_path, aliases)
    shared = {"hr": hr_path, "mapping": convert.find_file(roots, convert.MAPPING_PATTERN, "핵심스킬 매핑"),
              "criteria": convert.find_file(roots, convert.CRITERIA_PATTERN, "기준 정보")}
    converted = {}
    for track in tracks:
        built = convert.build_track(track, {**shared, **convert.track_files(track, roots)}, hr, history_date, recipients, frozenset(vibe_tracks))
        converted[track] = (built, convert.write_track(base / "출력", track, built))
    return converted


class TempDirectoryCase(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()


def write_word_with_spares(path, track, spares):
    """선다 16 + 서술 1 = 100점 문항에 예비 문항을 덧붙인 Word. spares는 (문항 칸 이름, 문제 제목) 목록이다."""
    document = Document()
    titles = legacy.titles_of(track)
    for number, title in enumerate(titles, 1):
        essay = number == len(titles)
        legacy.question_table(document, f"문제 {number}", title, "서술형" if essay else "선다형", "주관식\n정답" if essay else "정답")
    for label, title in spares:
        legacy.question_table(document, label, title, "선다형")
    document.save(path)


def run_cli(*args):
    """변환기를 인자 목록으로 실행해 (종료 코드, 표준 출력, 표준 오류)를 돌려준다. argparse 오류(SystemExit)도 종료 코드로 돌려준다."""
    stdout, stderr = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
        try:
            code = convert.main([str(arg) for arg in args])
        except SystemExit as stop:
            code = stop.code
    return code, stdout.getvalue(), stderr.getvalue()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def rename_fields(path, renames):
    """인사 파일의 「26년 신청 분야」 칸에서 {지금 값: 바꿔 적을 값}에 있는 값을 바꿔 쓴다."""
    book = load_workbook(path)
    try:
        sheet = book.worksheets[0]
        column = [cell.value for cell in sheet[1]].index("26년 신청 분야") + 1
        for row in range(2, sheet.max_row + 1):
            cell = sheet.cell(row, column)
            cell.value = renames.get(cell.value, cell.value)
        book.save(path)
    finally:
        book.close()


def all_sheets(directory):
    """출력 폴더의 엑셀을 {파일 이름: {시트 이름: 행 목록}}으로 읽는다."""
    result = {}
    for path in sorted(Path(directory).glob("*.xlsx")):
        book = load_workbook(path, read_only=True, data_only=True)
        try:
            result[path.name] = {sheet.title: [list(row) for row in sheet.iter_rows(values_only=True)] for sheet in book.worksheets}
        finally:
            book.close()
    return result


_shared = {}


def small_standard_input(include_not_applied=False):
    """표준 모의 자료 한 벌을 차수마다 2명으로 작게 만들어 이 모듈에서 한 번만 쓴다(7초쯤). 읽기만 하고, 고치는 시험은 복사본을 쓴다.
    include_not_applied가 참이면 신청여부가 X · 빈 칸인 사람을 더한 한 벌이다."""
    if include_not_applied not in _shared:
        scratch = tempfile.TemporaryDirectory()
        root = Path(scratch.name).resolve()
        gen.build_standard_inputs(root / "입력", participants=2, include_out_of_rule=False, include_definitions=False,
                                  include_not_applied=include_not_applied)
        _shared[include_not_applied] = (scratch, root / "입력")
    return _shared[include_not_applied][1]


def tearDownModule():
    for scratch, _folder in _shared.values():
        scratch.cleanup()
    _shared.clear()


def copy_of_small_standard_input(case):
    """고치는 시험을 위한 모의 자료 복사본 → (임시 폴더, 복사한 입력 폴더). 시험이 끝나면 지운다."""
    scratch = tempfile.TemporaryDirectory()
    case.addCleanup(scratch.cleanup)
    root = Path(scratch.name).resolve()
    shutil.copytree(small_standard_input(), root / "입력")
    return root, root / "입력"


def hr_file_of(folder):
    return next(Path(folder).rglob(gen.HR_NAME))


class SpareQuestionTests(TempDirectoryCase):
    SPARES = [("예비 1", "예비 문항 가"), ("예비 2", "[예비] 문항 나"), ("문제 18", "[예비] 문항 다"),
              ("예비 4", "[예비] 문항 라"), ("예비 5", "예비 문항 마")]

    def convert_with_spares(self, spares):
        return convert_prepared(self.root, tracks=("PM",), prepare=lambda received, reference: write_word_with_spares(
            received / "문항" / PM_WORD, "PM", spares))["PM"]

    def test_spares_are_left_out_and_reported_with_titles_and_the_point_total(self):
        built, directory = self.convert_with_spares(self.SPARES)
        report = built["report"]
        self.assertEqual((17, 5, 100), (report["questionCount"], report["spareQuestionsExcluded"], report["questionPointsTotal"]))
        self.assertEqual([title for _, title in self.SPARES], report["spareQuestionTitles"])
        self.assertEqual([], report["unmappedQuestions"])
        sheet_titles = {row[1] for row in legacy.sheet_rows(directory / "02_문항별성적.xlsx")[1:]}
        self.assertEqual(set(legacy.titles_of("PM")), sheet_titles, "예비 문항은 문항별 성적에 들어가지 않는다")
        self.assertEqual(legacy.titles_of("PM"), [question["title"] for question in built["questions"]])

    def test_without_spares_the_keys_are_empty_and_the_other_keys_keep_their_meaning(self):
        built, _ = self.convert_with_spares([])
        report = built["report"]
        self.assertEqual((17, 0, 100, []), (report["questionCount"], report["spareQuestionsExcluded"], report["questionPointsTotal"],
                                           report["spareQuestionTitles"]))
        self.assertEqual(report["spareQuestionsExcluded"], len(report["spareQuestionTitles"]))

    def test_total_points_stay_100_even_when_spares_are_many(self):
        built, _ = self.convert_with_spares([(f"예비 {number}", f"예비 문항 {number}") for number in range(1, 9)])
        report = built["report"]
        self.assertEqual((17, 8, 100), (report["questionCount"], report["spareQuestionsExcluded"], report["questionPointsTotal"]))


class FieldAliasTableTests(unittest.TestCase):
    """C8: 표준 분야 이름 27개와 별칭표로 만든 「표기 → 표준 이름」 표."""

    def test_the_27_standard_names_resolve_to_themselves_and_never_collide(self):
        keys = {name_aliases.field_key(name) for name, _notice in std.STD_FIELDS}
        self.assertEqual((27, 27), (len(std.STD_FIELDS), len(keys)))
        for aliases in (name_aliases.Aliases(), name_aliases.load()):
            for name, _notice in std.STD_FIELDS:
                self.assertEqual(name, aliases.field_name(name), name)

    def test_case_spacing_and_width_variants_of_a_standard_name_resolve_to_it(self):
        aliases = name_aliases.load()
        cases = (("sw(web)", "SW(WEB)"), ("SW (WEB)", "SW(WEB)"), (" ＳＷ（ＷＥＢ） ", "SW(WEB)"), ("pm", "PM"), ("n/w", "N/W"),
                 ("Ai(언어)", "AI(언어)"), ("security( pc/서버/내부정보 )", "Security(PC/서버/내부정보)"), ("qa", "QA"))
        for value, expected in cases:
            with self.subTest(value=value):
                self.assertEqual(expected, aliases.field_name(value))

    def test_the_default_file_maps_the_web_notation_of_the_real_file_and_the_assumed_app_notation(self):
        aliases = name_aliases.load()
        self.assertEqual({"SW(WEB)": ["SW(SE)(Web 개발)"], "SW(APP)": ["SW(SE)(App 개발)"],
                          "ERP(FI)": ["ERP-FI"], "ERP(CO)": ["ERP-CO"], "ERP(MM)": ["ERP-MM"], "ERP(SD)": ["ERP-SD"], "ERP(PP)": ["ERP-PP"],
                          "Security(네트워크/클라우드)": ["Security(네트워크)"], "Security(보안진단/침투테스트)": ["Security(보안진단)"],
                          "Security(PC/서버/내부정보)": ["Security(PC,서버,내부정보)"], "Security(개인정보/컴플라이언스)": ["Security(개인정보)"],
                          "AI(언어)": ["AI Eng (언어 AI)"], "AI(비전)": ["AI Eng (비전 AI)"]}, aliases.fields)
        self.assertEqual("backend/name_aliases.json", aliases.source)
        cases = (("SW(SE)(Web 개발)", "SW(WEB)"), ("sw(se)(web 개발)", "SW(WEB)"), ("SW(SE) (Web개발)", "SW(WEB)"),
                 ("SW(SE)(App 개발)", "SW(APP)"), ("ＳＷ（ＳＥ）（Ａｐｐ 개발）", "SW(APP)"))
        for value, expected in cases:
            with self.subTest(value=value):
                self.assertEqual(expected, aliases.field_name(value))

    def test_names_that_do_not_say_which_field_are_not_guessed(self):
        aliases = name_aliases.load()
        for value in ("SW(SE)", "SW개발", "SW", "ERP", "Security", "AI", "DB", "BA", "SW(SE)(개발)", "SW(SE)(Web)", "", "   "):
            with self.subTest(value=value):
                self.assertIsNone(aliases.field_name(value))


class AliasFileTests(TempDirectoryCase):
    def write(self, content, name="별칭표.json", encoding="utf-8"):
        path = self.root / name
        path.write_bytes((content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)).encode(encoding))
        return path

    def test_a_given_file_is_the_whole_table_so_the_default_aliases_do_not_apply_to_it(self):
        aliases = convert.load_aliases(self.write({"신청분야": {"SW(BA)": ["비에이 분석"]}}, name="내 별칭표.json"))
        self.assertEqual("내 별칭표.json", aliases.source)
        self.assertEqual("SW(BA)", aliases.field_name("비에이  분석"))
        self.assertEqual("PM", aliases.field_name("PM"))
        self.assertIsNone(aliases.field_name("SW(SE)(Web 개발)"))

    def test_a_file_with_no_aliases_still_knows_the_standard_names(self):
        for content in ({}, {"설명": "별칭 없음"}, {"신청분야": {}}, {"신청분야": {"SW(WEB)": []}}):
            with self.subTest(content=content):
                self.assertEqual("SW(WEB)", convert.load_aliases(self.write(content)).field_name("sw(web)"))

    def test_a_file_saved_with_a_byte_order_mark_is_read(self):
        aliases = convert.load_aliases(self.write({"신청분야": {"SW(BA)": ["비에이"]}}, encoding="utf-8-sig"))
        self.assertEqual("SW(BA)", aliases.field_name("비에이"))

    def test_an_alias_that_repeats_its_own_standard_name_is_harmless(self):
        aliases = convert.load_aliases(self.write({"신청분야": {"SW(WEB)": ["sw (web)"]}}))
        self.assertEqual(("SW(WEB)", "SW(APP)"), (aliases.field_name("SW(WEB)"), aliases.field_name("sw(app)")))

    def test_a_broken_file_stops_with_what_to_fix(self):
        cases = {
            "JSON syntax": ('{"신청분야": {"SW(WEB)": ["가",]}}', "JSON 문법이 틀렸습니다"),
            "top level is not an object": ("[]", "맨 바깥"),
            "unknown item": ({"자격증명": {}}, "알 수 없는 항목 「자격증명」"),
            "not a standard name": ({"신청분야": {"SW(SE)": ["SW개발"]}}, "「SW(SE)」는 표준 분야 이름이 아닙니다"),
            "alias is another standard name": ({"신청분야": {"SW(WEB)": ["SW(APP)"]}}, "한 표기는 한 분야만 가리켜야 합니다"),
            "same alias under two fields": ({"신청분야": {"SW(WEB)": ["SW 개발"], "SW(APP)": ["sw개발"]}}, "한 표기는 한 분야만 가리켜야 합니다"),
            "empty alias": ({"신청분야": {"SW(WEB)": ["  "]}}, "빈 별칭"),
            "value is not a list": ({"신청분야": {"SW(WEB)": "SW(SE)(Web 개발)"}}, "글자 목록"),
            "value has a number": ({"신청분야": {"SW(WEB)": [1]}}, "글자 목록"),
            "section is not an object": ({"신청분야": ["SW(WEB)"]}, "꼴이어야 합니다"),
        }
        for name, (content, message) in cases.items():
            with self.subTest(name):
                with self.assertRaises(convert.ConversionError) as raised:
                    convert.load_aliases(self.write(content, name="깨진 별칭표.json"))
                self.assertIn(message, str(raised.exception))
                self.assertIn("깨진 별칭표.json", str(raised.exception), "어느 파일인지 알린다")

    def test_a_missing_or_wrongly_encoded_file_is_refused(self):
        with self.assertRaises(convert.ConversionError) as raised:
            convert.load_aliases(self.root / "없음.json")
        self.assertIn("별칭표 파일을 찾지 못했습니다", str(raised.exception))
        with self.assertRaises(convert.ConversionError) as raised:
            convert.load_aliases(self.write('{"설명": "한글"}', name="옛 인코딩.json", encoding="cp949"))
        self.assertIn("UTF-8", str(raised.exception))


class HrFieldNameTests(TempDirectoryCase):
    """C8: 인사 파일을 읽을 때 「26년 신청 분야」를 표준 이름으로 맞추고, 못 맞춘 값은 개수와 함께 보고한다."""

    def load(self, people, aliases=None):
        path = self.root / legacy.HR_NAME
        legacy.write_hr(path, people)
        return convert.load_hr(path, aliases)

    def test_notations_are_converted_the_original_is_kept_and_the_conversion_is_reported_once(self):
        hr = self.load([person("web.one@example.com", "SW(SE)(Web 개발)", bonus_mark="O", bonus_names="정보처리기사; SQLD"),
                        person("web.two@example.com", " sw (web) "), person("app.one@example.com", "SW(SE)(App 개발)"),
                        person("ba.one@example.com", "SW(BA)"), person("pm.one@example.com", "PM")])
        first = hr["groups"]["web.one@example.com"][0]
        self.assertEqual(("SW(WEB)", "SW(SE)(Web 개발)"), (first["신청분야"], first["신청분야원문"]))
        self.assertEqual(("SW(WEB)", "sw (web)"), tuple(hr["groups"]["web.two@example.com"][0][key] for key in ("신청분야", "신청분야원문")))
        names = hr["fieldNames"]
        self.assertEqual({("SW(SE)(Web 개발)", "SW(WEB)"): 1, ("SW(SE)(App 개발)", "SW(APP)"): 1, ("sw (web)", "SW(WEB)"): 1},
                         {(item["value"], item["standard"]): item["people"] for item in names["converted"]}, "사람마다 한 번 센다")
        self.assertEqual(("backend/name_aliases.json", [], []), (names["aliasFile"], names["unknown"], names["pending"]))
        self.assertEqual(1, len(hr["warnings"]), hr["warnings"])
        warning = hr["warnings"][0]
        for part in ("인사 파일 5명 중 3명(", "SW(SE)(Web 개발) → SW(WEB) 1명", "SW(SE)(App 개발) → SW(APP) 1명", "sw (web) → SW(WEB) 1명",
                     "별칭표(backend/name_aliases.json)의 규칙으로", "Contoso 회신(2026-11-03 「1_인사기본사항」 분야 표기 변환표)을 따른다"):
            self.assertIn(part, warning)
        self.assertNotIn("@", " ".join(hr["warnings"]))

    def test_values_the_table_cannot_place_are_not_guessed_and_are_listed_with_counts(self):
        hr = self.load([person("a.one@example.com", "SW(SE)"), person("a.two@example.com", "SW(SE)"), person("a.three@example.com", "ERP"),
                        person("a.four@example.com", None), person("a.five@example.com", "SW(WEB)")])
        names = hr["fieldNames"]
        self.assertEqual([{"value": "(비어 있음)", "people": 1}, {"value": "ERP", "people": 1}, {"value": "SW(SE)", "people": 2}], names["unknown"])
        self.assertEqual(([], []), (names["converted"], names["pending"]))
        skipped = [warning for warning in hr["warnings"] if "건너뛰었다" in warning]
        self.assertEqual(1, len(skipped), hr["warnings"])
        self.assertIn("인사 파일 5명 중 4명((비어 있음) 1명, ERP 1명, SW(SE) 2명)은 변환 대상 분야가 아니어서 건너뛰었다", skipped[0])
        self.assertIn("별칭표(backend/name_aliases.json)", skipped[0])
        self.assertEqual("SW(SE)", hr["groups"]["a.one@example.com"][0]["신청분야"], "맞출 수 없는 값은 그대로 두어 변환 대상에서 빠진다")
        self.assertFalse(any("변환했다" in warning for warning in hr["warnings"]))

    def test_standard_names_alone_leave_no_conversion_trace(self):
        hr = self.load(legacy.PEOPLE)
        self.assertEqual(([], [], [{"value": "SW(SE)", "people": 1}]),
                         (hr["fieldNames"]["converted"], hr["fieldNames"]["pending"], hr["fieldNames"]["unknown"]))
        self.assertFalse(any("변환했다" in warning for warning in hr["warnings"]), hr["warnings"])

    def test_qa_and_ta_now_have_result_file_names_and_are_no_longer_pending(self):
        # 2026-11-03 실제 결과 파일로 QA · TA에도 결과 파일 이름이 생겨 「결과 파일 이름 미정」 분야가 없다
        self.assertEqual({}, std.PENDING_FIELDS)
        hr = self.load([person("q.one@example.com", "QA"), person("q.two@example.com", "qa"), person("t.one@example.com", "TA"),
                        person("p.one@example.com", "PM")])
        names = hr["fieldNames"]
        self.assertEqual([], names["pending"])
        self.assertEqual([{"value": "qa", "standard": "QA", "people": 1}], names["converted"])
        self.assertEqual([], names["unknown"])
        self.assertFalse(any("아직 정해지지 않은 분야" in warning for warning in hr["warnings"]), hr["warnings"])

    def test_rows_of_one_person_are_compared_after_the_conversion(self):
        hr = self.load([person("w.one@example.com", "SW(WEB)", name="예시 한 사람"), person(" W.ONE@example.com ", "SW(SE)(Web 개발)", name="예시 한 사람")])
        self.assertEqual(2, len(hr["groups"]["w.one@example.com"]))
        with self.assertRaises(convert.ConversionError) as raised:
            self.load([person("w.two@example.com", "SW(WEB)"), person("w.two@example.com", "SW(SE)(App 개발)")])
        self.assertIn("신청분야", str(raised.exception))
        self.assertNotIn("w.two", str(raised.exception))

    def test_a_given_alias_table_is_used_instead_of_the_default_one(self):
        aliases = name_aliases.Aliases({"PM": ["프로젝트 관리"]}, source="내 별칭표.json")
        hr = self.load([person("p.one@example.com", "프로젝트 관리"), person("w.one@example.com", "SW(SE)(Web 개발)")], aliases)
        self.assertEqual("PM", hr["groups"]["p.one@example.com"][0]["신청분야"])
        self.assertEqual("SW(SE)(Web 개발)", hr["groups"]["w.one@example.com"][0]["신청분야"])
        self.assertEqual("내 별칭표.json", hr["fieldNames"]["aliasFile"])
        self.assertEqual([{"value": "SW(SE)(Web 개발)", "people": 1}], hr["fieldNames"]["unknown"])


class PeopleInOtherNotationsTests(TempDirectoryCase):
    """C8: 다른 표기로 적힌 사람도 표준 이름으로 적힌 사람과 같은 차수 · 같은 시트로 변환된다."""

    def test_people_written_with_other_notations_make_the_same_sheets_as_with_standard_names(self):
        tracks, vibe = ("PM", "SW(BA)"), {"SW(BA)"}
        baseline = convert_prepared(self.root / "기준", tracks=tracks, vibe_tracks=vibe)
        changed = convert_prepared(self.root / "변형", tracks=tracks, vibe_tracks=vibe, aliases=name_aliases.Aliases({"SW(BA)": ["비에이 분석"]}),
                                   prepare=lambda received, reference: rename_fields(received / legacy.HR_NAME, {"PM": " pm ", "SW(BA)": "비에이 분석"}))
        for track in tracks:
            with self.subTest(track):
                (base_built, base_directory), (built, directory) = baseline[track], changed[track]
                self.assertEqual(all_sheets(base_directory), all_sheets(directory))
                for key in ("participants", "applicants", "notTaken"):
                    self.assertEqual(base_built["report"][key], built["report"][key], key)
                self.assertGreater(built["report"]["participants"], 0)
                self.assertEqual({("pm", "PM"): 3, ("비에이 분석", "SW(BA)"): 5},
                                 {(item["value"], item["standard"]): item["people"] for item in built["report"]["fieldNames"]["converted"]})
                self.assertEqual([], base_built["report"]["fieldNames"]["converted"])

    def test_completers_whose_hr_notation_is_unknown_are_left_out_and_counted(self):
        # 앱 안 변환기와 같이 신청 분야 표기를 읽을 수 없는 응시 완료자는 빼고, 모두 빠지면 0명 오류가 그 인원을 따로 적는다
        with self.assertRaises(convert.ConversionError) as raised:
            convert_prepared(self.root, tracks=("SW(BA)",), prepare=lambda received, reference: rename_fields(
                received / legacy.HR_NAME, {"SW(BA)": "비에이 분석"}))
        message = str(raised.exception)
        for part in ("변환할 응시자가 없습니다", "인사 정보가 맞지 않아 제외한 완료자 4명 - 인사 파일에 없는 완료자 0명 / "
                     "신청 분야를 읽을 수 없는 완료자 4명 / 신청여부가 O가 아닌 완료자 0명)"):
            self.assertIn(part, message)
        self.assertNotIn("인사 파일에 없는 완료자가 있으면", message)
        self.assertEqual(("cross", "roster"), (raised.exception.fault["kind"], raised.exception.fault["topic"]))
        self.assertNotRegex(message, r"@", "이메일을 싣지 않는다")

    def test_a_completer_who_applied_for_another_standard_field_gets_a_result_for_the_field_taken(self):
        """Contoso 11/9 회신 · J72: 신청 분야가 다른 표준 분야여도 응시한 분야(이 차수)로 결과를 만든다."""
        base_built, _ = convert_prepared(self.root / "기준", tracks=("SW(BA)",))["SW(BA)"]
        built, folder = convert_prepared(self.root / "변형", tracks=("SW(BA)",), prepare=lambda received, reference: rename_fields(
            received / legacy.HR_NAME, {"SW(BA)": " pm "}))["SW(BA)"]
        report = built["report"]
        self.assertEqual(base_built["report"]["participants"], report["participants"], "응시 완료자를 빼지 않는다")
        self.assertEqual(0, report["notTaken"], "신청 분야가 다른 미응시자는 이 묶음에 넣지 않는다")
        self.assertTrue(any("응시한 분야(SW(BA))로 결과를 만들었다" in warning for warning in report["warnings"]))
        applications = all_sheets(folder)["05_신청정보_과거성적.xlsx"]["Data"]
        self.assertEqual({"SW(BA)"}, {row[1] for row in applications[1:]})
        self.assertEqual(report["participants"], len(applications) - 1)

    def test_taken_elsewhere_keeps_a_completer_out_of_the_non_takers_of_the_field_applied(self):
        received, reference = legacy.make_inputs(self.root, legacy.PEOPLE)
        roots = [received.resolve(), reference.resolve()]
        hr_path = convert.find_file(roots, convert.HR_PATTERN, "인사기본사항")
        hr = convert.load_hr(hr_path)
        files = {"hr": hr_path, "mapping": convert.find_file(roots, convert.MAPPING_PATTERN, "핵심스킬 매핑"),
                 "criteria": convert.find_file(roots, convert.CRITERIA_PATTERN, "기준 정보"), **convert.track_files("SW(BA)", roots)}
        plain_built = convert.build_track("SW(BA)", files, hr)
        moved = next(email for email in hr["groups"] if email.startswith("ba.four"))
        built = convert.build_track("SW(BA)", files, hr, taken_elsewhere=frozenset({moved}))
        self.assertEqual(plain_built["report"]["applicants"] - 1, built["report"]["applicants"], "다른 분야에서 응시를 마친 미응시자는 뺀다")
        self.assertEqual(plain_built["report"]["participants"], built["report"]["participants"])
        done = next(email for email in hr["groups"] if email.startswith("ba.one"))
        kept = convert.build_track("SW(BA)", files, hr, taken_elsewhere=frozenset({done}))
        self.assertEqual(plain_built["report"]["applicants"], kept["report"]["applicants"], "이 분야에서 응시를 마친 사람은 그대로 둔다")


class StandardMockSetNotationTests(TempDirectoryCase):
    """C8: 표준 모의 자료 한 벌의 SW(WEB)·SW(APP) 신청자를 실제 인사 파일 꼴 표기로 바꿔 써도 같은 세 차수가 같은 시트로 나온다."""

    ARGS = ["--track", "SW(WEB)", "--track", "SW(APP)", "--vibe-tracks", "SW(WEB),SW(APP)"]
    SLUGS = ("SW_WEB", "SW_WEB_2차수", "SW_APP")

    def test_web_and_app_notations_of_the_real_hr_file_convert_into_their_own_sittings(self):
        scratch, changed_input = copy_of_small_standard_input(self)
        rename_fields(hr_file_of(changed_input), {"SW(WEB)": "SW(SE)(Web 개발)", "SW(APP)": "sw(se)(app 개발)"})
        base_code, base_stdout, base_stderr = run_cli("--input-dir", small_standard_input(), "--output", scratch / "기준", *self.ARGS)
        code, stdout, stderr = run_cli("--input-dir", changed_input, "--output", scratch / "변형", *self.ARGS)
        self.assertEqual((0, 0, "", ""), (base_code, code, base_stderr, stderr))
        for slug in self.SLUGS:
            with self.subTest(slug):
                self.assertEqual(all_sheets(scratch / "기준" / slug), all_sheets(scratch / "변형" / slug))
        base_summary, summary = read_json(scratch / "기준" / convert.SUMMARY_NAME), read_json(scratch / "변형" / convert.SUMMARY_NAME)
        self.assertEqual(["SW(WEB)", "SW(WEB) 2차수", "SW(WEB) 3차수", "SW(WEB) 4차수", "SW(WEB) 5차수", "SW(APP)"], [item["label"] for item in summary["sittings"]])
        for base_item, item in zip(base_summary["sittings"], summary["sittings"]):
            self.assertEqual(base_item["warnings"] + 1, item["warnings"], "차이는 별칭표로 변환했다는 경고 한 줄뿐이다")
            self.assertEqual({**base_item, "warnings": 0}, {**item, "warnings": 0})
        names, base_names = summary["hrFieldNames"], base_summary["hrFieldNames"]
        self.assertEqual({"SW(SE)(Web 개발)": "SW(WEB)", "sw(se)(app 개발)": "SW(APP)"}, {item["value"]: item["standard"] for item in names["converted"]})
        self.assertGreater(min(item["people"] for item in names["converted"]), 0)
        self.assertEqual([], base_names["converted"])
        self.assertEqual([{"value": "SW(SE)", "people": 1}], names["unknown"], "SW(SE)는 WEB인지 APP인지 알 수 없어 짐작하지 않는다")
        self.assertEqual(base_names["unknown"], names["unknown"])
        self.assertEqual(base_names["pending"], names["pending"])
        phrase = "별칭표(backend/name_aliases.json)의 규칙으로 표준 분야 이름에 맞춰 변환했다"
        self.assertEqual((0, 1), (base_stdout.count(phrase), stdout.count(phrase)), "같은 경고는 한 번만 출력한다")


class AliasOptionTests(TempDirectoryCase):
    """C8: --name-aliases 옵션과 변환요약.json · 가정 문구."""

    def prepare(self, renames):
        received, reference = legacy.make_inputs(self.root)
        rename_fields(received / legacy.HR_NAME, renames)
        return received, reference

    def run_ba(self, received, reference, *extra):
        return run_cli("--input-dir", received, "--mapping-file", reference / legacy.MAPPING_NAME, "--output", self.root / "변환",
                       "--track", "SW(BA)", "--vibe-tracks", "SW(BA)", *extra)

    def test_a_given_alias_file_is_used_and_named_in_the_summary_the_report_and_the_assumptions(self):
        received, reference = self.prepare({"SW(BA)": "비에이 분석"})
        table = self.root / "내 별칭표.json"
        table.write_text(json.dumps({"신청분야": {"SW(BA)": ["비에이 분석"]}}, ensure_ascii=False), encoding="utf-8")
        code, stdout, stderr = self.run_ba(received, reference, "--name-aliases", table)
        self.assertEqual((0, ""), (code, stderr))
        self.assertIn("[완료] SW(BA): 응시자 4명", stdout)
        self.assertIn("[경고] 인사 파일 9명 중 5명(비에이 분석 → SW(BA) 5명)의 「26년 신청 분야」를 별칭표(내 별칭표.json)의 규칙으로", stdout)
        summary = read_json(self.root / "변환" / convert.SUMMARY_NAME)
        expected = {"aliasFile": "내 별칭표.json", "converted": [{"value": "비에이 분석", "standard": "SW(BA)", "people": 5}],
                    "unknown": [{"value": "SW(SE)", "people": 1}], "pending": []}
        self.assertEqual(expected, summary["hrFieldNames"])
        self.assertEqual(expected, read_json(self.root / "변환" / "SW_BA_변환보고.json")["fieldNames"])
        self.assertEqual({"file": legacy.HR_NAME, "people": 9, "rows": 10}, summary["hr"], "기존 hr 요약 키는 그대로다")
        notes = [note for note in summary["assumptions"] if "별칭표(내 별칭표.json)" in note]
        self.assertEqual(1, len(notes), summary["assumptions"])
        self.assertIn("비에이 분석 → SW(BA)", notes[0])
        self.assertIn("Contoso 확인 전", notes[0])
        self.assertNotIn("@", json.dumps(summary, ensure_ascii=False))

    def test_the_default_table_is_named_in_the_assumptions_with_its_rules(self):
        received, reference = self.prepare({})
        self.assertEqual(0, self.run_ba(received, reference)[0])
        summary = read_json(self.root / "변환" / convert.SUMMARY_NAME)
        notes = [note for note in summary["assumptions"] if "별칭표(backend/name_aliases.json)" in note]
        self.assertEqual(1, len(notes), summary["assumptions"])
        for part in ("SW(SE)(Web 개발) → SW(WEB)", "SW(SE)(App 개발) → SW(APP)", "Contoso 확인 전", "SW(SE)"):
            self.assertIn(part, notes[0])
        self.assertEqual(("backend/name_aliases.json", []), (summary["hrFieldNames"]["aliasFile"], summary["hrFieldNames"]["converted"]))

    def test_without_the_alias_the_same_hr_cannot_be_converted(self):
        received, reference = self.prepare({"SW(BA)": "비에이 분석"})
        code, _stdout, stderr = self.run_ba(received, reference)
        self.assertEqual(1, code)
        self.assertIn("신청 분야를 읽을 수 없는 완료자 4명", stderr)
        self.assertIn('[원인] {"track":"SW(BA)","kind":"cross","topic":"roster"', stderr)

    def test_a_broken_alias_file_stops_before_anything_is_written(self):
        received, reference = self.prepare({})
        table = self.root / "깨진 별칭표.json"
        table.write_text('{"신청분야": {"SW(WEB)": ["가",]}}', encoding="utf-8")
        code, stdout, stderr = self.run_ba(received, reference, "--name-aliases", table)
        self.assertEqual(1, code)
        self.assertIn("[실패] 깨진 별칭표.json: JSON 문법이 틀렸습니다", stderr)
        self.assertFalse((self.root / "변환").exists())

    def test_a_missing_alias_file_is_refused_by_the_argument_check(self):
        received, reference = self.prepare({})
        code, _stdout, stderr = self.run_ba(received, reference, "--name-aliases", self.root / "없음.json")
        self.assertEqual(2, code)
        self.assertIn("지정한 파일이 없습니다", stderr)
        self.assertFalse((self.root / "변환").exists())


def x_only_people():
    """신청여부가 X이고 Monito 응시도 하지 않은 사람 다섯 명. 분야 · 차수 · 직급 · 리더 표기가 제각각이다."""
    return [
        person("x.pm@example.com", "PM", applied="X", round=3, rank="KGP", dept="엑스부서", leader="Y", bonus_mark="O", bonus_names="PMP"),
        person("x.blank@example.com", None, applied="X", round=None, rank="KGS", leader=None, vibe_answer="O", vibe_score=11),
        person("x.ba@example.com", "SW(BA)", applied="x", round=5, rank="KGJ"),
        person("x.pending@example.com", "QA", applied="×", round=2, rank="KGA", leader="y"),
        person("x.unknown@example.com", "ERP", applied="N", round=None),
    ]


def unconfirmed_and_took_people():
    """신청여부를 O·X로 읽기 어려운 사람과, X인데 Monito 응시를 마친 사람. 모두 PM 1차수 신청이다."""
    return [
        person("o.noresult@example.com", "PM", applied="O"),
        person("blank.status@example.com", "PM", applied=None),
        person("maybe.status@example.com", "PM", applied="maybe"),
        person("mixed@example.com", "PM", applied="O"),
        person("mixed@example.com", "PM", applied="X"),
        person("x.took@example.com", "PM", applied="X", exam=(10, 10)),
    ]


def cells_of(sheets):
    """{파일: {시트: 행 목록}}의 모든 셀 값을 글자로 모은다."""
    return [str(cell) for book in sheets.values() for rows in book.values() for row in rows for cell in row if cell is not None]


NOT_APPLIED_FILE = "05_신청정보_과거성적.xlsx"
NOT_APPLIED_HEADER = ["이메일", "성명", "부서", "직급", "직무분야", "리더여부"]


class ApplicationMarkTests(unittest.TestCase):
    """C7: 「26년 신청여부」를 신청(O) · 미신청(X) · 미확인으로 읽는 규칙."""

    @staticmethod
    def state_of(*values):
        return convert.application_state([{"profile": {"26년신청여부": value}} for value in values])

    def test_o_x_and_their_synonyms(self):
        applied = ("O", "o", "○", "◯", "Y", "y", " Ｏ ", "ｙ")
        not_applied = ("X", "x", "×", "✕", "✗", "N", "n", " Ｘ ", "ｎ")
        for value in applied:
            with self.subTest(value=value):
                self.assertEqual((convert.APPLIED, False), self.state_of(value))
        for value in not_applied:
            with self.subTest(value=value):
                self.assertEqual((convert.NOT_APPLIED, False), self.state_of(value))

    def test_a_blank_or_unreadable_value_is_unconfirmed_never_not_applied(self):
        for value in ("", "   ", None):
            with self.subTest(value=value):
                self.assertEqual((convert.UNCONFIRMED, True), self.state_of(value))
        for value in ("maybe", "신청", "1", "O/X", "미정", "해당없음"):
            with self.subTest(value=value):
                self.assertEqual((convert.UNCONFIRMED, False), self.state_of(value))

    def test_rows_of_one_person_skip_blanks_and_conflicts_are_unconfirmed(self):
        self.assertEqual((convert.APPLIED, False), self.state_of("O", "", "Y"))
        self.assertEqual((convert.NOT_APPLIED, False), self.state_of("", "X", "N"))
        self.assertEqual((convert.UNCONFIRMED, True), self.state_of("", " "))
        self.assertEqual((convert.UNCONFIRMED, False), self.state_of("O", "X"))
        self.assertEqual((convert.UNCONFIRMED, False), self.state_of("O", "maybe"))
        self.assertEqual((convert.UNCONFIRMED, False), self.state_of("", "maybe"))


class HrApplicationTests(TempDirectoryCase):
    """C7: 인사 파일을 읽을 때 사람마다 신청 상태를 정하고, 신청 X의 분야 표기를 한 번만 알린다."""

    def load(self, people):
        path = self.root / legacy.HR_NAME
        legacy.write_hr(path, people)
        return convert.load_hr(path)

    def test_people_are_counted_by_state_and_the_not_applied_with_a_field_are_warned_once(self):
        hr = self.load(legacy.PEOPLE + x_only_people() + unconfirmed_and_took_people())
        self.assertEqual({"applied": 10, "notApplied": 6, "unconfirmed": 3, "notAppliedFieldUndetermined": 2}, hr["application"])
        self.assertEqual(19, len(hr["groups"]))
        self.assertEqual({"o.noresult@example.com": convert.APPLIED, "x.pm@example.com": convert.NOT_APPLIED,
                          "blank.status@example.com": convert.UNCONFIRMED, "mixed@example.com": convert.UNCONFIRMED},
                         {email: hr["status"][email] for email in ("o.noresult@example.com", "x.pm@example.com", "blank.status@example.com", "mixed@example.com")})
        self.assertEqual({"blank.status@example.com"}, hr["statusBlank"])
        warnings = [warning for warning in hr["warnings"] if "신청여부가 X인데" in warning]
        self.assertEqual(1, len(warnings), hr["warnings"])
        self.assertIn("인사 파일 19명 중 신청여부가 X인데 「26년 신청 분야」가 적힌 5명(ERP 1명, PM 2명, QA 1명, SW(BA) 1명)은", warnings[0])
        self.assertIn("NotApplied 시트에만 넣는다", warnings[0])
        self.assertNotIn("@", " ".join(hr["warnings"]))

    def test_not_applied_people_are_not_counted_as_skipped_fields(self):
        hr = self.load(legacy.PEOPLE + x_only_people())
        skipped = [warning for warning in hr["warnings"] if "건너뛰었다" in warning and "변환 대상 분야가 아니어서" in warning]
        self.assertEqual(1, len(skipped), hr["warnings"])
        self.assertIn("1명(SW(SE) 1명)", skipped[0], "건너뛴 사람은 신청 O인 SW(SE) 한 명뿐이다")
        self.assertFalse(any("아직 정해지지 않은 분야" in warning for warning in hr["warnings"]), "신청 X인 QA는 결과 파일 이름 미정 목록에 세지 않는다")

    def test_a_blank_field_is_an_unknown_notation_for_an_applicant_but_not_for_a_not_applied_person(self):
        names = self.load(legacy.PEOPLE + x_only_people())["fieldNames"]
        self.assertEqual([{"value": "ERP", "people": 1}, {"value": "SW(SE)", "people": 1}], names["unknown"], "x.blank의 빈 분야는 세지 않는다")
        names = self.load(legacy.PEOPLE + x_only_people() + [person("blank.applicant@example.com", None, applied="O")])["fieldNames"]
        self.assertIn({"value": "(비어 있음)", "people": 1}, names["unknown"])

    def test_a_malformed_email_stops_the_conversion_only_for_people_who_may_be_converted(self):
        self.assertEqual(1, self.load(legacy.PEOPLE + [person("not-an-email", "PM", applied="X")])["application"]["notApplied"])
        for applied in ("Y", None):
            with self.subTest(applied=applied):
                with self.assertRaises(convert.ConversionError) as raised:
                    self.load(legacy.PEOPLE + [person("not-an-email", "PM", applied=applied)])
                self.assertIn("이메일 형식이 아닙니다", str(raised.exception))

    def test_a_file_without_the_application_column_leaves_everyone_unconfirmed(self):
        layout = [item for item in legacy.HR_LAYOUT if item[1] != "applied"]
        path = self.root / legacy.HR_NAME
        legacy.write_hr(path, legacy.PEOPLE, layout)
        hr = convert.load_hr(path)
        self.assertEqual({"applied": 0, "notApplied": 0, "unconfirmed": 9, "notAppliedFieldUndetermined": 0}, hr["application"])
        self.assertTrue(any("26년신청여부" in warning and "빈 값으로 두었다" in warning for warning in hr["warnings"]), hr["warnings"])


class NotAppliedSheetTests(TempDirectoryCase):
    """C7: 신청여부 X인 사람은 신청정보 파일의 NotApplied 시트에만 넣고, Data · 인사 · 자격증 · 바이브에는 넣지 않는다."""

    TRACKS = ("PM", "SW(BA)")

    def setUp(self):
        super().setUp()
        self.sample = legacy.PEOPLE + x_only_people() + unconfirmed_and_took_people()

    def convert(self, name="실행", people=None, tracks=TRACKS, **options):
        options.setdefault("vibe_tracks", {"SW(BA)"})
        return convert_prepared(self.root / name, people=self.sample if people is None else people, tracks=tracks, **options)

    def not_applied(self, directory):
        return legacy.sheet_rows(directory / NOT_APPLIED_FILE, "NotApplied")

    def test_not_applied_people_go_only_to_the_extra_sheet_with_the_agreed_columns(self):
        built, directory = self.convert()["PM"]
        sheets = all_sheets(directory)
        applications = sheets[NOT_APPLIED_FILE]
        self.assertEqual(["Data", "History", "NotApplied", "Meta"], list(applications))
        self.assertEqual([
            NOT_APPLIED_HEADER,
            ["x.blank@example.com", "예시 x.blank", "예시부서", "Specialist", None, None],
            ["x.pm@example.com", "예시 x.pm", "엑스부서", "Professional", "PM", "Y"],
            ["x.unknown@example.com", "예시 x.unknown", "예시부서", "Professional", "ERP", "N"],
        ], applications["NotApplied"])
        self.assertEqual({"pm.one@example.com", "pm.two@example.com", "pm.three@example.com", "o.noresult@example.com", "blank.status@example.com",
                          "maybe.status@example.com", "mixed@example.com", "x.took@example.com"},
                         {row[0] for row in applications["Data"][1:]}, "Data에는 신청 X(응시하지 않은 사람)가 없다")
        expected = sheets["08_운영기준표.xlsx"]["ExpectedRows"]
        self.assertIn(["applications", "NotApplied", 3], expected)
        self.assertIn(["applications", "Data", 8], expected)
        others = {file: {sheet: rows for sheet, rows in book.items() if (file, sheet) != (NOT_APPLIED_FILE, "NotApplied")} for file, book in sheets.items()}
        elsewhere = "\n".join(cells_of(others))
        report = json.dumps(built["report"], ensure_ascii=False)
        for who in ("x.pm", "x.blank", "x.ba", "x.pending", "x.unknown"):
            self.assertNotIn(who, elsewhere, f"{who}은 NotApplied 시트 밖(인사 · 자격증 · 바이브 · 응시자 포함)에 없다")
            self.assertNotIn(who, report)

    def test_each_set_lists_the_not_applied_people_of_its_field_and_those_without_a_set_field(self):
        converted = self.convert()
        listed = {track: {row[0].split("@")[0] for row in self.not_applied(directory)[1:]} for track, (_, directory) in converted.items()}
        self.assertEqual({"x.pm", "x.blank", "x.unknown"}, listed["PM"], "SW(BA)의 x.ba와 QA의 x.pending은 PM 묶음에 없다")
        self.assertEqual({"x.ba", "x.blank", "x.unknown"}, listed["SW(BA)"], "PM의 x.pm과 QA의 x.pending은 SW(BA) 묶음에 없다")
        ba_rows = self.not_applied(converted["SW(BA)"][1])[1:]
        self.assertEqual(["x.ba@example.com", "예시 x.ba", "예시부서", "Jr.Specialist", "SW(BA)", "N"], ba_rows[0])

    def test_the_field_in_the_sheet_is_the_standard_name_when_the_alias_table_resolves_it(self):
        people = legacy.PEOPLE + [person("x.pmalias@example.com", " pm ", applied="X"), person("x.web@example.com", "SW(SE)(Web 개발)", applied="X"),
                                  person("x.bare@example.com", "SW(SE)", applied="X")]
        converted = self.convert(people=people)
        pm_rows = {row[0]: row for row in self.not_applied(converted["PM"][1])[1:]}
        self.assertEqual({"x.pmalias@example.com", "x.bare@example.com"}, set(pm_rows), "SW(SE)(Web 개발)은 SW(WEB)이라 PM 묶음에 없다")
        self.assertEqual("PM", pm_rows["x.pmalias@example.com"][4], "별칭표로 맞춘 표준 이름을 쓴다")
        self.assertEqual("SW(SE)", pm_rows["x.bare@example.com"][4], "맞출 수 없는 표기는 인사 파일의 값 그대로다")
        self.assertEqual({"x.bare@example.com"}, {row[0] for row in self.not_applied(converted["SW(BA)"][1])[1:]},
                         "SW(BA) 묶음에는 분야를 알 수 없는 x.bare뿐이다")

    def test_a_not_applied_person_who_finished_the_exam_follows_the_real_result(self):
        built, directory = self.convert()["PM"]
        participants = {row[0] for row in legacy.sheet_rows(directory / "01_응시자.xlsx")[1:]}
        self.assertEqual({"pm.one@example.com", "pm.two@example.com", "pm.three@example.com", "x.took@example.com"}, participants)
        self.assertNotIn("x.took@example.com", {row[0] for row in self.not_applied(directory)[1:]})
        warnings = [warning for warning in built["report"]["warnings"] if "신청여부가 X인데 Monito 응시를 마친" in warning]
        self.assertEqual(1, len(warnings), built["report"]["warnings"])
        self.assertIn("PM: 신청여부가 X인데 Monito 응시를 마친 1명은 실제 결과를 따라 신청자·응시자로 넣었다 (NotApplied 시트에는 넣지 않는다)", warnings[0])
        self.assertNotIn("x.took", warnings[0])

    def test_the_report_counts_applicants_by_state_and_keeps_the_meaning_of_not_taken(self):
        converted = self.convert()
        expected = {
            "PM": (8, 4, 4, {"applied": 4, "unconfirmed": 3, "notAppliedButTook": 1, "notApplied": 3, "notAppliedFieldUndetermined": 2}),
            "SW(BA)": (5, 4, 1, {"applied": 5, "unconfirmed": 0, "notAppliedButTook": 0, "notApplied": 3, "notAppliedFieldUndetermined": 2}),
        }
        for track, (applicants, participants, not_taken, status) in expected.items():
            with self.subTest(track):
                report = converted[track][0]["report"]
                self.assertEqual((applicants, participants, not_taken), (report["applicants"], report["participants"], report["notTaken"]))
                self.assertEqual(status, report["applicationStatus"])
                self.assertEqual(report["applicants"], status["applied"] + status["unconfirmed"] + status["notAppliedButTook"])
                self.assertEqual(report["applicants"] - report["participants"], report["notTaken"], "notTaken의 뜻은 신청 − 응시 그대로다")
                self.assertTrue(any("「26년 신청여부」는 O(○·Y)를 신청, X(×·N)를 미신청으로 읽었다" in note for note in report["assumptions"]))

    def test_the_application_decision_comes_before_the_round_filter(self):
        # 신청차수가 2인 pm.three는 PM 1차수 응시를 마쳐 결과 차수로 처리하므로(J91), 차수 거름은 응시하지 않은 pm.later로 본다
        converted = self.convert(people=self.sample + [person("pm.later@example.com", "PM", round=2)])
        warnings = converted["PM"][0]["report"]["warnings"]
        self.assertTrue(any("PM: 신청차수가 1이 아닌 1명은 1차수 변환 대상이 아니어서 건너뛰었다" in warning for warning in warnings), warnings)
        self.assertFalse(any("표준 결과 파일 이름에 없는" in warning for warning in warnings), "PM 2차수는 이제 표준 결과 파일 이름이 있고, 차수가 3인 x.pm은 세지 않는다")
        self.assertFalse(any("신청차수" in warning for warning in converted["SW(BA)"][0]["report"]["warnings"]), "차수가 5인 x.ba는 세지 않는다")
        self.assertIn("x.pm@example.com", {row[0] for row in self.not_applied(converted["PM"][1])[1:]}, "차수가 달라도 NotApplied 시트에는 들어간다")

    def test_unconfirmed_applicants_stay_applicants_and_are_reported(self):
        report = self.convert()["PM"][0]["report"]
        warnings = [warning for warning in report["warnings"] if "신청여부 미확인" in warning]
        self.assertEqual(1, len(warnings), report["warnings"])
        for part in ("PM: 신청여부 미확인 3명", "(빈 칸 1명)", "(그 밖의 값 2명)", "신청자로 두고 변환했다"):
            self.assertIn(part, warnings[0])
        self.assertEqual(3, report["applicationStatus"]["unconfirmed"])

    def test_without_not_applied_people_there_is_no_extra_sheet_and_nothing_else_changes(self):
        people = legacy.PEOPLE + unconfirmed_and_took_people()
        base, plus = self.convert("기준", people=people), self.convert("추가", people=people + x_only_people())
        for track in self.TRACKS:
            with self.subTest(track):
                base_sheets, plus_sheets = all_sheets(base[track][1]), all_sheets(plus[track][1])
                self.assertEqual(["Data", "History", "Meta"], list(base_sheets[NOT_APPLIED_FILE]))
                self.assertFalse([row for row in base_sheets["08_운영기준표.xlsx"]["ExpectedRows"] if row[1] == "NotApplied"])
                self.assertEqual(0, base[track][0]["report"]["applicationStatus"]["notApplied"])
                added = plus_sheets[NOT_APPLIED_FILE].pop("NotApplied")
                plus_sheets["08_운영기준표.xlsx"]["ExpectedRows"].remove(["applications", "NotApplied", len(added) - 1])
                self.assertEqual(base_sheets, plus_sheets, "신청 X는 NotApplied 시트와 ExpectedRows 한 줄만 바꾼다")
                for key in ("participants", "applicants", "notTaken", "responses", "certificates", "hrRowsMerged", "rankCodesNormalized", "vibe"):
                    self.assertEqual(base[track][0]["report"][key], plus[track][0]["report"][key], key)

    def test_test_recipient_aliases_apply_to_the_not_applied_rows_too(self):
        _, directory = self.convert(tracks=("PM",), recipients=["contoso-test01@example.com"])["PM"]
        rows = self.not_applied(directory)[1:]
        self.assertEqual(3, len(rows))
        for row in rows:
            self.assertRegex(row[0], r"^contoso-test01\+[a-z0-9-]+@example\.com$")
        self.assertEqual(3, len({row[0] for row in rows}))
        everything = "\n".join(cells_of(all_sheets(directory)))
        for original in ("x.pm@", "x.blank@", "x.unknown@"):
            self.assertNotIn(original, everything, "원래 이메일은 어느 파일에도 남지 않는다")

    def test_a_not_applied_person_with_a_malformed_email_is_skipped_with_a_warning_instead_of_stopping(self):
        people = legacy.PEOPLE + [person("not-an-email", "PM", applied="X"), person("x.pm@example.com", "PM", applied="X", round=3)]
        built, directory = self.convert(people=people, tracks=("PM",))["PM"]
        self.assertEqual(["x.pm@example.com"], [row[0] for row in self.not_applied(directory)[1:]])
        warnings = [warning for warning in built["report"]["warnings"] if "이메일 형식이 아닌" in warning]
        self.assertEqual(1, len(warnings), built["report"]["warnings"])
        self.assertIn("PM: 신청여부가 X인 사람 중 이메일이 이메일 형식이 아닌 1명은 NotApplied 시트에 넣지 않았다", warnings[0])
        self.assertNotIn("not-an-email", json.dumps(built["report"], ensure_ascii=False))
        self.assertEqual(1, built["report"]["applicationStatus"]["notApplied"])

    def test_a_file_without_the_application_column_never_drops_applicants(self):
        layout = [item for item in legacy.HR_LAYOUT if item[1] != "applied"]
        built, directory = self.convert(people=legacy.PEOPLE, tracks=("PM",), prepare=lambda received, reference: legacy.write_hr(
            received / legacy.HR_NAME, legacy.PEOPLE, layout))["PM"]
        report = built["report"]
        self.assertEqual({"applied": 0, "unconfirmed": 3, "notAppliedButTook": 0, "notApplied": 0, "notAppliedFieldUndetermined": 0}, report["applicationStatus"])
        self.assertEqual((3, 3), (report["applicants"], report["participants"]))
        self.assertTrue(any("PM: 신청여부 미확인 3명" in warning and "(빈 칸 3명)" in warning for warning in report["warnings"]), report["warnings"])
        self.assertEqual(["Data", "History", "Meta"], list(all_sheets(directory)[NOT_APPLIED_FILE]))


class NotAppliedCommandLineTests(TempDirectoryCase):
    """C7: 명령줄 실행의 요약 · 경고 출력과 채점 스크립트 확인(--verify)."""

    def test_converts_verifies_and_summarizes_the_application_states(self):
        people = legacy.PEOPLE + x_only_people() + unconfirmed_and_took_people()
        received, reference = legacy.make_inputs(self.root, people)
        code, stdout, stderr = run_cli("--input-dir", received, "--mapping-file", reference / legacy.MAPPING_NAME, "--output", self.root / "변환",
                                       "--vibe-tracks", "SW(BA)", "--verify")
        self.assertEqual((0, ""), (code, stderr), stdout)
        summary = read_json(self.root / "변환" / convert.SUMMARY_NAME)
        self.assertEqual({"applied": 10, "notApplied": 6, "unconfirmed": 3, "notAppliedFieldUndetermined": 2}, summary["hrApplication"])
        self.assertEqual(["hr", "hrFieldNames", "hrApplication"], [key for key in summary if key.startswith("hr")], "hrApplication은 hrFieldNames 바로 다음이다")
        sittings = {item["label"]: item for item in summary["sittings"]}
        self.assertEqual((8, 4, 4), tuple(sittings["PM"][key] for key in ("applicants", "participants", "notTaken")))
        self.assertEqual((5, 4, 1), tuple(sittings["SW(BA)"][key] for key in ("applicants", "participants", "notTaken")))
        self.assertEqual(1, stdout.count("신청여부가 X인데 「26년 신청 분야」가 적힌 5명(ERP 1명, PM 2명, QA 1명, SW(BA) 1명)"), "같은 경고는 한 번만 출력한다")
        self.assertNotIn("@", stdout)
        notes = [note for note in summary["assumptions"] if "「26년 신청여부」가 X" in note]
        self.assertEqual(1, len(notes), summary["assumptions"])
        for track in ("PM", "SW_BA"):
            report = read_json(self.root / "변환" / f"{track}_변환보고.json")
            self.assertIn("verify", report, "채점 스크립트가 NotApplied 시트와 ExpectedRows 한 줄을 받았다")
            self.assertEqual(3, report["applicationStatus"]["notApplied"])
        serialized = json.dumps(summary, ensure_ascii=False)
        for who in ("x.pm", "x.blank", "x.ba", "x.pending", "x.unknown", "x.took"):
            self.assertNotIn(who, serialized)


class StandardMockNotAppliedTests(unittest.TestCase):
    """C7: 표준 모의 자료 한 벌에 --include-not-applied로 더한 신청여부 X · 빈 칸 사람이 NotApplied 시트와 보고서에 나온다."""

    ARGS = ["--track", "SW(WEB)", "--track", "SW(APP)", "--track", "PM", "--vibe-tracks", "SW(WEB),SW(APP)", "--verify"]

    @classmethod
    def setUpClass(cls):
        cls.scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.root = Path(cls.scratch.name).resolve()
        cls.code, cls.stdout, cls.stderr = run_cli("--input-dir", small_standard_input(True), "--output", cls.root / "변환", *cls.ARGS)
        cls.summary = read_json(cls.root / "변환" / convert.SUMMARY_NAME)

    def sheet(self, item, sheet="NotApplied"):
        return legacy.sheet_rows(self.root / "변환" / item["slug"] / NOT_APPLIED_FILE, sheet)

    def test_every_sitting_converts_and_the_scoring_script_accepts_the_extra_sheet(self):
        self.assertEqual((0, ""), (self.code, self.stderr), self.stdout)
        self.assertEqual([], self.summary["failures"])
        self.assertEqual({"PM", "PM 온라인", "PM 2차수", "PM 2차수 온라인", "SW(WEB)", "SW(WEB) 2차수", "SW(WEB) 3차수", "SW(WEB) 4차수", "SW(WEB) 5차수", "SW(APP)"},
                         {item["label"] for item in self.summary["sittings"]})
        for item in self.summary["sittings"]:
            report = read_json(self.root / "변환" / item["report"])
            self.assertIn("verify", report, item["label"])
            self.assertIn(["applications", "NotApplied", len(self.sheet(item)) - 1],
                          legacy.sheet_rows(self.root / "변환" / item["slug"] / "08_운영기준표.xlsx", "ExpectedRows"), item["label"])

    def test_each_set_lists_the_not_applied_people_of_its_field_plus_the_ones_without_a_set_field(self):
        fields = {"SW(WEB)": {"SW(WEB)", None}, "PM": {"PM", None}, "SW(APP)": {None}}
        for item in self.summary["sittings"]:
            with self.subTest(item["label"]):
                rows = self.sheet(item)
                listed = {row[0] for row in rows[1:]}
                self.assertEqual(NOT_APPLIED_HEADER, rows[0])
                self.assertEqual(fields[item["field"]], {row[4] for row in rows[1:]})
                self.assertEqual(len(fields[item["field"]]), len(listed), "사람마다 한 줄씩이다")
                self.assertFalse({row[0] for row in self.sheet(item, "Data")[1:]} & listed, "신청 X는 Data에 없다")

    def test_the_second_sitting_of_a_field_lists_the_same_people_as_the_first(self):
        by_label = {item["label"]: item for item in self.summary["sittings"]}
        first, second = self.sheet(by_label["SW(WEB)"]), self.sheet(by_label["SW(WEB) 2차수"])
        self.assertEqual(2, len(first) - 1)
        self.assertEqual(first, second)

    def test_a_blank_application_value_is_reported_for_its_sitting_only(self):
        for item in self.summary["sittings"]:
            report = read_json(self.root / "변환" / item["report"])
            warnings = [warning for warning in report["warnings"] if "신청여부 미확인" in warning]
            with self.subTest(item["label"]):
                if item["field"] == "SW(APP)":
                    self.assertEqual({"applied": 3, "unconfirmed": 1, "notAppliedButTook": 0, "notApplied": 1, "notAppliedFieldUndetermined": 1},
                                     report["applicationStatus"])
                    self.assertEqual((4, 2, 2), (report["applicants"], report["participants"], report["notTaken"]))
                    self.assertEqual(1, len(warnings), report["warnings"])
                    self.assertIn("SW(APP): 신청여부 미확인 1명", warnings[0])
                    self.assertIn("(빈 칸 1명)", warnings[0])
                else:
                    self.assertEqual([], warnings)
                    self.assertEqual(0, report["applicationStatus"]["unconfirmed"])
                self.assertEqual(report["applicants"], sum(report["applicationStatus"][key] for key in ("applied", "unconfirmed", "notAppliedButTook")))

    def test_the_summary_counts_the_hr_file_by_application_state(self):
        application = self.summary["hrApplication"]
        self.assertEqual((4, 1, 1), (application["notApplied"], application["unconfirmed"], application["notAppliedFieldUndetermined"]))
        self.assertEqual(self.summary["hr"]["people"], sum(application[key] for key in ("applied", "notApplied", "unconfirmed")))
        self.assertTrue(any("신청여부가 X인데 「26년 신청 분야」가 적힌 3명(PM 1명, QA 1명, SW(WEB) 1명)" in line for line in self.stdout.splitlines()), self.stdout)

    def test_a_set_made_without_the_option_has_no_extra_sheet_and_no_not_applied_count(self):
        code, _stdout, stderr = run_cli("--input-dir", small_standard_input(), "--output", self.root / "기본", "--track", "SW(APP)", "--vibe-tracks", "SW(APP)")
        self.assertEqual((0, ""), (code, stderr))
        summary = read_json(self.root / "기본" / convert.SUMMARY_NAME)
        self.assertEqual((0, 0, 0), tuple(summary["hrApplication"][key] for key in ("notApplied", "unconfirmed", "notAppliedFieldUndetermined")))
        item = summary["sittings"][0]
        self.assertEqual(["Data", "History", "Meta"], list(all_sheets(self.root / "기본" / item["slug"])[NOT_APPLIED_FILE]))
        expected = legacy.sheet_rows(self.root / "기본" / item["slug"] / "08_운영기준표.xlsx", "ExpectedRows")
        self.assertFalse([row for row in expected if row[1] == "NotApplied"])


CERT_TABLE_HEADER = ["구분", "기술 분야", "인정 자격증"]
DEVOPS = "AWS Certified DevOps Engineer - Professional"


def held_names(directory):
    """변환한 06_GHR자격증.xlsx → {이메일: [자격증명…]}(파일 차례)."""
    held = {}
    for email, name, _day in legacy.sheet_rows(Path(directory) / "06_GHR자격증.xlsx")[1:]:
        held.setdefault(email, []).append(name)
    return held


def edit_first_sheet(path, edit):
    book = load_workbook(path)
    try:
        edit(book.worksheets[0])
        book.save(path)
    finally:
        book.close()


class CertificateKeyTests(unittest.TestCase):
    """C9: 자격증 이름을 견주는 키와 가점표 소제목 판정."""

    def test_spacing_hyphens_underscores_periods_width_and_case_do_not_make_a_different_certificate(self):
        for value in ("PCCP 3", "PCCP-3", "PCCP  3", " pccp_3 ", "ＰＣＣＰ　３", "P.C.C.P 3", "PCCP\u20103", "PCCP\u22123", "pccp\u30003"):
            with self.subTest(value=value):
                self.assertEqual("pccp3", name_aliases.cert_key(value))

    def test_other_symbols_and_words_still_tell_certificates_apart(self):
        self.assertNotEqual(name_aliases.cert_key("C#"), name_aliases.cert_key("C++"))
        self.assertNotEqual(name_aliases.cert_key("PCCP 3"), name_aliases.cert_key("PCCP Lv.3"))
        self.assertNotEqual(name_aliases.cert_key("정보처리기사"), name_aliases.cert_key("정보처리기사 필기"))
        self.assertEqual("", name_aliases.cert_key(" - . _ "), "무시하는 글자뿐이면 빈 키다")

    def test_numbered_sub_headings_of_the_real_table_are_recognized(self):
        for token, label in (("1 .QA", "QA"), ("2. QA (DevOps)", "QA"), ("2. QA (DevOps)", "QA(DevOps)"), ("1 .QA", "QA(DevOps)"),
                             ("3) qa", "QA"), ("１．ＱＡ", "QA")):
            with self.subTest(token=token, label=label):
                self.assertTrue(name_aliases.is_subheading(token, label))

    def test_certificates_are_never_taken_for_sub_headings(self):
        for token, label in (("정보처리기사", "SW"), ("ISTQB CTFL", "QA"), ("1급 QA", "QA"), ("2. 정보처리기사", "SW"), ("QA", "QA"), ("1.", "QA")):
            with self.subTest(token=token, label=label):
                self.assertFalse(name_aliases.is_subheading(token, label))

    def test_the_warning_shows_at_most_three_examples(self):
        self.assertEqual("「a」, 「b」, 「c」 등", convert.few(["d", "b", "a", "c"]))
        self.assertEqual("「a」, 「b」, 「c」", convert.few(["c", "a", "b"]))
        self.assertEqual("「a」", convert.few(["a"]))


class CertificateTableTests(unittest.TestCase):
    """C9: 가점표에서 한 분야의 인정 자격증을 모으는 규칙과, 보유 자격증 이름을 가점표 표기에 맞추는 규칙(기본 별칭표)."""

    NAMES = ["정보처리기사", "PCCP 3", DEVOPS, "Microsoft Certified: DevOps Engineer Expert"]

    def setUp(self):
        self.aliases = name_aliases.load()

    def resolve(self, name, names=None, notice="SW"):
        return self.aliases.matcher(self.NAMES if names is None else names, notice).resolve(name)

    def test_the_default_file_holds_the_documented_rules(self):
        self.assertEqual({"QA": ["QA(DevOps)"], "Security": ["SEC"], "N/W": ["NW"], "DB": ["DBA"]}, self.aliases.labels)
        self.assertEqual([{"분야": "ERP", "단어": ["SAP"]}], self.aliases.patterns)
        self.assertEqual(7, len(self.aliases.groups))
        self.assertIn(["PCCP 3", "PCCP Lv.3"], self.aliases.groups)
        self.assertTrue(all(len(group) >= 2 for group in self.aliases.groups))

    def test_one_notice_field_collects_every_label_that_names_it_and_drops_the_sub_headings(self):
        table = {"QA": ["1 .QA", "ISTQB CTFL", "ISTQB CTAL", "2. QA (DevOps)", "DevOps 품질 인증"],
                 "QA(DevOps)": ["DevOps 품질 인증", "ISTQB CTFL", "1. QA (DevOps)"], "SW": ["정보처리기사"]}
        self.assertEqual((["ISTQB CTFL", "ISTQB CTAL", "DevOps 품질 인증"], True), self.aliases.recognized_names(table, "QA"))
        one_block = {"QA": ["1 .QA", "ISTQB CTFL", "2. QA (DevOps)", "DevOps 품질 인증"]}
        self.assertEqual((["ISTQB CTFL", "DevOps 품질 인증"], True), self.aliases.recognized_names(one_block, "QA"))

    def test_short_labels_of_the_real_table_are_read_as_their_notice_fields(self):
        table = {"SEC": ["정보보안기사", "CISSP"], "NW": ["CCNA"], "DBA": ["SQLD", "SQLP"], "SW": ["정보처리기사"]}
        for notice, expected in (("Security", ["정보보안기사", "CISSP"]), ("N/W", ["CCNA"]), ("DB", ["SQLD", "SQLP"]), ("SW", ["정보처리기사"])):
            with self.subTest(notice=notice):
                self.assertEqual((expected, True), self.aliases.recognized_names(table, notice))
        self.assertEqual(([], False), self.aliases.recognized_names(table, "PM"))

    def test_case_and_spacing_of_a_label_do_not_matter_and_a_label_of_another_field_is_not_taken(self):
        table = {"sec": ["가"], " Security ": ["나"], "SW": ["다"], "SWE": ["라"]}
        self.assertEqual((["가", "나"], True), self.aliases.recognized_names(table, "Security"))
        self.assertEqual((["다"], True), self.aliases.recognized_names(table, "SW"))

    def test_a_field_without_a_label_is_reported_as_missing_and_an_empty_alias_table_does_not_read_short_labels(self):
        self.assertEqual(([], False), self.aliases.recognized_names({"SW": ["정보처리기사"]}, "Security"))
        self.assertEqual(([], False), name_aliases.Aliases().recognized_names({"SEC": ["CISSP"]}, "Security"))
        self.assertEqual((["CISSP"], True), name_aliases.Aliases().recognized_names({"Security": ["CISSP"]}, "Security"))

    def test_the_table_spelling_is_kept_and_spelling_only_differences_are_fixed_to_it(self):
        cases = {"PCCP 3": ("PCCP 3", None), "pccp 3": ("PCCP 3", name_aliases.AS_SPELLED), "PCCP-3": ("PCCP 3", name_aliases.AS_SPELLED),
                 "PCCP  3": ("PCCP 3", name_aliases.AS_SPELLED), "PCCP_3": ("PCCP 3", name_aliases.AS_SPELLED),
                 "정보처리 기사": ("정보처리기사", name_aliases.AS_SPELLED),
                 "aws certified devops engineer-professional": (DEVOPS, name_aliases.AS_SPELLED),
                 "AWS CERTIFIED DEVOPS ENGINEER \u2013 PROFESSIONAL": (DEVOPS, name_aliases.AS_SPELLED)}
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual(expected, self.resolve(name))

    def test_names_the_alias_table_lists_as_the_same_certificate_are_fixed_to_the_table_spelling(self):
        cases = {"PCCP Lv.3": "PCCP 3", "pccp lv 3": "PCCP 3", "PCCP-Lv.3": "PCCP 3", "AWS DevOps": DEVOPS,
                 "AWS DevOps Engineer-Professional": DEVOPS,
                 "Microsoft Certified: DevOps 엔지니어 전문가": "Microsoft Certified: DevOps Engineer Expert"}
        for name, expected in cases.items():
            with self.subTest(name=name):
                self.assertEqual((expected, name_aliases.BY_ALIAS), self.resolve(name))

    def test_the_alias_works_in_both_directions(self):
        names = ["PCCP Lv.3", "AWS DevOps"]
        self.assertEqual(("PCCP Lv.3", name_aliases.BY_ALIAS), self.resolve("PCCP 3", names))
        self.assertEqual(("AWS DevOps", name_aliases.BY_ALIAS), self.resolve(DEVOPS, names))
        self.assertEqual(("AWS DevOps", name_aliases.BY_ALIAS), self.resolve("AWS DevOps Engineer - Professional", names))

    def test_the_first_table_name_wins_when_the_table_spells_one_certificate_two_ways(self):
        names = [DEVOPS, "AWS DevOps Engineer - Professional"]
        self.assertEqual((names[0], name_aliases.BY_ALIAS), self.resolve("AWS DevOps", names))
        self.assertEqual((names[1], None), self.resolve(names[1], names), "가점표 표기 그대로이면 건드리지 않는다")

    def test_names_outside_the_table_and_the_alias_table_are_left_alone(self):
        for name in ("컴퓨터활용능력 1급", "정보처리기사 필기", "PCCP 3급", "정보처리", "SQLD"):
            with self.subTest(name=name):
                self.assertEqual((name, None), self.resolve(name))

    def test_a_name_of_an_alias_group_is_not_added_when_the_table_holds_none_of_the_group(self):
        self.assertEqual(("PCCP Lv.3", None), self.resolve("PCCP Lv.3", ["정보처리기사"]))

    def test_the_erp_pattern_accepts_sap_names_as_written_and_not_look_alikes(self):
        names = ["SAP S/4 HANA 버전 모듈"]
        for name in ("SAP S/4HANA Finance 인증", "SAP인증 FI 모듈", "sap fi", "SAP", "Certified SAP Consultant", "(SAP) FI 컨설턴트"):
            with self.subTest(name=name):
                self.assertEqual((name, name_aliases.BY_PATTERN), self.resolve(name, names, "ERP"))
        for name in ("SAPIENS 입문", "XSAP", "SAP2000 구조해석", "정보관리기술사"):
            with self.subTest(name=name):
                self.assertEqual((name, None), self.resolve(name, names, "ERP"))

    def test_a_pattern_applies_only_to_its_own_field_and_never_beats_a_table_name(self):
        self.assertEqual(("SAP FI 인증", None), self.resolve("SAP FI 인증", ["정보처리기사"], "SW"))
        self.assertEqual(("SAP 인증 컨설턴트(모의)", None), self.resolve("SAP 인증 컨설턴트(모의)", ["SAP 인증 컨설턴트(모의)"], "ERP"))
        self.assertEqual(("SAP 인증 컨설턴트(모의)", name_aliases.AS_SPELLED), self.resolve("sap 인증 컨설턴트(모의)", ["SAP 인증 컨설턴트(모의)"], "ERP"))

    def test_pattern_items_of_one_field_are_merged_and_each_holds_several_words(self):
        aliases = name_aliases.Aliases(patterns=[{"분야": "ERP", "단어": ["SAP", "더존"]}, {"분야": "ERP", "단어": ["Oracle"]}])
        for name in ("SAP FI", "더존 ERP 인증", "Oracle EBS"):
            with self.subTest(name=name):
                self.assertEqual((name, name_aliases.BY_PATTERN), aliases.matcher([], "ERP").resolve(name))
        self.assertEqual(("Oracle EBS", None), aliases.matcher([], "SW").resolve("Oracle EBS"))


class CertificateAliasFileTests(TempDirectoryCase):
    """C9: 별칭표 파일의 「자격증」 절."""

    def write(self, content, name="별칭표.json"):
        path = self.root / name
        path.write_bytes((content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)).encode("utf-8"))
        return path

    def test_a_file_without_the_certificate_section_has_no_certificate_rules_but_still_fixes_spelling(self):
        for content in ({"신청분야": {"SW(BA)": ["비에이"]}}, {"자격증": {}}):
            with self.subTest(content=content):
                aliases = convert.load_aliases(self.write(content))
                self.assertEqual(([], [], {}), (aliases.groups, aliases.patterns, aliases.labels))
                matcher = aliases.matcher(["PCCP 3"], "SW")
                self.assertEqual(("PCCP 3", name_aliases.AS_SPELLED), matcher.resolve("pccp-3"))
                self.assertEqual(("PCCP Lv.3", None), matcher.resolve("PCCP Lv.3"), "별칭 묶음은 파일에 적힌 것만 쓴다")
                self.assertEqual(([], False), aliases.recognized_names({"SEC": ["CISSP"]}, "Security"))

    def test_a_certificate_section_is_read_as_written(self):
        section = {"별칭": [["프로그래머 3급", "Programmer Lv.3"]], "패턴": [{"분야": "SW", "단어": ["오라클"]}], "가점표 분야": {"SW": ["개발"]}}
        aliases = convert.load_aliases(self.write({"자격증": section}, name="내 별칭표.json"))
        self.assertEqual("내 별칭표.json", aliases.source)
        self.assertEqual((section["별칭"], section["패턴"], section["가점표 분야"]), (aliases.groups, aliases.patterns, aliases.labels))
        self.assertEqual((["정보처리기사"], True), aliases.recognized_names({"개발": ["정보처리기사"]}, "SW"))
        matcher = aliases.matcher(["프로그래머 3급"], "SW")
        self.assertEqual(("프로그래머 3급", name_aliases.BY_ALIAS), matcher.resolve("programmer lv 3"))
        self.assertEqual(("오라클 인증", name_aliases.BY_PATTERN), matcher.resolve("오라클 인증"))

    def test_repeating_a_spelling_inside_a_group_or_a_label_that_names_itself_is_harmless(self):
        aliases = convert.load_aliases(self.write({"자격증": {"별칭": [["PCCP 3", "pccp-3", "PCCP Lv.3"]], "가점표 분야": {"QA": ["qa", "QA(DevOps)"]}}}))
        self.assertEqual(frozenset({"pccp3", "pccplv3"}), aliases.group_keys("pccp3"))
        self.assertEqual((["가"], True), aliases.recognized_names({"QA(DevOps)": ["가"]}, "QA"))

    def test_a_broken_certificate_section_stops_with_what_to_fix(self):
        cases = {
            "section is not an object": ({"자격증": ["PCCP 3"]}, "「자격증」는"),
            "unknown item": ({"자격증": {"별명": []}}, "알 수 없는 항목 「별명」"),
            "groups is not a list": ({"자격증": {"별칭": {"PCCP 3": "PCCP Lv.3"}}}, "같은 자격증의 표기를 묶은 목록"),
            "group is not a list": ({"자격증": {"별칭": ["PCCP 3"]}}, "1번째 묶음: 값은 글자 목록"),
            "group holds one name": ({"자격증": {"별칭": [["PCCP 3"]]}}, "둘 이상"),
            "group holds a blank name": ({"자격증": {"별칭": [["PCCP 3", "  "]]}}, "빈 별칭"),
            "group holds only ignored symbols": ({"자격증": {"별칭": [["PCCP 3", "- ."]]}}, "빈 별칭"),
            "name in two groups": ({"자격증": {"별칭": [["PCCP 3", "PCCP Lv.3"], ["pccp-3", "PCCP 삼"]]}}, "두 묶음"),
            "patterns is not a list": ({"자격증": {"패턴": {"분야": "ERP"}}}, "「패턴」는"),
            "pattern item is not an object": ({"자격증": {"패턴": ["SAP"]}}, "1번째 항목은"),
            "pattern item has no words": ({"자격증": {"패턴": [{"분야": "ERP"}]}}, "1번째 항목은"),
            "pattern item has an extra key": ({"자격증": {"패턴": [{"분야": "ERP", "단어": ["SAP"], "기타": 1}]}}, "1번째 항목은"),
            "pattern field is not a notice field": ({"자격증": {"패턴": [{"분야": "SW(WEB)", "단어": ["SAP"]}]}}, "앱의 공지 분야 이름이 아닙니다"),
            "pattern words is not a list": ({"자격증": {"패턴": [{"분야": "ERP", "단어": "SAP"}]}}, "글자 목록"),
            "pattern words is empty": ({"자격증": {"패턴": [{"분야": "ERP", "단어": []}]}}, "하나 이상"),
            "pattern word is blank": ({"자격증": {"패턴": [{"분야": "ERP", "단어": [" "]}]}}, "빈 별칭"),
            "labels is not an object": ({"자격증": {"가점표 분야": ["SEC"]}}, "「가점표 분야」는"),
            "label field is not a notice field": ({"자격증": {"가점표 분야": {"SW(WEB)": ["웹"]}}}, "앱의 공지 분야 이름이 아닙니다"),
            "label names is not a list": ({"자격증": {"가점표 분야": {"QA": "QA(DevOps)"}}}, "글자 목록"),
            "label name is blank": ({"자격증": {"가점표 분야": {"QA": [""]}}}, "빈 별칭"),
            "label under two fields": ({"자격증": {"가점표 분야": {"QA": ["SEC"], "Security": ["SEC"]}}}, "한 표기는 한 분야만 가리켜야 합니다"),
            "label is another notice name": ({"자격증": {"가점표 분야": {"QA": ["TA"]}}}, "한 표기는 한 분야만 가리켜야 합니다"),
        }
        for name, (content, message) in cases.items():
            with self.subTest(name):
                with self.assertRaises(convert.ConversionError) as raised:
                    convert.load_aliases(self.write(content, name="깨진 별칭표.json"))
                self.assertIn(message, str(raised.exception))
                self.assertIn("깨진 별칭표.json", str(raised.exception), "어느 파일인지 알린다")


class CertificateConversionTests(TempDirectoryCase):
    """J98(Contoso 고객 담당자 11-18): 06_GHR자격증.xlsx의 자격증 이름은 인사 파일 「가점 반영 자격증」에 적힌 그대로다.
    기준 정보 통합파일의 가점표와 별칭표의 「자격증」 규칙(별칭 · 패턴 · 가점표 분야)으로는 이름을 바꾸지도, 가점을 정하지도 않는다."""

    TABLE = (("SW", "정보처리기사,정보보안기사,PCCP 3," + DEVOPS), ("PM", "PMP,정보시스템감리사"))
    ALIASES = name_aliases.Aliases(groups=[["PCCP 3", "PCCP Lv.3"]], patterns=[{"분야": "SW", "단어": ["SAP"]}], labels={"SW": ["개발"]},
                                   source="내 별칭표.json")

    def convert(self, holders, criteria=None, aliases=None, folder="변환"):
        """holders(사람마다 「가점 반영 자격증」 칸 글자. 글자가 있으면 가점 여부는 O, None이면 두 칸 모두 빈칸)로 SW(BA) 차수 하나를 변환한다
        → (변환 결과, 출력 폴더). criteria는 기준 정보 통합파일의 {시트 이름: 행 목록}이다(없으면 가점표 TABLE). 한 시험에서 여러 번 변환하면 folder를 달리한다."""
        people = [person(f"holder{number}@example.com", "SW(BA)", bonus_mark="O" if names else None, bonus_names=names, exam=(12, 10))
                  for number, names in enumerate(holders, 1)]
        if criteria is None:
            criteria = {"직무별 가점자격증": [CERT_TABLE_HEADER, *[[number, field, names] for number, (field, names) in enumerate(self.TABLE, 1)]]}
        converted = convert_prepared(self.root / folder, people=people, tracks=("SW(BA)",), aliases=aliases,
                                     prepare=lambda received, reference: legacy.save_workbook(received / legacy.CRITERIA_NAME, criteria))
        return converted["SW(BA)"]

    def test_names_are_kept_as_written_even_when_the_table_or_the_alias_file_spells_them_otherwise(self):
        holders = ["PCCP-3", "PCCP Lv.3; pccp 3", "SAP FI 인증", "컴퓨터활용능력 1급", None]
        built, directory = self.convert(holders, aliases=self.ALIASES)
        self.assertEqual({"holder1@example.com": ["PCCP-3"], "holder2@example.com": ["PCCP Lv.3", "pccp 3"], "holder3@example.com": ["SAP FI 인증"],
                          "holder4@example.com": ["컴퓨터활용능력 1급"]}, held_names(directory))
        report = built["report"]
        self.assertEqual(sorted(["PCCP-3", "PCCP Lv.3", "pccp 3", "SAP FI 인증", "컴퓨터활용능력 1급"]), report["recognizedCertificates"],
                         "가점표에 없는 이름도 인사 파일이 가점 대상으로 적었으면 인정 자격증이다")
        self.assertEqual(([], [], []), (report["certificateNamesNormalized"], report["certificateNamesByAlias"], report["certificatePatternNames"]))
        self.assertFalse([warning for warning in report["warnings"] if "자격증 이름" in warning or "패턴에 맞아" in warning], report["warnings"])
        verified = convert.verify(directory)
        self.assertEqual(4, verified["certBonus"], "가점 여부가 O인 네 명만 가점이 붙는다")
        self.assertNotIn("CERTIFICATE_NAME_MISMATCH", verified["reviewReasons"])

    def test_the_certificate_table_of_the_criteria_file_is_not_read(self):
        holders = ["정보처리기사", "PMP", None]
        _built, with_table = self.convert(holders)
        built, without_table = self.convert(holders, criteria={"기타": [["설명"], ["가점표 없는 기준 정보 파일"]]}, folder="가점표 없음")
        self.assertEqual(all_sheets(with_table), all_sheets(without_table))
        self.assertEqual(["PMP", "정보처리기사"], built["report"]["recognizedCertificates"], "가점표의 다른 분야(PM) 자격증이라도 인사 파일을 따른다")
        self.assertFalse([warning for warning in built["report"]["warnings"] if "가 없어" in warning], built["report"]["warnings"])
        self.assertEqual(2, convert.verify(without_table)["certBonus"])


class CertificateCommandLineTests(TempDirectoryCase):
    """J98: --name-aliases 파일에 「자격증」 절이 있어도 명령줄 실행의 자격증 행 · 가점 · 가정 문구는 인사 파일 두 열만 따른다."""

    HOLDERS = ("프로그래머 3급", "programmer lv-3", "오라클 인증", "컴퓨터활용능력 1급")

    def prepare(self):
        people = [person(f"holder{number}@example.com", "SW(BA)", bonus_mark="O", bonus_names=names, exam=(12, 10))
                  for number, names in enumerate(self.HOLDERS, 1)]
        received, reference = legacy.make_inputs(self.root, people)
        legacy.save_workbook(received / legacy.CRITERIA_NAME, {"직무별 가점자격증": [CERT_TABLE_HEADER, [1, "개발", "프로그래머 3급,정보처리기사"], [2, "PM", "PMP"]]})
        return received, reference

    def run_ba(self, received, reference, *extra):
        return run_cli("--input-dir", received, "--mapping-file", reference / legacy.MAPPING_NAME, "--output", self.root / "변환",
                       "--track", "SW(BA)", "--vibe-tracks", "SW(WEB)", *extra)

    def test_the_certificate_section_of_the_given_file_changes_nothing_and_the_assumption_states_the_hr_rule(self):
        received, reference = self.prepare()
        table = self.root / "내 별칭표.json"
        table.write_text(json.dumps({"자격증": {"별칭": [["프로그래머 3급", "Programmer Lv.3"]], "패턴": [{"분야": "SW", "단어": ["오라클"]}],
                                             "가점표 분야": {"SW": ["개발"]}}}, ensure_ascii=False), encoding="utf-8")
        code, stdout, stderr = self.run_ba(received, reference, "--name-aliases", table, "--verify")
        self.assertEqual((0, ""), (code, stderr), stdout)
        report = read_json(self.root / "변환" / "SW_BA_변환보고.json")
        self.assertEqual(sorted(self.HOLDERS), report["recognizedCertificates"])
        self.assertEqual(([], []), (report["certificateNamesByAlias"], report["certificatePatternNames"]))
        self.assertEqual(4, report["verify"]["certBonus"])
        self.assertEqual({f"holder{number}@example.com": [name] for number, name in enumerate(self.HOLDERS, 1)}, held_names(self.root / "변환" / "SW_BA"))
        for part in ("가점표 표기에 맞췄다", "패턴에 맞아"):
            self.assertNotIn(part, stdout)
        summary = read_json(self.root / "변환" / convert.SUMMARY_NAME)
        self.assertEqual(1, summary["assumptions"].count(convert.cert_assumption(None)), summary["assumptions"])
        self.assertFalse([note for note in summary["assumptions"] if "자격증 이름은 대소문자" in note], summary["assumptions"])
        self.assertEqual(1, len([note for note in summary["assumptions"] if "별칭표(내 별칭표.json)" in note]), "신청분야 가정 줄은 그대로 한 줄이다")
        self.assertNotIn("@", json.dumps(summary, ensure_ascii=False))

    def test_a_broken_certificate_section_stops_before_anything_is_written(self):
        received, reference = self.prepare()
        table = self.root / "깨진 별칭표.json"
        table.write_text(json.dumps({"자격증": {"별칭": [["PCCP 3"]]}}, ensure_ascii=False), encoding="utf-8")
        code, _stdout, stderr = self.run_ba(received, reference, "--name-aliases", table)
        self.assertEqual(1, code)
        self.assertIn("[실패] 깨진 별칭표.json: 「자격증」의 「별칭」 1번째 묶음에는 같은 자격증의 표기를 둘 이상 적습니다", stderr)
        self.assertFalse((self.root / "변환").exists())


class StandardMockCertificateTests(unittest.TestCase):
    """J98: 표준 모의 자료 한 벌의 가점표를 실제 가점표처럼 바꿔 쓰거나(분야 칸 DB → DBA · Security → SEC, ERP 칸은 구체 이름 없이 설명 글)
    별칭표의 「자격증」 규칙을 비워도 같은 차수가 같은 결과로 변환된다. 가점은 인사 파일 두 열로만 정한다."""

    TRACKS = ("DBA(Oracle)", "Security(PC/서버/내부정보)", "ERP(FI)")
    ARGS = ["--track", TRACKS[0], "--track", TRACKS[1], "--track", TRACKS[2], "--vibe-tracks", "SW(WEB),SW(APP)", "--verify"]

    @staticmethod
    def relabel_criteria(sheet):
        for row in sheet.iter_rows(min_row=2):
            label = row[1].value
            row[1].value = {"DB": "DBA", "Security": "SEC"}.get(label, label)
            if label == "ERP":
                row[2].value = "SAP S/4 HANA 버전 모듈"

    @classmethod
    def setUpClass(cls):
        cls.scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.scratch.cleanup)
        cls.root = Path(cls.scratch.name).resolve()
        changed_input = cls.root / "약칭" / "입력"
        shutil.copytree(small_standard_input(), changed_input)
        edit_first_sheet(next(path for path in changed_input.rglob("*.xlsx") if path.name == gen.CRITERIA_NAME), cls.relabel_criteria)
        table = cls.root / "자격증 규칙 없음.json"
        table.write_text('{"설명": "자격증 규칙 없음"}', encoding="utf-8")
        cls.runs = {"기준": run_cli("--input-dir", small_standard_input(), "--output", cls.root / "기준", *cls.ARGS),
                    "변형": run_cli("--input-dir", changed_input, "--output", cls.root / "변형", *cls.ARGS),
                    "모름": run_cli("--input-dir", changed_input, "--output", cls.root / "모름", "--name-aliases", table, *cls.ARGS)}
        cls.summaries = {folder: read_json(cls.root / folder / convert.SUMMARY_NAME) for folder in cls.runs}

    def item(self, folder, label):
        return next(item for item in self.summaries[folder]["sittings"] if item["label"] == label)

    def report(self, folder, label):
        return read_json(self.root / folder / self.item(folder, label)["report"])

    def test_every_sitting_converts_and_passes_the_scoring_script(self):
        for folder, run in self.runs.items():
            with self.subTest(folder):
                self.assertEqual((0, ""), (run[0], run[2]), run[1])
                self.assertEqual([], self.summaries[folder]["failures"])
                self.assertEqual([label for track in self.TRACKS for label in (track, f"{track} 2차수")],
                                 [item["label"] for item in self.summaries[folder]["sittings"]])

    def test_the_table_and_the_alias_rules_change_nothing(self):
        bonus = 0
        for item in self.summaries["기준"]["sittings"]:
            label = item["label"]
            base = self.report("기준", label)
            bonus += base["verify"]["certBonus"]
            self.assertEqual(([], [], []), (base["certificateNamesNormalized"], base["certificateNamesByAlias"], base["certificatePatternNames"]))
            for folder in ("변형", "모름"):
                with self.subTest(label=label, folder=folder):
                    self.assertEqual(all_sheets(self.root / "기준" / item["slug"]), all_sheets(self.root / folder / self.item(folder, label)["slug"]))
                    report = self.report(folder, label)
                    self.assertEqual((base["recognizedCertificates"], base["verify"]["certBonus"]),
                                     (report["recognizedCertificates"], report["verify"]["certBonus"]))
                    self.assertFalse([warning for warning in report["warnings"] if "가 없어" in warning or "패턴에 맞아" in warning], report["warnings"])
        self.assertGreater(bonus, 0, "모의 자료에는 가점을 받는 사람이 있다")

    def test_the_assumptions_state_the_hr_rule_once(self):
        for folder, summary in self.summaries.items():
            with self.subTest(folder):
                self.assertEqual(1, summary["assumptions"].count(convert.cert_assumption(None)), summary["assumptions"])
                self.assertFalse([note for note in summary["assumptions"] if "자격증 이름은 대소문자" in note])


if __name__ == "__main__":
    unittest.main()
