"""발송 흐름(FL-M*)의 환경 값 구조 테스트 (오프라인·결정적).

확인하는 것
(a) dataset·table·uri 어디에도 사이트 주소나 목록 GUID 같은 하드코딩 값이 없다.
(b) 모든 parameters 참조가 definition.parameters에 정의돼 있고, 환경 변수 파라미터의 metadata.schemaName이
    솔루션 ZIP의 환경 변수 정의와 맞는다.
(c) solutions 폴더에 풀어 둔 흐름 JSON과 솔루션 ZIP 안 사본이 같다.
그 밖에 테스트 수신자 확인 동작과 자식 흐름 참조, ZIP 구조(항목 순서·압축 방식·버전)를 고정한다.

새 흐름(FL-M04·FL-M05 등)을 solutions\\HRResultNotice_workflows에 추가하면 (a)~(c)는 자동으로 그 흐름에도 적용된다.
예약 발송(7-6)의 흐름 짜임·스냅샷 식·스키마·ZIP 등록은 파일 끝의 Scheduled* 클래스가 확인한다.
판정 표현식을 실제로 계산해 보는 검사는 test_notice_schedule_flows.py에 있다.
"""
import hashlib
import json
import re
import unittest
import zipfile
from pathlib import Path
from xml.etree import ElementTree

ROOT = Path(__file__).resolve().parent.parent
SOLUTIONS = ROOT.parent / "solutions"
FLOW_DIR = SOLUTIONS / "HRResultNotice_workflows"
FLOW_FILES = sorted(FLOW_DIR.glob("FL-M*.json"))

GUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
PARAMETER_REF = re.compile(r"parameters\('([^']+)'\)")
WHOLE_PARAMETER_REF = re.compile(r"^@parameters\('([^']+)'\)$")
LIST_IN_URI = re.compile(r"lists\(guid'@\{parameters\('([^']+)'\)\}'\)")
# 흐름이 쓰는 솔루션 내부 식별자 (환경에 따라 달라지는 값이 아니다)
INTERNAL_ID_KEYS = {"operationMetadataId", "workflowReferenceName"}
BUILT_IN_PARAMETERS = {"$authentication", "$connections"}

SITE_VARIABLE = "cto_HRNoticeSite"
NOTICE_LIST_VARIABLE = "cto_HRNoticeList"
RECIPIENT_LIST_VARIABLE = "cto_HRRecipientList"
SENDER_MAILBOX_VARIABLE = "cto_HRNoticeSenderMailbox"
DATA_SOURCE_TYPE, TEXT_TYPE = "100000004", "100000000"
# 대상자 행을 가리키는 uri의 표지: 대상자별 반복의 항목, 목록 전체 조회, 반송 처리(FL-M05)가 찾은 발송완료 행
RECIPIENT_ROW_MARKERS = ("items('대상자별_반복')", "/items?", "body('발송완료_행')")


def latest_solution_zip() -> Path:
    candidates = []
    for path in SOLUTIONS.glob("HRResultNotice_*.zip"):
        match = re.fullmatch(r"HRResultNotice_(\d+(?:_\d+)*)\.zip", path.name)
        if match:
            candidates.append((tuple(int(part) for part in match.group(1).split("_")), path))
    if not candidates:
        raise AssertionError("솔루션 ZIP(HRResultNotice_*.zip)이 없다")
    return max(candidates)[1]


SOLUTION_ZIP = latest_solution_zip()


def load_flow(path: Path) -> dict:
    return json.loads(path.read_bytes())


def definition_of(path: Path) -> dict:
    return load_flow(path)["properties"]["definition"]


def walk(node, path=()):
    """JSON 안의 모든 값을 (키 경로, 값)으로 돌려준다."""
    if isinstance(node, dict):
        for key, value in node.items():
            yield from walk(value, path + (key,))
    elif isinstance(node, list):
        for index, value in enumerate(node):
            yield from walk(value, path + (index,))
    else:
        yield path, node


def walk_actions(actions: dict):
    """If·Scope·Foreach 안쪽까지 모든 동작을 (이름, 동작)으로 돌려준다."""
    for name, action in actions.items():
        yield name, action
        for child in ("actions", "else"):
            inner = action.get(child)
            if isinstance(inner, dict):
                yield from walk_actions(inner.get("actions", inner) if child == "else" else inner)


def environment_definitions() -> dict:
    result = {}
    with zipfile.ZipFile(SOLUTION_ZIP) as zf:
        for name in zf.namelist():
            if name.startswith("environmentvariabledefinitions/") and name.endswith(".xml"):
                root = ElementTree.fromstring(zf.read(name))
                parent = root.find("parentdefinitionid/schemaname")
                result[root.attrib["schemaname"]] = {
                    "display": root.find("displayname").attrib["default"],
                    "parameterkey": root.findtext("parameterkey"),
                    "parent": parent.text if parent is not None else None,
                    "type": root.findtext("type"),
                }
    return result


def environment_parameters(definition: dict) -> dict:
    return {key: value for key, value in definition["parameters"].items() if key not in BUILT_IN_PARAMETERS}


def normalized(data: bytes) -> bytes:
    return data.replace(b"\r\n", b"\n").rstrip(b"\n")


def downstream(actions: dict, start: str) -> set:
    reached, frontier = set(), [start]
    while frontier:
        current = frontier.pop()
        for name, action in actions.items():
            if current in action.get("runAfter", {}) and name not in reached:
                reached.add(name)
                frontier.append(name)
    return reached


class EnvironmentDefinitionTests(unittest.TestCase):
    def test_solution_defines_the_four_environment_variables(self):
        definitions = environment_definitions()
        self.assertEqual(set(definitions), {SITE_VARIABLE, NOTICE_LIST_VARIABLE, RECIPIENT_LIST_VARIABLE, SENDER_MAILBOX_VARIABLE})
        self.assertEqual(definitions[SITE_VARIABLE]["parameterkey"], "dataset")
        self.assertIsNone(definitions[SITE_VARIABLE]["parent"])
        for list_variable in (NOTICE_LIST_VARIABLE, RECIPIENT_LIST_VARIABLE):
            self.assertEqual(definitions[list_variable]["parameterkey"], "table")
            self.assertEqual(definitions[list_variable]["parent"], SITE_VARIABLE)
        for data_source in (SITE_VARIABLE, NOTICE_LIST_VARIABLE, RECIPIENT_LIST_VARIABLE):
            self.assertEqual(definitions[data_source]["type"], DATA_SOURCE_TYPE)
        # 발송 사서함은 SharePoint 데이터 원본이 아니라 글자 값이다(반송 흐름 FL-M05의 트리거 사서함)
        self.assertEqual(definitions[SENDER_MAILBOX_VARIABLE], {
            "display": "HR 결과안내 발송 사서함", "parameterkey": None, "parent": None, "type": TEXT_TYPE,
        })


