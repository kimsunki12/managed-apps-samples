"""원본 변환 단계(convert_sources.py)를 스킬 묶음 그대로 풀어 시험한다. 모의 원본만 쓴다(개인정보 없음)."""
import ast
import base64
import contextlib
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path
from zipfile import ZipFile

sys.dont_write_bytecode = True

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SKILL = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing"
sys.path.insert(0, str(BACKEND))

import generate_standard_mock_inputs as gen  # noqa: E402
import package_skill  # noqa: E402

KEY = "2026-1-PM"
CRITERIA = "DEMO-NOT-CUSTOMER-APPROVED-v1"
_shared = {}


def shared():
    """모의 원본과 스킬 묶음을 한 번만 만들고, 묶음을 풀어 둔 폴더(= 스킬 샌드박스와 같은 평평한 scripts)를 쓴다."""
    if "root" not in _shared:
        scratch = tempfile.TemporaryDirectory()
        root = Path(scratch.name)
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            if gen.main(["--output", str(root / "입력"), "--manifest", str(root / "manifest.json")]) != 0:
                scratch.cleanup()
                raise AssertionError("모의 원본을 만들지 못했다")
        criteria = next((root / "입력").rglob("*기술인증제 및 기준 정보 통합파일*.xlsx"))
        package_skill.package(root / "skill.zip", criteria)
        with ZipFile(root / "skill.zip") as archive:
            archive.extractall(root / "skill")
        _shared.update(scratch=scratch, root=root, input=root / "입력", scripts=root / "skill" / "contoso-processing" / "scripts")
    return _shared


def tearDownModule():
    scratch = _shared.pop("scratch", None)
    _shared.clear()
    if scratch is not None:
        scratch.cleanup()


def pm_files(folder, with_criteria=True, with_results=True):
    found = []
    for path in sorted(folder.rglob("*.xlsx")) + sorted(folder.rglob("*.docx")):
        name = path.name
        if "99_표준이름_밖" in path.parts or name.startswith("~$"):
            continue
        shared_file = any(word in name for word in ("인사기본사항", "핵심스킬 정의", "핵심스킬매핑"))
        criteria = "기준 정보 통합파일" in name
        pm_sitting = ("PM_1차수" in name and "온라인" not in name) or name.startswith("CONTOSO_PM_Set01")
        if (shared_file or pm_sitting or (criteria and with_criteria)) and (with_results or "_results_" not in name):
            found.append(path)
    return found


