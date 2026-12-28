"""고정 입력(tests/fixtures/score_parity)으로 점수 규칙(docs/점수_규칙_명세.md)을 process_inputs.py에 시험한다.

사례 JSON은 동결이라 고치지 않는다. 사례마다 가상 원본 파일(xlsx · docx)을 만들어 process()를 돌리고, 내보낸 normalized 값이
사례의 emitted와 같은지 숫자로 비교한다. 사람 한 명이 사례 하나이고, 소수 자릿수(decimal_places)가 같은 사례끼리 한 세트로 돌린다.
"""

import importlib.util
import json
import random
import re
import sys
import tempfile
import unittest
from datetime import date
from decimal import ROUND_CEILING, ROUND_DOWN, ROUND_HALF_UP, Decimal
from pathlib import Path

from docx import Document
from openpyxl import Workbook


sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
FIXTURES = ROOT / "tests" / "fixtures" / "score_parity"
YEAR = 2026
CERTIFICATE = {"Cloud": "AWS Certified Solutions Architect", "AA": "정보관리기술사"}
HEADERS = {
    "participants": ["이메일", "응시일", "본진단총점", "Monito개인링크"],
    "responses": ["이메일", "문항제목", "획득점수", "정오답"],
    "hr": ["이메일", "성명", "부서", "직급"],
    "applications": ["이메일", "직무분야", "신청연도", "회차"],
    "certificates": ["이메일", "자격증명", "취득일"],
    "vibe": ["이메일", "바이브점수", "진행상태"],
}
GRADE_CUTS = ((Decimal(90), "Expert"), (Decimal(75), "Advanced"), (Decimal(60), "Basic"), (Decimal(0), "무등급"))


def load_processing():
    spec = importlib.util.spec_from_file_location("process_inputs", SCRIPTS / "process_inputs.py")
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


processing = load_processing()
# 이 파일의 사례(동결)는 바이브를 반영하는 연도의 규칙(명세 S-12)이다. 사례 날짜가 2026년이라 연도를 옮기지 않고 이 모듈 사본에서만 끄기 목록을 비운다.
# 2026년 바이브 미적용(결정기록 J73)은 test_vibe_year.py가 본다
processing.VIBE_OFF_YEARS = ()


def cases(name):
    return json.loads((FIXTURES / name).read_text(encoding="utf-8"))["cases"]


def final_rounding():
    """J113 고침 자료: 동결 사례의 최종점수 칸을 덮을 값(overrides · settingsOverrides)과 반올림 경계 사례(cases)."""
    return json.loads((FIXTURES / "final_rounding_j113.json").read_text(encoding="utf-8"))


def score_cases():
    """score_cases.json(동결)에 J113 최종점수 반올림 고침을 덮고 J113 경계 사례를 붙인다."""
    j113 = final_rounding()
    merged = []
    for case in cases("score_cases.json"):
        override = j113["overrides"][case["id"]]
        merged.append({**case, "emitted": {**case["emitted"], **override["emitted"]}})
    return merged + j113["cases"]


def settings_cases():
    overrides = final_rounding()["settingsOverrides"]
    return [{**case, "expect": {**case["expect"], **overrides.get(case["id"], {})}} for case in cases("settings_cases.json")]


def write_workbook(path, source_type, sheets, year=YEAR):
    book = Workbook()
    book.remove(book.active)
    meta = [["key", "value"], ["schema_version", "contoso-source-v2"], ["source_type", source_type],
            ["batch_key", f"{year}-1"], ["data_classification", "fictional-demo-only"]]
    for name, rows in {**sheets, "Meta": meta}.items():
        sheet = book.create_sheet(name)
        for row in rows:
            sheet.append(list(row))
    book.save(path)


def write_questions(path, track, questions, year=YEAR):
    document = Document()
    document.add_paragraph(f"batch_key: {year}-1")
    document.add_paragraph(f"직무분야: {track}")
    for title, skill, points in questions:
        table = document.add_table(rows=0, cols=2)
        for key, value in (("문항 제목", title), ("핵심스킬", skill), ("배점", str(points)), ("정답", "정답 예시"), ("해설", "해설 예시")):
            cells = table.add_row().cells
            cells[0].text, cells[1].text = key, value
    document.save(path)


def questions_of(layout):
    """[(스킬, [배점…])…] → [(문항 제목, 스킬, 배점)…]"""
    return [(f"{skill}-{index}", skill, points) for skill, items in layout for index, points in enumerate(items, 1)]


def points_for(count):
    """배점 합계가 100이 되게 문항 count개의 배점을 나눈다."""
    base = 100 // count
    extra = 100 - base * count
    return [base + 1] * extra + [base] * (count - extra)


def split_points(total, parts=4, cap=Decimal(25)):
    """원점수 total을 문항당 cap 이하인 parts개로 나눈 문자열 목록."""
    remaining, result = Decimal(total), []
    for _ in range(parts):
        piece = min(cap, remaining)
        result.append(format(piece, "f"))
        remaining -= piece
    assert remaining == 0, f"{total}점을 {parts}문항에 나눌 수 없습니다."
    return result