class FlowEnvironmentValueTests(unittest.TestCase):
    def test_flow_files_exist(self):
        self.assertGreaterEqual(len(FLOW_FILES), 3)

    def test_no_hard_coded_site_or_list_values(self):
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                raw = path.read_text(encoding="utf-8")
                self.assertNotIn("sharepoint.com", raw.lower())
                self.assertNotIn("tailspin", raw.lower())
                for keys, value in walk(load_flow(path)):
                    if not isinstance(value, str):
                        continue
                    key = keys[-1] if keys else None
                    if key in ("dataset", "table"):
                        self.assertRegex(value, WHOLE_PARAMETER_REF, f"{key}는 환경 변수 참조여야 한다: {'/'.join(map(str, keys))}")
                    elif key == "parameters/uri" and "lists(" in value:
                        self.assertRegex(value, LIST_IN_URI, f"uri의 목록은 환경 변수여야 한다: {'/'.join(map(str, keys))}")
                    if GUID.search(value):
                        self.assertIn(key, INTERNAL_ID_KEYS, f"하드코딩된 GUID: {'/'.join(map(str, keys))}")

    def test_parameter_references_are_defined(self):
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                definition = definition_of(path)
                referenced = set()
                for _, value in walk(definition["actions"]):
                    if isinstance(value, str):
                        referenced.update(PARAMETER_REF.findall(value))
                self.assertLessEqual(referenced, set(definition["parameters"]), "정의되지 않은 parameters 참조")
                self.assertGreaterEqual(referenced - BUILT_IN_PARAMETERS, set(environment_parameters(definition)), "참조하지 않는 환경 변수 파라미터")

    def test_environment_parameters_match_solution_definitions(self):
        definitions = environment_definitions()
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                for key, parameter in environment_parameters(definition_of(path)).items():
                    schema = parameter["metadata"]["schemaName"]
                    self.assertIn(schema, definitions)
                    self.assertEqual(key, f"{definitions[schema]['display']} ({schema})")
                    self.assertEqual(parameter["type"], "String")
                    self.assertEqual(parameter["defaultValue"], "", "환경 변수 파라미터의 기본값에 값을 다시 넣지 않는다")

    def test_every_variable_is_used_by_some_flow(self):
        used = set()
        for path in FLOW_FILES:
            used.update(p["metadata"]["schemaName"] for p in environment_parameters(definition_of(path)).values())
        self.assertEqual(used, set(environment_definitions()))

    def test_variables_are_used_in_their_own_role(self):
        definitions = environment_definitions()
        schema_of = {}
        for path in FLOW_FILES:
            for key, parameter in environment_parameters(definition_of(path)).items():
                schema_of[key] = parameter["metadata"]["schemaName"]
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                for name, action in walk_actions(definition_of(path)["actions"]):
                    parameters = action.get("inputs", {}).get("parameters") if isinstance(action.get("inputs"), dict) else None
                    if not isinstance(parameters, dict):
                        continue
                    if "dataset" in parameters:
                        site = WHOLE_PARAMETER_REF.match(parameters["dataset"]).group(1)
                        self.assertEqual(schema_of[site], SITE_VARIABLE, name)
                    if "table" in parameters:
                        table = schema_of[WHOLE_PARAMETER_REF.match(parameters["table"]).group(1)]
                        operation = action["inputs"]["host"]["operationId"]
                        # 항목 하나를 읽는 GetItem과 상태(NoticeStatus)로 거르는 조회는 결과안내 목록, 나머지 목록 조회는 대상자 목록
                        by_notice_status = "NoticeStatus" in str(parameters.get("$filter", ""))
                        expected = NOTICE_LIST_VARIABLE if operation == "GetItem" or by_notice_status else RECIPIENT_LIST_VARIABLE
                        self.assertEqual(table, expected, f"{name}: {operation}")
                    uri = parameters.get("parameters/uri")
                    if isinstance(uri, str) and "lists(" in uri:
                        table = schema_of[LIST_IN_URI.search(uri).group(1)]
                        # 대상자별 반복의 항목 ID·목록 전체 조회(/items?)·반송 처리가 찾은 행은 대상자 목록, 트리거 항목 ID는 결과안내 목록
                        by_recipient = any(marker in uri for marker in RECIPIENT_ROW_MARKERS)
                        expected = RECIPIENT_LIST_VARIABLE if by_recipient else NOTICE_LIST_VARIABLE
                        self.assertEqual(table, expected, name)
        self.assertEqual(set(schema_of.values()) - set(definitions), set())

    def test_the_sender_mailbox_variable_only_feeds_the_bounce_flow_trigger_and_its_own_address_exclusion(self):
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                definition = definition_of(path)
                keys = [key for key, parameter in environment_parameters(definition).items()
                        if parameter["metadata"]["schemaName"] == SENDER_MAILBOX_VARIABLE]
                uses = sorted("/".join(map(str, where)) for where, value in walk(definition)
                              if isinstance(value, str) and any(f"parameters('{key}')" in value for key in keys))
                if path.stem == "FL-M05":
                    self.assertEqual(len(keys), 1)
                    # 트리거의 사서함, 그리고 보낸 사서함 자신의 주소를 반송 대상 후보에서 빼는 제외 목록
                    self.assertEqual(uses, ["actions/제외_주소/inputs", "triggers/반송_메일_도착/inputs/parameters/mailboxAddress"])
                    trigger = definition["triggers"]["반송_메일_도착"]["inputs"]["parameters"]["mailboxAddress"]
                    self.assertEqual(trigger, f"@parameters('{keys[0]}')")
                else:
                    self.assertEqual(keys, [])
                    self.assertEqual(uses, [])


class SolutionZipTests(unittest.TestCase):
    def test_zip_copies_equal_unpacked_flow_files(self):
        with zipfile.ZipFile(SOLUTION_ZIP) as zf:
            workflow_entries = [name for name in zf.namelist() if name.startswith("Workflows/")]
            self.assertEqual(len(workflow_entries), len(FLOW_FILES))
            for path in FLOW_FILES:
                with self.subTest(flow=path.stem):
                    entries = [name for name in workflow_entries if re.fullmatch(rf"Workflows/{re.escape(path.stem)}_-[0-9A-F-]{{36}}\.json", name)]
                    self.assertEqual(len(entries), 1)
                    packed = zf.read(entries[0])
                    self.assertEqual(normalized(packed), normalized(path.read_bytes()))
                    self.assertEqual(json.loads(packed), load_flow(path))

    def test_zip_keeps_its_structure(self):
        with zipfile.ZipFile(SOLUTION_ZIP) as zf:
            self.assertIsNone(zf.testzip())
            names = zf.namelist()
            self.assertEqual(names[:2], ["customizations.xml", "solution.xml"])
            self.assertEqual(names[-1], "[Content_Types].xml")
            kinds = [name.split("/")[0] for name in names[2:-1]]
            self.assertEqual(kinds, sorted(kinds, key=["Workflows", "environmentvariabledefinitions"].index))
            self.assertTrue(all(info.compress_type == zipfile.ZIP_DEFLATED for info in zf.infolist()))

    def test_zip_version_matches_file_name(self):
        match = re.fullmatch(r"HRResultNotice_(\d+(?:_\d+)*)\.zip", SOLUTION_ZIP.name)
        with zipfile.ZipFile(SOLUTION_ZIP) as zf:
            version = ElementTree.fromstring(zf.read("solution.xml")).findtext("SolutionManifest/Version")
        self.assertEqual(version, match.group(1).replace("_", "."))


class TestRecipientGuardTests(unittest.TestCase):
    GATES = {"FL-M01": ("실행가능_확인", "대상자_조회"), "FL-M02": ("검증완료_확인", "승인요청_선점")}

    def test_empty_test_recipient_stops_before_anything_is_sent(self):
        for flow, (gate, first_step) in self.GATES.items():
            with self.subTest(flow=flow):
                actions = definition_of(FLOW_DIR / f"{flow}.json")["actions"]
                guard = actions["테스트수신자_확인"]
                self.assertEqual(guard["type"], "If")
                self.assertEqual(list(guard["runAfter"]), [gate])
                self.assertIn("body('안내_조회')?['TestRecipient']", json.dumps(guard["expression"], ensure_ascii=False))
                stop = guard["else"]["actions"]["테스트수신자_없음_종료"]
                self.assertEqual(stop["type"], "Terminate")
                self.assertEqual(stop["inputs"]["runStatus"], "Failed")
                self.assertEqual(stop["inputs"]["runError"]["code"], "TestRecipientEmpty")
                self.assertEqual(list(actions[first_step]["runAfter"]), ["테스트수신자_확인"])
                # 요청 선점·검증 게이트를 빼고는 모든 동작이 이 확인 뒤에서 실행된다
                upstream = {"안내_조회", "요청_선점", gate, "테스트수신자_확인"}
                self.assertEqual(set(actions) - upstream, downstream(actions, "테스트수신자_확인"))


