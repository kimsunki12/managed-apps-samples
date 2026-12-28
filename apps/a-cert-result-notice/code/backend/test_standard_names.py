import ast
import json
import re
import shutil
import subprocess
import sys
import unicodedata
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import standard_names as names
from standard_names import (KNOWN_BASES, MONITO_KINDS, MONITO_SUFFIX, NOTICE_OF, PENDING_FIELDS, RESULT_FILES, SITTINGS, SITTINGS_OF_FIELD,
                            STD_FIELDS, TARGET_FIELDS, WORD_CODES, classify, classify_monito, classify_word, explain_unclassified,
                            monito_file_name, norm, resolve_track, stem, word_file_name)

BACKEND = Path(__file__).resolve().parent
ROOT = BACKEND.parent
SOURCE_BOARD = ROOT / "src" / "domain" / "sourceBoard.ts"
FIELDS = ROOT / "src" / "domain" / "fields.ts"

TS_STRING = r'"((?:[^"\\]|\\.)*)"'
TS_ENTRY = re.compile(r'"(?P<key>(?:[^"\\]|\\.)*)"\s*:\s*(?:\[(?P<list>[^\]]*)\]|"(?P<text>(?:[^"\\]|\\.)*)")')


def ts_block(text, name):
    found = re.search(r"const " + name + r"[^=]*=\s*\{(.*?)\n\};", text, re.S)
    if not found:
        raise AssertionError("앱 소스에서 {} 표를 찾지 못했다 (표 모양이 바뀌었으면 이 시험의 읽기 규칙도 고친다)".format(name))
    return found.group(1)


def ts_table(text, name):
    table = {}
    for found in TS_ENTRY.finditer(ts_block(text, name)):
        if found.group("list") is not None:
            table[found.group("key")] = tuple(re.findall(TS_STRING, found.group("list")))
        else:
            table[found.group("key")] = found.group("text")
    return table


class ParityWithTheAppSourceTests(unittest.TestCase):
    """표가 앱 소스(src/domain)와 글자 단위로 같은지. 앱 쪽 고정은 tests/sourceBoardStandardNames.test.ts."""

    @classmethod
    def setUpClass(cls):
        cls.board = SOURCE_BOARD.read_text(encoding="utf-8")

    def test_result_files_are_the_same_table_in_the_same_order(self):
        app = ts_table(self.board, "RESULT_FILES")
        self.assertEqual(27, len(app), "앱 표 읽기가 어긋났다")
        self.assertEqual(list(app.items()), list(RESULT_FILES.items()))

    def test_word_codes_are_the_same_table_in_the_same_order(self):
        app = ts_table(self.board, "WORD_CODES")
        self.assertEqual(27, len(app), "앱 표 읽기가 어긋났다")
        self.assertEqual(list(app.items()), list(WORD_CODES.items()))

    def test_monito_suffixes_are_the_same(self):
        block = ts_block(self.board, "MONITO_SUFFIX")
        self.assertEqual(dict(re.findall(r'(quiz|results|links)\s*:\s*"([^"]*)"', block)), MONITO_SUFFIX)

    def test_standard_fields_are_the_same_list_in_the_same_order(self):
        app = re.findall(r'\{\s*std:\s*"([^"]*)",\s*notice:\s*"([^"]*)"\s*\}', FIELDS.read_text(encoding="utf-8"))
        self.assertEqual(27, len(app), "앱 표 읽기가 어긋났다")
        self.assertEqual(app, list(STD_FIELDS))

    def test_every_standard_field_has_a_result_entry_and_every_word_code_a_field(self):
        self.assertEqual([field for field, _ in STD_FIELDS], list(RESULT_FILES))
        self.assertTrue(set(WORD_CODES) <= set(RESULT_FILES))
        self.assertEqual(len(WORD_CODES), len({code.lower() for code in WORD_CODES.values()}), "Word 코드는 분야마다 하나씩이어야 한다")


NODE_SCRIPT = (
    'import fs from "node:fs";\n'
    'import { pathToFileURL } from "node:url";\n'
    "const { classify } = await import(pathToFileURL(process.argv[1]).href);\n"
    'const { names, year } = JSON.parse(fs.readFileSync(0, "utf8"));\n'
    "const verdict = names.map((name) => { const c = classify(name, year); return c ? [c.kind, c.field ?? null, c.label ?? null] : null; });\n"
    "process.stdout.write(JSON.stringify(verdict));\n"
)