class Batch:
    """가상 원본 파일 한 세트. 사람 한 명을 추가할 때마다 응시자 · 문항 성적 · 인사 · 신청정보 행이 함께 생긴다."""

    def __init__(self, places=2, year=YEAR, **settings):
        self.year = year
        self.settings = {
            "criteria_version": "TEST-v1", "demo_only": True, "year": year, "round": 1, "exam_date": f"{year}-05-18",
            "rounding": "ROUND_HALF_UP", "decimal_places": places, "certificate_bonus": 5, "score_cap": 100,
            "skill_strength_min": 75, "skill_focus_min": 50, "missing_vibe_contribution": 0, **settings,
        }
        self.tracks = {}
        self.rows = {source_type: [] for source_type in HEADERS}
        self.rules = None
        self.recognized = list(CERTIFICATE.items())

    def track(self, name, weight="1", vibe=False, layout=(("S", (25, 25, 25, 25)),)):
        self.tracks[name] = {"weight": weight, "vibe": vibe, "questions": questions_of(layout)}
        return self

    def person(self, email, track, earned, vibe=None, certificates=()):
        """earned: 트랙의 문항 순서대로 획득 점수 문자열. vibe: (진행상태, 점수) 또는 행 없음(None)."""
        questions = self.tracks[track]["questions"]
        assert len(earned) == len(questions), f"{track}: 문항 {len(questions)}개의 점수가 필요합니다."
        values = [Decimal(value) for value in earned]
        self.rows["participants"].append([email, f"{self.year}-05-18", format(sum(values, Decimal(0)), "f"), ""])
        for (title, _skill, points), value in zip(questions, values):
            self.rows["responses"].append([email, title, format(value, "f"), "정답" if value == points else "오답"])
        self.rows["hr"].append([email, "가상 응시자", "가상조직", "Specialist"])
        self.rows["applications"].append([email, track, self.year, 1])
        if vibe is not None:
            self.rows["vibe"].append([email, vibe[1], vibe[0]])
        for certificate in certificates:
            name, acquired = certificate if isinstance(certificate, tuple) else (certificate, None)
            self.rows["certificates"].append([email, name, acquired])
        return email

    def write(self, directory):
        directory = Path(directory)
        for source_type, header in HEADERS.items():
            write_workbook(directory / f"{source_type}.xlsx", source_type, {"Data": [header, *self.rows[source_type]]}, self.year)
        for index, (track, spec) in enumerate(self.tracks.items(), 1):
            write_questions(directory / f"questions_{index}.docx", track, spec["questions"], self.year)
        write_workbook(directory / "criteria.xlsx", "criteria", {
            "Settings": [["key", "value"], *[[key, value] for key, value in self.settings.items()]],
            "Tracks": [["직무분야", "본진단가중치", "바이브대상"], *[[name, spec["weight"], spec["vibe"]] for name, spec in self.tracks.items()]],
            "Grades": [["최소점수", "등급"], [90, "Expert"], [75, "Advanced"], [60, "Basic"], [0, "무등급"]],
            "RecognizedCertificates": [["직무분야", "자격증명"], *[[track, name] for track, name in self.recognized]],
            "ExpectedRows": [["source_type", "sheet", "row_count"],
                             *[[source_type, "Data", len(self.rows[source_type])] for source_type in HEADERS]],
        }, self.year)
        if self.rules is not None:
            (directory / "contoso-rules.json").write_text(json.dumps(self.rules, ensure_ascii=False), encoding="utf-8")

    def run(self):
        with tempfile.TemporaryDirectory() as temp:
            self.write(temp)
            return exported(processing.process(Path(temp), f"{self.year}-1", "test-run"))


def exported(result):
    """normalized.json에 쓰이는 모양(Decimal → 숫자)으로 바꾼다."""
    return json.loads(json.dumps(result, default=processing.json_default))


def decimal_of(value):
    return None if value is None else Decimal(str(value))


def quantize(value, places, rounding):
    return value.quantize(Decimal(1).scaleb(-places), rounding=rounding)


def grade_of(score):
    return next(label for minimum, label in GRADE_CUTS if score >= minimum)


def level_of(rate):
    return "강점" if rate >= 75 else "집중 보완" if rate >= 50 else "최우선 보완"


def standard_batch(places, **settings):
    """사례 파일이 쓰는 직무: Cloud(가중치 1) · AA(0.8, 바이브 대상) · 스킬 시험용 L25 · L75 · L100 · 정답률 시험용 C<문항 수>."""
    batch = Batch(places, **settings)
    batch.track("Cloud").track("AA", "0.8", True)
    batch.track("L25", layout=(("S", (25,)), ("F", (25, 25, 25))))
    batch.track("L75", layout=(("S", (25, 25, 25)), ("F", (25,))))
    batch.track("L100")
    for count in sorted({case["input"]["totalQuestions"] for case in cases("correct_rate_cases.json")}):
        batch.track(f"C{count}", layout=(("S", points_for(count)),))
    return batch


def email_of(case_id):
    return f"{case_id.lower()}@example.com"


def add_score_person(batch, case):
    data = case["input"]
    track, status = data["track"], data["vibeStatus"]
    vibe = None
    if track == "AA" and status == "응시완료":
        vibe = ("응시완료", data["vibeConverted"])
    elif track == "AA" and status == "미진행":
        vibe = ("미진행", None)
    certificates = [CERTIFICATE[track]] if data["hasBonusCert"] else []
    return batch.person(email_of(case["id"]), track, split_points(data["mainRaw"]), vibe, certificates)


