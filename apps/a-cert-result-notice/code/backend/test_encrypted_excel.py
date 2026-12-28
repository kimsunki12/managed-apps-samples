"""보안(민감도) 레이블로 암호화된 원천 파일(OLE 복합 문서)을 알아보고 알기 쉬운 안내를 내는지 본다. 합성 바이트만 쓴다."""
import tempfile
import unittest
from pathlib import Path

from openpyxl import Workbook

import convert_real_inputs as convert


def ole(*parts):
    return convert.OLE_SIGNATURE + bytes(504) + b"".join(parts) + bytes(64)


def labeled():
    return ole("EncryptedPackage".encode("utf-16-le"), bytes(30), "\x06DataSpaces".encode("utf-16-le"),
               "DRMEncryptedDataSpace".encode("utf-16-le"))


class EncryptedOfficeTests(unittest.TestCase):
    def setUp(self):
        scratch = tempfile.TemporaryDirectory()
        self.addCleanup(scratch.cleanup)
        self.folder = Path(scratch.name)

    def write(self, name, data):
        path = self.folder / name
        path.write_bytes(data)
        return path

    def test_ole_with_encryption_streams_is_a_labelled_file(self):
        self.assertEqual(convert.encrypted_office_problem(self.write("a.xlsx", labeled())), convert.ENCRYPTED_OFFICE_MESSAGE)
        self.assertEqual(convert.encrypted_office_problem(self.write("b.xlsx", ole(b"DRMEncryptedDataSpace"))), convert.ENCRYPTED_OFFICE_MESSAGE)
        self.assertIn("보안(민감도) 레이블로 암호화된 파일이라 읽을 수 없습니다", convert.ENCRYPTED_OFFICE_MESSAGE)

    def test_other_ole_and_normal_files(self):
        self.assertEqual(convert.encrypted_office_problem(self.write("c.xlsx", ole("Workbook".encode("utf-16-le")))), convert.OLE_OFFICE_MESSAGE)
        book = Workbook()
        book.active.append(["이메일"])
        normal = self.folder / "d.xlsx"
        book.save(normal)
        self.assertIsNone(convert.encrypted_office_problem(normal))
        self.assertIsNone(convert.encrypted_office_problem(self.folder / "없는파일.xlsx"))
        self.assertEqual(convert.rows_of(normal)[0], ["이메일"])

    def test_opening_an_encrypted_excel_or_word_gives_the_label_message_not_bad_zip(self):
        path = self.write("인사기본사항.xlsx", labeled())
        with self.assertRaises(convert.ConversionError) as caught:
            convert.rows_of(path)
        self.assertEqual(str(caught.exception), "인사기본사항.xlsx: " + convert.ENCRYPTED_OFFICE_MESSAGE)
        word = self.write("PM_1차수.docx", labeled())
        with self.assertRaises(convert.ConversionError) as caught:
            convert.parse_question_doc(word)
        self.assertEqual(str(caught.exception), "PM_1차수.docx: " + convert.ENCRYPTED_OFFICE_MESSAGE)

    def test_the_message_matches_the_app(self):
        app = (Path(__file__).resolve().parents[1] / "src" / "domain" / "encryptedOffice.ts").read_text(encoding="utf-8")
        self.assertIn('"{}"'.format(convert.ENCRYPTED_OFFICE_MESSAGE), app)
        self.assertIn('"{}"'.format(convert.OLE_OFFICE_MESSAGE), app)


if __name__ == "__main__":
    unittest.main()