# 앱이 알아보지 못하게 일부러 둔 이름(아키텍처 1차 보고 §1.3)과 흔한 실수
NEAR_MISSES = [
    "AI(언어)_1차수", "AI(비전)_1차수", "AI(MLOps)_1차수", "SW(BA)_1차수_온라인", "PM_1차수 온라인", "DS_1차수_온라인",
    "Security(PC서버내부정보)_1차수", "ERP(PP)_6차수", "SW(WEB)_6차수", "SECU(PC서버내부정보)_2차수", "pm_1차수", "PM_1차수_Online",
    "QA_0차수", "N-W_1차수", "ZZ_1차수", "PM",
]
OTHER_NAMES = [
    "2025 기술인증제 PM_1차수_quiz_and_essay_results.xlsx",
    "2026 기술인증제 PM_1차수_QUIZ_AND_ESSAY_RESULTS.xlsx",
    "2026 기술인증제 PM_1차수.xlsx",
    "2026 기술인증제 PM_1차수_quiz_and_essay_results.csv",
    "2026 기술인증제 PM_1차수_quiz_and_essay_results",
    "２０２６ 기술인증제 PM_1차수_quiz_and_essay_results.xlsx",
    "2026\u00a0기술인증제  PM_1차수_quiz_and_essay_results.xlsx",
    "2026기술인증제 PM_1차수_quiz_and_essay_results.xlsx",
    "PM_1차수_quiz_and_essay_results.xlsx",
    "~$2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx",
    "인사기본사항_260101.xlsx", "(Contoso)인사기본사항 (1).xlsx", "문항별_핵심스킬매핑_261022_최종.xlsx", "핵심스킬 매핑.xlsx", "핵심스킬매핑.xlsx",
    "기술인증제 및 기준 정보 통합파일.xlsx", "README.txt", "",
    "CONTOSO_PM_Set01_V3.0 (1).docx", "CONTOSO_BA_Set01.docx", "contoso_ba_set02.docx", "CONTOSO_SWE(WEB)_Set01.docx", "CONTOSO_SEC(PC서버)_Set01.docx",
    "CONTOSO_ERPFI_Set01_V3.0.docx", "CONTOSO_ERPSD_Set01_V3.0_261116.docx", "contoso_erppp_set02_v3.1.docx", "CONTOSO_ERP(CO)_Set02_V3.1.docx", "CONTOSO_ERPXX_Set01.docx",
    "CONTOSO_SEC(개인정보)_Set03.docx", "CONTOSO_N-W_Set01.docx", "CONTOSO_XYZ_Set01.docx", "CONTOSO_PM_Set01.doc", "CONTOSO_PM.docx", "CONTOSO_PM_Set.docx",
    "CONTOSO_PM_Set01.DOCX", "CONTOSO_PM_Set01",
]


def sample_names():
    found = []
    for year in (2026, 2025):
        for kind in MONITO_KINDS:
            for base in KNOWN_BASES:
                for tail in ("", "_비식별 (1)", " (2)", "-복사본"):
                    found.append(monito_file_name(base, kind, year, tail))
    for base in NEAR_MISSES:
        for kind in MONITO_KINDS:
            found.append(monito_file_name(base, kind, 2026))
    # J110: invitation_links 이름도 앱과 같은 판정이어야 한다
    found += [name.replace("_result_links", "_invitation_links") for name in found if "_result_links" in name]
    return found + OTHER_NAMES


def verdict(name):
    found = classify(name, 2026)
    return list(found) if found else None