class ChildFlowReferenceTests(unittest.TestCase):
    def test_child_flow_reference_is_the_solution_internal_id(self):
        with zipfile.ZipFile(SOLUTION_ZIP) as zf:
            child = next(name for name in zf.namelist() if name.startswith("Workflows/FL-M03_-"))
        internal_id = child[len("Workflows/FL-M03_-"):-len(".json")].lower()
        calls = [
            action
            for _, action in walk_actions(definition_of(FLOW_DIR / "FL-M02.json")["actions"])
            if action.get("type") == "Workflow"
        ]
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["inputs"]["host"]["workflowReferenceName"].lower(), internal_id)


# FL-M01 본문_자리_확인 식을 오프라인으로 돌려 보는 아주 작은 계산기.
# 이 식과 문제내용_작성이 쓰는 함수만 구현한다. 괄호·인수 짜임이 맞는지와 판정이 의도와 같은지를 본다.
# Power Automate 엔진을 대신하는 검증은 아니다(실제 식 평가는 가져온 뒤 흐름을 돌려 확인한다).
EXPRESSION_TOKEN = re.compile(r"'(?:[^']|'')*'|\d+|[A-Za-z_]+|\?\[|\[|\]|\(|\)|,")
PLACEHOLDER_LITERAL = re.compile(r"'\{\{(\w+)\}\}'")
GUARDS_TS = ROOT / "src" / "domain" / "noticeGuards.ts"
FUNCTIONS = {
    "or": lambda c, *a: any(a),
    "and": lambda c, *a: all(a),
    "not": lambda c, a: not a,
    "empty": lambda c, a: a is None or len(a) == 0,
    "trim": lambda c, a: a.strip(),
    "coalesce": lambda c, *a: next((value for value in a if value is not None), None),
    "contains": lambda c, text, part: part in text,
    "replace": lambda c, text, old, new: text.replace(old, new),
    "items": lambda c, name: c["items"][name],
    "body": lambda c, name: c["body"][name],
    "outputs": lambda c, name: c["outputs"][name],
    "actions": lambda c, name: c["actions"][name],
    "equals": lambda c, a, b: a == b,
    "greater": lambda c, a, b: a > b,
    "length": lambda c, a: len(a),
    "concat": lambda c, *a: "".join(a),
}


def tokenize(text: str) -> list:
    tokens, position = [], 0
    while position < len(text):
        if text[position].isspace():
            position += 1
            continue
        match = EXPRESSION_TOKEN.match(text, position)
        if not match:
            raise ValueError(f"알 수 없는 글자: {text[position:position + 12]!r}")
        tokens.append(match.group(0))
        position = match.end()
    return tokens


def parse(text: str):
    tokens, position = tokenize(text), 0

    def take(expected=None):
        nonlocal position
        if position >= len(tokens) or (expected is not None and tokens[position] != expected):
            raise ValueError(f"{expected!r}가 와야 하는 자리(토큰 {position})에서 식이 어긋났다")
        position += 1
        return tokens[position - 1]

    def expression():
        token = take()
        if token.startswith("'"):
            node = ("str", token[1:-1].replace("''", "'"))
        elif token.isdigit():
            node = ("num", int(token))
        elif re.fullmatch(r"[A-Za-z_]+", token):
            take("(")
            args = []
            if position < len(tokens) and tokens[position] != ")":
                args.append(expression())
                while position < len(tokens) and tokens[position] == ",":
                    take(",")
                    args.append(expression())
            take(")")
            node = ("call", token, args)
        else:
            raise ValueError(f"예상하지 못한 토큰 {token!r}")
        while position < len(tokens) and tokens[position] in ("?[", "["):
            take()
            key = take()
            if not key.startswith("'"):
                raise ValueError(f"속성 이름이 문자열이 아니다: {key!r}")
            take("]")
            node = ("get", node, key[1:-1].replace("''", "'"))
        return node

    tree = expression()
    if position != len(tokens):
        raise ValueError(f"식 뒤에 남은 토큰: {tokens[position:]}")
    return tree


def evaluate(node, context: dict):
    kind = node[0]
    if kind in ("str", "num"):
        return node[1]
    if kind == "get":
        base = evaluate(node[1], context)
        return base.get(node[2]) if isinstance(base, dict) else None
    _, name, args = node
    if name == "if":
        if len(args) != 3:
            raise ValueError("if는 인수 3개가 필요하다")
        return evaluate(args[1] if evaluate(args[0], context) else args[2], context)
    if name not in FUNCTIONS:
        raise ValueError(f"계산기에 없는 함수: {name}")
    return FUNCTIONS[name](context, *[evaluate(arg, context) for arg in args])


def guard_list(name: str) -> list:
    """src/domain/noticeGuards.ts의 허용 자리 목록 (앱이 쓰기 전에 거르는 기준)."""
    text = GUARDS_TS.read_text(encoding="utf-8")
    match = re.search(rf"export const {name}\b[^=]*=\s*\[([^\]]*)\]", text)
    assert match, f"{name}을 noticeGuards.ts에서 찾지 못했다"
    return re.findall(r'"([^"]+)"', match.group(1))


