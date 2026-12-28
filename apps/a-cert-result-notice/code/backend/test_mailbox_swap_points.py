"""공유 사서함 전환 교체 지점 목록(docs/라이브_반영_절차.md 14-A)이 코드와 맞는지 확인하는 테스트 (오프라인·결정적).

확인하는 것
(a) 가. 앱 표: 이름 · 행 · 값의 모양이 src/data/environment.ts의 선언과 같다. 사서함 값이 아니라고 밝힌 상수 3개 밖에
    표에 없는 상수가 environment.ts에 생기면 실패한다.
(b) 나. 흐름 표: SharedMailbox* 동작(트리거 포함)이 표와 같고, 사서함을 읽는 식 · 연결 참조가 표대로다. 담당자 알림 메일은
    모두 결과안내 TestRecipient로 간다. 흐름 JSON과 솔루션 ZIP에는 주소 모양의 글자가 없다.
(c) 다 · 라: environment.ts의 주소가 표에 적힌 파일 밖(코드 · 흐름 · 스크립트 · 솔루션 ZIP)에 없다. 라 표의 행이 실제 파일과
    같다. 주소가 든 솔루션 ZIP은 다 절에 적혀 있다. 빌더와 처리 흐름 기본 빌드에는 주소가 없다.
(d) 런북 · 보고 · 이 시험 파일에 environment.ts의 주소 · 사이트 호스트가 없고, 런북에는 example.* 밖의 주소가 없다.

주소 · 계정은 이 파일에 적지 않고 environment.ts에서 읽는다. 실패 문구에도 주소 값은 찍지 않고 파일 · 행 · 이름만 알린다.
행 번호가 어긋나면(예: environment.ts에 줄이 더해져 밀림) 실패 문구가 실제 행을 알려 주므로 런북 14-A 가 표의 행 열을 고친다.
앱 동작(테스트 모드를 끄면 TestRecipient가 PRODUCTION_TEST_RECIPIENT가 되고, 비어 있으면 결과안내를 쓰지 않고 오류로 멈춤)은
tests/noticeGuards.test.ts · tests/noticeLists.test.mjs가 확인한다. docs/ · tests/는 훑지 않는다(위 (d)의 문서 3개만 따로 본다).
"""
from __future__ import annotations

import json
import os
import re
import unittest
import zipfile
from functools import lru_cache
from pathlib import Path
from typing import NamedTuple
from urllib.parse import urlparse

ROOT = Path(__file__).resolve().parent.parent
RUNBOOK = ROOT / "docs" / "라이브_반영_절차.md"
REPORT = ROOT / "docs" / "Wave2_F_보고.md"
ENVIRONMENT_TS = ROOT / "src" / "data" / "environment.ts"
ENVIRONMENT_TS_PATH = "src/data/environment.ts"
SOLUTIONS = ROOT.parent / "solutions"
FLOW_DIR = SOLUTIONS / "HRResultNotice_workflows"
BUILDER = ROOT / "backend" / "build_simple_workflow.py"
BASELINE_WORKFLOWS = (ROOT / "backend" / "native_workflow.json", ROOT / "backend" / "native_simple_workflow.json")
SCAN_ROOTS = ("src", "backend", "solutions", "scripts", "agents")
SKIP_DIRS = {"node_modules", "__pycache__", ".git", "dist"}
MAX_SCAN_BYTES = 5 * 1024 * 1024

ADDRESS = re.compile(r"[^\s@;,]+@[^\s@;,]+\.[^\s@;,]+")
EMAIL_IN_TEXT = re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")
EXAMPLE_ADDRESS = re.compile(r".+@(?:[A-Za-z0-9-]+\.)*example\.(?:com|org|net)", re.IGNORECASE)
DECLARATION = re.compile(r"export const (\w+)(?::\s*[^=]+?)?\s*=\s*(.+?);\s*")
STRING_LITERAL = re.compile(r'"([^"]*)"|\'([^\']*)\'')
PARAMETER_REF = re.compile(r"parameters\('([^']+)'\)")

