import contextlib
import hashlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

sys.dont_write_bytecode = True

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

from openpyxl import load_workbook
from docx import Document

import convert_real_inputs as convert
import generate_standard_mock_inputs as gen
import link_rule
import process_inputs as process
import standard_names as std
import validate_diagnostics
from vibe_on_for_tests import vibe_on

YEAR = gen.YEAR
VIBE_TRACKS = ",".join(gen.VIBE_FIELDS)
MOCK_INPUTS = ROOT / "public" / "mock-inputs"
SITTING_FILES = ["01_응시자.xlsx", "02_문항별성적.xlsx", "04_GHR인사.xlsx", "05_신청정보_과거성적.xlsx",
                 "06_GHR자격증.xlsx", "07_바이브코딩.xlsx", "08_운영기준표.xlsx", "09_results_대조전용.xlsx"]
# 자격증 가점은 인사 파일 두 열로만 정하므로(J98) 06 시트의 자격증 이름은 늘 인정 자격증이고 CERTIFICATE_NAME_MISMATCH는 생기지 않는다
REVIEW_CODES = {"TOTAL_SCORE_MISMATCH", "COMPARISON_TOTAL_MISMATCH", "MISSING_VIBE_STATUS"}
GRADES = {"Expert", "Advanced", "Basic", "무등급"}


def run_main(*args):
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


def sheet_rows(path):
    book = load_workbook(path, data_only=True)
    try:
        return {sheet.title: [list(row) for row in sheet.iter_rows(values_only=True)] for sheet in book.worksheets}
    finally:
        book.close()


def column(rows, name):
    index = rows[0].index(name)
    return [row[index] for row in rows[1:]]


def tree_hashes(folder):
    return {path.relative_to(folder).as_posix(): hashlib.sha256(path.read_bytes()).hexdigest()
            for path in sorted(folder.rglob("*")) if path.is_file()}


def tail(text, lines=12):
    return "\n".join(text.splitlines()[-lines:])


def subfolders(folder):
    return sorted(path.name for path in folder.iterdir() if path.is_dir())


_shared = {}


def shared_input():
    """모의 자료 한 벌(기본 설정)을 이 모듈에서 한 번만 만든다(10초쯤 걸린다). 읽기만 하고, 고치는 시험은 복사본을 쓴다."""
    if "input" not in _shared:
        scratch = tempfile.TemporaryDirectory()
        root = Path(scratch.name)
        printed, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(errors):
            code = gen.main(["--output", str(root / "입력"), "--manifest", str(root / "manifest.json")])
        if code != 0:
            scratch.cleanup()
            raise AssertionError("모의 자료를 만들지 못했다: " + tail(errors.getvalue()))
        _shared.update(scratch=scratch, input=root / "입력", manifest=read_json(root / "manifest.json"))
    return _shared


def setUpModule():
    # 모의 자료는 2026년 이름이고 바이브 대상 분야의 동작을 본다. 2026년은 바이브를 반영하지 않으므로(결정기록 J73) 모듈 동안 켠다
    global restore_vibe
    restore_vibe = vibe_on()


def tearDownModule():
    restore_vibe()
    scratch = _shared.pop("scratch", None)
    _shared.clear()
    if scratch is not None:
        scratch.cleanup()


def copy_of_shared_input(case):
    """고치는 시험을 위한 모의 자료 복사본 → (임시 폴더, 복사한 입력 폴더). 시험이 끝나면 지운다."""
    scratch = tempfile.TemporaryDirectory()
    case.addCleanup(scratch.cleanup)
    root = Path(scratch.name)
    shutil.copytree(shared_input()["input"], root / "입력")
    return root, root / "입력"


def monito_file(folder, base, kind):
    return folder / gen.MONITO_FOLDER / std.monito_file_name(base, kind, YEAR, gen.MONITO_TAIL)