class ConvertSourcesTests(unittest.TestCase):
    def setUp(self):
        self.state = shared()
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.work = Path(scratch.name)

    def tool_outputs(self, paths, tamper=None):
        tools = self.work / "tools"
        tools.mkdir(exist_ok=True)
        files, mapping = [], []
        for index, path in enumerate(paths):
            data = path.read_bytes()
            output = tools / f"out{index}.json"
            output.write_text(json.dumps({"isError": False, "structuredContent": {
                "statusCode": 200, "sizeBytes": len(data) + (1 if tamper == path.name else 0), "blobName": path.name,
                "base64Content": base64.b64encode(data).decode()}}), encoding="utf-8")
            files.append({"fileName": path.name, "size": len(data)})
            mapping.append({"fileName": path.name, "toolOutputPath": str(output.resolve()), "size": len(data)})
        (self.work / "raw-files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
        (self.work / "tool-outputs.json").write_text(json.dumps(mapping, ensure_ascii=False), encoding="utf-8")

    def bundle_outputs(self, paths, parts=1, padding=0, compress=False, drop=None, extra=None):
        """앱이 만드는 것과 같은 전송 묶음(STORED zip)을 조각으로 나눠 도구 출력 JSON 파일로 저장하고 매핑을 쓴다."""
        from zipfile import ZIP_DEFLATED, ZIP_STORED
        tools = self.work / "tools"
        tools.mkdir(exist_ok=True)
        files, buffer = [], io.BytesIO()
        with ZipFile(buffer, "w", ZIP_DEFLATED if compress else ZIP_STORED) as archive:
            for path in paths:
                data = path.read_bytes()
                files.append({"fileName": path.name, "size": len(data), "sha256": hashlib.sha256(data).hexdigest()})
                if path.name != drop:
                    archive.writestr(path.name, data)
            if extra:
                archive.writestr(extra, b"x")
            if padding:
                archive.writestr("_contoso_padding.bin", bytes(padding))
        blob = buffer.getvalue()
        size = -(-len(blob) // parts)
        mapping = []
        for index in range(parts):
            part = blob[index * size:(index + 1) * size]
            name = f"_contoso_sources_{index + 1:04d}.zip.part.bin"
            output = tools / f"part{index + 1}.json"
            output.write_text(json.dumps({"isError": False, "structuredContent": {
                "statusCode": 200, "sizeBytes": len(part), "blobName": name, "base64Content": base64.b64encode(part).decode()}}), encoding="utf-8")
            mapping.append({"fileName": name, "toolOutputPath": str(output.resolve()), "size": len(part)})
        (self.work / "raw-files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
        (self.work / "bundle-outputs.json").write_text(json.dumps(mapping, ensure_ascii=False), encoding="utf-8")
        return mapping

    def convert(self, key=KEY, criteria=CRITERIA, exam_date=None, bundle=False):
        outputs = ["--bundle-outputs", str(self.work / "bundle-outputs.json")] if bundle else ["--tool-outputs", str(self.work / "tool-outputs.json")]
        command = [sys.executable, str(self.state["scripts"] / "convert_sources.py"), "--raw-files", str(self.work / "raw-files.json"),
                   *outputs, "--criteria-version", criteria,
                   "--work-dir", str(self.work / "w"), "--input-dir", str(self.work / "inputs"),
                   "--source-manifest", str(self.work / "source-manifest.json")]
        if key:
            command += ["--batch-key", key]
        if exam_date:
            command += ["--exam-date", exam_date]
        done = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", cwd=self.work, env={**__import__("os").environ, "PYTHONUTF8": "1"})
        body = (done.stdout if done.returncode == 0 else done.stderr).strip().splitlines()
        return done, json.loads(body[-1]) if body else {}

    def assert_failed_cleanly(self, done, report, *codes):
        self.assertEqual(1, done.returncode, done.stderr)
        self.assertEqual("failed", report["status"])
        self.assertIn(report["code"], codes, report)
        self.assertFalse((self.work / "source-manifest.json").exists(), "실패했는데 명세가 남았습니다")
        self.assertFalse((self.work / "inputs").exists(), "실패했는데 채점 입력이 남았습니다")

    def test_raw_files_become_the_standard_inputs_that_scoring_accepts(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert()
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual("converted", report["status"])
        self.assertEqual(KEY, report["batchKey"])
        self.assertGreater(report["participants"], 0)
        names = [item["fileName"] for item in report["files"]]
        self.assertEqual(9, len(names))
        self.assertTrue(all(item["size"] < 10_000_000 for item in report["files"]))
        self.assertTrue(any(name.startswith("03_해설지_") and name.endswith(".docx") for name in names))
        run_id = str(uuid.uuid4())
        scored = subprocess.run([sys.executable, str(self.state["scripts"] / "process_inputs.py"), "--input-dir", str(self.work / "inputs"),
                                 "--source-manifest", str(self.work / "source-manifest.json"), "--batch-key", KEY, "--run-id", run_id,
                                 "--output", str(self.work / "normalized.json"), "--compact-output"],
                                capture_output=True, text=True, encoding="utf-8")
        self.assertEqual(0, scored.returncode, scored.stderr)
        self.assertEqual("awaiting-diagnosis", json.loads(scored.stdout)["status"])

    def test_a_taker_whose_application_is_not_o_still_gets_a_result_and_is_not_on_not_applied(self):
        """J76 (11/9 요청서 D209 · M2): 스킬 변환도 앱처럼 「26년 신청여부」가 O가 아닌(X · 빈 칸) Monito 응시 완료자를 응시자로 넣는다."""
        from openpyxl import load_workbook
        import convert_real_inputs as convert
        import standard_names as std

        source = self.work / "src"
        paths = []
        for path in pm_files(self.state["input"]):
            target = source / path.relative_to(self.state["input"])
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(path, target)
            paths.append(target)
        sitting = std.SITTINGS["PM"]
        quiz = load_workbook(source / gen.MONITO_FOLDER / std.monito_file_name(sitting.base, "quiz", gen.YEAR, gen.MONITO_TAIL), read_only=True)
        try:
            done = [convert.email_of(row[0]) for row in quiz.worksheets[0].iter_rows(min_row=2, values_only=True) if row[1] == "완료"]
        finally:
            quiz.close()
        crossed, blank = done[0], done[1]

        def emails(name, sheet):
            book = load_workbook(self.work / "inputs" / name, read_only=True)
            try:
                return [str(row[0]).lower() for row in book[sheet].iter_rows(min_row=2, values_only=True) if row[0]] if sheet in book.sheetnames else []
            finally:
                book.close()

        self.tool_outputs(paths)
        first, before = self.convert()
        self.assertEqual(0, first.returncode, first.stderr)
        takers_before = emails("01_응시자.xlsx", "Data")
        self.assertIn(crossed, takers_before)
        self.assertIn(blank, takers_before)
        for leftover in ("w", "inputs"):
            shutil.rmtree(self.work / leftover, ignore_errors=True)
        (self.work / "source-manifest.json").unlink(missing_ok=True)

        hr_path = source / gen.BASE_FOLDER / gen.HR_NAME
        book = load_workbook(hr_path)
        sheet = book.worksheets[0]
        headers = [cell.value for cell in sheet[1]]
        columns = {key: headers.index(header) for header, key in gen.HR_LAYOUT}
        for row in sheet.iter_rows(min_row=2):
            email = convert.email_of(row[columns["email"]].value)
            if email in (crossed, blank):
                row[columns["applied"]].value = "X" if email == crossed else None
        book.save(hr_path)
        self.tool_outputs(paths)
        second, after = self.convert()
        self.assertEqual(0, second.returncode, second.stderr)
        self.assertEqual(before["participants"], after["participants"], "응시자 수가 그대로다")
        self.assertEqual(takers_before, emails("01_응시자.xlsx", "Data"), "같은 사람이 응시자(결과지 대상)다")
        not_applied = emails("05_신청정보_과거성적.xlsx", convert.NOT_APPLIED_SHEET)
        self.assertNotIn(crossed, not_applied)
        self.assertNotIn(blank, not_applied)

    def test_bundled_criteria_is_used_when_the_big_criteria_file_is_not_fetched(self):
        self.tool_outputs(pm_files(self.state["input"], with_criteria=False))
        done, report = self.convert()
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertTrue(report["criteriaFromBundle"])

    def test_a_different_criteria_version_stops_before_anything_is_written(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(criteria="OTHER-v9")
        self.assert_failed_cleanly(done, report, "CRITERIA_VERSION_MISMATCH")

    def test_exam_date_that_differs_from_the_round_stops(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(exam_date="2026-01-02")
        self.assert_failed_cleanly(done, report, "EXAM_DATE_MISMATCH")
        self.assertIn("2026-01-02", report["detail"])

    def test_a_missing_result_file_stops_and_names_the_reason(self):
        self.tool_outputs(pm_files(self.state["input"], with_results=False))
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "PLAN_NOT_READY", "CONVERSION_FAILED")
        self.assertTrue(report["detail"])

    def test_a_round_that_has_no_files_is_not_found_or_not_ready(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(key="2026-2-PM")
        self.assert_failed_cleanly(done, report, "PLAN_NOT_READY", "BATCH_KEY_NOT_FOUND", "CONVERSION_FAILED")

    def test_a_size_that_does_not_match_the_tool_output_stops(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths, tamper=paths[0].name)
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_SIZE_MISMATCH")

    def test_a_raw_file_too_big_to_fetch_in_one_call_is_refused_by_name(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths)
        files = json.loads((self.work / "raw-files.json").read_text(encoding="utf-8"))
        files[0]["size"] = 3_000_001
        (self.work / "raw-files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "RAW_FILE_TOO_LARGE")
        self.assertIn(files[0]["fileName"], report["detail"])

    def test_a_file_whose_response_path_is_missing_stops_fast_and_names_it(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths)
        mapping = json.loads((self.work / "tool-outputs.json").read_text(encoding="utf-8"))
        mapping[0]["toolOutputPath"] = None
        mapping[1]["toolOutputPath"] = str(self.work / "없는파일.json")
        (self.work / "tool-outputs.json").write_text(json.dumps(mapping, ensure_ascii=False), encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        self.assertIn(mapping[0]["fileName"], report["detail"])
        self.assertIn(mapping[1]["fileName"], report["detail"])
        self.assertFalse((self.work / "w" / "raw").exists(), "읽기 실패인데 원본 폴더를 만들었습니다")

    def test_files_not_recorded_at_all_stop_as_not_read(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths)
        mapping = json.loads((self.work / "tool-outputs.json").read_text(encoding="utf-8"))
        (self.work / "tool-outputs.json").write_text(json.dumps(mapping[:2], ensure_ascii=False), encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        self.assertIn(mapping[-1]["fileName"], report["detail"])

    def test_missing_or_empty_record_files_stop_as_not_read(self):
        self.tool_outputs(pm_files(self.state["input"]))
        (self.work / "tool-outputs.json").unlink()
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        (self.work / "tool-outputs.json").write_text("[]", encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")

    def test_a_response_that_is_not_a_successful_tool_output_stops_as_not_read(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths)
        mapping = json.loads((self.work / "tool-outputs.json").read_text(encoding="utf-8"))
        Path(mapping[0]["toolOutputPath"]).write_text("읽기 시간이 초과되었습니다", encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        Path(mapping[0]["toolOutputPath"]).write_text(json.dumps({"isError": True, "structuredContent": {"statusCode": 404, "base64Content": ""}}), encoding="utf-8")
        shutil.rmtree(self.work / "w", ignore_errors=True)
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")

    def test_a_hash_that_differs_from_the_request_stops(self):
        paths = pm_files(self.state["input"])
        self.tool_outputs(paths)
        files = json.loads((self.work / "raw-files.json").read_text(encoding="utf-8"))
        files[0]["sha256"] = "0" * 64
        (self.work / "raw-files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "SOURCE_HASH_MISMATCH")

    def test_a_bundle_of_one_part_becomes_the_same_standard_inputs(self):
        self.bundle_outputs(pm_files(self.state["input"]))
        done, report = self.convert(bundle=True)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(KEY, report["batchKey"])
        self.assertGreater(report["participants"], 0)
        self.assertEqual(9, len(report["files"]))

    def test_the_padding_file_is_ignored_and_never_becomes_a_raw_file(self):
        self.bundle_outputs(pm_files(self.state["input"]), padding=400_000)
        done, report = self.convert(bundle=True)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertNotIn("_contoso_padding.bin", report["rawFiles"])
        self.assertFalse((self.work / "w" / "raw" / "_contoso_padding.bin").exists())

    def test_a_bundle_split_in_two_parts_is_joined_in_order(self):
        mapping = self.bundle_outputs(pm_files(self.state["input"]), parts=2)
        self.assertEqual(2, len(mapping))
        done, report = self.convert(bundle=True)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(KEY, report["batchKey"])

    def test_the_pinned_rules_file_travels_in_the_bundle_too(self):
        rules = self.work / "contoso-rules.json"
        rules.write_text('{"rulesVersion": 1}', encoding="utf-8")
        self.bundle_outputs([*pm_files(self.state["input"]), rules])
        done, report = self.convert(bundle=True)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(rules.read_bytes(), (self.work / "inputs" / "contoso-rules.json").read_bytes())

    def test_a_bundle_part_without_a_response_file_stops_at_once_and_names_it(self):
        mapping = self.bundle_outputs(pm_files(self.state["input"]), parts=2)
        mapping[1]["toolOutputPath"] = None
        (self.work / "bundle-outputs.json").write_text(json.dumps(mapping), encoding="utf-8")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        self.assertIn(mapping[1]["fileName"], report["detail"])
        self.assertFalse((self.work / "w" / "raw").exists())

    def test_a_bundle_response_that_is_inline_text_or_an_error_is_not_read(self):
        mapping = self.bundle_outputs(pm_files(self.state["input"]))
        Path(mapping[0]["toolOutputPath"]).write_text("UEsDBBQAAAAAAA...", encoding="utf-8")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        Path(mapping[0]["toolOutputPath"]).write_text(json.dumps({"isError": True, "structuredContent": {"statusCode": 404, "base64Content": ""}}), encoding="utf-8")
        shutil.rmtree(self.work / "w", ignore_errors=True)
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")

    def test_missing_empty_or_unrecorded_bundle_mapping_stops_as_not_read(self):
        self.bundle_outputs(pm_files(self.state["input"]))
        (self.work / "bundle-outputs.json").write_text("[]", encoding="utf-8")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")
        (self.work / "bundle-outputs.json").unlink()
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_READ_FAILED")

    def test_a_bundle_whose_file_set_differs_from_the_request_stops(self):
        paths = pm_files(self.state["input"])
        self.bundle_outputs(paths, drop=paths[0].name)
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "RAW_FILE_SET_MISMATCH")
        shutil.rmtree(self.work / "w", ignore_errors=True)
        self.bundle_outputs(paths, extra="몰래_끼운.xlsx")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "RAW_FILE_SET_MISMATCH")

    def test_a_bundle_file_that_differs_from_the_request_hash_stops(self):
        self.bundle_outputs(pm_files(self.state["input"]))
        files = json.loads((self.work / "raw-files.json").read_text(encoding="utf-8"))
        files[0]["sha256"] = "0" * 64
        (self.work / "raw-files.json").write_text(json.dumps(files, ensure_ascii=False), encoding="utf-8")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "SOURCE_HASH_MISMATCH")

    def test_a_compressed_bundle_is_refused(self):
        self.bundle_outputs(pm_files(self.state["input"]), compress=True)
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "UNSUPPORTED_SOURCE_ARCHIVE")

    def test_a_bundle_part_missing_from_the_middle_stops(self):
        mapping = self.bundle_outputs(pm_files(self.state["input"]), parts=3)
        (self.work / "bundle-outputs.json").write_text(json.dumps([mapping[0], mapping[2]]), encoding="utf-8")
        done, report = self.convert(bundle=True)
        self.assert_failed_cleanly(done, report, "TOOL_OUTPUT_FILE_SET_MISMATCH")

    def test_the_pinned_rules_file_is_passed_through_unchanged(self):
        rules = self.work / "contoso-rules.json"
        rules.write_text('{"rulesVersion": 1}', encoding="utf-8")
        self.tool_outputs([*pm_files(self.state["input"]), rules])
        done, report = self.convert()
        self.assertEqual(0, done.returncode, done.stderr)
        item = next(entry for entry in report["files"] if entry["fileName"] == "contoso-rules.json")
        self.assertEqual(rules.read_bytes(), (self.work / "inputs" / "contoso-rules.json").read_bytes())
        self.assertEqual(rules.stat().st_size, item["size"])

    def test_a_non_office_file_name_is_refused(self):
        self.tool_outputs(pm_files(self.state["input"]))
        files = json.loads((self.work / "raw-files.json").read_text(encoding="utf-8"))
        files[0]["fileName"] = "../evil.exe"
        (self.work / "raw-files.json").write_text(json.dumps(files), encoding="utf-8")
        done, report = self.convert()
        self.assert_failed_cleanly(done, report, "INVALID_RAW_MANIFEST")

    def renamed_pm_files(self, rename):
        folder = self.work / "renamed"
        folder.mkdir(exist_ok=True)
        paths = []
        for path in pm_files(self.state["input"]):
            target = folder / rename(path.name)
            shutil.copyfile(path, target)
            paths.append(target)
        return paths

    def test_the_round_key_is_worked_out_from_the_files_when_none_is_given(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(key=None)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(KEY, report["batchKey"])
        self.assertTrue(report["keyDerived"])
        self.assertRegex(report["examDate"], r"^\d{4}-\d{2}-\d{2}$")

    def test_a_given_key_is_cross_checked_and_not_reported_as_derived(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert()
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertFalse(report["keyDerived"])

    def test_a_key_from_another_year_than_the_file_names_stops(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(key="2027-1-PM")
        self.assert_failed_cleanly(done, report, "BATCH_KEY_YEAR_MISMATCH")
        self.assertIn("2026", report["detail"])

    def test_a_key_the_files_do_not_hold_lists_the_recognized_ones(self):
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(key="2026-1-ZZ")
        self.assert_failed_cleanly(done, report, "BATCH_KEY_NOT_FOUND")
        self.assertIn(KEY, report["detail"])

    def test_files_without_a_year_in_the_name_stop_with_a_reason(self):
        self.tool_outputs(self.renamed_pm_files(lambda name: name.replace("2026 기술인증제 ", "기술인증제 ")))
        done, report = self.convert(key=None)
        self.assert_failed_cleanly(done, report, "YEAR_NOT_FOUND")

    def test_two_different_years_in_the_file_names_stop(self):
        paths = self.renamed_pm_files(lambda name: name)
        extra = next(path for path in paths if path.name.startswith("2026 기술인증제 "))
        other = extra.with_name(extra.name.replace("2026 기술인증제 ", "2027 기술인증제 ", 1))
        shutil.copyfile(extra, other)
        self.tool_outputs([*paths, other])
        done, report = self.convert(key=None)
        self.assert_failed_cleanly(done, report, "YEAR_AMBIGUOUS")
        self.assertIn("2027", report["detail"])

    def test_a_file_name_year_that_differs_from_the_exam_date_year_never_converts(self):
        self.tool_outputs(self.renamed_pm_files(lambda name: name.replace("2026 기술인증제 ", "2027 기술인증제 ")))
        done, report = self.convert(key=None)
        self.assert_failed_cleanly(done, report, "EXAM_DATE_YEAR_MISMATCH", "CONVERSION_FAILED", "PLAN_NOT_READY")


    def bundle_core_skills(self):
        core = next(path for path in pm_files(self.state["input"]) if "핵심스킬 정의" in path.name)
        criteria = next(self.state["input"].rglob("*기술인증제 및 기준 정보 통합파일*.xlsx"))
        package_skill.package(self.work / "skill2.zip", criteria, core)
        with ZipFile(self.work / "skill2.zip") as archive:
            archive.extractall(self.work / "skill2")
        self.state = {**self.state, "scripts": self.work / "skill2" / "contoso-processing" / "scripts"}
        return core

    def test_bundled_core_skills_are_used_only_when_the_raw_files_have_none(self):
        core = self.bundle_core_skills()
        self.assertTrue((self.state["scripts"] / "core_skills_fallback.xlsx").is_file())
        self.tool_outputs([path for path in pm_files(self.state["input"]) if path != core])
        done, report = self.convert(key=None)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertTrue(report["coreSkillsFromBundle"])
        self.assertEqual(KEY, report["batchKey"])

    def test_a_core_skills_file_in_the_raw_files_wins_over_the_bundled_copy(self):
        self.bundle_core_skills()
        self.tool_outputs(pm_files(self.state["input"]))
        done, report = self.convert(key=None)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertFalse(report["coreSkillsFromBundle"])

    def test_a_core_skills_file_named_without_the_space_still_wins_over_the_bundled_copy(self):
        # Contoso 12/2 실제 정의 파일 이름은 「핵심스킬」과 「정의」 사이에 띄어쓰기가 없다 (J113)
        self.bundle_core_skills()
        real = "핵심스킬정의_261026_최종_1202.xlsx"
        paths = self.renamed_pm_files(lambda name: real if "핵심스킬 정의" in name else name)
        self.assertIn(real, {path.name for path in paths})
        self.tool_outputs(paths)
        done, report = self.convert(key=None)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertFalse(report["coreSkillsFromBundle"])

    def test_without_a_bundled_copy_the_flag_is_false(self):
        core = next(path for path in pm_files(self.state["input"]) if "핵심스킬 정의" in path.name)
        self.tool_outputs([path for path in pm_files(self.state["input"]) if path != core])
        done, report = self.convert()
        if done.returncode == 0:
            self.assertFalse(report["coreSkillsFromBundle"])

    def test_packaging_a_missing_core_skills_file_fails_before_writing_anything(self):
        with self.assertRaises(FileNotFoundError):
            package_skill.package(self.work / "none.zip", None, self.work / "없는파일.xlsx")
        self.assertFalse((self.work / "none.zip").exists())

class SkillPackageTests(unittest.TestCase):
    def test_the_package_holds_the_converter_and_everything_it_imports_next_to_the_scoring_script(self):
        names = {path.name for path in shared()["scripts"].iterdir()}
        for needed in (*package_skill.CONVERTER_MODULES, "convert_sources.py", "process_inputs.py", "core_skill_definitions.py", "criteria_fallback.xlsx"):
            self.assertIn(needed, names)

    def test_converter_runs_from_the_flat_skill_folder_not_the_repository_layout(self):
        probe = ("import sys; sys.path.insert(0, sys.argv[1]); import convert_real_inputs as c; print(c.SCRIPTS == __import__('pathlib').Path(sys.argv[1]).resolve())")
        done = subprocess.run([sys.executable, "-c", probe, str(shared()["scripts"])], capture_output=True, text=True, encoding="utf-8")
        self.assertEqual("True", done.stdout.strip(), done.stderr)

    def test_the_new_script_keeps_python_39_syntax(self):
        source = (SKILL / "scripts" / "convert_sources.py").read_text(encoding="utf-8")
        ast.parse(source, feature_version=(3, 9))

    def test_the_bundled_criteria_copy_is_small_and_has_only_the_sheet_the_converter_reads(self):
        from openpyxl import load_workbook
        path = shared()["scripts"] / "criteria_fallback.xlsx"
        book = load_workbook(path, read_only=True)
        try:
            self.assertEqual([package_skill.CRITERIA_SHEET], book.sheetnames)
        finally:
            book.close()
        self.assertLess(path.stat().st_size, 1_000_000)


if __name__ == "__main__":
    unittest.main()