# 사서함 값이 아닌 앱 값. 14-A 가 표에 넣지 않고 표 아래 문장에서 이름만 밝힌다
NOT_MAILBOX = ("SITE_URL", "LIBRARY_ID", "COMMON_EXPLANATION_URL")
SENDER_CONNECTION, OUTLOOK_CONNECTION = "shared_office365_sender", "shared_office365"
SENDER_LOGICAL_NAME, OUTLOOK_LOGICAL_NAME = "cto_HRNoticeSender", "cto_HRNoticeOutlook"
SENDER_MAILBOX_VARIABLE = "cto_HRNoticeSenderMailbox"
KNOWN_MAIL_OPERATIONS = {"SendEmailV2", "SharedMailboxSendEmailV2", "SharedMailboxOnNewEmailV2"}
# 담당자 알림 메일의 받는 사람: 결과안내 TestRecipient. FL-M05는 같은 값을 알림_수신자 단계에서 한 번 읽어 쓴다
MANAGER_MAIL_RECIPIENTS = ("TestRecipient", "알림_수신자")


def lines_of(text: str) -> list[str]:
    return re.split(r"\r\n|\n", text)


def lines_with(text: str, needle: str) -> list[int]:
    return [number for number, line in enumerate(lines_of(text), start=1) if needle in line]


def read_text(path: Path) -> str:
    return path.read_text(encoding="utf-8")


def readable(path: Path) -> Path:
    """Windows는 경로가 260자를 넘으면(긴 경로 설정이 꺼져 있을 때) 파일을 못 열고 is_file()이 조용히 False를 돌려준다.
    확장 경로 접두사를 붙여 그런 파일도 훑게 한다"""
    prefix = "\\\\?\\"
    return Path(prefix + str(path)) if os.name == "nt" and not str(path).startswith(prefix) else path


def non_example_addresses(text: str) -> list[str]:
    return [found for found in EMAIL_IN_TEXT.findall(text) if not EXAMPLE_ADDRESS.fullmatch(found)]


# ---------------------------------------------------------------- environment.ts

class Constant(NamedTuple):
    name: str
    line: int
    raw: str  # 값 부분 그대로(끝의 세미콜론 앞까지)


@lru_cache(maxsize=None)
def read_constants() -> dict:
    found = {}
    for number, line in enumerate(lines_of(read_text(ENVIRONMENT_TS)), start=1):
        if not line.startswith("export const "):
            continue
        match = DECLARATION.fullmatch(line)
        if match is None:
            raise AssertionError(f"environment.ts {number}행: 한 줄에 끝나지 않는 선언은 이 시험이 읽지 못한다. 시험의 읽기 방법을 고친다")
        found[match.group(1)] = Constant(match.group(1), number, match.group(2).strip())
    return found


def string_literals(raw: str) -> list[str]:
    return [double or single for double, single in STRING_LITERAL.findall(raw)]


def as_string(raw: str):
    """값 전체가 문자열 하나면 그 내용, 아니면 None"""
    match = STRING_LITERAL.fullmatch(raw)
    if match is None:
        return None
    return match.group(1) if match.group(1) is not None else match.group(2)


def shape_problem(shape: str, raw: str):
    """값이 표의 「값의 모양」과 다르면 이유를, 같으면 None을 돌려준다"""
    text = as_string(raw)
    if shape == "주소 1개":
        return None if text is not None and ADDRESS.fullmatch(text) else "주소 1개가 아니다"
    if shape == "주소 1개 이상(;)":
        parts = [part.strip() for part in text.split(";")] if text is not None else []
        ok = bool(parts) and all(ADDRESS.fullmatch(part) for part in parts)
        return None if ok else "세미콜론으로 이은 주소 1개 이상이 아니다"
    if shape == "참·거짓":
        return None if raw in ("true", "false") else "true 또는 false가 아니다"
    if shape == "주소 배열":
        items = string_literals(raw) if re.fullmatch(r"\[.*\](?:\s+as\s+const)?", raw) else []
        return None if items and all(ADDRESS.fullmatch(item) for item in items) else "주소가 1개 이상 든 배열이 아니다"
    if shape == "주소 1개 또는 빈 문자열":
        ok = text is not None and (text == "" or ADDRESS.fullmatch(text))
        return None if ok else "주소 1개 또는 빈 문자열이 아니다"
    return f"알 수 없는 값의 모양 「{shape}」. 이 시험의 shape_problem에 더한다"