def add_skill_person(batch, case):
    data = case["input"]
    maximum = int(Decimal(data["max"]))
    parts = maximum // 25
    fillers = ["0"] * (4 - parts)
    return batch.person(email_of(case["id"]), f"L{maximum}", split_points(data["earned"], parts) + fillers)


def add_rate_person(batch, case):
    data = case["input"]
    total, correct = data["totalQuestions"], data["correctQuestionsCount"]
    earned = [str(points) if index < correct else "0" for index, points in enumerate(points_for(total))]
    return batch.person(email_of(case["id"]), f"C{total}", earned)


class ParityCase(unittest.TestCase):
    def assertNumber(self, expected, actual, label=""):
        if expected is None:
            self.assertIsNone(actual, label)
        else:
            self.assertIsNotNone(actual, label)
            self.assertEqual(Decimal(expected), decimal_of(actual), f"{label}: 기대 {expected}, 실제 {actual}")

    def check_emitted(self, candidate, emitted):
        for key, expected in emitted.items():
            if key in ("finalGrade", "nextGradeName"):
                self.assertEqual(expected, candidate[key], key)
            else:
                self.assertNumber(expected, candidate[key], key)


class FixtureTests(ParityCase):
    """B1~B8(점수) · B6(스킬) · B12(정답률) 사례 전부를 소수 자릿수별 세트로 돌린다."""

    @classmethod
    def setUpClass(cls):
        # 바이브 비대상 직무에 바이브 행을 넣는 사례(python.vibeRow)는 입력이 달라 VibeRowFixtureTests에서 따로 돌린다
        cls.score = [case for case in score_cases() if "vibeRow" not in case.get("python", {})]
        cls.skills, cls.rates = cases("skill_cases.json"), cases("correct_rate_cases.json")
        places = sorted({case["input"]["decimalPlaces"] for case in (*cls.score, *cls.skills, *cls.rates)})
        cls.results = {}
        for digits in places:
            batch = standard_batch(digits)
            for case in cls.score:
                if case["input"]["decimalPlaces"] == digits:
                    add_score_person(batch, case)
            for case in cls.skills:
                if case["input"]["decimalPlaces"] == digits:
                    add_skill_person(batch, case)
            for case in cls.rates:
                if case["input"]["decimalPlaces"] == digits:
                    add_rate_person(batch, case)
            cls.results[digits] = batch.run()

    def candidate(self, case):
        result = self.results[case["input"]["decimalPlaces"]]
        return next(item for item in result["candidates"] if item["email"] == email_of(case["id"]))

    def test_score_cases(self):
        for case in self.score:
            with self.subTest(case=case["id"], title=case["title"]):
                candidate = self.candidate(case)
                self.check_emitted(candidate, case["emitted"])
                self.assertEqual(case["input"]["vibeStatus"], candidate["vibeStatus"])

    def test_j113_overrides_cover_every_frozen_case_and_add_the_boundaries(self):
        j113 = final_rounding()
        self.assertEqual({case["id"] for case in cases("score_cases.json")}, set(j113["overrides"]))
        self.assertEqual([f"J113-{number:02d}" for number in range(1, 14)], [case["id"] for case in j113["cases"]])
        for case in score_cases():
            with self.subTest(case=case["id"]):
                final = Decimal(case["emitted"]["finalScore"])
                self.assertEqual(final, final.to_integral_value(), "최종점수는 정수")
                self.assertEqual(grade_of(final), case["emitted"]["finalGrade"])

    def test_skill_cases(self):
        for case in self.skills:
            with self.subTest(case=case["id"], title=case["title"]):
                candidate = self.candidate(case)
                skill = next(item for item in candidate["skills"] if item["title"] == "S")
                self.assertNumber(case["emitted"]["rate"], skill["rate"], "rate")
                self.assertEqual(case["emitted"]["level"], skill["level"])
                if "exact" in case:
                    self.assertEqual(level_of(Decimal(case["exact"]["rate"])), skill["level"], "정확한 값으로 정한 레벨")
                evidence = next(item for item in self.results[case["input"]["decimalPlaces"]]["diagnosticEvidence"]
                                if item["employeeId"] == candidate["id"] and item["skill"] == "S")
                self.assertNumber(case["emitted"]["rate"], evidence["rate"], "진단 근거의 rate")

    def test_correct_rate_cases(self):
        for case in self.rates:
            with self.subTest(case=case["id"], title=case["title"]):
                candidate = self.candidate(case)
                self.check_emitted(candidate, case["emitted"])
                self.assertEqual(case["input"]["totalQuestions"], candidate["totalQuestions"])
                self.assertEqual(case["input"]["correctQuestionsCount"], candidate["correctQuestionsCount"])

    def test_regrading_the_emitted_values_gives_the_emitted_levels(self):
        for digits, result in self.results.items():
            for candidate in result["candidates"]:
                with self.subTest(places=digits, email=candidate["email"]):
                    self.assertEqual(candidate["finalGrade"], grade_of(decimal_of(candidate["finalScore"])))
                    for skill in candidate["skills"]:
                        self.assertEqual(skill["level"], level_of(decimal_of(skill["rate"])), skill["title"])