class BodyPlaceholderCheckTests(unittest.TestCase):
    """FL-M01 본문_자리_확인: 실제로 나갈 제목·본문에 치환 안 된 자리나 확정 전 문구가 있으면 그 대상자를 검증 오류로 센다."""

    @classmethod
    def setUpClass(cls):
        cls.loop = definition_of(FLOW_DIR / "FL-M01.json")["actions"]["대상자별_반복"]["actions"]
        cls.expression = cls.loop["본문_자리_확인"]["inputs"]

    def flagged(self, personal=None, body="<p>{{Name}}</p>{{ResultTable}}", subject="결과 안내 {{Name}}"):
        row = {} if personal is None else {"PersonalBodyHtml": personal}
        context = {"items": {"대상자별_반복": row}, "body": {"안내_조회": {"BodyHtml": body, "MailSubject": subject}}}
        return evaluate(parse(self.expression[1:]), context)

    def test_check_sits_between_duplicate_search_and_problem_text(self):
        self.assertEqual(self.loop["본문_자리_확인"]["runAfter"], {"중복_찾기": ["Succeeded"]})
        self.assertEqual(self.loop["문제내용_작성"]["runAfter"], {"본문_자리_확인": ["Succeeded"]})
        self.assertIn("outputs('본문_자리_확인')", self.loop["문제내용_작성"]["inputs"])

    def test_clean_bodies_pass_and_a_blank_personal_body_falls_back_to_the_common_body(self):
        for personal in (None, "", "   ", "<p>안녕하세요</p>"):
            self.assertFalse(self.flagged(personal=personal), repr(personal))

    def test_leftovers_in_the_common_body_are_flagged(self):
        for body in ("{{ResultPdfUrl}}", "{{ Name }}", "<p>(기간·방법 확정 후 입력)</p>", "{{Name}", "{{Unknown}}"):
            self.assertTrue(self.flagged(body=body), body)
            self.assertTrue(self.flagged(personal="  ", body=body), body)

    def test_personal_body_is_what_gets_sent_so_only_it_is_checked_when_present(self):
        self.assertFalse(self.flagged(personal="<p>안녕</p>", body="{{ResultPdfUrl}} 확정 후 입력"))
        for personal in ("<p>{{Oops}}</p>", "<p>{{Name}}</p>", "<p>확정 후 입력</p>"):
            self.assertTrue(self.flagged(personal=personal), personal)

    def test_subject_leftovers_are_flagged(self):
        self.assertFalse(self.flagged(subject="[인재육성팀] {{Name}}님"))
        for subject in ("{{Other}}", "{{Name}", "{{ Name }}"):
            self.assertTrue(self.flagged(subject=subject), subject)

    def test_allowed_placeholders_are_the_ones_the_sending_flows_replace(self):
        body_names, subject_names = set(), set()
        for flow in ("FL-M02", "FL-M03"):
            actions = definition_of(FLOW_DIR / f"{flow}.json")["actions"]
            for name, action in walk_actions(actions):
                if name == "본문_만들기":
                    body_names |= set(PLACEHOLDER_LITERAL.findall(action["inputs"]))
            for keys, value in walk(actions):
                if keys and keys[-1] == "emailMessage/Subject" and isinstance(value, str):
                    subject_names |= set(PLACEHOLDER_LITERAL.findall(value))
        self.assertEqual(body_names, set(guard_list("FLOW_BODY_PLACEHOLDERS")))
        self.assertEqual(subject_names, set(guard_list("FLOW_SUBJECT_PLACEHOLDERS")))
        for placeholder in body_names:
            self.assertFalse(self.flagged(body=f"<p>{{{{{placeholder}}}}}</p>"), placeholder)
        for placeholder in subject_names:
            self.assertFalse(self.flagged(subject=f"{{{{{placeholder}}}}}"), placeholder)

    def test_problem_text_counts_the_row_as_a_verification_error_only_when_flagged(self):
        row = {"RecipientEmail": "row", **{f"Value{n}": "값" for n in range(1, 6)}}
        labels = {f"Label{n}": f"항목{n}" for n in range(1, 6)}
        results = {}
        for flagged in (False, True):
            context = {
                "items": {"대상자별_반복": row},
                "body": {"안내_조회": labels, "중복_찾기": [row]},
                "outputs": {"본문_자리_확인": flagged},
                "actions": {"주소록_확인": {"status": "Succeeded"}},
            }
            results[flagged] = evaluate(parse(self.loop["문제내용_작성"]["inputs"][1:]), context)
        self.assertEqual(results[False], "")
        self.assertIn("치환 안 된 자리", results[True])
        self.assertTrue(results[True].endswith("; "))


# 예약 발송(7-6): FL-M02(승인 요청 때 갈래·승인 인정)·FL-M03(발송 직전 단일 판정)·FL-M04(5분 점검)의 짜임을 고정한다.
# 판정 식을 실제로 계산해 보는 검사는 test_notice_schedule_flows.py에 있다.
SCHEDULED_TS = ROOT / "src" / "domain" / "scheduledSend.ts"
SCHEMA_PATH = ROOT / "backend" / "notice_lists_schema.json"
RUN_AFTER_STATUSES = {"Succeeded", "Failed", "Skipped", "TimedOut"}
NESTED_KEYS = ("actions", "else", "default", "cases")
ACTION_REFERENCE = re.compile(r"\b(?:body|outputs|actions|result)\('([^']+)'\)")
ITEMS_REFERENCE = re.compile(r"\bitems\('([^']+)'\)")
VARIABLE_REFERENCE = re.compile(r"\bvariables\('([^']+)'\)")
NOTICE_ETAG = "@{body('안내_조회')?['@odata.etag']}"
REREAD_ETAG = "@{body('안내_재조회')?['@odata.etag']}"
REVERT_BODY = {"NoticeStatus": "작성중", "ApprovedBy": "", "ApprovedAt": None, "ApprovedSnapshot": ""}
SNAPSHOT_RENAMES = {"안내_재조회": "안내_조회", "대상자지문_재조회": "대상자지문_조회", "스냅샷_재구성": "스냅샷_구성", "스냅샷_재계산": "스냅샷_계산"}
# 원본(커밋 276b032) 그대로여야 하는 ZIP 항목의 SHA-256과, 반송 흐름(FL-M05)을 넣을 때 추가한 환경 변수 정의. 환경 변수 정의를 일부러 바꿀 때만 갱신한다
PINNED_ZIP_ENTRIES = {
    "environmentvariabledefinitions/cto_HRNoticeSite/environmentvariabledefinition.xml": "eacfe8b29ed6f57c1ee359cb0296a7529d21df53a72fe829a9e3b4cecf5195e4",
    "environmentvariabledefinitions/cto_HRNoticeList/environmentvariabledefinition.xml": "b20bebbe019550228f420f26c4995f45fbdb2b4b670e0f3f234e31043bf42fef",
    "environmentvariabledefinitions/cto_HRRecipientList/environmentvariabledefinition.xml": "34fe4ba91f6a3d55d00a8e39f18aa45767a2bfbaa2338da92c1712d248909473",
    "environmentvariabledefinitions/cto_HRNoticeSenderMailbox/environmentvariabledefinition.xml": "b569c0a195cd98ccb5e3ad600f8b6a81f704169e86bb566efb1e04db6f468195",
    "[Content_Types].xml": "282c0ebf9166f570a73192cb78a21d2046fc12fd51830665b375e1122a9de305",
}


def ts_number(name: str) -> int:
    match = re.search(rf"export const {name}\s*=\s*(\d+)\s*;", SCHEDULED_TS.read_text(encoding="utf-8"))
    assert match, f"{name}을 scheduledSend.ts에서 찾지 못했다"
    return int(match.group(1))


def ts_snapshot_fields() -> list:
    match = re.search(r"export const SNAPSHOT_NOTICE_FIELDS\s*=\s*\[(.*?)\]\s*as const", SCHEDULED_TS.read_text(encoding="utf-8"), re.S)
    assert match, "SNAPSHOT_NOTICE_FIELDS를 scheduledSend.ts에서 찾지 못했다"
    return re.findall(r'"([^"]+)"', match.group(1))


def zip_flow_guid(stem: str) -> str:
    prefix = f"Workflows/{stem}_-"
    with zipfile.ZipFile(SOLUTION_ZIP) as zf:
        entry = next(name for name in zf.namelist() if name.startswith(prefix))
    return entry[len(prefix):-len(".json")].lower()


def child_groups(action: dict) -> list:
    """If·Scope·Foreach·Switch 안쪽의 하위 동작 묶음을 모두 돌려준다 (walk_actions가 건너뛰는 Switch 분기까지)."""
    groups = []
    if isinstance(action.get("actions"), dict):
        groups.append(action["actions"])
    for key in ("else", "default"):
        inner = action.get(key)
        if isinstance(inner, dict) and isinstance(inner.get("actions"), dict):
            groups.append(inner["actions"])
    for case in (action.get("cases") or {}).values():
        if isinstance(case.get("actions"), dict):
            groups.append(case["actions"])
    return groups


def own_part(action: dict) -> dict:
    """하위 동작을 뺀 동작 자체 (If의 expression, Foreach의 foreach는 남는다)."""
    return {key: value for key, value in action.items() if key not in NESTED_KEYS}