@lru_cache(maxsize=None)
def environment_addresses() -> dict:
    """environment.ts의 값에 든 주소(소문자) → 그 주소를 가진 상수 이름"""
    found = {}
    for name, constant in read_constants().items():
        for text in string_literals(constant.raw):
            for part in text.split(";"):
                if ADDRESS.fullmatch(part.strip()):
                    found.setdefault(part.strip().lower(), name)
    return found


@lru_cache(maxsize=None)
def private_strings() -> tuple:
    """문서 · 시험에 적으면 안 되는 값: 주소, 주소의 도메인, 사이트 호스트"""
    values = set(environment_addresses())
    values |= {address.split("@", 1)[1] for address in list(values)}
    site = as_string(read_constants()["SITE_URL"].raw) if "SITE_URL" in read_constants() else None
    if site:
        values.add((urlparse(site).hostname or "").lower())
    return tuple(sorted(item for item in values if item and "example" not in item))


# ---------------------------------------------------------------- 런북 14-A

class Section(NamedTuple):
    lines: list

    @property
    def text(self) -> str:
        return "\n".join(self.lines)

    def rows(self, width: int) -> list:
        """표의 데이터 행(머리글 · 구분선 제외)을 칸 문자열 목록으로 돌려준다"""
        table = [line.strip() for line in self.lines if line.lstrip().startswith("|")]
        if len(table) < 3:
            raise AssertionError("표가 없거나 머리글 · 구분선 · 데이터 행이 모자란다")
        result = []
        for line in table[2:]:
            cells = [cell.strip().strip("`") for cell in line.strip("|").split("|")]
            if len(cells) != width:
                raise AssertionError(f"표의 칸 수가 {width}이어야 한다(실제 {len(cells)}): {line[:60]}")
            result.append(cells)
        return result


@lru_cache(maxsize=None)
def swap_list() -> dict:
    text = read_text(RUNBOOK)
    start = re.search(r"^### 14-A\.", text, re.MULTILINE)
    if start is None:
        raise AssertionError("런북에 「### 14-A.」 절이 없다")
    rest = text[start.end():]
    stop = re.search(r"^## ", rest, re.MULTILINE)
    sections, current = {}, None
    for line in lines_of(rest[: stop.start()] if stop else rest):
        heading = re.match(r"#### ([가나다라])\.", line)
        if heading:
            current = heading.group(1)
            sections[current] = []
        elif current is not None:
            sections[current].append(line)
    missing = [name for name in "가나다라" if name not in sections]
    if missing:
        raise AssertionError(f"런북 14-A에 소절이 없다: {missing}")
    return {name: Section(lines) for name, lines in sections.items()}


# ---------------------------------------------------------------- 흐름

@lru_cache(maxsize=None)
def flow_properties() -> dict:
    return {path.stem: json.loads(path.read_bytes())["properties"] for path in sorted(FLOW_DIR.glob("FL-M*.json"))}


def iter_actions(actions: dict, trail: tuple = ()):
    """동작 이름을 /로 이은 경로와 동작을 돌려준다. else · 분기(case:) · default는 경로에 한 칸으로 들어간다"""
    for name, action in actions.items():
        here = trail + (name,)
        yield "/".join(here), action
        if isinstance(action.get("actions"), dict):
            yield from iter_actions(action["actions"], here)
        otherwise = action.get("else")
        if isinstance(otherwise, dict) and isinstance(otherwise.get("actions"), dict):
            yield from iter_actions(otherwise["actions"], here + ("else",))
        for case_name, case in (action.get("cases") or {}).items():
            if isinstance(case.get("actions"), dict):
                yield from iter_actions(case["actions"], here + (f"case:{case_name}",))
        default = action.get("default")
        if isinstance(default, dict) and isinstance(default.get("actions"), dict):
            yield from iter_actions(default["actions"], here + ("default",))