class VibeRowFixtureTests(ParityCase):
    """바이브 비대상 직무분야 신청자의 바이브 행은 무시하고 경고(VIBE_ROW_IGNORED)만 한다(명세 S-7). 점수는 행이 없을 때와 같다."""

    @classmethod
    def setUpClass(cls):
        cls.cases = [case for case in score_cases() if "vibeRow" in case.get("python", {})]

    @staticmethod
    def run_batch(selected):
        # 사례가 쓰는 직무만 둔다. 응시자 없는 직무가 있으면 TRACK_WITHOUT_PARTICIPANTS가 더해져 경고 목록이 사례와 달라진다
        batch = Batch(2)
        for track in dict.fromkeys(case["input"]["track"] for case in selected):
            batch.track(track)
        for case in selected:
            row, data = case["python"]["vibeRow"], case["input"]
            batch.person(email_of(case["id"]), data["track"], split_points(data["mainRaw"]), (row["status"], row["score"]))
        return batch.run()

    @staticmethod
    def warning_pairs(result):
        return [(item["code"], item["count"]) for item in result.get("warnings", [])]

    def test_there_are_three_ignored_row_cases(self):
        self.assertEqual(["B7-04", "B7-05", "B7-14"], [case["id"] for case in self.cases])

    def test_each_ignored_row_leaves_the_scores_unchanged_and_warns_once(self):
        for case in self.cases:
            with self.subTest(case=case["id"], title=case["title"]):
                result = self.run_batch([case])
                candidate = result["candidates"][0]
                self.check_emitted(candidate, case["emitted"])
                self.assertEqual(case["python"]["vibeStatus"], candidate["vibeStatus"])
                self.assertEqual([(item["code"], item["count"]) for item in case["python"]["warnings"]], self.warning_pairs(result))
                self.assertTrue(all(item["message"] for item in result["warnings"]))
                self.assertEqual("awaiting-diagnosis", result["status"], "경고는 status를 바꾸지 않는다")

    def test_ignored_rows_are_counted_together_in_one_warning(self):
        result = self.run_batch(self.cases)
        self.assertEqual([("VIBE_ROW_IGNORED", len(self.cases))], self.warning_pairs(result))
        self.assertEqual(["Expert"] * len(self.cases), [candidate["finalGrade"] for candidate in result["candidates"]])


class VibeTrackFixtureTests(ParityCase):
    """B11: 바이브 대상 직무분야 이름(명세 S-12). 표준명 · 옛 이름 SW개발 · 설정 vibe_tracks · Tracks 시트의 바이브대상 칸."""

    @classmethod
    def setUpClass(cls):
        cls.cases = {case["id"]: case for case in cases("vibe_track_cases.json")}
        cls.named = [case for case in cls.cases.values() if "isVibeTarget" in case]

    @staticmethod
    def person_for(batch, index, track, is_target):
        # 대상 직무는 바이브 10점을 더하고 비대상 직무는 바이브 행 없이 본진단 100%만 쓴다
        return batch.person(f"t{index}@example.com", track, split_points("80"), ("응시완료", "10") if is_target else None)

    def test_the_default_list_is_decided_by_the_track_name(self):
        batch = Batch(2)
        for index, case in enumerate(self.named):
            batch.track(case["track"], "0.8" if case["isVibeTarget"] else "1", case["isVibeTarget"])
            self.person_for(batch, index, case["track"], case["isVibeTarget"])
        by_email = {item["email"]: item for item in batch.run()["candidates"]}
        for index, case in enumerate(self.named):
            with self.subTest(case=case["id"], title=case["title"]):
                candidate = by_email[f"t{index}@example.com"]
                self.assertEqual(case["isVibeTarget"], candidate["isVibeTrack"])
                if case["isVibeTarget"]:
                    self.check_emitted(candidate, {"mainExamWeighted": "64", "vibeConverted": "10", "combinedScore": "74", "finalScore": "74"})
                    self.assertEqual("응시완료", candidate["vibeStatus"])
                else:
                    self.check_emitted(candidate, {"mainExamWeighted": "80", "vibeConverted": None, "combinedScore": "80", "finalScore": "80"})
                    self.assertEqual("해당없음", candidate["vibeStatus"])

    def test_the_setting_vibe_tracks_replaces_the_default_list(self):
        case = self.cases["B11-09"]
        batch = Batch(2, vibe_tracks=case["vibeTracksSetting"])
        names = [*case["targets"], *case["nonTargets"]]
        for index, name in enumerate(names):
            is_target = name in case["targets"]
            batch.track(name, "0.8" if is_target else "1", is_target)
            self.person_for(batch, index, name, is_target)
        candidates = batch.run()["candidates"]
        self.assertEqual({name: name in case["targets"] for name in names}, {item["track"]: item["isVibeTrack"] for item in candidates})
        # 기본 목록에는 있는 SW(APP)이 설정 목록에 없으면 비대상이라 본진단 100%를 쓴다
        self.assertNumber("80", next(item for item in candidates if item["track"] == "SW(APP)")["finalScore"])

    def test_the_tracks_sheet_flag_must_equal_the_target_list(self):
        case = self.cases["B11-10"]
        expected = case["expect"]["rejected"]
        for label, settings, tracks in (
            (case["title"], {}, [(case["track"], case["tracksSheetFlag"])]),
            ("기본 목록의 SW(APP)을 아니오로 적음", {}, [("SW(APP)", False)]),
            ("옛 이름 SW개발을 아니오로 적음", {}, [("SW개발", False)]),
            ("비대상 SW(BA)를 예로 적음", {}, [("SW(BA)", True)]),
            ("비대상 PM을 예로 적음", {}, [("PM", True)]),
            ("설정 목록에 없는 AA를 예로 적음", {"vibe_tracks": "SW(WEB)"}, [("SW(WEB)", True), ("AA", True)]),
            ("설정 목록에 있는 AA를 아니오로 적음", {"vibe_tracks": "SW(WEB),AA"}, [("SW(WEB)", True), ("AA", False)]),
        ):
            with self.subTest(label=label):
                batch = Batch(2, **settings)
                for index, (name, flag) in enumerate(tracks):
                    batch.track(name, "0.8" if flag else "1", flag)
                    self.person_for(batch, index, name, flag)
                with self.assertRaises(processing.InputError) as caught:
                    batch.run()
                self.assertEqual(expected, caught.exception.code)

    def test_a_setting_with_a_track_that_the_criteria_do_not_have_is_rejected(self):
        batch = Batch(2, vibe_tracks="SW(WEB),없는직무").track("SW(WEB)", "0.8", True)
        self.person_for(batch, 0, "SW(WEB)", True)
        with self.assertRaises(processing.InputError) as caught:
            batch.run()
        self.assertEqual("INVALID_VIBE_TRACK", caught.exception.code)

    def test_the_list_is_the_same_in_the_code_the_spec_and_the_app(self):
        self.assertEqual(("SW(WEB)", "SW(APP)", "AA"), processing.DEFAULT_VIBE_TRACKS)
        self.assertEqual(("SW개발",), processing.LEGACY_VIBE_TRACKS)
        spec = (ROOT / "docs" / "점수_규칙_명세.md").read_text(encoding="utf-8").split("### S-12.", 1)[1]
        in_spec = re.findall(r"`([^`]+)`", re.search(r"- 대상: (.+)", spec).group(1))
        self.assertEqual(list(processing.DEFAULT_VIBE_TRACKS), in_spec, "docs/점수_규칙_명세.md S-12의 대상 목록")
        app = (ROOT / "src" / "domain" / "vibeFields.ts").read_text(encoding="utf-8")
        in_app = [name for row in re.findall(r"standard:\s*\[([^\]]*)\]", app) for name in re.findall(r'"([^"]+)"', row)]
        self.assertEqual(list(processing.DEFAULT_VIBE_TRACKS), in_app, "src/domain/vibeFields.ts의 VIBE_FIELD_TABLE(standard)")