class FlowIndex:
    """흐름 안 모든 동작의 위치를 모아 두고, 같은 묶음에서 앞서 실행되는 동작이 무엇인지 알려 준다."""

    def __init__(self, actions: dict):
        self.entries = {}
        self.duplicates = []
        self._collect(actions, None)

    def _collect(self, group: dict, parent):
        for name, action in group.items():
            if name in self.entries:
                self.duplicates.append(name)
            self.entries[name] = (parent, group, action)
            for inner in child_groups(action):
                self._collect(inner, name)

    def action(self, name: str) -> dict:
        return self.entries[name][2]

    def names_in(self, name: str, branch: str = "actions") -> list:
        """name 동작 안쪽 한 갈래(actions 또는 else)의 동작 이름을 정의 순서대로."""
        node = self.action(name)
        inner = node.get("else", {}) if branch == "else" else node
        return list(inner.get("actions", {}))

    def ancestors(self, name: str) -> list:
        chain, parent = [], self.entries[name][0]
        while parent is not None:
            chain.append(parent)
            parent = self.entries[parent][0]
        return chain[::-1]

    def earlier(self, name: str) -> set:
        group, seen, frontier = self.entries[name][1], set(), [name]
        while frontier:
            for before in group[frontier.pop()].get("runAfter", {}):
                if before in group and before not in seen:
                    seen.add(before)
                    frontier.append(before)
        return seen

    def inside(self, name: str) -> set:
        found = set()
        for inner in child_groups(self.action(name)):
            for child in inner:
                found.add(child)
                found |= self.inside(child)
        return found

    def visible_from(self, name: str) -> set:
        """name이 참조할 수 있는 동작: 자기와 바깥 묶음들에서 앞서 실행되는 동작(그 안쪽 포함)."""
        visible = set()
        for container in self.ancestors(name) + [name]:
            for before in self.earlier(container):
                visible.add(before)
                visible |= self.inside(before)
        return visible


def run_after_problems(group: dict, where: str = "") -> list:
    problems = []
    for name, action in group.items():
        for target, statuses in action.get("runAfter", {}).items():
            if target not in group or target == name:
                problems.append(f"{where}{name}: runAfter 대상 {target}이(가) 같은 묶음의 다른 동작이 아니다")
            if not statuses or not set(statuses) <= RUN_AFTER_STATUSES:
                problems.append(f"{where}{name}: runAfter 상태가 올바르지 않다 {statuses}")
        for inner in child_groups(action):
            problems += run_after_problems(inner, f"{where}{name} > ")
    return problems


def reference_problems(actions: dict) -> list:
    index = FlowIndex(actions)
    declared = {
        variable["name"]
        for _, _, action in index.entries.values()
        if action.get("type") == "InitializeVariable"
        for variable in action["inputs"]["variables"]
    }
    problems = []
    for name, (_, _, action) in index.entries.items():
        text = json.dumps(own_part(action), ensure_ascii=False)
        visible = index.visible_from(name)
        for target in sorted(set(ACTION_REFERENCE.findall(text))):
            if target not in index.entries:
                problems.append(f"{name}: 없는 동작 {target}을 참조한다")
            elif target not in visible:
                problems.append(f"{name}: 앞에서 실행되지 않는 동작 {target}을 참조한다")
        loops = [item for item in index.ancestors(name) if index.action(item).get("type") == "Foreach"]
        for loop in sorted(set(ITEMS_REFERENCE.findall(text))):
            if loop not in loops:
                problems.append(f"{name}: 바깥에 없는 반복 {loop}의 items를 참조한다")
        for variable in sorted(set(VARIABLE_REFERENCE.findall(text))):
            if variable not in declared:
                problems.append(f"{name}: 선언하지 않은 변수 {variable}을 참조한다")
    return problems


def http_parameters(index: FlowIndex, name: str) -> dict:
    return index.action(name)["inputs"]["parameters"]


def snapshot_formula(index: FlowIndex, fingerprint: str, build: str, calculate: str) -> list:
    """스냅샷을 만드는 세 동작의 입력을, 이름 차이만 맞춰 문자열로 돌려준다.
    지문 조회는 키 순서가 뜻을 바꾸지 않아 정렬하지만, 구성(Compose)은 키 순서가 곧 스냅샷 문자열의 순서라 그대로 둔다."""
    texts = []
    for name, sort_keys in ((fingerprint, True), (build, False), (calculate, False)):
        text = json.dumps(index.action(name)["inputs"], ensure_ascii=False, sort_keys=sort_keys)
        for old, new in SNAPSHOT_RENAMES.items():
            text = text.replace(old, new)
        texts.append(text)
    return texts


class ScheduledFlowIntegrityTests(unittest.TestCase):
    """모든 흐름 공통: 이름이 겹치지 않고, runAfter가 같은 묶음의 동작을 가리키며, 참조하는 동작이 앞에서 실행된다."""

    def test_every_flow_is_among_the_checked_flows(self):
        self.assertEqual([path.stem for path in FLOW_FILES], ["FL-M01", "FL-M02", "FL-M03", "FL-M04", "FL-M05"])

    def test_action_names_are_unique_and_run_after_is_consistent(self):
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                actions = definition_of(path)["actions"]
                index = FlowIndex(actions)
                self.assertEqual(index.duplicates, [])
                self.assertEqual(run_after_problems(actions), [])
                for name in index.entries:
                    self.assertNotIn(name, index.earlier(name), f"{name}: runAfter가 돌고 돈다")

    def test_references_point_to_actions_that_run_before(self):
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                self.assertEqual(reference_problems(definition_of(path)["actions"]), [])

    def test_the_checker_notices_a_broken_flow(self):
        broken = {
            "첫째": {"type": "Compose", "runAfter": {}, "inputs": "@outputs('셋째')"},
            "둘째": {"type": "Compose", "runAfter": {"없는동작": ["Succeeded"]}, "inputs": "x"},
            "셋째": {"type": "Compose", "runAfter": {"첫째": ["Succeeded"]}, "inputs": "@variables('미선언')"},
        }
        self.assertTrue(run_after_problems(broken))
        self.assertEqual(len(reference_problems(broken)), 2)