@lru_cache(maxsize=None)
def all_operations() -> tuple:
    """(흐름, 경로, 동작 또는 트리거). 트리거의 경로는 이름 그대로다"""
    result = []
    for flow, properties in flow_properties().items():
        definition = properties["definition"]
        for name, trigger in definition.get("triggers", {}).items():
            result.append((flow, name, trigger))
        for path, action in iter_actions(definition.get("actions", {})):
            result.append((flow, path, action))
    return tuple(result)


def host_of(operation: dict) -> dict:
    inputs = operation.get("inputs")
    host = inputs.get("host") if isinstance(inputs, dict) else None
    return host if isinstance(host, dict) else {}


def parameters_of(operation: dict) -> dict:
    inputs = operation.get("inputs")
    parameters = inputs.get("parameters") if isinstance(inputs, dict) else None
    return parameters if isinstance(parameters, dict) else {}


def mailbox_expression(operation: dict) -> str:
    for key, value in parameters_of(operation).items():
        if key.lower().endswith("mailboxaddress"):
            return str(value)
    return ""


def operation_id(operation: dict) -> str:
    return str(host_of(operation).get("operationId", ""))


def latest_solution_zip() -> Path:
    candidates = []
    for path in SOLUTIONS.glob("HRResultNotice_*.zip"):
        match = re.fullmatch(r"HRResultNotice_(\d+(?:_\d+)*)\.zip", path.name)
        if match:
            candidates.append((tuple(int(part) for part in match.group(1).split("_")), path))
    if not candidates:
        raise AssertionError("솔루션 ZIP(HRResultNotice_*.zip)이 없다")
    return max(candidates)[1]


# ---------------------------------------------------------------- 저장소 훑기

def files_to_scan():
    for root in SCAN_ROOTS:
        base = ROOT / root
        if not base.is_dir():
            continue
        for path in sorted(base.rglob("*")):
            if (
                readable(path).is_file()
                and not SKIP_DIRS & set(path.relative_to(ROOT).parts)
                and readable(path).stat().st_size <= MAX_SCAN_BYTES
            ):
                yield path


def texts_in(path: Path):
    """(표시 이름, 글자). ZIP이면 안쪽 파일마다 하나씩 돌려준다"""
    shown = path.relative_to(ROOT).as_posix()
    if path.suffix.lower() == ".zip":
        with zipfile.ZipFile(readable(path)) as archive:
            for name in archive.namelist():
                yield f"{shown}!{name}", archive.read(name).decode("utf-8", "ignore")
    else:
        yield shown, readable(path).read_bytes().decode("utf-8", "ignore")


# ---------------------------------------------------------------- 시험