class CertificateDateFixtureTests(ParityCase):
    """B9: 가점 자격증은 배치 연도 Y의 (Y-1)-01-01부터 Y-11-30까지 취득한 것만 인정한다(명세 S-8). 취득일이 비어 있으면 인정한다."""

    NAMES = {"recognized-1": CERTIFICATE["Cloud"], "recognized-2": "Microsoft Azure Administrator", "unlisted": "가상 비인정 자격증"}
    LISTED_NOTE = "인정 자격증 합산 가산점은 최대 5점"

    @classmethod
    def setUpClass(cls):
        cls.cases = cases("certificate_date_cases.json")
        cls.results = {}
        for year in sorted({case["input"]["batchYear"] for case in cls.cases}):
            batch = cls.batch(year)
            for case in cls.cases:
                data = case["input"]
                if data["batchYear"] == year:
                    held = [(cls.NAMES[item["token"]], item["acquiredDate"]) for item in data["certificates"]]
                    batch.person(email_of(case["id"]), data["track"], split_points(data.get("mainRaw", "70")), None, held)
            cls.results[year] = batch.run()

    @classmethod
    def batch(cls, year=YEAR):
        batch = Batch(2, year=year).track("Cloud")
        batch.recognized.append(("Cloud", cls.NAMES["recognized-2"]))
        return batch

    @staticmethod
    def find(result, email):
        return next(item for item in result["candidates"] if item["email"] == email)

    def test_the_fixture_has_twenty_cases(self):
        self.assertEqual([f"B9-{number:02d}" for number in range(1, 21)], [case["id"] for case in self.cases])

    def test_every_case(self):
        for case in self.cases:
            with self.subTest(case=case["id"], title=case["title"]):
                candidate = self.find(self.results[case["input"]["batchYear"]], email_of(case["id"]))
                expect = case["expect"]
                self.assertNumber(expect["certBonus"], candidate["certBonus"], "certBonus")
                self.assertEqual(len(expect["certificates"]), len(candidate["certificates"]))
                by_name = {item["name"]: item for item in candidate["certificates"]}
                for wanted in expect["certificates"]:
                    actual = by_name[self.NAMES[wanted["token"]]]
                    self.assertIs(wanted["recognized"], actual["recognized"], wanted["token"])
                    self.assertNumber(wanted["bonusPoints"], actual["bonusPoints"], f"{wanted['token']} bonusPoints")
                    if "noteContains" in wanted:
                        for fragment in wanted["noteContains"]:
                            self.assertIn(fragment, actual["note"], wanted["token"])
                    else:
                        self.assertEqual(self.LISTED_NOTE, actual["note"], "기간 안이거나 목록 밖이면 기존 문구")
                if "finalScore" in expect:
                    self.assertNumber(expect["finalScore"], candidate["finalScore"], "finalScore")
                    self.assertEqual(expect["finalGrade"], candidate["finalGrade"])
                self.assertEqual([], candidate["review"]["reasons"], "새 검토 사유를 만들지 않는다")

    def test_the_acquired_date_stays_on_the_certificate(self):
        for case in self.cases:
            with self.subTest(case=case["id"]):
                candidate = self.find(self.results[case["input"]["batchYear"]], email_of(case["id"]))
                by_name = {item["name"]: item for item in candidate["certificates"]}
                for held in case["input"]["certificates"]:
                    entry = by_name[self.NAMES[held["token"]]]
                    self.assertEqual(held["acquiredDate"], entry.get("acquiredDate"))

    def test_excel_date_cells_are_judged_like_text_dates(self):
        batch = self.batch()
        cells = {"first": date(2025, 1, 1), "last": date(2026, 11, 30), "after": date(2026, 12, 1), "before": date(2024, 12, 31)}
        for name, day in cells.items():
            batch.person(f"{name}@example.com", "Cloud", split_points("70"), None, [(self.NAMES["recognized-1"], day)])
        result = batch.run()
        bonus = {name: self.find(result, f"{name}@example.com")["certBonus"] for name in cells}
        self.assertEqual({"first": 5, "last": 5, "after": 0, "before": 0}, bonus)
        note = self.find(result, "after@example.com")["certificates"][0]["note"]
        for fragment in ("2026-12-01", "2025-01-01", "2026-11-30"):
            self.assertIn(fragment, note)

    def test_a_similar_name_outside_the_window_is_not_a_review_reason(self):
        similar = "AWS Certified Solutions Architect - Associate"
        batch = self.batch()
        for name, acquired in (("inside", "2025-06-15"), ("blank", None), ("outside", "2024-12-31")):
            batch.person(f"{name}@example.com", "Cloud", split_points("70"), None, [(similar, acquired)])
        result = batch.run()
        reasons = {name: [item["code"] for item in self.find(result, f"{name}@example.com")["review"]["reasons"]]
                   for name in ("inside", "blank", "outside")}
        self.assertEqual({"inside": ["CERTIFICATE_NAME_MISMATCH"], "blank": ["CERTIFICATE_NAME_MISMATCH"], "outside": []}, reasons)
        self.assertEqual([0, 0, 0], [self.find(result, f"{name}@example.com")["certBonus"] for name in reasons])

    def test_a_certificate_without_any_date_column_value_is_unchanged_from_before(self):
        batch = self.batch()
        batch.person("plain@example.com", "Cloud", split_points("70"), None, [self.NAMES["recognized-1"]])
        entry = self.find(batch.run(), "plain@example.com")["certificates"][0]
        self.assertEqual({"name": self.NAMES["recognized-1"], "recognized": True, "bonusPoints": 5, "note": self.LISTED_NOTE}, entry)