class ScheduledSendCheckTests(unittest.TestCase):
    """FL-M03: 발송 직전 한 곳에서 상태·승인 기록·예약 시각·허용 지연·내용 일치·알림 수신자를 판정한다."""

    @classmethod
    def setUpClass(cls):
        cls.actions = definition_of(FLOW_DIR / "FL-M03.json")["actions"]
        cls.index = FlowIndex(cls.actions)
        cls.check = cls.actions["발송전_점검"]["actions"]

    def test_allowed_delay_lives_in_one_compose_equal_to_the_typescript_spec(self):
        compose = self.actions["허용_지연_분"]
        self.assertEqual((compose["type"], compose["runAfter"]), ("Compose", {}))
        self.assertEqual(compose["inputs"], ts_number("SCHEDULE_LATE_MINUTES"))
        self.assertEqual(self.actions["즉시_응답"]["runAfter"], {"허용_지연_분": ["Succeeded"]})
        late = json.dumps(self.check["지연_확인"]["expression"], ensure_ascii=False)
        self.assertIn("outputs('허용_지연_분')", late)
        self.assertNotRegex(late, r"\b60\b")
        for other in ("FL-M02", "FL-M04"):
            self.assertNotIn("허용_지연", (FLOW_DIR / f"{other}.json").read_text(encoding="utf-8"), other)
        self.assertNotIn("addMinutes", (FLOW_DIR / "FL-M04.json").read_text(encoding="utf-8"))

    def test_immediate_window_equals_the_typescript_spec(self):
        gate = json.dumps(self.actions["승인_확인"]["expression"], ensure_ascii=False)
        self.assertIn(f"addMinutes(utcNow(), -{ts_number('IMMEDIATE_APPROVAL_WINDOW_MINUTES')})", gate)
        for text in ('"승인요청"', '"예약됨"', "ApprovedBy", "ApprovedAt", "ScheduledAt"):
            self.assertIn(text, gate)

    def test_check_runs_in_the_documented_order(self):
        self.assertEqual(self.actions["안내_조회"]["runAfter"], {"즉시_응답": ["Succeeded"]})
        self.assertEqual(self.actions["승인_확인"]["runAfter"], {"안내_조회": ["Succeeded"]})
        self.assertEqual(self.actions["발송전_점검"]["runAfter"], {"승인_확인": ["Succeeded"]})
        self.assertEqual(self.actions["점검장애처리"]["runAfter"], {"발송전_점검": ["Failed", "TimedOut"]})
        self.assertEqual(self.actions["발송시작_선점"]["runAfter"], {"발송전_점검": ["Succeeded"]})
        self.assertEqual(self.actions["마무리"]["runAfter"]["발송전_점검"], ["Succeeded"])

    def test_nothing_is_sent_before_the_check_passes(self):
        before_send = {"허용_지연_분", "즉시_응답", "안내_조회", "조회실패_종료", "승인_확인", "발송전_점검"}
        self.assertEqual(set(self.actions) - before_send, downstream(self.actions, "발송전_점검"))
        self.assertEqual(self.index.names_in("승인_확인", "else"), ["미승인_종료"])

    def test_pre_send_scope_chains_its_steps_in_order(self):
        names = list(self.check)
        self.assertEqual(names, ["알림수신자_확인", "지연_확인", "대상자지문_조회", "스냅샷_구성", "스냅샷_계산", "내용_확인"])
        self.assertEqual(self.check[names[0]]["runAfter"], {})
        for before, after in zip(names, names[1:]):
            self.assertEqual(self.check[after]["runAfter"], {before: ["Succeeded"]})

    def test_empty_test_recipient_stops_without_sending(self):
        guard = self.check["알림수신자_확인"]
        self.assertIn("body('안내_조회')?['TestRecipient']", json.dumps(guard["expression"], ensure_ascii=False))
        stop = guard["else"]["actions"]["테스트수신자_없음_종료"]
        self.assertEqual((stop["type"], stop["inputs"]["runStatus"], stop["inputs"]["runError"]["code"]), ("Terminate", "Failed", "TestRecipientEmpty"))

    def test_claim_and_reverts_use_the_etag_read_for_the_check(self):
        for name in ("발송시작_선점", "지연_되돌리기", "변경_되돌리기"):
            headers = http_parameters(self.index, name)["parameters/headers"]
            self.assertEqual(headers["X-HTTP-Method"], "MERGE", name)
            self.assertEqual(headers["IF-MATCH"], NOTICE_ETAG, name)

    def test_reverts_clear_the_approval_and_keep_the_scheduled_time(self):
        for name in ("지연_되돌리기", "변경_되돌리기"):
            body = json.loads(http_parameters(self.index, name)["parameters/body"])
            self.assertEqual(body, REVERT_BODY, name)
            self.assertNotIn("ScheduledAt", body)

    def test_late_and_changed_branches_revert_then_notify_then_end(self):
        branches = (
            ("지연_확인", ["지연_되돌리기", "지연_알림_메일", "지연_종료"], "넘겨 자동 발송하지 않았습니다. 확인 후 검증부터 다시 하세요"),
            ("내용_확인", ["변경_되돌리기", "변경_알림_메일", "변경_종료"], "승인 뒤 본문·대상자·예약 시각이 바뀌어 발송하지 않았습니다. 검증부터 다시 하세요"),
        )
        for decision, expected, message in branches:
            with self.subTest(decision=decision):
                self.assertEqual(self.index.names_in(decision, "else"), expected)
                revert, mail, end = (self.index.action(name) for name in expected)
                self.assertEqual(mail["runAfter"], {expected[0]: ["Succeeded"]})
                self.assertEqual(end["runAfter"], {expected[1]: ["Succeeded"]})
                self.assertEqual((end["type"], end["inputs"]["runStatus"]), ("Terminate", "Cancelled"))
                self.assertEqual(mail["inputs"]["parameters"]["emailMessage/To"], "@body('안내_조회')?['TestRecipient']")
                self.assertIn(message, mail["inputs"]["parameters"]["emailMessage/Body"])

    def test_check_failure_stops_the_run_without_sending(self):
        handler = self.actions["점검장애처리"]["actions"]
        self.assertEqual(list(handler), ["점검장애_메일", "점검장애_종료"])
        end = handler["점검장애_종료"]
        self.assertEqual((end["type"], end["inputs"]["runStatus"], end["inputs"]["runError"]["code"]), ("Terminate", "Failed", "PreSendCheckFailed"))
        self.assertEqual(set(end["runAfter"]["점검장애_메일"]), {"Succeeded", "Failed", "TimedOut", "Skipped"})