class AppTableTests(unittest.TestCase):
    maxDiff = None

    def rows(self) -> list:
        return swap_list()["가"].rows(6)

    def test_every_mailbox_constant_has_exactly_one_row(self):
        constants = read_constants()
        names = [row[2] for row in self.rows()]
        self.assertEqual(len(names), len(set(names)), "14-A 가 표에 같은 이름의 행이 둘 이상이다")
        unknown = [name for name in names if name not in constants]
        self.assertEqual([], unknown, f"표에 있지만 environment.ts에 없는 상수: {unknown}")
        missing = [name for name in constants if name not in NOT_MAILBOX and name not in names]
        self.assertEqual(
            [],
            missing,
            f"environment.ts에 있지만 14-A 가 표에도 NOT_MAILBOX에도 없는 상수: {missing}. "
            "사서함 · 계정 값이면 표에 행을 더하고, 아니면 이 시험의 NOT_MAILBOX와 표 아래 문장에 이름을 더한다",
        )

    def test_rows_point_at_the_declaration_lines(self):
        constants = read_constants()
        wrong, actual = [], []
        for file, line, name, *_ in self.rows():
            self.assertEqual(ENVIRONMENT_TS_PATH, file, f"{name} 행의 파일이 {ENVIRONMENT_TS_PATH}가 아니다")
            self.assertTrue(line.isdigit(), f"{name} 행의 행 번호가 숫자가 아니다: {line}")
            if name in constants:
                actual.append(f"{name}={constants[name].line}")
                if constants[name].line != int(line):
                    wrong.append(f"{name}: 표 {line} / 실제 {constants[name].line}")
        self.assertEqual(
            [],
            wrong,
            "런북 14-A 가 표의 행 번호가 environment.ts와 다르다. 표의 행 열을 실제 행으로 고친다(실제: " + ", ".join(actual) + ")",
        )

    def test_value_shapes_match_the_code(self):
        constants = read_constants()
        problems = []
        for _, _, name, shape, *_ in self.rows():
            if name in constants:
                reason = shape_problem(shape, constants[name].raw)
                if reason:
                    problems.append(f"{name}: {reason}")
        self.assertEqual([], problems, "14-A 가 표의 「값의 모양」이 코드와 다르다")

    def test_non_mailbox_constants_are_named_and_hold_no_address(self):
        constants = read_constants()
        note = swap_list()["가"].text
        for name in NOT_MAILBOX:
            self.assertIn(name, note, f"14-A 가 표 아래 문장에 {name}이 없다")
            if name in constants:
                held = [text for text in string_literals(constants[name].raw) if ADDRESS.fullmatch(text)]
                self.assertEqual(0, len(held), f"{name}에 주소 모양의 글자가 {len(held)}개 있다. 사서함 값이면 NOT_MAILBOX에서 빼고 표에 행을 더한다")

    def test_every_row_says_what_to_do_at_the_switch(self):
        for file, line, name, shape, change, usage in self.rows():
            self.assertTrue(change and usage, f"{name} 행에 「공유 사서함 전환 때」 · 「어디에 쓰이나」 칸이 비었다")

    def test_test_mode_off_behavior_is_documented(self):
        rows = {row[2]: row for row in self.rows()}
        self.assertIn("PRODUCTION_TEST_RECIPIENT", rows["NOTICE_TEST_MODE"][4], "테스트 모드 행이 PRODUCTION_TEST_RECIPIENT를 먼저 채우라고 하지 않는다")
        usage = rows["PRODUCTION_TEST_RECIPIENT"][5]
        self.assertIn("TestRecipient", usage)
        self.assertIn("비어 있으면", usage)
        self.assertIn("쓰지 않고", usage, "빈 값이면 앱이 결과안내를 쓰지 않고 멈춘다는 문장이 없다")