@unittest.skipUnless(shutil.which("node"), "node가 없어 앱의 TypeScript 분류와 맞춰 보지 못한다")
class ClassifyMatchesTheAppTests(unittest.TestCase):
    """앱의 classify를 node로 직접 불러, 같은 파일 이름표에 대한 판정이 파이썬 거울과 같은지 본다."""

    def test_verdicts_equal_the_app(self):
        sample = sample_names()
        done = subprocess.run(["node", "--input-type=module", "-e", NODE_SCRIPT, str(SOURCE_BOARD)], input=json.dumps({"names": sample, "year": 2026}),
                              capture_output=True, text=True, encoding="utf-8", timeout=120)
        if done.returncode != 0 and ("ERR_UNKNOWN_FILE_EXTENSION" in done.stderr or "Unknown file extension" in done.stderr):
            self.skipTest("이 node는 .ts를 바로 실행하지 못한다 (npm test와 같은 node가 필요하다)")
        self.assertEqual(0, done.returncode, done.stderr)
        app = json.loads(done.stdout)
        mine = [verdict(name) for name in sample]
        differing = [(name, a, m) for name, a, m in zip(sample, app, mine) if a != m]
        self.assertEqual([], differing, "앱과 판정이 다른 파일 이름")
        recognized = [verdict for verdict in app if verdict]
        self.assertGreater(len(recognized), 100, "표준 이름이 앱에서 알아봐진다")
        self.assertIn(None, app, "알아보지 못하는 이름도 표에 있다")


RULES_TS = ROOT / "src" / "data" / "rules.ts"

RULES_NODE_SCRIPT = (
    'import { pathToFileURL } from "node:url";\n'
    "const { DEFAULT_RULES } = await import(pathToFileURL(process.argv[1]).href);\n"
    "process.stdout.write(JSON.stringify(Object.keys(DEFAULT_RULES.weights)));\n"
)


@unittest.skipUnless(shutil.which("node"), "node가 없어 앱의 기본 규칙을 읽지 못한다")
class AppDefaultRulesCoverTheTargetFieldsTests(unittest.TestCase):
    """통합(T14 ↔ 변환기 · 채점 스크립트): 앱 규칙 화면의 기본 규칙(DEFAULT_RULES)에 변환 대상 분야 이름이 모두 가중치로 있다.
    변환기는 이 이름을 기준표 Tracks에 쓰고, 규칙 파일이 붙으면 채점 스크립트는 Tracks의 모든 직무 이름에 가중치를 요구하며
    없으면 INVALID_RULES로 멈춘다. 채점 스크립트는 규칙의 직무 이름을 NFKC로 정규화하고 앞뒤 공백을 떼어 읽는다."""

    def test_every_conversion_target_field_has_a_weight_in_the_app_default_rules(self):
        done = subprocess.run(["node", "--input-type=module", "-e", RULES_NODE_SCRIPT, str(RULES_TS)],
                              capture_output=True, text=True, encoding="utf-8", timeout=120)
        if done.returncode != 0 and ("ERR_UNKNOWN_FILE_EXTENSION" in done.stderr or "Unknown file extension" in done.stderr):
            self.skipTest("이 node는 .ts를 바로 실행하지 못한다 (npm test와 같은 node가 필요하다)")
        self.assertEqual(0, done.returncode, done.stderr)
        weights = {unicodedata.normalize("NFKC", name).strip() for name in json.loads(done.stdout)}
        self.assertEqual([], [field for field in TARGET_FIELDS if field not in weights],
                         "앱 기본 규칙에 가중치가 없는 변환 대상 분야 (이 이름이 기준표에 있으면 규칙 파일을 붙일 때 INVALID_RULES로 멈춘다)")
        self.assertEqual([], [field for field, _notice in STD_FIELDS if field not in weights], "표준 기술분야 27개는 모두 채운다 (D12)")