class FullStandardSetTests(unittest.TestCase):
    """모의 자료 한 벌(표준 이름 54개)을 한 번에 변환하고 채점 스크립트까지 통과시킨다(--verify). 30초쯤 걸려 클래스에서 한 번만 한다."""

    @classmethod
    def setUpClass(cls):
        shared = shared_input()
        cls.manifest = shared["manifest"]
        cls.input = shared["input"]
        cls.mock_before = tree_hashes(MOCK_INPUTS)
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        cls.output = Path(scratch.name) / "출력"
        cls.code, cls.stdout, cls.stderr = run_main("--input-dir", cls.input, "--output", cls.output, "--vibe-tracks", VIBE_TRACKS, "--verify")
        if cls.code != 0 or cls.stderr:
            raise AssertionError("변환이 끝나지 않았다 (종료 코드 {})\n{}\n{}".format(cls.code, tail(cls.stderr), tail(cls.stdout)))
        cls.summary = read_json(cls.output / convert.SUMMARY_NAME)
        cls.items = {item["label"]: item for item in cls.manifest["sittings"]}
        cls.reports = {label: read_json(cls.output / (item["slug"] + "_변환보고.json")) for label, item in cls.items.items()}

    def participant_rows(self, label):
        return sheet_rows(self.output / self.items[label]["slug"] / "01_응시자.xlsx")["Data"]

    def test_all_54_standard_sittings_convert_in_one_run(self):
        self.assertEqual(len(std.SITTINGS), 54)
        self.assertEqual([item["label"] for item in self.summary["sittings"]], list(std.SITTINGS))
        self.assertEqual(self.summary["failures"], [])
        self.assertEqual(self.summary["withoutFiles"], [])
        self.assertEqual(self.stdout.count("[완료] "), 54)
        self.assertIn("[요약] 변환 54개, 실패 0개, 결과 파일이 없어 건너뛴 표준 이름 0개", self.stdout)
        for item in self.summary["sittings"]:
            self.assertEqual(item["report"], std.SITTINGS[item["label"]].slug + "_변환보고.json", item["label"])

    def test_output_has_one_complete_folder_per_sitting(self):
        slugs = [sitting.slug for sitting in std.SITTINGS.values()]
        self.assertEqual(len(set(slugs)), 54)
        self.assertEqual(subfolders(self.output), sorted(slugs))
        self.assertEqual(sorted(path.name for path in self.output.iterdir() if path.is_file()),
                         sorted([slug + "_변환보고.json" for slug in slugs] + [convert.SUMMARY_NAME]))
        for slug in slugs:
            self.assertEqual(sorted(path.name for path in (self.output / slug).iterdir()), sorted(SITTING_FILES + ["03_해설지_{}.docx".format(slug)]), slug)

    def test_batch_key_follows_the_round_of_the_standard_name(self):
        self.assertEqual({item["round"] for item in self.manifest["sittings"]}, {1, 2, 3, 4, 5})
        for label, item in self.items.items():
            meta = {row[0]: row[1] for row in sheet_rows(self.output / item["slug"] / "01_응시자.xlsx")["Meta"]}
            self.assertEqual(meta["batch_key"], "{}-{}".format(YEAR, item["round"]), label)

    def test_each_sitting_reads_its_own_monito_and_question_files(self):
        for label, item in self.items.items():
            files = self.reports[label]["files"]
            for kind in std.MONITO_KINDS:
                self.assertEqual(files[kind], std.monito_file_name(item["base"], kind, YEAR, gen.MONITO_TAIL), label)
            self.assertEqual(files["word"], std.word_file_name(item["wordCode"], item["set"], gen.WORD_TAIL), label)
        words = {label: report["files"]["word"] for label, report in self.reports.items()}
        self.assertEqual(words["SW(WEB)"], "CONTOSO_SWE(WEB)_Set01_V3.0 (1).docx")
        self.assertEqual(words["SW(WEB) 2차수"], "CONTOSO_SWE(WEB)_Set02_V3.0 (1).docx")
        self.assertEqual(words["SW(BA) 온라인"], "CONTOSO_BA_Set02_V3.0 (1).docx")
        self.assertEqual(words["PM 온라인"], "CONTOSO_PM_Set02_V3.0 (1).docx")

    def test_files_outside_the_standard_names_are_listed_with_reasons(self):
        listed = {item["file"]: item["reason"] for item in self.summary["outOfRuleFiles"]}
        expected = [name for name, _kind in gen.out_of_rule_files() if not name.startswith("~$")]
        self.assertLessEqual(len(expected), convert.LISTED_LIMIT)
        self.assertEqual(sorted(listed), sorted(expected))
        self.assertTrue(all(reason.strip() for reason in listed.values()))
        self.assertIn("[경고] 표준 이름에 맞지 않아 쓰지 않은 엑셀·Word 파일 {}개".format(len(expected)), self.stdout)
        for name in expected:
            self.assertIn("  - {}: ".format(name), self.stdout, name)
        self.assertEqual(self.summary["temporaryFiles"], 1)
        self.assertIn("엑셀·Word 임시 파일(~$로 시작) 1개는 무시했다", self.stdout)

    def test_out_of_rule_reasons_say_what_to_fix(self):
        listed = {item["file"]: item["reason"] for item in self.summary["outOfRuleFiles"]}
        wanted = {
            "2025 기술인증제 PM_1차수": "연도(2025)",
            "AI(언어)_1차수_quiz": "「AI(언어)_1차수.」",
            "DS_1차수_온라인": "「DS_온라인」",
            "ERP(PP)_6차수": "「ERP(PP)_2차수」",
            "PM_1차수 온라인": "「PM_1차수_온라인」",
            "pm_1차수": "대소문자만 다릅니다",
            "PM_1차수_quiz_results": "표준 이름과 다릅니다",
            "QA_0차수": "「QA_2차수」",
            "Security(PC서버내부정보)_1차수": "「SECU(PC서버내부정보)_1차수」",
            "SW(BA)_1차수_온라인": "「SW(BA)_1차수 온라인」",
            "SW(WEB)_6차수": "「SW(WEB)_5차수」",
            "CONTOSO_PM_초안.docx": "CONTOSO_<코드>_Set01",
            "CONTOSO_XYZ_Set01": "「XYZ」",
        }
        for fragment, reason_part in wanted.items():
            matching = [reason for name, reason in listed.items() if fragment in name]
            self.assertEqual(len(matching), 1, fragment)
            self.assertIn(reason_part, matching[0], fragment)

    def test_fields_without_a_result_file_name_are_reported_not_converted(self):
        # 2026-11-03 Contoso 회신으로 27개 분야 모두 결과 파일 이름이 정해져 이름 미정 분야가 없다
        pending = sorted(std.PENDING_FIELDS)
        self.assertEqual(pending, [])
        self.assertNotIn("Monito 결과 파일 이름이 아직 정해지지 않은 분야라 변환하지 않았다", self.stdout)
        self.assertEqual(self.stdout.count("SW(SE) 1명"), 1)
        self.assertIn("(SW(SE) 1명)은 변환 대상 분야가 아니어서 건너뛰었다", self.stdout)
        self.assertEqual(set(self.items) & set(pending), set())
        unused = {item["file"] for item in self.summary["unusedFiles"]}
        self.assertEqual(unused, set())

    def test_hr_summary_does_not_count_the_row_without_an_email(self):
        hr = self.manifest["hr"]
        self.assertEqual(self.summary["hr"], {"file": gen.HR_NAME, "people": hr["people"] - 1, "rows": hr["rows"]})
        self.assertIn("이메일이 비어 있는 인사 행 1건은", self.stdout)

    def test_history_date_is_the_stated_assumption(self):
        self.assertEqual(self.stdout.count("[가정]"), 1)
        self.assertEqual(self.stdout.count("가정값 사용"), 1)
        self.assertEqual(self.summary["historyDate"], "2025-10-13")
        self.assertTrue(self.summary["historyDateAssumed"])
        self.assertTrue(any("가정값" in note for note in self.summary["assumptions"]))
        for label, item in self.items.items():
            report = self.reports[label]
            self.assertEqual((report["historyDate"], report["historyDateAssumed"], report["history"]), ("2025-10-13", True, 1), label)
            history = sheet_rows(self.output / item["slug"] / "05_신청정보_과거성적.xlsx")["History"]
            self.assertEqual(len(history), 2, label)
            row = dict(zip(history[0], history[1]))
            self.assertEqual((row["응시일"], row["유효만료일"]), ("2025-10-13", "2027-10-13"), label)

    def test_every_participant_has_a_link_the_app_accepts(self):
        for label, item in self.items.items():
            count = item["participants"]
            report = self.reports[label]
            self.assertEqual(report["monitoLinks"], {"participants": count, "valid": count, "missing": 0, "invalid": 0, "conflicting": 0}, label)
            links = column(self.participant_rows(label), "Monito개인링크")
            self.assertEqual(len(links), count, label)
            self.assertEqual([link for link in links if link_rule.link_problem(link)], [], label)
            self.assertFalse([warning for warning in report["warnings"] if "Monito 개인 링크" in warning], label)
        self.assertNotIn("Monito 개인 링크", self.stdout)

    def test_skills_without_questions_are_reported_for_pm_and_ba_only(self):
        expected = {"PM": ["PM 영역 4"], "SW(BA)": ["SWBA 영역 2", "SWBA 영역 3"]}
        listed = [label for label, report in self.reports.items() if report["coreSkills"]["withoutQuestions"]]
        self.assertIn("PM", listed)
        self.assertIn("SW(BA)", listed)
        for label in listed:
            self.assertEqual(self.reports[label]["coreSkills"]["withoutQuestions"], expected.get(std.SITTINGS[label].field), label)
        self.assertEqual(self.stdout.count("핵심스킬 정의에는 있으나 문항이 없는 스킬"), len(listed))

    def test_deliberate_wrong_rows_surface_as_review_reasons(self):
        seen = set()
        for label, item in self.items.items():
            reasons = self.reports[label]["verify"]["reviewReasons"]
            seen.update(reasons)
            self.assertEqual(reasons.get("TOTAL_SCORE_MISMATCH", 0), item["totalMismatches"], label)
            self.assertEqual(reasons.get("COMPARISON_TOTAL_MISMATCH", 0), item["comparisonMismatches"], label)
            self.assertEqual(reasons.get("MISSING_VIBE_STATUS", 0), 1 if label == "SW(WEB)" else 0, label)
            self.assertEqual(reasons.get("CERTIFICATE_NAME_MISMATCH", 0), 0, label)
        self.assertEqual(seen, REVIEW_CODES)

    def test_certificate_rows_come_only_from_the_hr_bonus_columns(self):
        report = self.reports["SW(BA)"]
        recognized = gen.RECOGNIZED["SW"][0]
        self.assertEqual(([], [], []), (report["certificateNamesNormalized"], report["certificateNamesByAlias"],
                                        report["certificatePatternNames"]))
        held = column(sheet_rows(self.output / self.items["SW(BA)"]["slug"] / "06_GHR자격증.xlsx")["Data"], "자격증명")
        self.assertIn(recognized, held)
        self.assertNotIn(gen.SPACED_CERT, held)
        self.assertNotIn(gen.NEAR_CERT, held, "인정 자격증이 아닌 비슷한 이름은 인사 파일 가점 열에 없으므로 06에도 없다")
        self.assertNotIn(gen.NOT_RECOGNIZED_CERT, held)
        self.assertEqual(report["verify"]["reviewReasons"].get("CERTIFICATE_NAME_MISMATCH", 0), 0)

    def test_scores_cover_every_grade_and_every_sitting_has_a_certificate_bonus(self):
        grades = Counter()
        for label, report in self.reports.items():
            grades.update(report["verify"]["grades"])
            self.assertGreater(report["verify"]["certBonus"], 0, label)
        self.assertEqual(set(grades), GRADES)

    def test_converted_files_pass_the_python_processor(self):
        for label, item in self.items.items():
            verify = self.reports[label]["verify"]
            self.assertNotIn("error", verify, label)
            self.assertEqual(verify["candidates"], item["participants"], label)
            validation = verify["validation"]
            self.assertEqual((validation["employeeUnmatched"], validation["questionUnmatched"], validation["rowCountsMatch"]), (0, 0, True), label)
            self.assertEqual(validation["totalsMatch"], item["totalMismatches"] + item["comparisonMismatches"] == 0, label)
            result = process.process(self.output / item["slug"], "{}-{}".format(YEAR, item["round"]), "standard-set-test")
            self.assertEqual(len(result["candidates"]), item["participants"], label)
            self.assertLess(len(validate_diagnostics.review_targets(result, [])), process.REVIEW_LIMIT, label)

    def test_vibe_applies_only_to_the_vibe_fields(self):
        # AA는 앱의 바이브 대상이고 이제 결과 파일 이름이 있어 기본 바이브 대상에 들어간다
        vibe_labels = {label for label, sitting in std.SITTINGS.items() if sitting.field in gen.VIBE_FIELDS + ("AA",)}
        self.assertEqual(vibe_labels, {"SW(WEB)", "SW(WEB) 2차수", "SW(WEB) 3차수", "SW(WEB) 4차수", "SW(WEB) 5차수", "SW(APP)", "AA"})
        for label, report in self.reports.items():
            vibe = report["vibe"]
            self.assertEqual(vibe["isTarget"], label in vibe_labels, label)
            if label in vibe_labels:
                self.assertEqual(vibe["included"], report["applicants"] - vibe["blankSkipped"], label)
            else:
                self.assertEqual(vibe["included"], 0, label)
                self.assertEqual(report["verify"]["vibeStatus"], {"해당없음": report["participants"]}, label)
        self.assertEqual({label: report["vibe"]["blankSkipped"] for label, report in self.reports.items() if report["vibe"]["blankSkipped"]}, {"SW(WEB)": 1})

    def test_vibe_value_outside_this_runs_vibe_fields_is_reported_with_the_fix(self):
        self.assertEqual(self.reports["PM"]["vibe"]["notTargetWithValues"], 1)
        self.assertEqual(self.reports["SW(BA)"]["vibe"]["notTargetWithValues"], 0)
        # SW(BA)는 바이브 대상이 아니다(결정기록 J69). 모의 자료의 SW(BA) 응시자에는 바이브 값이 없다
        self.assertIn("이번 실행의 바이브 대상 직무(AA, SW(APP), SW(WEB))가 아니어서 vibe 시트에 넣지 않았다", self.stdout)
        self.assertIn('--vibe-tracks "AA,PM,SW(APP),SW(WEB)"로 켠다', self.stdout)

    def test_non_takers_and_bundles(self):
        groups = {}
        for sitting in std.SITTINGS.values():
            groups.setdefault((sitting.field, sitting.round), []).append(sitting.label)
        bundles = [labels for labels in groups.values() if len(labels) > 1]
        self.assertEqual(sorted(bundles), sorted([["SW(BA)", "SW(BA) 온라인"], ["PM", "PM 온라인"], ["AI(언어)", "AI(언어) 온라인"], ["DS", "DS 온라인"],
                                                  ["Cloud 2차수", "Cloud 2차수 온라인"], ["ERP(PP) 2차수", "ERP(PP) 2차수 온라인"],
                                                  ["ERP(SD) 2차수", "ERP(SD) 2차수 온라인"], ["PM 2차수", "PM 2차수 온라인"],
                                                  ["SW(BA) 2차수", "SW(BA) 2차수 온라인"], ["TA 2차수", "TA 2차수 온라인"]]))
        for label, report in self.reports.items():
            self.assertEqual(report["applicants"], report["participants"] + report["notTaken"], label)
        holders = {labels[0] for labels in groups.values()}
        for label, report in self.reports.items():
            self.assertEqual(report["notTaken"] > 0, label in holders, label)
        for offline, online in bundles:
            offline_emails = set(column(self.participant_rows(offline), "이메일"))
            online_emails = set(column(self.participant_rows(online), "이메일"))
            self.assertEqual(len(offline_emails), self.items[offline]["participants"], offline)
            self.assertEqual(offline_emails & online_emails, set(), offline)

    def test_application_round_notes_use_the_right_particle(self):
        self.assertRegex(self.stdout, r"SW\(WEB\): 신청차수가 1이 아닌 \d+명은 1차수 변환 대상이 아니어서 건너뛰었다")
        self.assertRegex(self.stdout, r"SW\(WEB\) 2차수: 신청차수가 2가 아닌 \d+명은 2차수 변환 대상이 아니어서 건너뛰었다")

    def test_exam_date_comes_from_the_result_files(self):
        for label, item in self.items.items():
            self.assertEqual(self.reports[label]["examDate"], item["examDate"], label)

    def test_nothing_personal_looking_is_printed_or_written(self):
        texts = [self.stdout.replace(str(self.output), ""), (self.output / convert.SUMMARY_NAME).read_text(encoding="utf-8")]
        texts += [path.read_text(encoding="utf-8") for path in self.output.glob("*_변환보고.json")]
        for text in texts:
            self.assertNotIn("@", text)
            self.assertNotIn("모의 응시자", text)

    def test_converter_leaves_the_committed_demo_set_alone(self):
        self.assertNotIn(ROOT, self.output.resolve().parents)
        self.assertEqual(tree_hashes(MOCK_INPUTS), self.mock_before)
        self.assertTrue(self.mock_before)