class ScheduledApprovalTests(unittest.TestCase):
    """FL-M02: 승인 뒤 내용이 그대로일 때만 승인으로 인정하고, 즉시·예약 갈래로 나눈다."""

    @classmethod
    def setUpClass(cls):
        cls.actions = definition_of(FLOW_DIR / "FL-M02.json")["actions"]
        cls.index = FlowIndex(cls.actions)
        cls.main = cls.actions["본처리"]["actions"]

    def test_snapshot_is_taken_before_any_test_mail_and_the_approval_request(self):
        names = list(self.main)
        self.assertEqual(names[:4], ["대상자지문_조회", "스냅샷_구성", "스냅샷_계산", "샘플_조회"])
        self.assertEqual(self.main["대상자지문_조회"]["runAfter"], {})
        for before, after in zip(names[:3], names[1:4]):
            self.assertEqual(self.main[after]["runAfter"], {before: ["Succeeded"]})
        self.assertGreaterEqual(downstream(self.main, "스냅샷_계산"), {"샘플별_반복", "승인_요청", "승인_여부"})

    def test_approval_text_comes_from_the_two_lines(self):
        details = self.index.action("승인_요청")["inputs"]["parameters"]["WebhookApprovalCreationInput/details"]
        self.assertIn("outputs('승인_첫줄')", details)
        self.assertIn("outputs('승인_끝줄')", details)
        self.assertEqual(self.main["승인_첫줄"]["runAfter"], {"발송_방식": ["Succeeded"]})
        self.assertEqual(self.main["승인_요청"]["runAfter"], {"승인_끝줄": ["Succeeded"]})

    def test_approval_is_accepted_only_if_status_and_snapshot_are_unchanged(self):
        self.assertEqual(self.index.names_in("승인_여부"), ["안내_재조회", "대상자지문_재조회", "스냅샷_재구성", "스냅샷_재계산", "승인_인정_확인"])
        accept = json.dumps(self.index.action("승인_인정_확인")["expression"], ensure_ascii=False)
        for text in ("body('안내_재조회')?['NoticeStatus']?['Value']", '"승인요청"', "outputs('스냅샷_계산')", "outputs('스냅샷_재계산')"):
            self.assertIn(text, accept)

    def test_modes_split_after_acceptance(self):
        self.assertEqual(self.index.names_in("승인_인정_확인"), ["방식_분기"])
        self.assertEqual(self.index.names_in("방식_분기"), ["승인정보_기록", "본발송_호출"])
        self.assertEqual(self.index.names_in("방식_분기", "else"), ["예약_기록", "예약확인_메일"])
        self.assertEqual(self.index.action("본발송_호출")["type"], "Workflow")
        self.assertIn('"immediate"', json.dumps(self.index.action("방식_분기")["expression"], ensure_ascii=False))
        for name in self.index.names_in("방식_분기", "else"):
            self.assertNotEqual(self.index.action(name)["type"], "Workflow", "예약 갈래는 FL-M03을 부르지 않는다")

    def test_approval_record_carries_the_snapshot_and_reservation_sets_the_status(self):
        immediate = http_parameters(self.index, "승인정보_기록")["parameters/body"]
        reserved = http_parameters(self.index, "예약_기록")["parameters/body"]
        self.assertNotIn("NoticeStatus", immediate)
        self.assertIn("'ApprovedSnapshot', outputs('스냅샷_계산')", immediate)
        self.assertIn("'NoticeStatus', '예약됨'", reserved)
        self.assertIn("'ApprovedSnapshot', outputs('스냅샷_계산')", reserved)

    def test_status_writes_use_the_etag_that_was_just_read(self):
        def match_header(name):
            return http_parameters(self.index, name)["parameters/headers"]["IF-MATCH"]

        for name in ("승인정보_기록", "예약_기록", "승인무효_되돌리기"):
            self.assertEqual(match_header(name), REREAD_ETAG, name)
        for name in ("승인요청_선점", "거부_되돌리기", "시간초과_되돌리기", "상태_되돌리기"):
            self.assertEqual(match_header(name), "*", name)
        self.assertEqual(match_header("요청_선점"), NOTICE_ETAG)

    def test_claim_and_invalid_approval_clear_the_previous_approval_too(self):
        claim = json.loads(http_parameters(self.index, "승인요청_선점")["parameters/body"])
        self.assertEqual(claim, {**REVERT_BODY, "NoticeStatus": "승인요청"})
        self.assertEqual(json.loads(http_parameters(self.index, "승인무효_되돌리기")["parameters/body"]), REVERT_BODY)

    def test_invalid_approval_reverts_only_when_the_status_is_still_requested(self):
        self.assertEqual(self.index.names_in("승인_인정_확인", "else"), ["무효_분기"])
        self.assertEqual(self.index.names_in("무효_분기"), ["승인무효_되돌리기", "승인무효_메일"])
        self.assertEqual(self.index.names_in("무효_분기", "else"), ["승인보류_메일"])
        condition = json.dumps(self.index.action("무효_분기")["expression"], ensure_ascii=False)
        self.assertIn("body('안내_재조회')?['NoticeStatus']?['Value']", condition)
        self.assertIn('"승인요청"', condition)
        self.assertEqual(self.index.action("승인보류_메일")["type"], "OpenApiConnection")
        self.assertEqual(self.index.action("승인보류_메일")["inputs"]["host"]["operationId"], "SendEmailV2")

    def test_every_new_step_stays_inside_the_failure_handled_scope(self):
        self.assertEqual(self.actions["실패처리"]["runAfter"], {"본처리": ["Failed", "TimedOut"]})
        new_steps = [
            "대상자지문_조회", "스냅샷_구성", "스냅샷_계산", "발송_방식", "승인_첫줄", "승인_끝줄", "안내_재조회", "대상자지문_재조회",
            "스냅샷_재구성", "스냅샷_재계산", "승인_인정_확인", "방식_분기", "승인정보_기록", "본발송_호출", "예약_기록", "예약확인_메일",
            "무효_분기", "승인무효_되돌리기", "승인무효_메일", "승인보류_메일",
        ]
        for name in new_steps:
            self.assertEqual(self.index.ancestors(name)[0], "본처리", name)

    def test_only_one_child_flow_call_remains_and_it_is_fl_m03(self):
        calls = [name for name, (_, _, action) in self.index.entries.items() if action.get("type") == "Workflow"]
        self.assertEqual(calls, ["본발송_호출"])
        host = self.index.action("본발송_호출")["inputs"]["host"]
        self.assertEqual(host["workflowReferenceName"].lower(), zip_flow_guid("FL-M03"))


class ScheduledPollingFlowTests(unittest.TestCase):
    """FL-M04: 5분마다 예약됨 안내를 찾아 도래한 건만 FL-M03에 넘긴다. 판정은 FL-M03이 맡는다."""

    @classmethod
    def setUpClass(cls):
        cls.flow = load_flow(FLOW_DIR / "FL-M04.json")
        cls.definition = cls.flow["properties"]["definition"]
        cls.actions = cls.definition["actions"]
        cls.index = FlowIndex(cls.actions)

    def test_trigger_is_a_five_minute_recurrence_with_one_run_at_a_time(self):
        self.assertEqual(len(self.definition["triggers"]), 1)
        trigger = next(iter(self.definition["triggers"].values()))
        self.assertEqual(trigger["type"], "Recurrence")
        self.assertEqual(trigger["recurrence"], {"frequency": "Minute", "interval": 5})
        self.assertEqual(trigger["runtimeConfiguration"]["concurrency"]["runs"], 1)

    def test_site_and_notice_list_come_from_environment_variables(self):
        schemas = {parameter["metadata"]["schemaName"] for parameter in environment_parameters(self.definition).values()}
        self.assertEqual(schemas, {SITE_VARIABLE, NOTICE_LIST_VARIABLE})
        query = http_parameters(self.index, "예약_조회")
        self.assertRegex(query["dataset"], WHOLE_PARAMETER_REF)
        self.assertRegex(query["table"], WHOLE_PARAMETER_REF)
        self.assertEqual(query["$filter"], "NoticeStatus eq '예약됨'")
        self.assertNotRegex(query["$filter"], r"\d{4}-\d{2}-\d{2}|datetime|ScheduledAt")

    def test_due_rows_are_picked_inside_the_flow_by_comparing_ticks(self):
        self.assertEqual(self.actions["현재_시각"]["inputs"], "@utcNow()")
        picker = self.actions["도래_추리기"]
        self.assertEqual(picker["type"], "Query")
        self.assertEqual(picker["inputs"]["from"], "@body('예약_조회')?['value']")
        self.assertIn("ticks(", picker["inputs"]["where"])
        self.assertIn("outputs('현재_시각')", picker["inputs"]["where"])
        loop = self.actions["도래_건별_호출"]
        self.assertEqual(loop["foreach"], "@body('도래_추리기')")
        self.assertEqual(loop["runtimeConfiguration"]["concurrency"]["repetitions"], 1)

    def test_it_only_calls_fl_m03_and_never_writes_state(self):
        calls = [name for name, (_, _, action) in self.index.entries.items() if action.get("type") == "Workflow"]
        self.assertEqual(calls, ["본발송_호출"])
        call = self.index.action("본발송_호출")["inputs"]
        self.assertEqual(call["host"]["workflowReferenceName"].lower(), zip_flow_guid("FL-M03"))
        self.assertEqual(call["body"], {"number": "@items('도래_건별_호출')?['ID']"})
        operations = {action["inputs"]["host"]["operationId"] for _, _, action in self.index.entries.values() if action.get("type") == "OpenApiConnection"}
        self.assertEqual(operations, {"GetItems", "SendEmailV2"})

    def test_a_failed_call_only_alerts_the_notice_owner_and_leaves_the_status(self):
        check = self.index.action("호출실패_알림_확인")
        self.assertEqual(check["runAfter"], {"본발송_호출": ["Failed", "TimedOut"]})
        self.assertIn("items('도래_건별_호출')?['TestRecipient']", json.dumps(check["expression"], ensure_ascii=False))
        self.assertEqual(self.index.names_in("호출실패_알림_확인"), ["호출실패_알림"])
        self.assertEqual(self.index.names_in("호출실패_알림_확인", "else"), [])
        mail = http_parameters(self.index, "호출실패_알림")
        self.assertEqual(mail["emailMessage/To"], "@items('도래_건별_호출')?['TestRecipient']")

    def test_connections_are_the_ones_the_other_flows_already_use(self):
        references = self.flow["properties"]["connectionReferences"]
        reference_of_fl_m03 = load_flow(FLOW_DIR / "FL-M03.json")["properties"]["connectionReferences"]
        self.assertTrue(set(references) <= set(reference_of_fl_m03))
        for name, reference in references.items():
            self.assertEqual(reference, reference_of_fl_m03[name])