class ClassifyTests(unittest.TestCase):
    def test_every_standard_name_round_trips_for_all_three_kinds_with_and_without_a_tail(self):
        for sitting in SITTINGS.values():
            for kind in MONITO_KINDS:
                for tail in ("", "_비식별 (1)", " (2)"):
                    with self.subTest(sitting.base, kind=kind, tail=tail):
                        self.assertEqual((kind, sitting.field, sitting.base), classify_monito(monito_file_name(sitting.base, kind, 2026, tail), 2026))

    def test_names_with_odd_spellings_are_standard_exactly_as_the_list_writes_them(self):
        quirks = {
            "AI(언어)_1차수.": "AI(언어)", "AI(비전)_1차수.": "AI(비전)", "AI(MLOps)_1차수.": "AI(MLOps)",
            "SW(BA)_1차수 온라인": "SW(BA)", "PM_1차수_온라인": "PM", "DS_온라인": "DS",
            "SECU(PC서버내부정보)_1차수": "Security(PC/서버/내부정보)", "SECU(개인정보컴플라이언스)_1차수": "Security(개인정보/컴플라이언스)",
            "ERP(PP)_2차수": "ERP(PP)", "DBA(Oracle)_1차수": "DBA(Oracle)",
        }
        for base, field in quirks.items():
            with self.subTest(base):
                self.assertEqual(("quiz", field, base), classify_monito("2026 기술인증제 {}_quiz_and_essay_results_비식별 (1).xlsx".format(base), 2026))

    def test_a_longer_name_is_not_taken_by_its_shorter_prefix(self):
        found = classify_monito(monito_file_name("PM_1차수_온라인", "quiz", 2026, "_비식별"), 2026)
        self.assertEqual(("quiz", "PM", "PM_1차수_온라인"), found)
        found = classify_monito(monito_file_name("SW(BA)_1차수 온라인", "links", 2026), 2026)
        self.assertEqual(("links", "SW(BA)", "SW(BA)_1차수 온라인"), found)

    def test_the_names_the_app_deliberately_does_not_recognise_stay_unrecognised(self):
        for base in ("AI(언어)_1차수", "SW(BA)_1차수_온라인", "PM_1차수 온라인", "DS_1차수_온라인", "Security(PC서버내부정보)_1차수", "ERP(PP)_6차수"):
            for kind in MONITO_KINDS:
                with self.subTest(base, kind=kind):
                    self.assertIsNone(classify_monito(monito_file_name(base, kind, 2026), 2026))

    def test_the_year_and_the_case_must_match(self):
        self.assertIsNone(classify_monito(monito_file_name("PM_1차수", "quiz", 2025), 2026))
        self.assertIsNotNone(classify_monito(monito_file_name("PM_1차수", "quiz", 2025), 2025))
        self.assertIsNone(classify_monito("2026 기술인증제 pm_1차수_quiz_and_essay_results.xlsx", 2026))
        self.assertIsNone(classify_monito("2026 기술인증제 PM_1차수_QUIZ_AND_ESSAY_RESULTS.xlsx", 2026))

    def test_full_width_digits_and_odd_spaces_are_normalised_like_the_app(self):
        self.assertEqual(("quiz", "PM", "PM_1차수"), classify_monito("２０２６  기술인증제\u00a0PM_1차수_quiz_and_essay_results.xlsx", 2026))
        self.assertEqual("2026 기술인증제 PM", norm("２０２６\u00a0 기술인증제\t PM "))
        self.assertEqual("2026 기술인증제 PM", stem("２０２６ 기술인증제 PM.xlsx"))

    def test_word_files_are_matched_by_code_without_regard_to_case_and_need_docx(self):
        self.assertEqual(("PM", "PM", "01"), classify_word("CONTOSO_PM_Set01_V3.0 (1).docx"))
        self.assertEqual(("SW(BA)", "ba", "02"), classify_word("contoso_ba_set02.DOCX"))
        self.assertEqual(("SW(WEB)", "SWE(WEB)", "01"), classify_word("CONTOSO_SWE(WEB)_Set01.docx"))
        self.assertEqual(("N/W", "N-W", "01"), classify_word("CONTOSO_N-W_Set01.docx"))
        for name in ("CONTOSO_XYZ_Set01.docx", "CONTOSO_PM_Set01.doc", "CONTOSO_PM.docx", "CONTOSO_PM_Set.docx", "CONTOSO_PM_Set01"):
            with self.subTest(name):
                self.assertIsNone(classify_word(name))

    def test_word_file_names_round_trip_for_every_code(self):
        for field, code in WORD_CODES.items():
            for number in (1, 2, 11):
                with self.subTest(field, number=number):
                    found = classify_word(word_file_name(code, number, "_V3.0 (1)"))
                    self.assertEqual((field, code, "{:02d}".format(number)), found)

    def test_classify_gives_the_kind_for_hr_and_mapping_files_like_the_app(self):
        self.assertEqual(("hr", None, None), classify("(Contoso)인사기본사항 (1).xlsx", 2026))
        self.assertEqual(("mapping", None, None), classify("문항별_핵심스킬매핑_261022_최종.xlsx", 2026))
        self.assertEqual(("mapping", None, None), classify("핵심스킬 매핑.xlsx", 2026))
        self.assertEqual(("word", "PM", None), classify("CONTOSO_PM_Set01.docx", 2026))
        self.assertIsNone(classify("README.txt", 2026))


