import base64
import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile


SCRIPTS = Path(__file__).resolve().parents[1] / "agents" / "certification-operations" / "behaviors" / "contoso-processing" / "scripts"
sys.dont_write_bytecode = True
sys.path.insert(0, str(SCRIPTS))
import stage_tool_outputs as staging


class StagingTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.directory = self.root / "inputs"
        self.data = b"actual original binary\x00\xff"
        self.run = "b8a25b12-874b-4c54-8fb9-e90f121499f8"
        self.manifest = [{"fileName": "original.docx", "size": len(self.data),
                          "sha256": hashlib.sha256(self.data).hexdigest(),
                          "serverRelativePath": f"/sites/Contoso_Demo/CONTOSO/2030-1/{self.run}/original.docx.bin"}]
        self.output = self.root / "actual-tool-output.txt"
        self.set_archive({"original.docx": self.data})

    def set_archive(self, files, parts=1):
        stream = io.BytesIO()
        with ZipFile(stream, "w", compression=ZIP_STORED) as archive:
            for name, data in files.items():
                archive.writestr(name, data)
        archive_bytes = stream.getvalue()
        size = (len(archive_bytes) + parts - 1) // parts
        self.mapping = []
        for index in range(parts):
            data = archive_bytes[index * size:(index + 1) * size]
            name = f"_contoso_sources_{index + 1:04d}.zip.part.bin"
            path = self.output if index == 0 else self.root / f"tool-output-{index}.txt"
            payload = {"blobName": name, "base64Content": base64.b64encode(data).decode("ascii"),
                       "statusCode": 200, "sizeBytes": len(data)}
            path.write_text(json.dumps({"structuredContent": payload, "isError": False}), encoding="utf-8")
            self.mapping.append({"fileName": name, "toolOutputPath": str(path), "size": len(data)})
            if index == 0:
                self.payload = payload

    def save(self):
        self.output.write_text(json.dumps({"structuredContent": self.payload, "isError": False}), encoding="utf-8")

    def execute(self):
        return staging.stage_sources(self.directory, self.manifest, self.mapping, "2030-1", self.run)

    def rejected(self, code):
        with self.assertRaises(staging.InputError) as error:
            self.execute()
        self.assertEqual(code, error.exception.code)
        self.assertFalse(self.directory.exists())

    def test_stages_exact_original_bytes(self):
        self.assertEqual(1, self.execute())
        self.assertEqual(self.data, (self.directory / "original.docx").read_bytes())

    def test_tampered_source_never_creates_input_directory(self):
        self.set_archive({"original.docx": b"x" * len(self.data)})
        self.rejected("SOURCE_HASH_MISMATCH")

    def test_truncated_and_excess_source(self):
        for data in (self.data[:-4], self.data + b"extra"):
            with self.subTest(length=len(data)):
                self.payload["base64Content"] = base64.b64encode(data).decode("ascii")
                self.save()
                self.rejected("SOURCE_SIZE_MISMATCH")

    def test_invalid_base64_is_not_transcribed_or_repaired(self):
        self.payload["base64Content"] = "!" * len(self.payload["base64Content"])
        self.save()
        self.rejected("INVALID_TOOL_OUTPUT_BASE64")

    def test_wrong_blob_name(self):
        self.payload["blobName"] = "another.docx.bin"
        self.save()
        self.rejected("TOOL_OUTPUT_NAME_MISMATCH")

    def test_inline_text_or_error_is_not_accepted_as_binary(self):
        for payload in (None, {}, {"error": "Access denied"}, {"base64Content": 42}):
            with self.subTest(payload=payload):
                self.payload = payload
                self.save()
                self.rejected("INVALID_TOOL_OUTPUT_PAYLOAD")

    def test_duplicate_and_missing_mappings(self):
        for mapping in ([], self.mapping * 2):
            with self.subTest(mapping=mapping):
                self.mapping = mapping
                self.rejected("TOOL_OUTPUT_FILE_SET_MISMATCH")

    def test_unrelated_file_is_rejected_as_transfer_part(self):
        self.mapping[0]["fileName"] = "original.docx.bin"
        self.rejected("TOOL_OUTPUT_FILE_SET_MISMATCH")

    def test_wrong_run_path(self):
        self.manifest[0]["serverRelativePath"] = self.manifest[0]["serverRelativePath"].replace(self.run, "other-run")
        self.rejected("SOURCE_PATH_MISMATCH")

    def test_existing_directory_is_not_overwritten(self):
        self.directory.mkdir()
        sentinel = self.directory / "keep.txt"
        sentinel.write_text("keep")
        with self.assertRaises(staging.InputError) as error:
            self.execute()
        self.assertEqual("INPUT_DIRECTORY_EXISTS", error.exception.code)
        self.assertEqual("keep", sentinel.read_text())

    def test_tool_output_must_be_an_actual_absolute_file(self):
        self.mapping[0]["toolOutputPath"] = "guessed.txt"
        self.rejected("INVALID_TOOL_OUTPUT_FILE")

    def test_malformed_json_is_sanitized(self):
        self.output.write_text('{"secret":"do-not-log",', encoding="utf-8")
        with self.assertRaises(staging.InputError) as error:
            self.execute()
        self.assertEqual("INVALID_TOOL_OUTPUT_JSON", error.exception.code)
        self.assertNotIn("do-not-log", str(error.exception))

    def test_two_files_are_all_validated_before_any_staging(self):
        second = dict(self.manifest[0], fileName="second.docx",
                      serverRelativePath=f"/sites/Contoso_Demo/CONTOSO/2030-1/{self.run}/second.docx.bin")
        self.manifest.append(second)
        self.set_archive({"original.docx": self.data, "second.docx": b"x" * len(self.data)})
        self.rejected("SOURCE_HASH_MISMATCH")

    def test_reassembles_balanced_parts_in_numeric_order(self):
        self.set_archive({"original.docx": self.data}, parts=3)
        self.mapping.reverse()
        self.assertEqual(1, self.execute())
        self.assertEqual(self.data, (self.directory / "original.docx").read_bytes())

    def test_missing_middle_part_is_rejected(self):
        self.set_archive({"original.docx": self.data}, parts=3)
        del self.mapping[1]
        self.rejected("TOOL_OUTPUT_FILE_SET_MISMATCH")

    def test_missing_final_part_is_rejected(self):
        self.set_archive({"original.docx": self.data}, parts=3)
        self.mapping.pop()
        self.rejected("INVALID_SOURCE_ARCHIVE")

    def test_unexpected_archive_entries_are_rejected(self):
        self.set_archive({"original.docx": self.data, "../outside.docx": self.data})
        self.rejected("SOURCE_FILE_SET_MISMATCH")

    def test_archive_member_size_is_checked_before_reading(self):
        self.set_archive({"original.docx": self.data + b"x"})
        self.rejected("SOURCE_SIZE_MISMATCH")


if __name__ == "__main__":
    unittest.main()
