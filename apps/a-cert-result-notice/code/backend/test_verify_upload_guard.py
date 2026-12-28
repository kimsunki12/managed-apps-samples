"""verify_artifacts.py의 거짓 완료 방지: 되읽은 응답이 로컬 파일이거나 다른 파일의 응답이면 RESULT_UPLOAD_FAILED로 거절한다."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SCRIPTS = ROOT / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.path.insert(0, str(SCRIPTS))
sys.path.insert(0, str(ROOT / "backend"))

import verify_artifacts  # noqa: E402


class StoredMustBeRemoteTests(unittest.TestCase):
    def setUp(self):
        self.directory = Path(tempfile.mkdtemp())
        self.local = self.directory / "normalized.json"
        self.local.write_text('{"a":1}', encoding="utf-8")

    def test_same_file_is_rejected(self):
        with self.assertRaises(verify_artifacts.UploadError):
            verify_artifacts.stored_must_be_remote(self.local, self.local, "normalized.json")

    def test_other_path_of_same_file_is_rejected(self):
        with self.assertRaises(verify_artifacts.UploadError):
            verify_artifacts.stored_must_be_remote(self.local, self.directory / "." / "normalized.json", "normalized.json")

    def test_response_for_another_blob_is_rejected(self):
        stored = self.directory / "remote-normalized.json"
        stored.write_text(json.dumps({"structuredContent": {"blobName": "diagnostics.json"}}), encoding="utf-8")
        with self.assertRaises(verify_artifacts.UploadError):
            verify_artifacts.stored_must_be_remote(self.local, stored, "normalized.json")

    def test_response_for_same_blob_passes(self):
        stored = self.directory / "remote-normalized.json"
        stored.write_text(json.dumps({"structuredContent": {"blobName": "CONTOSO/2026-1-PM/run/normalized.json"}}), encoding="utf-8")
        verify_artifacts.stored_must_be_remote(self.local, stored, "normalized.json")

    def test_separate_response_without_blob_name_passes(self):
        stored = self.directory / "remote-normalized.json"
        stored.write_text('{"content":"{}"}', encoding="utf-8")
        verify_artifacts.stored_must_be_remote(self.local, stored, "normalized.json")


class CommandLineTests(unittest.TestCase):
    def test_local_copy_as_stored_fails_with_result_upload_failed(self):
        directory = Path(tempfile.mkdtemp())
        for name in ("normalized.json", "diagnostics.json"):
            (directory / name).write_text("{}", encoding="utf-8")
        result = subprocess.run(
            [sys.executable, str(SCRIPTS / "verify_artifacts.py"),
             "--normalized", str(directory / "normalized.json"), "--diagnostics", str(directory / "diagnostics.json"),
             "--stored-normalized", str(directory / "normalized.json"), "--stored-diagnostics", str(directory / "diagnostics.json"),
             "--run-id", "x", "--batch-key", "2026-1-PM", "--output", str(directory / "publication.json")],
            capture_output=True, text=True, encoding="utf-8",
            # Windows 기본 인코딩(cp949)으로 쓰인 오류 출력을 UTF-8로 읽다 실패하지 않도록 자식도 UTF-8로 쓰게 한다
            env={**os.environ, "PYTHONUTF8": "1", "PYTHONIOENCODING": "utf-8"})
        self.assertEqual(result.returncode, 1)
        self.assertEqual(json.loads(result.stderr.strip().splitlines()[-1])["code"], "RESULT_UPLOAD_FAILED")
        self.assertFalse((directory / "publication.json").exists())


if __name__ == "__main__":
    unittest.main()