class BatchKeyTests(unittest.TestCase):
    """회차 키 「연도-차수-분야」. 앱 쪽 표(src/domain/intakeKeys.ts)와 글자 단위로 같아야 한다."""

    def test_key_slug_table_equals_the_app_notice_suffix_table(self):
        text = (ROOT / "src" / "domain" / "noticeScope.ts").read_text(encoding="utf-8")
        block = re.search(r"FIELD_CODE_SUFFIX[^=]*=\s*\{(.*?)\n\};", text, re.S).group(1)
        app = re.findall(r'"?([^"\s,:{}]+(?:\([^"]*\)[^"]*)?)"?\s*:\s*"([A-Z0-9_]+)"', block)
        self.assertEqual(27, len(app), "앱 표 읽기가 어긋났다")
        self.assertEqual(app, list(names.KEY_SLUG.items()))
        keys = (ROOT / "src" / "domain" / "intakeKeys.ts").read_text(encoding="utf-8")
        self.assertIn('ONLINE_KEY_SLUG = "{}"'.format(names.ONLINE_KEY_SLUG), keys)

    def test_every_standard_field_has_one_safe_slug(self):
        self.assertEqual([field for field, _ in STD_FIELDS], list(names.KEY_SLUG))
        slugs = list(names.KEY_SLUG.values())
        self.assertEqual(len(slugs), len(set(slugs)))
        for field, slug in names.KEY_SLUG.items():
            with self.subTest(field):
                self.assertRegex(slug, r"^[A-Z0-9]+(?:_[A-Z0-9]+)*$")
                self.assertLessEqual(len(slug), 12)

    def test_every_sitting_has_its_own_key(self):
        keys = [names.sitting_batch_key(sitting, 2027) for sitting in SITTINGS.values()]
        self.assertEqual(len(keys), len(set(keys)), "차수마다 키가 달라야 한다")
        for key in keys:
            self.assertIsNotNone(names.split_batch_key(key), key)
        self.assertEqual("2027-1-PM", names.sitting_batch_key(SITTINGS["PM"], 2027))
        self.assertEqual("2027-1-PM_ON", names.sitting_batch_key(SITTINGS["PM 온라인"], 2027))
        self.assertEqual("2027-2-SW_WEB", names.sitting_batch_key(SITTINGS["SW(WEB) 2차수"], 2027))

    def test_split_batch_key_accepts_old_and_new_keys_only(self):
        self.assertEqual((2026, 1, None), names.split_batch_key("2026-1"))
        self.assertEqual((2026, 2, "SEC_PC_ON"), names.split_batch_key("2026-2-SEC_PC_ON"))
        for bad in ("2026-6", "2026-0", "2026-1-", "2026-1-sw_web", "2026-1-SW-WEB", "2026-1-_A", "2026-1-A_", "26-1", "2026-1\n", "", None, 2026):
            with self.subTest(bad):
                self.assertIsNone(names.split_batch_key(bad))