class FlowTableTests(unittest.TestCase):
    maxDiff = None

    def rows(self) -> list:
        return swap_list()["나"].rows(5)

    def test_shared_mailbox_operations_match_the_table(self):
        actual = {(flow, path, operation_id(op)) for flow, path, op in all_operations() if operation_id(op).startswith("SharedMailbox")}
        listed = {(flow, path, operation) for flow, path, operation, *_ in self.rows()}
        self.assertEqual(
            ([], []),
            (sorted(listed - actual), sorted(actual - listed)),
            "14-A 나 표와 흐름 JSON의 SharedMailbox* 동작이 다르다(왼쪽: 표에만 있음, 오른쪽: 흐름에만 있음)",
        )

    def test_mail_operations_are_all_known(self):
        found = {operation_id(op) for _, _, op in all_operations() if re.search("mail", operation_id(op), re.IGNORECASE)}
        self.assertEqual(set(), found - KNOWN_MAIL_OPERATIONS, "새 메일 동작 종류가 생겼다. 14-A 나에 어디의 사서함 · 계정을 쓰는지 적고 이 시험의 KNOWN_MAIL_OPERATIONS에 더한다")

    def test_mailbox_source_matches_the_table(self):
        operations = {(flow, path): op for flow, path, op in all_operations()}
        for flow, path, operation, source, _ in self.rows():
            op = operations.get((flow, path))
            self.assertIsNotNone(op, f"{flow} {path} 동작이 없다")
            expression = mailbox_expression(op)
            if SENDER_MAILBOX_VARIABLE in source:
                parameters = flow_properties()[flow]["definition"]["parameters"]
                schema_names = [(parameters.get(ref) or {}).get("metadata", {}).get("schemaName") for ref in PARAMETER_REF.findall(expression)]
                self.assertEqual([SENDER_MAILBOX_VARIABLE], schema_names, f"{flow} {path}의 사서함 식이 환경 변수 {SENDER_MAILBOX_VARIABLE}를 읽지 않는다")
            elif "SenderMailbox" in source:
                self.assertTrue("['SenderMailbox']" in expression, f"{flow} {path}의 사서함 식이 결과안내 SenderMailbox 열을 읽지 않는다")
            else:
                self.fail(f"{flow} {path}: 「사서함을 읽는 곳」 칸을 해석하지 못한다. 이 시험에 읽는 방법을 더한다")

    def test_connection_references_match_the_text(self):
        note = swap_list()["나"].text
        self.assertRegex(note, rf"{SENDER_LOGICAL_NAME}(?!Mailbox)", f"14-A 나에 연결 참조 {SENDER_LOGICAL_NAME}가 없다")
        self.assertIn(OUTLOOK_LOGICAL_NAME, note, f"14-A 나에 연결 참조 {OUTLOOK_LOGICAL_NAME}가 없다")
        expected = {
            "SharedMailboxSendEmailV2": (SENDER_CONNECTION, SENDER_LOGICAL_NAME),
            "SharedMailboxOnNewEmailV2": (SENDER_CONNECTION, SENDER_LOGICAL_NAME),
            "SendEmailV2": (OUTLOOK_CONNECTION, OUTLOOK_LOGICAL_NAME),
        }
        for flow, path, op in all_operations():
            if operation_id(op) not in expected:
                continue
            connection, logical = expected[operation_id(op)]
            self.assertEqual(connection, host_of(op).get("connectionName"), f"{flow} {path}의 연결이 {connection}가 아니다")
            references = flow_properties()[flow]["connectionReferences"]
            actual = references.get(connection, {}).get("connection", {}).get("connectionReferenceLogicalName")
            self.assertEqual(logical, actual, f"{flow}의 {connection} 연결 참조 이름이 다르다")

    def test_manager_mails_go_to_the_notice_test_recipient(self):
        for flow, path, op in all_operations():
            if operation_id(op) == "SendEmailV2":
                recipient = str(parameters_of(op).get("emailMessage/To", ""))
                self.assertTrue(any(name in recipient for name in MANAGER_MAIL_RECIPIENTS), f"{flow} {path}: 받는 사람이 결과안내 TestRecipient가 아니다")

    def test_flows_and_solution_hold_no_address(self):
        for flow, path, op in all_operations():
            found = non_example_addresses(json.dumps(op, ensure_ascii=False))
            self.assertEqual(0, len(found), f"{flow} {path}에 주소 모양의 글자 {len(found)}개가 있다. 주소는 흐름이 아니라 데이터(결과안내 열 · 환경 변수 값)에 둔다")
        with zipfile.ZipFile(latest_solution_zip()) as archive:
            holding = [name for name in archive.namelist() if non_example_addresses(archive.read(name).decode("utf-8", "ignore"))]
        self.assertEqual([], holding, f"{latest_solution_zip().name}에 주소 모양의 글자가 든 파일이 있다")

    def test_sender_mailbox_variable_is_defined_in_the_solution(self):
        with zipfile.ZipFile(latest_solution_zip()) as archive:
            names = [name for name in archive.namelist() if SENDER_MAILBOX_VARIABLE in name]
        self.assertTrue(names, f"{latest_solution_zip().name}에 환경 변수 {SENDER_MAILBOX_VARIABLE} 정의가 없다")