class PropertyTests(ParityCase):
    """소수 3~4자리 입력으로 내보낸 값이 정확한 값의 버림 · 올림이고 다시 판정해도 같은 등급 · 레벨인지 본다(불변식).
    J113: 최종점수만 정확한 값(상한 적용)을 소수 첫째 자리에서 반올림한 정수이고, 등급 · 남은 점수는 그 정수로 정한다."""

    PLACES = (0, 1, 2, 3, 4)
    PEOPLE = 60
    SKILL_PEOPLE = 30

    @staticmethod
    def decimals(rng, low, high, scale):
        return Decimal(rng.randint(int(low * 10**scale), int(high * 10**scale))).scaleb(-scale)

    def main_raw(self, rng, track, vibe, bonus):
        scale = rng.choice((3, 4))
        if rng.random() < 0.5:
            return self.decimals(rng, 0, 100, scale)
        cut = Decimal(rng.choice((60, 75, 90, 100)))
        base = (cut - bonus - vibe) / Decimal("0.8") if track == "AA" else cut - bonus
        value = base + Decimal(rng.randint(-30, 30)).scaleb(-scale)
        return min(Decimal(100), max(Decimal(0), quantize(value, scale, ROUND_HALF_UP)))

    def skill_earned(self, rng, maximum):
        scale = rng.choice((3, 4))
        if rng.random() < 0.4:
            return self.decimals(rng, 0, maximum, scale)
        cut = Decimal(rng.choice((50, 75)))
        value = Decimal(maximum) * cut / 100 + Decimal(rng.randint(-30, 30)).scaleb(-scale)
        return min(Decimal(maximum), max(Decimal(0), quantize(value, scale, ROUND_HALF_UP)))

    def build(self, rng, places):
        batch = standard_batch(places)
        expected = {}
        for index in range(self.PEOPLE):
            track = rng.choice(("Cloud", "AA"))
            vibe_row, vibe = None, Decimal(0)
            if track == "AA":
                roll = rng.random()
                if roll < 0.7:
                    vibe = self.decimals(rng, 0, 20, 3)
                    vibe_row = ("응시완료", format(vibe, "f"))
                elif roll < 0.85:
                    vibe_row = ("미진행", None)
            bonus = Decimal(5) if rng.random() < 0.3 else Decimal(0)
            main = self.main_raw(rng, track, vibe, bonus)
            email = email_of(f"p{places}-{index}")
            batch.person(email, track, split_points(main), vibe_row, [CERTIFICATE[track]] if bonus else [])
            expected[email] = ("score", track, main, vibe if track == "AA" else None, bonus)
        for index in range(self.SKILL_PEOPLE):
            maximum = rng.choice((25, 75, 100))
            earned = self.skill_earned(rng, maximum)
            email = email_of(f"s{places}-{index}")
            parts = maximum // 25
            batch.person(email, f"L{maximum}", split_points(earned, parts) + ["0"] * (4 - parts))
            expected[email] = ("skill", maximum, earned)
        return batch.run(), expected

    def test_exports_floor_the_exact_value_and_never_contradict_the_grade(self):
        rng = random.Random(20261030)
        for places in self.PLACES:
            result, expected = self.build(rng, places)
            for candidate in result["candidates"]:
                kind, *rest = expected[candidate["email"]]
                with self.subTest(places=places, email=candidate["email"], kind=kind):
                    if kind == "score":
                        self.check_score(candidate, places, *rest)
                    else:
                        self.check_skill(candidate, places, *rest)

    def check_score(self, candidate, places, track, main, vibe, bonus):
        weighted = main * (Decimal("0.8") if track == "AA" else Decimal(1))
        combined = weighted + (vibe if vibe is not None else Decimal(0))
        raw_total = combined + bonus
        final = quantize(min(Decimal(100), raw_total), 0, ROUND_HALF_UP)
        floor = lambda value: quantize(value, places, ROUND_DOWN)
        self.assertNumber(str(floor(weighted)), candidate["mainExamWeighted"], "mainExamWeighted")
        self.assertNumber(str(floor(combined)), candidate["combinedScore"], "combinedScore")
        self.assertNumber(str(floor(raw_total)), candidate["rawTotalBeforeCap"], "rawTotalBeforeCap")
        self.assertNumber(str(final), candidate["finalScore"], "finalScore")
        self.assertNumber(str(bonus), candidate["certBonus"], "certBonus")
        self.assertEqual(grade_of(final), candidate["finalGrade"], "반올림한 최종점수로 정한 등급")
        self.assertEqual(candidate["finalGrade"], grade_of(decimal_of(candidate["finalScore"])), "내보낸 점수로 다시 매긴 등급")
        higher = [(minimum, label) for minimum, label in GRADE_CUTS if minimum > final]
        if not higher:
            self.assertIsNone(candidate["nextGradeName"])
            self.assertIsNone(candidate["pointsToNextGrade"])
        else:
            minimum, label = higher[-1]
            self.assertEqual(label, candidate["nextGradeName"])
            remaining = decimal_of(candidate["pointsToNextGrade"])
            self.assertEqual(minimum - final, remaining, "다음 등급 하한 − 반올림한 최종점수")
            self.assertGreater(remaining, 0, "등급에 못 닿았는데 남은 점수가 0")
            self.assertEqual(minimum, decimal_of(candidate["finalScore"]) + remaining, "내보낸 점수 + 남은 점수 = 다음 등급 하한")
        for key in ("mainExamWeighted", "combinedScore", "rawTotalBeforeCap", "finalScore", "pointsToNextGrade"):
            value = decimal_of(candidate[key])
            self.assertTrue(value is None or value == quantize(value, places, ROUND_DOWN), f"{key}={value}: 소수 {places}자리를 넘습니다")

    def check_skill(self, candidate, places, maximum, earned):
        skill = next(item for item in candidate["skills"] if item["title"] == "S")
        exact = earned * 100 / maximum
        self.assertNumber(str(quantize(exact, places, ROUND_DOWN)), skill["rate"], "rate")
        self.assertEqual(level_of(exact), skill["level"], "정확한 값으로 정한 레벨")
        self.assertEqual(skill["level"], level_of(decimal_of(skill["rate"])), "내보낸 rate로 다시 매긴 레벨")


