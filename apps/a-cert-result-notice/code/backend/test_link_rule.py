import json
import shutil
import subprocess
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

from link_rule import link_problem

ROOT = Path(__file__).resolve().parents[1]
TS_RULE = ROOT / "src" / "domain" / "explanationLinks.ts"

# 앱이 받는 주소: tests/explanationLinks.test.ts의 예와 Monito 모의 주소 모양
ACCEPTED = [
    "https://contoso.sharepoint.com/a",
    "https://contoso.sharepoint.com/:f:/s/HR?e=a&d=1",
    "https://" + "a" * 63 + ".sharepoint.com/x",
    "https://Contoso.kr/해설",
    "HTTPS://Monito.Example.COM/Result/Abc",
    "https://monito.example.com:8443/x",
    "https://mock-monito.example.com/result/mock-0123456789abcdef",
    "https://user@monito.example.com/a",
    "https://monito.example.com",
    "https://ex%61mple.com/x",
]
# 앱이 받지 않는 주소
REJECTED = [
    "http://x.com/a",
    "ftp://monito.example.com/a",
    "monito.example.com/x",
    "https://monito",
    "https://monito/x",
    "https://-contoso.sharepoint.com",
    "https://contoso_.sharepoint.com",
    "https://" + "a" * 64 + ".sharepoint.com/HR",
    "https://" + "a." * 127 + "com",
    "https:// monito.example.com",
    "https://monito.example.com/a b",
    "https://monito.example.com\\a",
    "https://monito.example.com/a\tb",
    "https:///monito.example.com",
    "https://@monito.example.com",
    "https://?x=1",
    "https://monito.example.com./x",
    "https://[::1]/x",
    "https://example.com:99999/x",
    "https://example.com:abc/x",
    "https://exa_mple.com/x",
    "https://.example.com/x",
    "https://example..com/x",
]


class LinkRuleTests(unittest.TestCase):
    def test_accepted_and_rejected_examples(self):
        for url in ACCEPTED:
            with self.subTest(accepted=url):
                self.assertIsNone(link_problem(url))
        for url in REJECTED:
            with self.subTest(rejected=url):
                self.assertTrue(link_problem(url), "받지 않는 주소는 이유를 돌려준다")

    def test_empty_and_non_text_values_have_a_reason(self):
        for value in ("", None, 5):
            with self.subTest(value=value):
                self.assertEqual("비어 있다", link_problem(value))

    def test_reason_says_what_to_fix(self):
        self.assertIn("https://", link_problem("http://monito.example.com/a"))
        self.assertIn("monito.example.com", link_problem("https://monito/a"))


@unittest.skipUnless(shutil.which("node"), "node가 없어 앱의 TypeScript 검사와 맞춰 보지 못한다")
class LinkRuleMatchesTheAppTests(unittest.TestCase):
    """앱의 normalizeExplanationUrl을 node로 직접 불러 같은 주소표에 대한 판정이 파이썬 거울과 같은지 본다."""

    SCRIPT = (
        'import fs from "node:fs";\n'
        'import { pathToFileURL } from "node:url";\n'
        "const { normalizeExplanationUrl } = await import(pathToFileURL(process.argv[1]).href);\n"
        'const urls = JSON.parse(fs.readFileSync(0, "utf8"));\n'
        "const verdict = urls.map((url) => { try { normalizeExplanationUrl(url); return true; } catch { return false; } });\n"
        "process.stdout.write(JSON.stringify(verdict));\n"
    )

    def test_verdicts_equal_the_app(self):
        urls = ACCEPTED + REJECTED
        done = subprocess.run(["node", "--input-type=module", "-e", self.SCRIPT, str(TS_RULE)], input=json.dumps(urls), capture_output=True,
                              text=True, encoding="utf-8", timeout=60)
        if done.returncode != 0 and ("ERR_UNKNOWN_FILE_EXTENSION" in done.stderr or "Unknown file extension" in done.stderr):
            self.skipTest("이 node는 .ts를 바로 실행하지 못한다 (npm test와 같은 node가 필요하다)")
        self.assertEqual(0, done.returncode, done.stderr)
        app = json.loads(done.stdout)
        mine = [link_problem(url) is None for url in urls]
        differing = [url for url, a, m in zip(urls, app, mine) if a != m]
        self.assertEqual([], differing, "앱과 판정이 다른 주소")
        self.assertEqual(([True] * len(ACCEPTED)) + ([False] * len(REJECTED)), app, "예시표의 기대와 앱의 판정이 다르다")


if __name__ == "__main__":
    unittest.main()