class ScheduledSnapshotTests(unittest.TestCase):
    """승인 때 남기는 스냅샷(S1·S2)과 발송 직전 스냅샷(S3)은 같은 식이어야 하고, 구성은 scheduledSend.ts와 같다."""

    @classmethod
    def setUpClass(cls):
        cls.fl_m02 = FlowIndex(definition_of(FLOW_DIR / "FL-M02.json")["actions"])
        cls.fl_m03 = FlowIndex(definition_of(FLOW_DIR / "FL-M03.json")["actions"])

    def test_the_three_snapshot_formulas_are_identical(self):
        s1 = snapshot_formula(self.fl_m02, "대상자지문_조회", "스냅샷_구성", "스냅샷_계산")
        s2 = snapshot_formula(self.fl_m02, "대상자지문_재조회", "스냅샷_재구성", "스냅샷_재계산")
        s3 = snapshot_formula(self.fl_m03, "대상자지문_조회", "스냅샷_구성", "스냅샷_계산")
        self.assertEqual(s1, s2)
        self.assertEqual(s1, s3)
        self.assertEqual(self.fl_m03.action("스냅샷_계산")["inputs"], "@string(outputs('스냅샷_구성'))")

    def test_snapshot_keys_follow_the_typescript_spec(self):
        expected = ["v"] + ts_snapshot_fields() + ["ScheduledAt", "RecipientCount", "RecipientLatest"]
        for index, name in ((self.fl_m02, "스냅샷_구성"), (self.fl_m02, "스냅샷_재구성"), (self.fl_m03, "스냅샷_구성")):
            self.assertEqual(list(index.action(name)["inputs"]), expected, name)
        version = re.search(r'export const SNAPSHOT_VERSION\s*=\s*"([^"]+)"', SCHEDULED_TS.read_text(encoding="utf-8")).group(1)
        self.assertEqual(self.fl_m03.action("스냅샷_구성")["inputs"]["v"], version)

    def test_fingerprint_reads_only_id_and_modified_of_the_matching_recipients(self):
        uri = http_parameters(self.fl_m03, "대상자지문_조회")["parameters/uri"]
        self.assertIn("$select=Id,Modified", uri)
        self.assertIn("$orderby=Modified desc", uri)
        self.assertIn("NoticeCode eq '@{body('안내_조회')?['NoticeCode']}'", uri)
        self.assertRegex(uri, LIST_IN_URI)


class ScheduledStateModelTests(unittest.TestCase):
    def test_fl_m01_refuses_to_run_while_scheduled(self):
        gate = definition_of(FLOW_DIR / "FL-M01.json")["actions"]["실행가능_확인"]["expression"]
        allowed = re.search(r"createArray\(([^)]*)\)", json.dumps(gate, ensure_ascii=False)).group(1)
        self.assertEqual(re.findall(r"'([^']+)'", allowed), ["작성중", "검증완료", "발송종료", "중단"])

    def test_schema_has_the_schedule_columns_and_status_choice(self):
        lists = json.loads(SCHEMA_PATH.read_bytes())["lists"]
        notice = next(item for item in lists if any(field["name"] == "NoticeStatus" for field in item["fields"]))
        fields = {field["name"]: field for field in notice["fields"]}
        self.assertEqual(fields["ScheduledAt"]["type"], "DateTime")
        self.assertEqual(fields["ApprovedSnapshot"]["type"], "Note")
        for name in ("ScheduledAt", "ApprovedSnapshot"):
            self.assertFalse(fields[name].get("required"), name)
        self.assertEqual(fields["NoticeStatus"]["choices"], ["작성중", "검증완료", "승인요청", "예약됨", "발송중", "발송종료", "중단", "앱쓰기중"])


class ScheduledSolutionZipTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with zipfile.ZipFile(SOLUTION_ZIP) as zf:
            cls.names = zf.namelist()
            cls.customizations = ElementTree.fromstring(zf.read("customizations.xml"))
            cls.manifest = ElementTree.fromstring(zf.read("solution.xml"))
            cls.json_flows = {name: json.loads(zf.read(name)) for name in cls.names if name.startswith("Workflows/")}
            cls.digests = {name: hashlib.sha256(zf.read(name)).hexdigest() for name in cls.names}

    def workflow_elements(self):
        return self.customizations.findall("Workflows/Workflow")

    def test_all_five_flows_are_registered_with_unique_matching_ids(self):
        elements = self.workflow_elements()
        self.assertEqual([element.attrib["Name"][:6] for element in elements].count("FL-M05"), 1)
        self.assertEqual(sorted(element.attrib["Name"][:6] for element in elements), ["FL-M01", "FL-M02", "FL-M03", "FL-M04", "FL-M05"])
        ids = [element.attrib["WorkflowId"].strip("{}").lower() for element in elements]
        self.assertEqual(len(ids), len(set(ids)), "WorkflowId가 겹친다")
        for element in elements:
            entry = element.findtext("JsonFileName").lstrip("/")
            self.assertIn(entry, self.names)
            self.assertEqual(re.search(r"_-([0-9A-Fa-f-]{36})\.json$", entry).group(1).lower(), element.attrib["WorkflowId"].strip("{}").lower())

    def test_solution_manifest_lists_every_flow_once(self):
        roots = [item for item in self.manifest.iter("RootComponent") if item.attrib["type"] == "29"]
        listed = [item.attrib["id"].strip("{}").lower() for item in roots]
        registered = [element.attrib["WorkflowId"].strip("{}").lower() for element in self.workflow_elements()]
        self.assertEqual(len(listed), len(set(listed)))
        self.assertEqual(set(listed), set(registered))
        self.assertIn(zip_flow_guid("FL-M04"), listed)
        self.assertIn(zip_flow_guid("FL-M05"), listed)

    def test_every_connection_reference_a_flow_uses_is_declared_for_the_same_connector(self):
        declared = {
            element.attrib["connectionreferencelogicalname"]: element.findtext("connectorid")
            for element in self.customizations.iter("connectionreference")
        }
        for path in FLOW_FILES:
            with self.subTest(flow=path.stem):
                for key, reference in load_flow(path)["properties"]["connectionReferences"].items():
                    logical_name = reference["connection"]["connectionReferenceLogicalName"]
                    self.assertIn(logical_name, declared, key)
                    self.assertEqual(declared[logical_name], f"/providers/Microsoft.PowerApps/apis/{reference['api']['name']}", key)

    def test_descriptions_in_the_package_match_the_flow_definitions(self):
        for element in self.workflow_elements():
            flow = self.json_flows[element.findtext("JsonFileName").lstrip("/")]
            description = flow["properties"]["definition"].get("description")
            if description is None:
                continue
            self.assertEqual(element.attrib.get("Description"), description, element.attrib["Name"])
            self.assertEqual(element.find("Descriptions/Description").attrib["description"], description, element.attrib["Name"])

    def test_untouched_entries_keep_their_original_bytes(self):
        for name, digest in PINNED_ZIP_ENTRIES.items():
            self.assertEqual(self.digests[name], digest, name)


if __name__ == "__main__":
    unittest.main()