class TrackSelectionTests(unittest.TestCase):
    """--track으로 차수를 고르는 방법. 입력은 모의 자료 한 벌(읽기만 한다)이고 결과는 시험마다 새 임시 폴더에 쓴다."""

    def run_tracks(self, *tracks):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        output = Path(scratch.name) / "출력"
        args = ["--input-dir", shared_input()["input"], "--output", output, "--vibe-tracks", VIBE_TRACKS]
        for track in tracks:
            args += ["--track", track]
        code, stdout, stderr = run_main(*args)
        return code, stdout, stderr, output

    def test_field_name_picks_all_its_sittings_and_a_single_sitting_field_picks_one(self):
        code, stdout, stderr, output = self.run_tracks("SW(BA)", "ERP(PP)")
        self.assertEqual((code, stderr), (0, ""))
        summary = read_json(output / convert.SUMMARY_NAME)
        labels = [s.label for s in std.SITTINGS_OF_FIELD["SW(BA)"]] + [s.label for s in std.SITTINGS_OF_FIELD["ERP(PP)"]]
        self.assertEqual(labels, ["SW(BA)", "SW(BA) 온라인", "SW(BA) 2차수", "SW(BA) 2차수 온라인", "ERP(PP) 2차수", "ERP(PP) 2차수 온라인"])
        self.assertEqual([item["label"] for item in summary["sittings"]], labels)
        self.assertEqual(subfolders(output), sorted(std.SITTINGS[label].slug for label in labels))
        self.assertEqual(summary["withoutFiles"], [])

    def test_values_are_case_insensitive_deduplicated_and_accept_standard_file_names(self):
        code, stdout, stderr, output = self.run_tracks("sw(ba) 온라인", "PM_1차수_온라인", "AI(언어)_1차수.", "AI(언어)_1차수")
        self.assertEqual((code, stderr), (0, ""))
        summary = read_json(output / convert.SUMMARY_NAME)
        self.assertEqual([item["label"] for item in summary["sittings"]], ["SW(BA) 온라인", "PM 온라인", "AI(언어)"])
        self.assertEqual(summary["failures"], [])

    def test_keyed_batches_write_the_year_round_field_key_into_every_file_and_the_scorer_accepts_it(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        output = Path(scratch.name) / "출력"
        code, stdout, stderr = run_main("--input-dir", shared_input()["input"], "--output", output, "--vibe-tracks", VIBE_TRACKS,
                                        "--track", "PM 온라인", "--track", "SW(WEB) 2차수", "--keyed-batches", "--verify")
        self.assertEqual((code, stderr), (0, ""), tail(stdout))
        expected = {"PM_온라인": "{}-1-PM_ON".format(YEAR), "SW_WEB_2차수": "{}-2-SW_WEB".format(YEAR)}
        self.assertEqual(subfolders(output), sorted(expected))
        for folder, key in expected.items():
            for name in SITTING_FILES:
                meta = {row[0]: row[1] for row in sheet_rows(output / folder / name)["Meta"]}
                self.assertEqual(meta["batch_key"], key, "{}/{}".format(folder, name))
            word = Document(output / folder / "03_해설지_{}.docx".format(folder))
            self.assertIn("batch_key: " + key, [paragraph.text for paragraph in word.paragraphs])

    def test_without_the_option_the_old_year_round_key_is_kept(self):
        code, stdout, stderr, output = self.run_tracks("PM 온라인")
        self.assertEqual((code, stderr), (0, ""))
        meta = {row[0]: row[1] for row in sheet_rows(output / "PM_온라인" / "01_응시자.xlsx")["Meta"]}
        self.assertEqual(meta["batch_key"], "{}-1".format(YEAR))

    def test_values_that_cannot_be_converted_are_refused_before_anything_is_written(self):
        cases = (("SW(SE)", "표준 분야·차수 이름이 아닙니다"), ("ERP", "표준 분야·차수 이름이 아닙니다"))
        for value, expected in cases:
            code, stdout, stderr, output = self.run_tracks(value)
            self.assertEqual(code, 2, value)
            self.assertIn("--track 「{}」".format(value), stderr, value)
            self.assertIn(expected, stderr, value)
            self.assertFalse(output.exists(), value)


class PartialAndBrokenInputTests(unittest.TestCase):
    """입력이 일부만 있거나 파일이 빠졌거나 이름이 틀렸을 때: 어느 차수가 왜 안 됐는지 알리고, 되는 차수는 변환한다."""

    def setUp(self):
        self.root, self.input = copy_of_shared_input(self)
        self.output = self.root / "출력"

    def convert(self, *extra):
        code, stdout, stderr = run_main("--input-dir", self.input, "--output", self.output, "--vibe-tracks", VIBE_TRACKS, *extra)
        summary = read_json(self.output / convert.SUMMARY_NAME) if (self.output / convert.SUMMARY_NAME).exists() else None
        return code, stdout, stderr, summary

    def test_sittings_without_result_files_are_skipped_and_listed_not_failed(self):
        keep = {"SW(WEB)_1차수", "PM_1차수", "DE_1차수"}
        for base in std.KNOWN_BASES:
            if base not in keep:
                for kind in std.MONITO_KINDS:
                    monito_file(self.input, base, kind).unlink(missing_ok=True)
        code, stdout, stderr, summary = self.convert()
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual([item["label"] for item in summary["sittings"]], ["SW(WEB)", "PM", "DE"])
        self.assertEqual(summary["withoutFiles"], [label for label in std.SITTINGS if label not in ("SW(WEB)", "PM", "DE")])
        self.assertEqual(summary["failures"], [])
        skipped = len(std.SITTINGS) - 3
        self.assertIn("[안내] 입력 폴더에 결과 파일이 없는 표준 이름 {}개는 건너뛰었다".format(skipped), stdout)
        self.assertIn("[요약] 변환 3개, 실패 0개, 결과 파일이 없어 건너뛴 표준 이름 {}개".format(skipped), stdout)

    def test_one_sittings_missing_file_does_not_stop_the_others(self):
        monito_file(self.input, "ERP(MM)_1차수", "links").unlink()
        code, stdout, stderr, summary = self.convert("--track", "ERP(MM)_1차수", "--track", "ERP(SD)_1차수")
        self.assertEqual(code, 1)
        self.assertIn("[실패] ERP(MM): ", stderr)
        self.assertIn("2026 기술인증제 ERP(MM)_1차수_result_links", stderr)
        self.assertIn("[실패] 변환하지 못한 차수 1개(ERP(MM)). 나머지 1개는 변환했다", stderr)
        self.assertIn("[완료] ERP(SD)", stdout)
        self.assertEqual([item["label"] for item in summary["sittings"]], ["ERP(SD)"])
        self.assertEqual([item["label"] for item in summary["failures"]], ["ERP(MM)"])
        self.assertIn("result_links", summary["failures"][0]["message"])
        self.assertEqual(sorted(path.name for path in (self.output / "ERP_SD").iterdir()), sorted(SITTING_FILES + ["03_해설지_ERP_SD.docx"]))
        self.assertFalse((self.output / "ERP_MM").exists())
        self.assertFalse((self.output / "ERP_MM_변환보고.json").exists())

    def test_no_result_file_at_all_is_a_failure_and_the_out_of_rule_files_are_still_listed(self):
        shutil.rmtree(self.input / gen.MONITO_FOLDER)
        code, stdout, stderr, summary = self.convert()
        self.assertEqual(code, 1)
        self.assertIn("[실패] 변환할 Monito 결과 파일이 없습니다", stderr)
        self.assertIn("[경고] 표준 이름에 맞지 않아 쓰지 않은 엑셀·Word 파일", stdout)
        self.assertEqual(summary["sittings"], [])
        self.assertEqual([item["label"] for item in summary["failures"]], [""])
        self.assertEqual(sorted(path.name for path in self.output.iterdir()), [convert.SUMMARY_NAME])

    def test_field_without_any_result_file_is_a_failure_when_asked_for_by_name(self):
        for base in [sitting.base for sitting in std.SITTINGS_OF_FIELD["PM"]]:
            for kind in std.MONITO_KINDS:
                monito_file(self.input, base, kind).unlink()
        code, stdout, stderr, summary = self.convert("--track", "PM")
        self.assertEqual(code, 1)
        self.assertIn("[실패] PM: 입력 폴더에서 이 분야의 Monito 결과 파일을 찾지 못했습니다", stderr)
        self.assertEqual(summary["sittings"], [])
        self.assertEqual(sorted(path.name for path in self.output.iterdir()), [convert.SUMMARY_NAME])

    def test_misnamed_files_are_listed_and_fixing_the_name_makes_them_convert(self):
        renamed = []
        for kind in std.MONITO_KINDS:
            standard = monito_file(self.input, "DS_온라인", kind)
            wrong = standard.with_name(standard.name.replace("DS_온라인", "DS 온라인"))
            standard.rename(wrong)
            renamed.append((standard, wrong))
        code, stdout, stderr, summary = self.convert("--track", "DS 온라인")
        self.assertEqual(code, 1)
        self.assertIn("[실패] DS 온라인: ", stderr)
        listed = {item["file"]: item["reason"] for item in summary["outOfRuleFiles"]}
        for _standard, wrong in renamed:
            self.assertIn("「DS_온라인」", listed[wrong.name])
        for standard, wrong in renamed:
            wrong.rename(standard)
        code, stdout, stderr, summary = self.convert("--track", "DS 온라인")
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual([item["label"] for item in summary["sittings"]], ["DS 온라인"])
        self.assertEqual(summary["failures"], [])
        listed = {item["file"] for item in summary["outOfRuleFiles"]}
        for _standard, wrong in renamed:
            self.assertNotIn(wrong.name, listed)


class SupersededFileTests(unittest.TestCase):
    def test_the_newest_date_in_the_name_wins_and_the_older_copy_is_reported(self):
        root, folder = copy_of_shared_input(self)
        original = monito_file(folder, "PM_1차수", "quiz")
        newer = original.with_name(original.stem + "_261020.xlsx")
        older = original.with_name(original.stem + "_261001.xlsx")
        original.rename(newer)
        # 오래된 쪽은 다른 분야의 문항별 결과라 잘못 읽으면 변환이 실패한다
        shutil.copyfile(monito_file(folder, "DS_1차수", "quiz"), older)
        code, stdout, stderr = run_main("--input-dir", folder, "--output", root / "출력", "--track", "PM_1차수", "--vibe-tracks", VIBE_TRACKS)
        self.assertEqual((code, stderr), (0, ""))
        summary = read_json(root / "출력" / convert.SUMMARY_NAME)
        self.assertEqual([item["label"] for item in summary["sittings"]], ["PM"])
        self.assertEqual(summary["sittings"][0]["participants"], shared_input()["manifest"]["sittings"][5]["participants"])
        self.assertEqual([item["file"] for item in summary["supersededFiles"]], [older.name])
        self.assertIn(newer.name, summary["supersededFiles"][0]["reason"])
        self.assertEqual(read_json(root / "출력" / "PM_변환보고.json")["files"]["quiz"], newer.name)
        self.assertIn("[안내] 같은 종류의 파일이 여러 개여서 날짜가 더 오래된 쪽은 쓰지 않았다 1개", stdout)
        self.assertIn("  - {}: ".format(older.name), stdout)


class PatchedFailureTests(unittest.TestCase):
    """한 차수가 쓰기 · 채점 확인에서 실패해도 다른 차수는 변환한다. 실패는 파일 이름만 알리고 셀 값은 --debug에서만 보인다."""

    def run_tracks(self, *extra):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        output = Path(scratch.name) / "출력"
        code, stdout, stderr = run_main("--input-dir", shared_input()["input"], "--output", output, "--vibe-tracks", VIBE_TRACKS, *extra)
        return code, stdout, stderr, output

    def test_a_write_failure_in_one_sitting_leaves_the_others_converted(self):
        real_write = convert.write_track

        def write_track(output, track, built, keyed=False):
            if track == "PM":
                raise PermissionError(13, "Permission denied", str(Path(output) / "PM" / "01_응시자.xlsx"))
            return real_write(output, track, built, keyed)

        with mock.patch.object(convert, "write_track", write_track):
            code, stdout, stderr, output = self.run_tracks("--track", "PM_1차수", "--track", "PM_1차수_온라인", "--track", "DA")
        self.assertEqual(code, 1)
        self.assertIn("[실패] PM: 출력 파일을 쓰지 못했습니다 (Permission denied: 01_응시자.xlsx)", stderr)
        self.assertIn("[실패] 변환하지 못한 차수 1개(PM). 나머지 2개는 변환했다", stderr)
        summary = read_json(output / convert.SUMMARY_NAME)
        self.assertEqual([item["label"] for item in summary["sittings"]], ["PM 온라인", "DA"])
        self.assertEqual([item["label"] for item in summary["failures"]], ["PM"])
        self.assertFalse((output / "PM_변환보고.json").exists())

    def test_the_processor_rejecting_one_sitting_is_a_failure_of_that_sitting_only(self):
        real_verify = convert.verify
        processing = convert.load_processing()

        def verify(directory, batch_key):
            if Path(directory).name == "DA":
                raise processing.InputError("TEST_CODE", "비밀-셀값")
            return real_verify(directory, batch_key)

        with mock.patch.object(convert, "verify", verify):
            code, stdout, stderr, output = self.run_tracks("--track", "DA", "--track", "DE_1차수", "--verify")
            self.assertEqual(code, 1)
            self.assertIn("[실패] DA: 변환한 파일을 채점 스크립트가 받지 않습니다 (TEST_CODE).", stderr)
            self.assertNotIn("비밀-셀값", stderr + stdout)
            self.assertIn("[완료] DE", stdout)
            summary = read_json(output / convert.SUMMARY_NAME)
            self.assertEqual([item["label"] for item in summary["sittings"]], ["DE"])
            self.assertEqual([item["label"] for item in summary["failures"]], ["DA"])
            self.assertNotIn("비밀-셀값", json.dumps(summary, ensure_ascii=False))
            self.assertTrue((output / "DA").is_dir())
            self.assertEqual(read_json(output / "DA_변환보고.json")["verify"], {"error": "TEST_CODE"})
            code, stdout, stderr, output = self.run_tracks("--track", "DA", "--verify", "--debug")
            self.assertEqual(code, 1)
            self.assertIn("비밀-셀값", stderr)


class OverLimitTests(unittest.TestCase):
    """검토 대상 100명 상한(채점 스크립트 REVIEW_LIMIT). 한 차수에서 총점 불일치가 100명을 넘으면 채점 쪽이 그 묶음을 보류한다.
    변환기는 막지 않고 그대로 넘기고, 검토 대상 수를 센 값이 상한을 넘는지 채점 스크립트로 확인한다."""

    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        root = Path(scratch.name)
        printed, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(errors):
            code = gen.main(["--output", str(root / "입력"), "--participants", "1", "--over-limit", "--manifest", str(root / "manifest.json")])
        if code != 0:
            raise AssertionError("상한을 넘는 모의 자료를 만들지 못했다: " + tail(errors.getvalue()))
        cls.manifest = read_json(root / "manifest.json")
        cls.item = next(item for item in cls.manifest["sittings"] if item["label"] == gen.OVER_LIMIT_SITTING)
        cls.output = root / "출력"
        cls.code, cls.stdout, cls.stderr = run_main("--input-dir", root / "입력", "--output", cls.output, "--track", "SW(WEB)_1차수", "--vibe-tracks", VIBE_TRACKS, "--verify")
        if cls.code != 0 or cls.stderr:
            raise AssertionError("변환이 끝나지 않았다 (종료 코드 {})\n{}\n{}".format(cls.code, tail(cls.stderr), tail(cls.stdout)))
        cls.report = read_json(cls.output / "SW_WEB_변환보고.json")

    def test_the_generated_sitting_is_over_the_limit(self):
        self.assertEqual(self.manifest["overLimit"], True)
        self.assertEqual(self.item["participants"], gen.OVER_LIMIT_PARTICIPANTS)
        self.assertGreater(self.item["totalMismatches"], process.REVIEW_LIMIT)

    def test_converter_passes_every_participant_through(self):
        self.assertEqual(self.report["participants"], gen.OVER_LIMIT_PARTICIPANTS)
        verify = self.report["verify"]
        self.assertEqual(verify["candidates"], gen.OVER_LIMIT_PARTICIPANTS)
        self.assertEqual(verify["reviewReasons"]["TOTAL_SCORE_MISMATCH"], self.item["totalMismatches"])
        validation = verify["validation"]
        self.assertEqual((validation["employeeUnmatched"], validation["questionUnmatched"], validation["rowCountsMatch"]), (0, 0, True))
        self.assertFalse(validation["totalsMatch"])

    def test_review_targets_pass_the_limit_only_by_the_python_reasons(self):
        result = process.process(self.output / "SW_WEB", "{}-1".format(YEAR), "over-limit-test")
        targets = validate_diagnostics.review_targets(result, [])
        self.assertGreater(len(targets), process.REVIEW_LIMIT)
        # 바이브 대상이거나 자격증 가점이 있다는 이유만으로는 검토 대상이 되지 않는다
        self.assertLess(len(targets), len(result["candidates"]))


class NotAppliedSeamTests(unittest.TestCase):
    """통합(C7 ↔ G7): 변환기가 NotApplied 시트에 쓴 신청 X인 사람을 채점 스크립트가 미응시자(NOT_APPLIED)로 읽는지 끝까지 본다.
    쓰는 쪽(변환기)과 읽는 쪽(채점 스크립트)은 따로 만들어져 합친 뒤에만 맞물린다.
    표준 모의 자료 한 벌(24차수)에 --include-not-applied를 더해 생성 → 변환 → 채점 스크립트를 돌린다."""

    SEAM_WARNINGS = {"NOT_APPLIED_UNREGISTERED", "NOT_APPLIED_OVERLAP"}

    @classmethod
    def setUpClass(cls):
        scratch = tempfile.TemporaryDirectory()
        cls.addClassCleanup(scratch.cleanup)
        root = Path(scratch.name)
        printed, errors = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(errors):
            code = gen.main(["--output", str(root / "입력"), "--include-not-applied", "--manifest", str(root / "manifest.json")])
        if code != 0:
            raise AssertionError("신청 X를 더한 모의 자료를 만들지 못했다: " + tail(errors.getvalue()))
        cls.output = root / "출력"
        code, stdout, stderr = run_main("--input-dir", root / "입력", "--output", cls.output, "--vibe-tracks", VIBE_TRACKS)
        if code != 0 or stderr:
            raise AssertionError("변환이 끝나지 않았다 (종료 코드 {})\n{}\n{}".format(code, tail(stderr), tail(stdout)))
        cls.summary = read_json(cls.output / convert.SUMMARY_NAME)
        cls.results = {item["label"]: process.process(cls.output / item["slug"], "{}-{}".format(YEAR, item["round"]), "not-applied-seam-test")
                       for item in cls.summary["sittings"]}

    def not_applied_rows(self, item):
        # 신청 X가 없는 차수는 변환기가 시트를 만들지 않는다
        return sheet_rows(self.output / item["slug"] / "05_신청정보_과거성적.xlsx").get(convert.NOT_APPLIED_SHEET, [])

    def not_taken(self, label, reason):
        return [person for person in self.results[label].get("notTaken", []) if person["reason"] == reason]

    def test_every_sheet_row_is_read_as_a_not_applied_person_with_the_same_cells(self):
        sheet_total = python_total = 0
        for item in self.summary["sittings"]:
            label = item["label"]
            rows = self.not_applied_rows(item)
            read = {person["email"]: person for person in self.not_taken(label, "NOT_APPLIED")}
            if not rows:
                self.assertEqual({}, read, label)
                continue
            self.assertEqual(list(convert.NOT_APPLIED_COLUMNS), rows[0], label)
            self.assertEqual(len(rows) - 1, len(read), label)
            for row in rows[1:]:
                cells = ["" if cell is None else str(cell).strip() for cell in row]
                self.assertIn(cells[0].lower(), read, label)
                person = read[cells[0].lower()]
                self.assertEqual(cells[1:], [person["name"], person["dept"], person["rank"], person["track"], person["leader"]], label)
            sheet_total += len(rows) - 1
            python_total += len(read)
        self.assertGreater(sheet_total, 0, "신청 X를 더한 모의 자료인데 NotApplied 시트가 모두 비어 있다")
        self.assertEqual(sheet_total, python_total)

    def test_the_converters_not_taken_count_is_the_scoring_scripts_no_result_count(self):
        converter_total = python_total = 0
        for item in self.summary["sittings"]:
            label = item["label"]
            no_result = self.not_taken(label, "NO_RESULT")
            self.assertEqual(item["notTaken"], len(no_result), label)
            warned = [warning["count"] for warning in self.results[label].get("warnings", []) if warning["code"] == "APPLICANT_WITHOUT_RESULT"]
            self.assertEqual([len(no_result)] if no_result else [], warned, label)
            converter_total += item["notTaken"]
            python_total += len(no_result)
        self.assertGreater(converter_total, 0, "응시하지 않은 신청자가 한 명도 없어 시험이 비어 있다")
        self.assertEqual(converter_total, python_total)

    def test_the_scoring_script_finds_nothing_wrong_with_the_not_applied_sheets(self):
        for label, result in self.results.items():
            codes = {warning["code"] for warning in result.get("warnings", [])}
            self.assertEqual(set(), codes & self.SEAM_WARNINGS, label)


class SmallHelperTests(unittest.TestCase):
    def test_sitting_order_matches_the_standard_names(self):
        self.assertEqual(len(convert.SITTING_ORDER), len(std.ALL_SITTINGS))
        self.assertEqual(list(std.SITTINGS), sorted(std.SITTINGS, key=lambda label: convert.SITTING_ORDER[label]))
        self.assertEqual(list(std.ALL_SITTINGS), sorted(std.ALL_SITTINGS, key=lambda label: convert.SITTING_ORDER[label]))

    def test_subject_particle_follows_how_the_digit_is_read(self):
        self.assertEqual({number: convert.subject_particle(number) for number in range(1, 10)},
                         {1: "이", 2: "가", 3: "이", 4: "가", 5: "가", 6: "이", 7: "이", 8: "이", 9: "가"})


if __name__ == "__main__":
    unittest.main()