class SittingTests(unittest.TestCase):
    def test_there_are_54_standard_result_names_in_all_27_fields(self):
        # 2026-11-03 Contoso 실제 결과 파일 55세트: 별도응시 1세트는 같은 차수에 합쳐 읽으므로 변환 단위는 54개
        self.assertEqual(54, len(SITTINGS))
        self.assertEqual(55, len(KNOWN_BASES))
        self.assertEqual(27, len(STD_FIELDS))
        self.assertEqual(27, len(TARGET_FIELDS))
        self.assertEqual(0, len(PENDING_FIELDS))
        self.assertEqual(set(TARGET_FIELDS), {field for field, _ in STD_FIELDS})

    def test_labels_slugs_and_bases_are_unique_and_slugs_are_safe_in_file_names(self):
        for attribute in ("label", "slug", "base"):
            values = [getattr(sitting, attribute) for sitting in SITTINGS.values()]
            self.assertEqual(len(values), len(set(values)), attribute)
        for sitting in SITTINGS.values():
            with self.subTest(sitting.label):
                self.assertRegex(sitting.slug, r"^[0-9A-Za-z가-힣._-]+$")
                self.assertFalse(sitting.slug.startswith("_") or sitting.slug.endswith("_"))
                self.assertNotIn("__", sitting.slug)

    def test_first_round_offline_sittings_keep_the_plain_field_name_as_label_and_slug(self):
        self.assertEqual(("PM", "PM"), (SITTINGS["PM"].label, SITTINGS["PM"].slug))
        self.assertEqual(("SW(BA)", "SW_BA"), (SITTINGS["SW(BA)"].label, SITTINGS["SW(BA)"].slug))
        self.assertEqual("SW_WEB", SITTINGS["SW(WEB)"].slug)

    def test_round_and_online_come_from_the_standard_name(self):
        expected = {
            "SW(WEB)": (1, False, "SW(WEB)_1차수"), "SW(WEB) 2차수": (2, False, "SW(WEB)_2차수"),
            "SW(BA) 온라인": (1, True, "SW(BA)_1차수 온라인"), "PM 온라인": (1, True, "PM_1차수_온라인"),
            "ERP(PP) 2차수": (2, False, "ERP(PP)_2차수"), "AI(언어)": (1, False, "AI(언어)_1차수."), "AI(언어) 온라인": (1, True, "AI(언어)_1차수_온라인"),
            "DS": (1, False, "DS_1차수"), "DS 온라인": (1, True, "DS_온라인"),
            "Security(PC/서버/내부정보)": (1, False, "SECU(PC서버내부정보)_1차수"),
        }
        for label, (round_number, online, base) in expected.items():
            with self.subTest(label):
                sitting = SITTINGS[label]
                self.assertEqual((round_number, online, base), (sitting.round, sitting.online, sitting.base))
        self.assertEqual({1, 2, 3, 4, 5}, {sitting.round for sitting in SITTINGS.values()}, "회차 키는 YYYY-1 ~ YYYY-5")
        self.assertEqual({"SW(WEB)"}, {sitting.field for sitting in SITTINGS.values() if sitting.round >= 3}, "Contoso 11/03 목록에서 3~5차수가 있는 분야는 SW(WEB)뿐이다(다른 분야도 「코드_N차수」로 받는다)")
        self.assertEqual((1, False, "AA"), (SITTINGS["AA"].round, SITTINGS["AA"].online, SITTINGS["AA"].base))

    def test_slugs_for_rounds_online_and_fields_with_symbols(self):
        slugs = {label: sitting.slug for label, sitting in SITTINGS.items()}
        self.assertEqual("SW_WEB_2차수", slugs["SW(WEB) 2차수"])
        self.assertEqual("PM_온라인", slugs["PM 온라인"])
        self.assertEqual("DS_온라인", slugs["DS 온라인"])
        self.assertEqual("ERP_PP_2차수", slugs["ERP(PP) 2차수"])
        self.assertEqual("AI_MLOps", slugs["AI(MLOps)"])
        self.assertEqual("Security_PC_서버_내부정보", slugs["Security(PC/서버/내부정보)"])

    def test_offline_comes_before_online_inside_a_field(self):
        for field, items in SITTINGS_OF_FIELD.items():
            with self.subTest(field):
                self.assertEqual(sorted(items, key=lambda s: (s.round, s.online)), list(items))

    def test_word_code_notice_field_and_history_pairs(self):
        self.assertEqual(("BA", "SW", frozenset({("SW", "BA")})), (SITTINGS["SW(BA)"].word_code, SITTINGS["SW(BA)"].cert_field, SITTINGS["SW(BA)"].history))
        self.assertEqual(("PM", "PM", frozenset({("PM", "")})), (SITTINGS["PM"].word_code, SITTINGS["PM"].cert_field, SITTINGS["PM"].history))
        self.assertEqual(frozenset({("DB", "Oracle"), ("DBA", "Oracle")}), SITTINGS["DBA(Oracle)"].history)
        self.assertEqual("DB", SITTINGS["DBA(MSSQL)"].cert_field)
        self.assertEqual(frozenset({("DA", "")}), SITTINGS["DA"].history)
        self.assertEqual(frozenset({("Security", "PC/서버/내부정보")}), SITTINGS["Security(PC/서버/내부정보)"].history)
        for sitting in SITTINGS.values():
            self.assertEqual(NOTICE_OF[sitting.field], sitting.cert_field)
            self.assertEqual(WORD_CODES[sitting.field], sitting.word_code)

    def test_resolve_track_takes_a_field_a_label_or_a_standard_file_name(self):
        # 분야 이름이면 그 분야의 1~5차수(오프라인·온라인) 전부. 목록 밖 차수는 결과 파일이 있을 때만 변환한다
        def every(field):
            return [field + ("" if n == 1 else " {}차수".format(n)) + online for n in range(1, 6) for online in ("", " 온라인")]
        self.assertEqual(every("PM"), [s.label for s in resolve_track("PM")])
        self.assertEqual(every("PM"), [s.label for s in resolve_track("pm")])
        self.assertEqual(every("SW(BA)"), [s.label for s in resolve_track("SW(BA)")])
        self.assertEqual(["PM", "PM 온라인", "PM 2차수", "PM 2차수 온라인"], [s.label for s in resolve_track("PM") if s.listed])
        self.assertEqual(["PM 3차수"], [s.label for s in resolve_track("PM_3차수")])
        self.assertEqual(["DA 2차수 온라인"], [s.label for s in resolve_track("DA_2차수 온라인")])
        self.assertEqual(["SW(BA) 온라인"], [s.label for s in resolve_track("SW(BA) 온라인")])
        self.assertEqual(["SW(BA) 온라인"], [s.label for s in resolve_track("SW(BA)_1차수 온라인")])
        self.assertEqual(["AI(언어)"], [s.label for s in resolve_track("AI(언어)_1차수")])
        self.assertEqual(["AI(언어)"], [s.label for s in resolve_track("AI(언어)_1차수.")])
        self.assertEqual(["ERP(PP) 2차수"], [s.label for s in resolve_track("ERP(PP)_2차수")])
        self.assertEqual(["SW(WEB) 2차수"], [s.label for s in resolve_track("SW(WEB) 2차수")])
        for unknown in ("SW(SE)", "", "PM_6차수", "Security"):
            with self.subTest(unknown):
                self.assertEqual([], resolve_track(unknown))