def simple_batch(places=2, **settings):
    return Batch(places, **settings).track("Cloud").track("AA", "0.8", True)


class SettingsTests(ParityCase):
    """B10: 반올림 설정 호환과 소수 자릿수. ROUND_HALF_UP · ROUND_DOWN만 받고 결과는 같다."""

    def test_settings_cases(self):
        for case in settings_cases():
            with self.subTest(case=case["id"], title=case["title"]):
                setting = case["settings"]
                batch = simple_batch(setting["decimalPlaces"], rounding=setting["rounding"],
                                     missing_vibe_contribution=setting.get("missingVibeContribution", "0"))
                add_score_person(batch, case)
                expect = case["expect"]
                if "rejected" in expect:
                    with self.assertRaises(processing.InputError) as caught:
                        batch.run()
                    self.assertEqual(expect["rejected"], caught.exception.code)
                else:
                    self.check_emitted(batch.run()["candidates"][0], expect)


class RoundingSettingTests(ParityCase):
    """ROUND_HALF_UP 입력 호환: A2 · J113이 우선이라 값은 같고, 그 설정이었다면 결과가 달라질 때만 정보성 경고를 더한다(status 불변)."""

    def result(self, rounding, main_raw, places=2):
        # 응시자 없는 직무를 두지 않아 TRACK_WITHOUT_PARTICIPANTS가 끼어들지 않게 한다
        batch = Batch(places, rounding=rounding).track("Cloud")
        batch.person("round@example.com", "Cloud", split_points(main_raw))
        return batch.run()

    def test_both_settings_export_the_same_values(self):
        half_up, down = self.result("ROUND_HALF_UP", "74.995"), self.result("ROUND_DOWN", "74.995")
        self.assertEqual(down["candidates"], half_up["candidates"])
        candidate = half_up["candidates"][0]
        # 본진단 · 합계는 버림(A2), 최종점수만 74.995를 소수 첫째 자리에서 반올림한 75(J113)
        self.assertNumber("74.99", candidate["rawTotalBeforeCap"])
        self.assertNumber("75", candidate["finalScore"])
        self.assertEqual("Advanced", candidate["finalGrade"])

    def test_half_up_setting_warns_only_when_it_would_have_changed_the_result(self):
        changed = self.result("ROUND_HALF_UP", "74.995")
        self.assertEqual([("ROUNDING_SETTING_OVERRIDDEN", 1)], [(item["code"], item["count"]) for item in changed["warnings"]])
        self.assertEqual("awaiting-diagnosis", changed["status"])
        self.assertNotIn("warnings", self.result("ROUND_HALF_UP", "74"), "값이 달라질 일이 없으면 경고를 만들지 않는다")
        self.assertNotIn("warnings", self.result("ROUND_DOWN", "74.995"), "ROUND_DOWN은 경고하지 않는다")


