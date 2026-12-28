"""결과 조각 나누기·합치기(result_chunks.py)를 31명 규모(약 488KB)로 시험한다. 합성 데이터만 쓴다(개인정보 없음)."""
import ast
import hashlib
import json
import subprocess
import sys
import tempfile
import unittest
import uuid
from pathlib import Path

sys.dont_write_bytecode = True

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(BACKEND))

import result_chunks as rc  # noqa: E402
from process_inputs import InputError  # noqa: E402

KEY = "2026-1-PM"
RUN = str(uuid.uuid4())


def candidate(index):
    return {
        "employeeId": f"P{index:016x}", "certBonus": 5 if index == 2 else 0, "isVibeTrack": index == 1,
        "review": {"required": index == 0, "reasons": ["문장 길이 확인"] if index == 0 else []},
        "skills": [{"name": f"핵심스킬 {n:03d} — 클라우드 · 데이터 분석", "rate": 0.5 + (n % 7) / 20, "memo": "가나다라마바사" * 4}
                   for n in range(95)],
    }


def synthetic(people=31):
    normalized = {"schemaVersion": "contoso-processing-v1", "runId": RUN, "batchKey": KEY,
                  "candidates": [candidate(index) for index in range(people)]}
    diagnostics = [{"employeeId": f"P{index:016x}", "summary": "진단 문장입니다. " * 60, "sentences": ["가" * 80] * 20}
                   for index in range(people)]
    return normalized, diagnostics


class ResultChunkTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.work = Path(scratch.name)
        normalized, diagnostics = synthetic()
        self.normalized_path = self.work / "normalized.json"
        self.diagnostics_path = self.work / "diagnostics.json"
        self.normalized_path.write_text(json.dumps(normalized, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        self.diagnostics_path.write_text(json.dumps(diagnostics, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        self.out = self.work / "chunks"

    def do_split(self, **options):
        return rc.split(self.normalized_path, self.diagnostics_path, RUN, KEY, self.out, **options)

    def mapping(self, manifest, folder=None, overrides=None):
        folder = folder or self.out
        items = [{"fileName": part["name"], "path": str((folder / part["name"]).resolve())}
                 for kind in rc.KINDS for part in manifest["files"][kind]["parts"]]
        return items

    def test_the_sample_is_about_the_31_person_size_that_failed_in_run_26(self):
        self.assertGreater(self.normalized_path.stat().st_size, 400_000)
        self.assertGreater(self.diagnostics_path.stat().st_size, 60_000)

    def test_split_then_merge_gives_back_the_exact_original_files(self):
        manifest = self.do_split()
        self.assertTrue(all(part["size"] <= 60_000 for kind in rc.KINDS for part in manifest["files"][kind]["parts"]))
        self.assertGreaterEqual(len(manifest["files"]["normalized"]["parts"]), 8)
        self.assertEqual(31, manifest["summary"]["candidateCount"])
        self.assertEqual(3, manifest["summary"]["reviewTargetCount"])
        merged = rc.merge(manifest, self.mapping(manifest), RUN, KEY)
        self.assertEqual(self.normalized_path.read_text(encoding="utf-8"), merged["normalized"])
        self.assertEqual(self.diagnostics_path.read_text(encoding="utf-8"), merged["diagnostics"])
        on_disk = sorted(path.name for path in self.out.iterdir())
        self.assertIn(rc.MANIFEST_NAME, on_disk)
        self.assertTrue(all(name == rc.MANIFEST_NAME or name.endswith(".txt") for name in on_disk))

    def test_multibyte_text_is_never_cut_inside_a_character(self):
        text = "한글🙂" * 3000
        for size in (4096, 5000, 6001):
            pieces = rc.split_text(text, size)
            self.assertEqual(text, "".join(pieces))
            self.assertTrue(all(len(piece.encode("utf-8")) <= size for piece in pieces))
        self.assertEqual(["가나다"], rc.split_text("가나다", 4096))

    def test_a_changed_chunk_is_rejected(self):
        manifest = self.do_split()
        target = self.out / manifest["files"]["normalized"]["parts"][3]["name"]
        data = target.read_text(encoding="utf-8")
        target.write_text(data[:-1] + ("0" if data[-1] != "0" else "1"), encoding="utf-8")
        with self.assertRaises(InputError) as caught:
            rc.merge(manifest, self.mapping(manifest), RUN, KEY)
        self.assertEqual("CHUNK_HASH_MISMATCH", caught.exception.code)

    def test_a_missing_or_extra_or_duplicate_chunk_is_rejected(self):
        manifest = self.do_split()
        items = self.mapping(manifest)
        with self.assertRaises(InputError) as caught:
            rc.merge(manifest, items[:-1], RUN, KEY)
        self.assertEqual("CHUNK_SET_MISMATCH", caught.exception.code)
        with self.assertRaises(InputError) as caught:
            rc.merge(manifest, items + [{"fileName": "normalized.part0099.txt", "path": items[0]["path"]}], RUN, KEY)
        self.assertEqual("CHUNK_SET_MISMATCH", caught.exception.code)
        with self.assertRaises(InputError) as caught:
            rc.merge(manifest, items + [items[0]], RUN, KEY)
        self.assertEqual("DUPLICATE_CHUNK", caught.exception.code)

    def test_swapped_chunks_with_the_right_names_fail_the_checksum(self):
        manifest = self.do_split()
        names = [part["name"] for part in manifest["files"]["normalized"]["parts"]]
        first, second = self.out / names[0], self.out / names[1]
        a, b = first.read_bytes(), second.read_bytes()
        first.write_bytes(b)
        second.write_bytes(a)
        with self.assertRaises(InputError):
            rc.merge(manifest, self.mapping(manifest), RUN, KEY)

    def test_another_run_or_batch_is_rejected(self):
        manifest = self.do_split()
        for run_id, key, code in ((str(uuid.uuid4()), KEY, "CHUNK_IDENTITY_MISMATCH"), (RUN, "2026-2-PM", "CHUNK_IDENTITY_MISMATCH")):
            with self.assertRaises(InputError) as caught:
                rc.merge(manifest, self.mapping(manifest), run_id, key)
            self.assertEqual(code, caught.exception.code)

    def test_a_manifest_that_was_edited_is_rejected(self):
        manifest = self.do_split()
        manifest["files"]["normalized"]["parts"][0]["size"] += 1
        with self.assertRaises(InputError):
            rc.merge(manifest, self.mapping(manifest), RUN, KEY)

    def test_tool_wrapped_read_backs_are_unwrapped_and_checked(self):
        manifest = self.do_split()
        wrapped = self.work / "wrapped"
        wrapped.mkdir()
        shapes = (lambda t: {"structuredContent": {"body": t}}, lambda t: {"text": t}, lambda t: [{"content": t}], lambda t: json.dumps({"result": t}))
        for index, part in enumerate(p for kind in rc.KINDS for p in manifest["files"][kind]["parts"]):
            text = (self.out / part["name"]).read_text(encoding="utf-8")
            shape = shapes[index % len(shapes)]
            value = shape(text)
            (wrapped / part["name"]).write_text(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False), encoding="utf-8")
        merged = rc.merge(manifest, self.mapping(manifest, wrapped), RUN, KEY)
        self.assertEqual(self.normalized_path.read_text(encoding="utf-8"), merged["normalized"])

    def test_a_truncated_response_is_rejected(self):
        manifest = self.do_split()
        name = manifest["files"]["diagnostics"]["parts"][0]["name"]
        (self.out / name).write_text(json.dumps({"truncated": True, "text": "잘림"}), encoding="utf-8")
        with self.assertRaises(InputError) as caught:
            rc.merge(manifest, self.mapping(manifest), RUN, KEY)
        self.assertEqual("TRUNCATED_CHUNK", caught.exception.code)

    def test_a_result_for_another_run_cannot_be_split(self):
        with self.assertRaises(InputError) as caught:
            rc.split(self.normalized_path, self.diagnostics_path, str(uuid.uuid4()), KEY, self.out)
        self.assertEqual("IDENTITY_MISMATCH", caught.exception.code)

    def test_split_needs_an_empty_folder_and_a_sane_size(self):
        self.out.mkdir()
        (self.out / "x.txt").write_text("x", encoding="utf-8")
        with self.assertRaises(InputError) as caught:
            self.do_split()
        self.assertEqual("OUTPUT_DIRECTORY_EXISTS", caught.exception.code)
        (self.out / "x.txt").unlink()
        with self.assertRaises(InputError):
            self.do_split(max_bytes=100)

    def test_the_command_line_round_trip_and_failure_exit_code(self):
        script = str(SCRIPTS / "result_chunks.py")
        env = {**__import__("os").environ, "PYTHONUTF8": "1"}
        done = subprocess.run([sys.executable, script, "split", "--normalized", str(self.normalized_path), "--diagnostics", str(self.diagnostics_path),
                               "--run-id", RUN, "--batch-key", KEY, "--output-dir", str(self.out)], capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(0, done.returncode, done.stderr)
        report = json.loads(done.stdout)
        manifest = json.loads((self.out / rc.MANIFEST_NAME).read_text(encoding="utf-8"))
        self.assertEqual(report["parts"], sum(len(manifest["files"][k]["parts"]) for k in rc.KINDS))
        (self.work / "map.json").write_text(json.dumps(self.mapping(manifest)), encoding="utf-8")
        command = [sys.executable, script, "merge", "--manifest", str(self.out / rc.MANIFEST_NAME), "--chunk-files", str(self.work / "map.json"),
                   "--run-id", RUN, "--batch-key", KEY, "--normalized-output", str(self.work / "remote-normalized.json"),
                   "--diagnostics-output", str(self.work / "remote-diagnostics.json")]
        done = subprocess.run(command, capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(0, done.returncode, done.stderr)
        self.assertEqual(self.normalized_path.read_bytes(), (self.work / "remote-normalized.json").read_bytes())
        bad = subprocess.run(command[:-4] + ["--run-id", str(uuid.uuid4()), "--batch-key", KEY, "--normalized-output", str(self.work / "x.json"),
                                              "--diagnostics-output", str(self.work / "y.json")],
                             capture_output=True, text=True, encoding="utf-8", env=env)
        self.assertEqual(1, bad.returncode)
        self.assertEqual("CHUNK_IDENTITY_MISMATCH", json.loads(bad.stderr)["code"])
        self.assertFalse((self.work / "x.json").exists())

    def test_the_merged_files_are_accepted_by_the_existing_verification_reader(self):
        from verify_artifacts import document
        manifest = self.do_split()
        merged = rc.merge(manifest, self.mapping(manifest), RUN, KEY)
        (self.work / "remote-normalized.json").write_text(merged["normalized"], encoding="utf-8")
        (self.work / "remote-diagnostics.json").write_text(merged["diagnostics"], encoding="utf-8")
        self.assertEqual(KEY, document(self.work / "remote-normalized.json", "normalized")["batchKey"])
        self.assertEqual(31, len(document(self.work / "remote-diagnostics.json", "diagnostics")))

    def test_the_script_keeps_python_39_syntax_and_ships_in_the_skill_package(self):
        ast.parse((SCRIPTS / "result_chunks.py").read_text(encoding="utf-8"), feature_version=(3, 9))
        import package_skill
        self.assertIn(Path("scripts") / "result_chunks.py", package_skill.SKILL_MEMBERS)


if __name__ == "__main__":
    unittest.main()