class ExplainUnclassifiedTests(unittest.TestCase):
    def reason(self, name):
        return explain_unclassified(name, 2026)

    def test_each_cause_has_its_own_reason_that_says_what_to_fix(self):
        quiz = "2026 기술인증제 {}_quiz_and_essay_results.xlsx"
        cases = [
            ("~$2026 기술인증제 PM_1차수_quiz_and_essay_results.xlsx", "임시 파일"),
            ("CONTOSO_XYZ_Set01.docx", "표준 코드가 아닙니다"),
            ("CONTOSO_BAA_Set01.docx", "가장 비슷한 코드: BA"),
            ("CONTOSO_PM_Set01.doc", ".docx만"),
            ("CONTOSO_PM.docx", "CONTOSO_<코드>_Set01"),
            ("PM_1차수_quiz_and_essay_results.xlsx", "시작하지 않습니다"),
            ("2025 기술인증제 PM_1차수_quiz_and_essay_results.xlsx", "연도(2025)"),
            ("2026 기술인증제 PM_1차수.xlsx", "Monito 결과 파일 형식"),
            (quiz.format("QA_0차수"), "「QA_2차수」"),
            (quiz.format("Security(네트워크클라우드)_1차수"), "「SECU(네트워크클라우드)_2차수」"),
            (quiz.format("AI(언어)_1차수"), "「AI(언어)_1차수.」"),
            (quiz.format("SW(BA)_1차수_온라인"), "「SW(BA)_1차수 온라인」"),
            (quiz.format("PM_1차수 온라인"), "「PM_1차수_온라인」"),
            (quiz.format("DS_1차수_온라인"), "「DS_1차수」"),
            (quiz.format("Security(PC서버내부정보)_1차수"), "「SECU(PC서버내부정보)_1차수」"),
            (quiz.format("ERP(PP)_6차수"), "「ERP(PP)_2차수」"),
            (quiz.format("pm_1차수"), "대소문자만"),
            (quiz.format("ZZ_1차수"), "목록(표준 기술분야명·차수)에 없는"),
            ("2026 기술인증제 PM_1차수_QUIZ_AND_ESSAY_RESULTS.xlsx", "대소문자"),
            ("README.xlsx", "어느 파일명 형식에도 맞지 않습니다"),
        ]
        for name, expected in cases:
            with self.subTest(name):
                self.assertIn(expected, self.reason(name))

    def test_a_wrong_extension_is_added_to_the_reason(self):
        self.assertIn("확장자(.pdf)", self.reason("README.pdf"))
        self.assertIn("확장자(없음)", self.reason("README"))
        self.assertNotIn("확장자(", self.reason("README.xlsx"))

    def test_a_near_miss_never_names_a_field_from_another_group(self):
        reason = self.reason("2026 기술인증제 DS_1차수_온라인_quiz_and_essay_results.xlsx")
        self.assertNotIn("DE_1차수", reason)
        self.assertNotIn("DA_1차수", reason)

    def test_every_name_the_app_does_not_recognise_gets_a_non_empty_reason(self):
        for name in sample_names():
            if classify(name, 2026) is None:
                with self.subTest(name):
                    self.assertTrue(self.reason(name))