class AddressPlacementTests(unittest.TestCase):
    maxDiff = None

    def test_environment_addresses_appear_only_at_the_listed_places(self):
        sections = swap_list()
        listed = {row[0] for row in sections["가"].rows(6)} | {row[0] for row in sections["라"].rows(5)}
        addresses = environment_addresses()
        self.assertTrue(addresses, "environment.ts에서 주소를 하나도 읽지 못했다. 이 시험의 읽기 방법을 확인한다")
        stray = []
        for path in files_to_scan():
            if path.relative_to(ROOT).as_posix() in listed:
                continue
            for shown, text in texts_in(path):
                lowered = text.lower()
                for address, owner in addresses.items():
                    if address in lowered:
                        stray.append(f"{shown} {lines_with(lowered, address)[:5]}행({owner}의 주소)")
        self.assertEqual(
            [],
            stray,
            "environment.ts의 주소가 교체 지점 목록에 없는 곳에 있다. 거기에 정말 필요하면 런북 14-A 가 · 라 표에 행을 더하고, 아니면 값을 지운다",
        )

    def test_account_rows_match_the_files(self):
        for file, line, name, *_ in swap_list()["라"].rows(5):
            path = ROOT / file
            self.assertTrue(path.is_file(), f"14-A 라 표의 파일이 없다: {file}")
            self.assertTrue(line.isdigit(), f"{file}의 행 번호가 숫자가 아니다: {line}")
            lines = lines_of(read_text(path))
            self.assertLessEqual(int(line), len(lines), f"{file}에 {line}행이 없다")
            text = lines[int(line) - 1]
            self.assertTrue(EMAIL_IN_TEXT.search(text), f"{file} {line}행에 주소 모양의 글자가 없다. 표의 행 번호를 실제 행으로 고친다")
            if re.fullmatch(r"[A-Za-z_]\w*", name):
                self.assertTrue(name in text, f"{file} {line}행에 {name}이 없다. 표의 행 번호를 실제 행으로 고친다")

    def test_zip_with_a_foreign_address_is_named_in_section_da(self):
        note = swap_list()["다"].text
        carrying = []
        for path in sorted(SOLUTIONS.glob("*.zip")):
            with zipfile.ZipFile(path) as archive:
                if any(non_example_addresses(archive.read(name).decode("utf-8", "ignore")) for name in archive.namelist()):
                    carrying.append(path.name)
        unnamed = [name for name in carrying if name not in note]
        self.assertEqual([], unnamed, f"주소 모양의 글자가 든 솔루션 ZIP이 14-A 다에 없다: {unnamed}. 주소 값은 적지 말고 그 ZIP을 Contoso에 올리는지만 적는다")
        for name in re.findall(r"`solutions/([^`]+\.zip)`", note):
            self.assertTrue((SOLUTIONS / name).is_file(), f"14-A 다가 말하는 ZIP이 없다: {name}")

    def test_builder_and_baseline_workflows_hold_no_address(self):
        for path in (BUILDER, *BASELINE_WORKFLOWS):
            found = non_example_addresses(read_text(path))
            self.assertEqual(0, len(found), f"{path.name}에 주소 모양의 글자 {len(found)}개가 있다")

    def test_notify_recipient_is_a_build_argument(self):
        builder = read_text(BUILDER)
        for needle in ("--notify-to", "CONTOSO_NOTIFY_TO"):
            self.assertIn(needle, builder, f"빌더에 {needle}가 없다")
        self.assertIn("--notify-to", swap_list()["다"].text, "14-A 다에 --notify-to 설명이 없다")


class DocumentPrivacyTests(unittest.TestCase):
    def test_documents_and_this_test_hold_no_environment_values(self):
        self.assertTrue(private_strings(), "environment.ts에서 지킬 값을 하나도 읽지 못했다")
        for path in (RUNBOOK, REPORT, Path(__file__)):
            lowered = read_text(path).lower()
            leaked = {item: lines_with(lowered, item) for item in private_strings() if item in lowered}
            if leaked:
                numbers = sorted({number for lines in leaked.values() for number in lines})[:8]
                self.fail(f"{path.name}에 environment.ts의 주소 · 호스트 {len(leaked)}종이 있다(행 {numbers}). 값은 적지 말고 역할로 적는다")

    def test_runbook_holds_only_example_addresses(self):
        text = read_text(RUNBOOK)
        found = non_example_addresses(text)
        self.assertEqual(0, len(found), f"런북에 example.* 밖의 주소 모양의 글자 {len(found)}개가 있다")


if __name__ == "__main__":
    unittest.main()