class RulesFileTests(ParityCase):
    """운영자가 관리하는 contoso-rules.json 경로(parse_rules)도 같은 판정 · 내보내기 규칙을 따른다."""

    RULES = {"rulesVersion": 3, "gradeCuts": {"Expert": 92, "Advanced": 77, "Basic": 62},
             "weights": {"Cloud": "1", "AA": "0.9"}, "certificateBonus": 3, "scoreCap": 90, "retentionYears": 2}

    def build(self):
        batch = simple_batch(2)
        batch.rules = self.RULES
        # 규칙 파일의 가중치(AA 0.9)가 기준표 Tracks의 값(0.8)보다 우선한다. 바이브 대상이 아닌 Cloud는 규칙에서도 1이어야 한다(결정기록 J69)
        zero = ("응시완료", "0")
        batch.person("r-1@example.com", "AA", split_points("86.665"), vibe=zero)
        batch.person("r-2@example.com", "AA", split_points("68.888"), vibe=zero)
        batch.person("r-3@example.com", "AA", split_points("68.889"), vibe=zero)
        batch.person("r-4@example.com", "AA", split_points("85.556"), vibe=zero, certificates=[CERTIFICATE["AA"]])
        batch.person("r-5@example.com", "AA", split_points("100"), vibe=zero, certificates=[CERTIFICATE["AA"]])
        batch.person("r-6@example.com", "AA", split_points("90"), vibe=("응시완료", "5"))
        return batch.run()

    def test_custom_cuts_weights_bonus_and_cap_apply_with_rounded_final(self):
        result = self.build()
        self.assertEqual(3, result["rulesVersion"])
        by_email = {item["email"]: item for item in result["candidates"]}
        expected = {
            # 86.665 × 0.9 = 77.9985 → 최종점수는 반올림한 78(J113) Advanced, 남은 점수는 92 − 78 = 14
            "r-1@example.com": ("78", "Advanced", "Expert", "14"),
            # 68.888 × 0.9 = 61.9992 → 반올림한 62는 규칙 하한 62에 닿아 Basic. 합계 칸은 버림한 61.99 그대로(A2)
            "r-2@example.com": ("62", "Basic", "Advanced", "15"),
            # 68.889 × 0.9 = 62.0001 → 62 Basic
            "r-3@example.com": ("62", "Basic", "Advanced", "15"),
            # 85.556 × 0.9 = 77.0004에 규칙의 가산점 3(기준표 5가 아니다) → 80.0004 → 80
            "r-4@example.com": ("80", "Advanced", "Expert", "12"),
            # 100 × 0.9 = 90에 가산점 3 → 93은 상한 90으로 잘리고 Expert 하한 92에는 닿을 수 없다
            "r-5@example.com": ("90.00", "Advanced", "Expert", "2.00"),
            # AA 90 × 0.9 = 81에 바이브 5 → 86.00 Advanced
            "r-6@example.com": ("86.00", "Advanced", "Expert", "6.00"),
        }
        for email, (score, grade, next_grade, remaining) in expected.items():
            with self.subTest(email=email):
                candidate = by_email[email]
                self.assertNumber(score, candidate["finalScore"], "finalScore")
                self.assertEqual(grade, candidate["finalGrade"])
                self.assertEqual(next_grade, candidate["nextGradeName"])
                self.assertNumber(remaining, candidate["pointsToNextGrade"], "pointsToNextGrade")
        self.assertNumber("61.99", by_email["r-2@example.com"]["rawTotalBeforeCap"], "상한 전 합계는 버림(A2)")
        self.assertNumber("3", by_email["r-4@example.com"]["certBonus"])
        self.assertNumber("93.00", by_email["r-5@example.com"]["rawTotalBeforeCap"], "상한을 적용하기 전 값")


if __name__ == "__main__":
    unittest.main()