def option_names(script):
    """스크립트의 argparse 옵션 이름(--로 시작하는 것)을 소스에서 읽는다."""
    tree = ast.parse((BACKEND / script).read_text(encoding="utf-8"))
    return [arg.value for node in ast.walk(tree) if isinstance(node, ast.Call) and getattr(node.func, "attr", "") == "add_argument"
            for arg in node.args if isinstance(arg, ast.Constant) and isinstance(arg.value, str) and arg.value.startswith("--")]


class UsageDocumentTests(unittest.TestCase):
    """docs/변환기_사용법.md의 표가 코드의 표준 이름 · 옵션과 같은지. 코드를 고치면 이 문서도 같이 고친다."""

    @classmethod
    def setUpClass(cls):
        cls.document = (ROOT / "docs" / "변환기_사용법.md").read_text(encoding="utf-8")

    def test_every_sitting_has_its_row_in_the_standard_name_table(self):
        for sitting in SITTINGS.values():
            row = "| {} | {} | `{}` | `{}` | `{}` |".format(sitting.field, sitting.label, sitting.base, sitting.word_code, sitting.slug)
            with self.subTest(sitting.label):
                self.assertIn(row, self.document)

    def test_the_counts_and_the_pending_fields_match(self):
        self.assertIn("**변환하는 {}개**".format(len(SITTINGS)), self.document)
        self.assertIn("**변환하지 않는 {}개**".format(len(PENDING_FIELDS)), self.document)
        for field, note in PENDING_FIELDS.items():
            with self.subTest(field):
                self.assertIn(field, self.document)
                self.assertIn(note, self.document)

    def test_every_option_is_described(self):
        for script, heading in (("convert_real_inputs.py", "## 5. 옵션"), ("generate_standard_mock_inputs.py", "## 11. 모의 자료로 연습하기")):
            options = option_names(script)
            self.assertTrue(options, script)
            section = self.document.split(heading)[1].split("\n## ")[0]
            for option in options:
                with self.subTest(script=script, option=option):
                    self.assertIn("`" + option, section)


class SourceCompatibilityTests(unittest.TestCase):
    def test_module_parses_as_python_3_9(self):
        ast.parse((BACKEND / "standard_names.py").read_text(encoding="utf-8"), feature_version=(3, 9))

    def test_module_has_no_dependency_outside_the_standard_library(self):
        tree = ast.parse((BACKEND / "standard_names.py").read_text(encoding="utf-8"))
        imported = {alias.name.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.Import) for alias in node.names}
        imported |= {node.module.split(".")[0] for node in ast.walk(tree) if isinstance(node, ast.ImportFrom) and node.module}
        self.assertEqual({"re", "unicodedata", "dataclasses", "functools"}, imported)
        self.assertTrue(hasattr(names, "SITTINGS"))


if __name__ == "__main__":
    unittest.main()
