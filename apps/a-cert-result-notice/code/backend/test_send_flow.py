"""발송(FL-M03)과 재발송 절차(FL-M01 → FL-M02 → FL-M03)를 오프라인에서 끝까지 돌려 보는 시험.

SharePoint 두 목록(결과안내 한 건 + 대상자 행)과 공유 사서함을 하나의 가짜 세상(World)으로 만들고, 실제 흐름 JSON 세 개를
그 세상에 차례로 돌린다. 흐름 하나가 남긴 상태(안내 상태 · CheckResult · SendStatus · ETag · Modified)를 다음 흐름이 그대로
읽으므로 "오류 행을 대기로 되돌린 뒤 FL-M01 → FL-M02 → FL-M03을 다시 돌리면 그 행만 다시 나가고, 이미 나간 행은 절대 다시
나가지 않는다"를 흐름 JSON 그대로 확인한다. 같은 세상에서 다음도 확인한다.
- 발송 실패의 갈래(영구 · 한도 초과 · 발송 불확실 · 치명 · 자료 오류 · 선점 충돌)가 행 상태를 어떻게 남기는지
- FL-M03 끝 메일(발송 현황 요약)의 제목 · 본문
- 안내 코드에 분야 접미사가 붙어도(`CONTOSO-2026-1-SW_WEB`) 흐름이 코드를 정확 비교로만 쓰는지

실제 SharePoint · Exchange의 응답과 제한(조회 위임 한도, 메일 전달 지연, 표 렌더링 등)은 흉내 내지 않는다. 그것은 라이브에서만
확인할 수 있어 docs/라이브_반영_절차.md의 승인 대기에 둔다. 자료는 모두 합성한 것이다(주소는 example.com).
해석기는 test_notice_schedule_flows.py의 것을 쓴다.
"""
from __future__ import annotations

import copy
import json
import re
import sys
import unittest
from pathlib import Path
from urllib.parse import quote

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_notice_schedule_flows import (  # noqa: E402
    APPROVE, APPROVER, ENV_VALUES, FLOW_DIR, MINUTE_MS, NOTICE_LIST_GUID, OWNER, SENDER, T, Fail, Run,
    flow_snapshot, iso_of_ms, load_flow, make_notice, ms_of_iso, walk_actions,
)

RECIPIENT_LIST = ENV_VALUES["cto_HRRecipientList"]
START_MS = ms_of_iso("2026-11-10T00:00:00Z")  # 대상자 행이 처음 만들어진 시각: 모든 시험의 발송 시각 T보다 앞이다
SENT_BEFORE = "2026-11-11T01:00:00Z"
ITEM_PATH = re.compile(r"_api/web/lists\(guid'([^']+)'\)/items\((\d+)\)")
FINGERPRINT_PATH = re.compile(
    r"_api/web/lists\(guid'([^']+)'\)/items\?\$select=Id,Modified&\$orderby=Modified desc&\$top=5000&\$filter=(.+)")
CLAUSE = re.compile(r"(\w+) eq '((?:[^']|'')*)'")
SUFFIXES = (
    "SW_WEB", "SW_APP", "SW_BA", "PM", "ERP_FI", "ERP_CO", "ERP_MM", "ERP_SD", "ERP_PP", "SEC_NETWORK", "SEC_PENTEST",
    "SEC_PCSERVER", "SEC_PRIVACY", "QA", "TA", "AA", "DBA_ORACLE", "DBA_MSSQL", "DA", "AI_LANGUAGE", "AI_VISION", "AI_MLOPS",
    "DS", "DE", "INFRA", "CLOUD", "NW",
)


def text_of(value):
    """SharePoint가 돌려주는 값을 비교용 문자열로: 선택 열은 {"Value": …}로 오고 빈 값은 null이다"""
    if isinstance(value, dict):
        value = value.get("Value")
    return "" if value is None else str(value)


class World:
    """결과안내 한 건과 그 대상자 행들, 공유 사서함을 흉내 낸 가짜 SharePoint.

    조회는 $filter · $orderby · $top을 지켜 돌려주고, 쓰기는 IF-MATCH(ETag)를 확인한 뒤 행에 반영한다(맞지 않으면 412).
    흐름이 남긴 일은 events(행별 상태 변화 · 메일 시도), notice_trail(안내 상태 변화), check_writes, sent에 쌓는다.
    실패한 쓰기 · 메일은 해석기가 효과로 남기지 않으므로 이 기록이 실패까지 보여 준다.
    """

    def __init__(self, *, code="CONTOSO-2026-1", status="검증완료", **notice_over):
        self.code = code
        self.notice = make_notice(status, NoticeCode=code, **{"ApprovedBy": "", "ApprovedAt": None, **notice_over})
        self.rows, self.events, self.notice_trail, self.check_writes = [], [], [], []
        self.sent, self.test_mails, self.conflicts = [], [], []
        self.attempts, self.mail_plan, self.directory_missing = {}, {}, set()
        self.write_fault = None  # 함수(종류, 번호, 본문) → Fail이면 그 쓰기를 실패시킨다
        self._ids = self._clock = 0

    # 자료 만들기 · 고치기
    def touch(self):
        self._clock += 1
        return iso_of_ms(START_MS + self._clock * MINUTE_MS)

    def add(self, status="대기", *, code=None, check="OK", **over):
        self._ids += 1
        ident = self._ids
        row = {
            "ID": ident, "@odata.etag": '"1"', "Title": f"대상자{ident}", "NoticeCode": code or self.code,
            "RecipientEmail": f"user{ident}@example.com", "EmployeeId": f"E{ident:04d}", "CheckResult": check,
            "SendStatus": {"Value": status}, "SentAt": SENT_BEFORE if status == "발송완료" else None, "ErrorMessage": None,
            "Value1": "92.5", "Value2": "A", "Value3": None, "Value4": None, "Value5": None, "PersonalBodyHtml": "",
            "Modified": self.touch(),
        }
        row.update(over)
        self.rows.append(row)
        return row

    def row(self, ident):
        return next(r for r in self.rows if r["ID"] == ident)

    def edit(self, ident, *, status=None, **fields):
        """흐름 밖에서 행이 바뀐 것(담당자가 SharePoint에서 고침 · 반송 흐름 · 앱): ETag와 Modified가 달라진다"""
        row = self.row(ident)
        if status is not None:
            row["SendStatus"] = {"Value": status}
        row.update(fields)
        self._stamp(row, self.touch())
        return row

    def prepare_resend(self, *idents):
        """앱의 「재발송 준비」: 고른 오류 행만 대기로 바꾸고 오류 내용을 비운다"""
        for ident in idents:
            assert self.status(ident) == "오류", f"{ident}번 행은 오류가 아님: {self.status(ident)}"
            self.edit(ident, status="대기", ErrorMessage=None)

    def approve_directly(self):
        """FL-M01 · FL-M02를 거치지 않고 승인이 끝난 상태로 만든다. FL-M03이 대상 행을 어떻게 고르는지만 볼 때 쓴다"""
        self.notice["NoticeStatus"] = {"Value": "승인요청"}
        self.notice.update(ApprovedBy=APPROVER, ApprovedAt=iso_of_ms(T - MINUTE_MS))
        self.notice["ApprovedSnapshot"] = flow_snapshot(self.notice, self.fingerprint_rows())

    @staticmethod
    def _stamp(target, modified=None):
        target["@odata.etag"] = '"{}"'.format(int(target["@odata.etag"].strip('"')) + 1)
        if modified:
            target["Modified"] = modified

    # 읽기
    @property
    def notice_status(self):
        return self.notice["NoticeStatus"]["Value"]

    def status(self, ident):
        return self.row(ident)["SendStatus"]["Value"]

    def statuses(self, *, code=None):
        return {r["ID"]: r["SendStatus"]["Value"] for r in self.rows if code is None or r["NoticeCode"] == code}

    def trail(self, ident):
        return [token for row_id, token in self.events if row_id == ident]

    def mailed(self):
        return [row_id for row_id, token in self.events if token == "메일"]

    def select(self, filter_text):
        rows = self.rows
        for clause in filter_text.split(" and "):
            match = CLAUSE.fullmatch(clause)
            assert match, f"예상하지 못한 $filter: {filter_text}"
            field, wanted = match.group(1), match.group(2).replace("''", "'")
            rows = [r for r in rows if text_of(r.get(field)) == wanted]
        return sorted(rows, key=lambda r: r["ID"])

    def fingerprint_rows(self):
        rows = sorted(self.select(f"NoticeCode eq '{self.code}'"), key=lambda r: r["Modified"], reverse=True)
        return [{"Id": r["ID"], "Modified": r["Modified"]} for r in rows]

    # 흐름이 부르는 연결 동작(해석기에는 (run, 인수)를 받는 함수로 건넨다)
    def get_item(self, run, params):
        assert params["table"] == NOTICE_LIST_GUID and int(params["id"]) == self.notice["ID"], params
        return copy.deepcopy(self.notice)

    def get_items(self, run, params):
        assert params["table"] == RECIPIENT_LIST, params
        assert params.get("$orderby") in (None, "ID"), params
        return {"value": copy.deepcopy(self.select(params["$filter"])[: params["$top"]])}

    def fingerprint(self, run, params):
        match = FINGERPRINT_PATH.fullmatch(params["parameters/uri"])
        assert match and match.group(1) == RECIPIENT_LIST, params["parameters/uri"]
        rows = sorted(self.select(match.group(2)), key=lambda r: r["Modified"], reverse=True)
        return {"value": [{"Id": r["ID"], "Modified": r["Modified"]} for r in rows]}

    def directory(self, run, params):
        if params["id"].lower() in self.directory_missing:
            return Fail("Failed", "404 Not Found", status_code=404)
        return {"mail": params["id"], "displayName": params["id"]}

    def write(self, run, params):
        assert params["parameters/method"] == "POST" and params["parameters/headers"]["X-HTTP-Method"] == "MERGE", params
        match = ITEM_PATH.fullmatch(params["parameters/uri"])
        assert match, params["parameters/uri"]
        guid, ident = match.group(1), int(match.group(2))
        body = json.loads(params["parameters/body"])
        if guid == NOTICE_LIST_GUID:
            kind, target = "notice", self.notice
            assert ident == self.notice["ID"], params["parameters/uri"]
        else:
            assert guid == RECIPIENT_LIST, params["parameters/uri"]
            kind, target = "row", self.row(ident)
        fault = self.write_fault(kind, ident, body) if self.write_fault else None
        if fault is not None:
            return fault
        if_match = params["parameters/headers"]["IF-MATCH"]
        if if_match not in ("*", target["@odata.etag"]):
            self.conflicts.append((kind, ident))
            if kind == "row":
                self.events.append((ident, "충돌"))
            return Fail("Failed", "412 Precondition Failed", status_code=412)
        for key, value in body.items():
            if key in ("SendStatus", "NoticeStatus"):
                target[key] = {"Value": value}
                if kind == "row":
                    self.events.append((ident, value))
                else:
                    self.notice_trail.append(value)
            elif key == "RunRequest":
                target[key] = None if value is None else {"Value": value}
            else:
                target[key] = value
                if key == "CheckResult":
                    self.check_writes.append((ident, value))
        self._stamp(target, self.touch() if kind == "row" else None)
        return {}

    def send(self, run, params):
        """FL-M03이 대상자에게 보내는 메일. 대상자 행에 없는 주소로 나가면 시험이 바로 실패한다"""
        address = params["emailMessage/To"]
        row = next((r for r in self.rows if r["RecipientEmail"].lower() == address.lower()), None)
        assert row is not None, f"대상자 행에 없는 주소로 발송: {address}"
        assert params["emailMessage/MailboxAddress"] == self.notice["SenderMailbox"], params
        count = self.attempts[address] = self.attempts.get(address, 0) + 1
        plan = self.mail_plan.get(address, [])
        step = plan[count - 1] if count <= len(plan) else None
        if isinstance(step, Fail):
            self.events.append((row["ID"], "메일실패"))
            return step
        self.events.append((row["ID"], "메일"))
        self.sent.append({"id": row["ID"], "to": address, "subject": params["emailMessage/Subject"],
                          "body": params["emailMessage/Body"], "mailbox": params["emailMessage/MailboxAddress"]})
        return {}

    def send_test(self, run, params):
        self.test_mails.append({"to": params["emailMessage/To"], "subject": params["emailMessage/Subject"]})
        return {}

    def answers(self, flow_name):
        """흐름의 연결 동작마다 이 세상의 응답 함수를 이어 준다(승인 응답은 승인 흐름을 돌리는 쪽이 따로 준다)"""
        canned = {}
        for name, spec in walk_actions(load_flow(flow_name)["properties"]["definition"]["actions"]):
            if spec["type"] != "OpenApiConnection":
                continue
            operation = spec["inputs"]["host"]["operationId"]
            if operation == "GetItem":
                canned[name] = self.get_item
            elif operation == "GetItems":
                canned[name] = self.get_items
            elif operation == "UserProfile_V2":
                canned[name] = self.directory
            elif operation == "HttpRequest":
                canned[name] = self.fingerprint if spec["inputs"]["parameters"]["parameters/method"] == "GET" else self.write
            elif operation == "SharedMailboxSendEmailV2":
                canned[name] = self.send_test if name == "테스트메일_발송" else self.send
        return canned


def run_flow(world, flow_name, *, trigger_outputs=None, trigger_body=None, canned=None, now_ms=T, **options):
    answers = world.answers(flow_name)
    answers.update(canned or {})
    return Run(load_flow(flow_name), now_ms=now_ms, trigger_outputs=trigger_outputs, trigger_body=trigger_body,
               canned=answers, **options).execute()


def validate(world, **options):
    trigger = {"body/ID": world.notice["ID"], "body/RunRequest/Value": "검증 요청", "body/Editor/Email": OWNER}
    return run_flow(world, "FL-M01", trigger_outputs=trigger, **options)


def request_approval(world, approval=APPROVE, canned=None, **options):
    trigger = {"body/ID": world.notice["ID"], "body/RunRequest/Value": "테스트승인 요청", "body/Editor/Email": OWNER}
    return run_flow(world, "FL-M02", trigger_outputs=trigger, canned={"승인_요청": approval, **(canned or {})}, **options)


def send(world, **options):
    return run_flow(world, "FL-M03", trigger_body={"number": world.notice["ID"]}, **options)


class Cycle:
    def __init__(self, validation, approval, sending):
        self.validation, self.approval, self.sending = validation, approval, sending


def full_cycle(world, *, now_ms=T, **send_options):
    """검증 → 테스트 발송·승인 → 본발송을 차례로 돌린다. 앞 단계가 다음 단계의 문을 열지 못하면 바로 알린다.
    now_ms를 주면 세 흐름이 모두 그 시각에 돌아, 두 번째 차례에 쓰인 SentAt을 첫 번째 것과 가려 볼 수 있다"""
    validation = validate(world, now_ms=now_ms)
    if world.notice_status != "검증완료":
        raise AssertionError(f"검증 뒤 안내 상태가 {world.notice_status}: {validation.trace[-5:]}")
    approval = request_approval(world, now_ms=now_ms)
    if not approval.calls:
        raise AssertionError(f"승인 뒤에도 본발송이 호출되지 않음(안내 상태 {world.notice_status}): {approval.trace[-5:]}")
    return Cycle(validation, approval, send(world, now_ms=now_ms, **send_options))


def approval_details(run):
    """FL-M02가 승인 요청에 실은 설명문. 첫 줄이 이번에 나갈 인원이다"""
    (request,) = [e for e in run.log if e["kind"] == "approval"]
    return request["params"]["WebhookApprovalCreationInput/details"]


def waits(run, action):
    """흐름이 그 동작에서 기다린 초"""
    return [e["interval"]["count"] for e in run.effects("wait", action)]


def result_mails(run):
    """FL-M03 끝에 담당자에게 가는 메일(발송 현황 요약)"""
    return [m for m in run.mails if m["action"] == "결과메일_발송"]


def iter_actions(actions, path=()):
    """동작을 묶음 · 조건 · 분기 안까지 훑으며 (상위 동작들, 이름, 정의)를 준다"""
    for name, spec in actions.items():
        yield path, name, spec
        children = [spec.get("actions", {}), spec.get("else", {}).get("actions", {})]
        children += [case["actions"] for case in spec.get("cases", {}).values()]
        children.append(spec.get("default", {}).get("actions", {}))
        for child in children:
            yield from iter_actions(child, path + (name,))


def action_parameters(spec):
    """커넥터 동작의 매개변수. Compose처럼 inputs가 문자열인 동작은 빈 사전이다"""
    inputs = spec.get("inputs")
    parameters = inputs.get("parameters") if isinstance(inputs, dict) else None
    return parameters if isinstance(parameters, dict) else {}


def flow_text(name):
    return (FLOW_DIR / f"{name}.json").read_text(encoding="utf-8")


BAD_ADDRESS = Fail("Failed", "400 Bad Request", status_code=400, body={"error": {"message": "받는 주소가 올바르지 않습니다"}})
FATAL_DENIED = Fail("Failed", "401 Unauthorized", status_code=401, body={"error": {"message": "권한이 없습니다"}})
FLOW_NAMES = ("FL-M01", "FL-M02", "FL-M03", "FL-M04", "FL-M05")


class MailAssertions:
    def assertNobodyMailedTwice(self, world):
        mailed = world.mailed()
        self.assertEqual(len(mailed), len(set(mailed)), f"같은 행에 메일이 두 번 나감: {mailed}")

    def assertNothingLeftSending(self, world):
        self.assertNotIn("발송중", world.statuses().values(), world.statuses())


class SendSelectionTests(unittest.TestCase):
    """FL-M03이 누구에게 보내는가: 이 안내 건의 `대기` + 검증 OK 행만"""

    def setUp(self):
        self.world = World()
        w = self.world
        self.waiting = [w.add("대기"), w.add("대기")]
        self.sent = w.add("발송완료")
        self.failed = w.add("오류", ErrorMessage="[PERMANENT] 받는 주소가 올바르지 않습니다")
        self.unsure = w.add("확인필요", ErrorMessage="[UNCERTAIN] 서버 오류")
        self.stuck = w.add("발송중")
        self.excluded = w.add("제외")
        self.unchecked = w.add("대기", check=None)
        self.invalid = w.add("대기", check="주소 없음")
        self.other_notice = w.add("대기", code="CONTOSO-2026-2")

    def test_only_waiting_rows_that_passed_validation_are_sent(self):
        w = self.world
        before = copy.deepcopy(w.rows)
        w.approve_directly()
        run = send(w)
        self.assertEqual(run.status("대상자별_반복"), "Succeeded")
        self.assertEqual(w.mailed(), [r["ID"] for r in self.waiting])
        for row in self.waiting:
            self.assertEqual(w.trail(row["ID"]), ["발송중", "메일", "발송완료"])
        untouched = [r for r in before if r["ID"] not in {x["ID"] for x in self.waiting}]
        for old in untouched:
            self.assertEqual(w.trail(old["ID"]), [], old["ID"])
            self.assertEqual(w.row(old["ID"]), old, old["ID"])
        self.assertEqual(w.notice_trail, ["발송중", "발송종료"])

    def test_each_mail_goes_to_the_row_address_from_the_sender_mailbox(self):
        w = self.world
        w.approve_directly()
        send(w)
        first = w.sent[0]
        self.assertEqual((first["id"], first["to"], first["mailbox"]), (1, "user1@example.com", SENDER))
        self.assertEqual(first["subject"], "[기술인증] 대상자1님 결과 안내")
        self.assertIn("대상자1님 결과", first["body"])
        self.assertIn("92.5점", first["body"])

    def test_a_finished_notice_is_refused_by_the_second_call(self):
        w = self.world
        w.approve_directly()
        send(w)
        sent_before, events_before = len(w.sent), len(w.events)
        again = send(w)
        self.assertEqual(again.terminated.action, "미승인_종료")
        self.assertEqual((len(w.sent), len(w.events)), (sent_before, events_before))


class ResendProcedureTests(MailAssertions, unittest.TestCase):
    """오류 행을 대기로 되돌린 뒤의 절차(F7).

    안내 상태를 손으로 되돌리지 않고 FL-M01 → FL-M02 → FL-M03을 다시 돌리면 대기로 바꾼 행만 나간다.
    이미 나간 행(발송완료)은 어떤 길로도 다시 나가지 않는다. 앱의 「재발송 준비」는 World.prepare_resend로 흉내 낸다.
    """

    LATER = T + 60 * MINUTE_MS

    def setUp(self):
        self.world = w = World()
        for _ in range(4):
            w.add("대기")
        w.mail_plan["user2@example.com"] = [BAD_ADDRESS]
        full_cycle(w)  # 2번 행만 주소 문제로 오류가 난다
        w.mail_plan.clear()  # 담당자가 주소를 고쳤다
        self.sent_at = {r["ID"]: r["SentAt"] for r in w.rows}
        self.mailed = list(w.mailed())

    def test_the_first_cycle_leaves_one_failed_row_and_a_finished_notice(self):
        w = self.world
        self.assertEqual(w.statuses(), {1: "발송완료", 2: "오류", 3: "발송완료", 4: "발송완료"})
        self.assertEqual(w.row(2)["ErrorMessage"], "[PERMANENT] 받는 주소가 올바르지 않습니다")
        self.assertEqual((w.notice_status, self.mailed), ("발송종료", [1, 3, 4]))

    def test_a_failed_row_is_not_sent_again_until_it_is_set_back_to_wait(self):
        w = self.world
        again = full_cycle(w, now_ms=self.LATER)
        self.assertIn("대상 0명", approval_details(again.approval).splitlines()[0])
        self.assertEqual(w.mailed(), self.mailed)
        self.assertEqual(w.status(2), "오류")
        self.assertIn("완료 3 / 오류 1 /", result_mails(again.sending)[0]["subject"])

    def test_only_the_prepared_row_goes_out_and_sent_rows_keep_their_record(self):
        w = self.world
        w.prepare_resend(2)
        trail_before = len(w.notice_trail)
        again = full_cycle(w, now_ms=self.LATER)
        self.assertEqual(w.notice_trail[trail_before:], ["검증완료", "승인요청", "발송중", "발송종료"])
        self.assertIn("대상 1명", approval_details(again.approval).splitlines()[0])
        self.assertEqual(w.mailed(), self.mailed + [2])
        self.assertEqual(w.trail(2), ["발송중", "메일실패", "오류", "발송중", "메일", "발송완료"])
        for ident in (1, 3, 4):
            self.assertEqual(w.trail(ident), ["발송중", "메일", "발송완료"], ident)
            self.assertEqual(w.row(ident)["SentAt"], self.sent_at[ident], ident)
            self.assertEqual(w.attempts[f"user{ident}@example.com"], 1, ident)
        self.assertEqual(ms_of_iso(w.row(2)["SentAt"]), self.LATER)
        self.assertIsNone(w.row(2)["ErrorMessage"])
        self.assertEqual(
            result_mails(again.sending)[0]["subject"],
            "[발송결과] 2026년 1차 결과 안내 · 완료 4 / 오류 0 / 확인필요 0 / 대기 0 / 발송중 남음 0 / 제외 0")
        self.assertNobodyMailedTwice(w)

    def test_a_suspended_notice_continues_with_the_same_procedure(self):
        w = World()
        for _ in range(4):
            w.add("대기")
        w.mail_plan["user2@example.com"] = [FATAL_DENIED]
        full_cycle(w)
        self.assertEqual((w.notice_status, w.statuses()), ("중단", {1: "발송완료", 2: "오류", 3: "대기", 4: "대기"}))
        w.mail_plan.clear()  # 공유 사서함 권한을 고쳤다
        again = full_cycle(w, now_ms=self.LATER)  # 안내 상태를 되돌리지 않고 중단에서 바로 다시 검증한다
        self.assertIn("대상 2명", approval_details(again.approval).splitlines()[0])
        self.assertEqual(w.statuses(), {1: "발송완료", 2: "오류", 3: "발송완료", 4: "발송완료"})
        self.assertEqual((w.notice_status, w.mailed()), ("발송종료", [1, 3, 4]))

    def test_a_row_waiting_for_confirmation_is_sent_only_after_it_is_set_to_wait(self):
        w = World()
        w.add("발송완료")
        w.add("확인필요", ErrorMessage="[UNCERTAIN] 서버 오류")
        w.add("대기")
        full_cycle(w)
        self.assertEqual((w.mailed(), w.status(2)), ([3], "확인필요"))
        w.edit(2, status="대기", ErrorMessage=None)  # 보낸 편지함에 없는 것을 확인한 담당자가 SharePoint에서 바꾼다
        full_cycle(w, now_ms=self.LATER)
        self.assertEqual((w.mailed(), w.status(2)), ([3, 2], "발송완료"))
        self.assertNobodyMailedTwice(w)

    def test_validation_rewrites_every_check_result_so_none_has_to_be_cleared(self):
        w = World(status="발송종료")
        w.add("발송완료")
        w.add("오류", ErrorMessage="[PERMANENT] 받는 주소가 올바르지 않습니다")
        w.prepare_resend(2)
        w.edit(2, RecipientEmail="nobody@example.com")  # 지난 검증 결과는 아직 OK로 남아 있다
        w.directory_missing.add("nobody@example.com")
        self.assertEqual(w.row(2)["CheckResult"], "OK")
        validate(w)
        self.assertEqual(w.check_writes, [(1, "OK"), (2, "주소 없음;")])
        self.assertEqual(w.notice_status, "발송종료")
        refused = request_approval(w)
        self.assertEqual((refused.terminated.action, refused.calls), ("미검증_종료", []))
        w.directory_missing.clear()  # 주소를 다시 고친다
        full_cycle(w)
        self.assertEqual(w.mailed(), [2])

    def test_known_limit_a_sent_row_that_fails_validation_blocks_the_resend(self):
        """알려진 한계: FL-M01은 이미 나간 행도 다시 검증한다. 받은 사람이 주소록에서 사라지는 등 그 행이 검증에 걸리면
        다른 행을 재발송할 수 없다. 이 동작을 고치면 이 시험을 새 동작에 맞춘다."""
        w = World(status="발송종료")
        for _ in range(3):
            w.add("발송완료")
        w.add("오류", ErrorMessage="[PERMANENT] 받는 주소가 올바르지 않습니다")
        w.prepare_resend(4)
        w.directory_missing.add("user1@example.com")
        validation = validate(w)
        self.assertEqual(w.notice_status, "발송종료")
        self.assertEqual(validation.mails[0]["subject"], "[검증] 2026년 1차 결과 안내 · 전체 4명 / 오류 1명")
        refused = request_approval(w)
        self.assertEqual((refused.terminated.action, refused.calls, w.mailed()), ("미검증_종료", [], []))

    def test_a_row_edit_after_approval_voids_it_and_the_cycle_runs_again(self):
        w = self.world
        w.prepare_resend(2)
        validate(w)
        approval = request_approval(w)
        self.assertEqual((w.notice_status, len(approval.calls)), ("승인요청", 1))
        w.edit(1, status="오류", ErrorMessage="반송: 존재하지 않는 주소")  # 반송 흐름이 이미 나간 행을 고쳤다
        held = send(w)
        self.assertEqual(held.terminated.action, "변경_종료")
        self.assertEqual(w.mailed(), self.mailed)
        self.assertEqual(w.notice_status, "작성중")
        self.assertEqual((w.notice["ApprovedBy"], w.notice["ApprovedAt"], w.notice["ApprovedSnapshot"]), ("", None, ""))
        self.assertEqual([m["subject"] for m in held.mails], ["[발송 보류] 2026년 1차 결과 안내"])
        full_cycle(w)  # 작성중에서 다시 검증 · 승인
        self.assertEqual((w.mailed(), w.status(1)), (self.mailed + [2], "오류"))

    def test_a_row_that_became_sent_before_its_lock_is_never_mailed(self):
        w = World()
        for _ in range(3):
            w.add("대기")
        w.approve_directly()
        sent_elsewhere = "2026-11-12T00:59:00Z"
        run = send(w, hooks={"대상자_조회": lambda _: w.edit(2, status="발송완료", SentAt=sent_elsewhere)})
        self.assertEqual((w.mailed(), w.trail(2)), ([1, 3], ["충돌"]))
        self.assertEqual((w.status(2), w.row(2)["SentAt"]), ("발송완료", sent_elsewhere))
        self.assertEqual((run.status("대상자별_반복"), w.notice_status), ("Failed", "발송종료"))

    def test_validation_and_approval_never_write_send_status(self):
        w = World(status="발송종료")
        for status in ("발송완료", "오류", "대기", "제외", "확인필요", "발송중"):
            w.add(status)
        before = {r["ID"]: {k: v for k, v in r.items() if k not in ("CheckResult", "@odata.etag", "Modified")} for r in w.rows}
        validation = validate(w)
        self.assertEqual({e["action"] for e in validation.writes}, {"검증결과_기록", "검증완료_표시", "요청_선점"})
        approval = request_approval(w)
        self.assertEqual({e["action"] for e in approval.writes}, {"승인요청_선점", "승인정보_기록", "요청_선점"})
        self.assertEqual(w.events, [])
        after = {r["ID"]: {k: v for k, v in r.items() if k not in ("CheckResult", "@odata.etag", "Modified")} for r in w.rows}
        self.assertEqual(after, before)


class FailureRecordTests(MailAssertions, unittest.TestCase):
    """발송이 실패한 갈래마다 행과 안내 상태가 어떻게 남는가(설계서 5-3절).
    기록을 쓰지 못한 경우만 빼고 행은 발송중으로 남지 않고, 한 행에 메일이 두 번 나가지 않는다."""

    def world_with(self, rows=1):
        w = World()
        for _ in range(rows):
            w.add("대기")
        w.approve_directly()
        return w

    def test_a_permanent_failure_is_recorded_as_an_error(self):
        w = self.world_with()
        w.mail_plan["user1@example.com"] = [BAD_ADDRESS]
        run = send(w)
        self.assertEqual(w.trail(1), ["발송중", "메일실패", "오류"])
        self.assertEqual(w.row(1)["ErrorMessage"], "[PERMANENT] 받는 주소가 올바르지 않습니다")
        self.assertIsNone(w.row(1)["SentAt"])
        self.assertEqual(w.notice_trail, ["발송중", "발송종료"])
        self.assertNothingLeftSending(w)
        (mail,) = result_mails(run)
        self.assertEqual(
            mail["subject"], "[발송결과] 2026년 1차 결과 안내 · 완료 0 / 오류 1 / 확인필요 0 / 대기 0 / 발송중 남음 0 / 제외 0")
        self.assertIn("<td>대상자1</td><td>user1@example.com</td><td>오류</td><td>[PERMANENT] 받는 주소가 올바르지 않습니다</td>", mail["body"])

    def test_a_throttled_mail_is_retried_once_and_delivered_once(self):
        w = self.world_with()
        w.mail_plan["user1@example.com"] = [Fail("Failed", "429 Too Many Requests", status_code=429, body={"message": "한도"})]
        run = send(w)
        self.assertEqual(w.trail(1), ["발송중", "메일실패", "메일", "발송완료"])
        (wait,) = waits(run, "재시도_대기")
        self.assertTrue(60 <= wait <= 90, wait)
        self.assertEqual((w.attempts["user1@example.com"], len(w.sent)), (2, 1))

    def test_throttled_twice_is_an_error_that_keeps_the_last_response(self):
        w = self.world_with()
        throttled = Fail("Failed", "429 Too Many Requests", status_code=429, body={"message": "여전히 많음"})
        w.mail_plan["user1@example.com"] = [throttled, throttled]
        run = send(w)
        self.assertEqual(w.trail(1), ["발송중", "메일실패", "메일실패", "오류"])
        self.assertEqual(w.row(1)["ErrorMessage"], '[THROTTLED 재시도 실패] {"message":"여전히 많음"}')
        self.assertEqual((len(waits(run, "재시도_대기")), w.attempts["user1@example.com"], w.sent), (1, 2, []))
        self.assertNothingLeftSending(w)

    def test_a_server_error_or_a_timeout_is_left_for_the_operator_to_check(self):
        server = Fail("Failed", "500 Internal Server Error", status_code=500, body={"error": {"message": "서버 오류"}})
        for label, failure, message in (("500", server, "[UNCERTAIN] 서버 오류"), ("시간 초과", Fail("TimedOut", "timeout"), "[UNCERTAIN] ")):
            with self.subTest(label):
                w = self.world_with()
                w.mail_plan["user1@example.com"] = [failure]
                send(w)
                self.assertEqual(w.trail(1), ["발송중", "메일실패", "확인필요"])
                self.assertEqual((w.status(1), w.row(1)["ErrorMessage"]), ("확인필요", message))
                self.assertEqual(w.attempts["user1@example.com"], 1)  # 나갔는지 모르므로 다시 시도하지 않는다
                self.assertEqual(w.notice_trail, ["발송중", "발송종료"])

    def test_a_denied_mailbox_stops_the_whole_send_and_leaves_the_rest_waiting(self):
        w = self.world_with(3)
        w.mail_plan["user1@example.com"] = [FATAL_DENIED]
        run = send(w)
        self.assertEqual(w.trail(1), ["발송중", "메일실패", "오류"])
        self.assertEqual(w.row(1)["ErrorMessage"], "[FATAL] 권한이 없습니다")
        self.assertEqual((w.trail(2), w.trail(3), w.statuses()), ([], [], {1: "오류", 2: "대기", 3: "대기"}))
        self.assertEqual(w.notice_trail, ["발송중", "중단", "중단"])
        self.assertTrue(result_mails(run)[0]["subject"].startswith("[중단] 2026년 1차 결과 안내 · 완료 0 / 오류 1 / 확인필요 0 / 대기 2 /"))

    def test_ten_failures_stop_the_send_and_leave_the_rest_waiting(self):
        w = self.world_with(12)
        for row in w.rows:
            w.mail_plan[row["RecipientEmail"]] = [BAD_ADDRESS]
        run = send(w)
        self.assertEqual(w.statuses(), {**{i: "오류" for i in range(1, 11)}, 11: "대기", 12: "대기"})
        self.assertEqual((w.notice_trail, sum(w.attempts.values())), (["발송중", "중단", "중단"], 10))
        self.assertEqual(
            result_mails(run)[0]["subject"], "[중단] 2026년 1차 결과 안내 · 완료 0 / 오류 10 / 확인필요 0 / 대기 2 / 발송중 남음 0 / 제외 0")

    def test_a_row_with_unusable_data_is_an_error_and_the_next_row_still_goes_out(self):
        w = World()
        w.add("대기", Title=None)
        w.add("대기")
        w.approve_directly()
        send(w, soft_errors=True)
        self.assertEqual(w.trail(1), ["발송중", "오류"])
        self.assertEqual(w.row(1)["ErrorMessage"], "[DATA] 실패 단계: 본문_만들기")
        self.assertEqual((w.trail(2), w.notice_status), (["발송중", "메일", "발송완료"], "발송종료"))
        self.assertNothingLeftSending(w)

    def test_a_row_changed_after_it_was_read_is_skipped_and_stays_waiting(self):
        w = self.world_with(3)
        run = send(w, hooks={"대상자_조회": lambda _: w.edit(2, RecipientEmail="fixed2@example.com")})
        self.assertEqual((w.mailed(), w.trail(2), w.status(2)), ([1, 3], ["충돌"], "대기"))
        self.assertEqual((run.status("대상자별_반복"), run.status("마무리"), w.notice_status), ("Failed", "Succeeded", "발송종료"))
        self.assertIn("대기 1", result_mails(run)[0]["subject"])

    def test_a_failed_record_write_leaves_the_row_sending_and_it_is_never_mailed_again(self):
        w = self.world_with(3)
        w.write_fault = lambda kind, ident, body: (
            Fail("Failed", "500 Internal Server Error", status_code=500)
            if kind == "row" and ident == 2 and body.get("SendStatus") == "발송완료" else None)
        run = send(w)
        self.assertEqual(w.trail(2), ["발송중", "메일"])
        self.assertEqual(w.statuses(), {1: "발송완료", 2: "발송중", 3: "발송완료"})
        (mail,) = result_mails(run)
        self.assertIn("완료 2 / 오류 0 / 확인필요 0 / 대기 0 / 발송중 남음 1 /", mail["subject"])
        self.assertIn("<td>대상자2</td><td>user2@example.com</td><td>발송중</td>", mail["body"])
        w.write_fault = None
        full_cycle(w, now_ms=T + 60 * MINUTE_MS)  # 발송중인 행은 다음 차례에도 고르지 않는다
        self.assertEqual((w.mailed(), w.status(2)), ([1, 2, 3], "발송중"))
        self.assertNobodyMailedTwice(w)


class EndMailTests(unittest.TestCase):
    """FL-M03이 끝에 담당자에게 보내는 발송 현황 요약(F3). 반송은 발송 뒤에 따로 오므로 숫자에 넣지 않고 앱에서 보라고 알린다."""

    BOUNCE_NOTE = "<p>반송은 발송 뒤에 따로 도착하므로 위 숫자에 들어 있지 않습니다. 반송은 앱에서 확인하세요.</p>"

    def test_a_clean_send_reports_the_counts(self):
        w = World()
        for _ in range(3):
            w.add("대기")
        (mail,) = result_mails(full_cycle(w).sending)
        self.assertEqual((mail["to"], mail["mailbox"]), (OWNER, None))
        self.assertEqual(
            mail["subject"], "[발송결과] 2026년 1차 결과 안내 · 완료 3 / 오류 0 / 확인필요 0 / 대기 0 / 발송중 남음 0 / 제외 0")
        self.assertEqual(
            mail["body"],
            "<p>발송 현황 · 발송완료 3 · 오류 0 · 확인필요 0 · 대기 0 · 발송중 0 · 제외 0 (전체 3명)</p>"
            "<p>오류 없이 발송이 끝났습니다.</p>" + self.BOUNCE_NOTE)

    def test_problem_rows_are_listed_and_only_this_notices_rows_are_counted(self):
        w = World()
        w.add("대기")
        w.add("대기")
        w.add("발송완료")
        w.add("오류", ErrorMessage="[PERMANENT] 받는 주소가 올바르지 않습니다")
        w.add("확인필요", ErrorMessage="[UNCERTAIN] 서버 오류")
        w.add("발송중")
        w.add("제외")
        w.add("대기", check=None)
        w.add("대기", code="CONTOSO-2026-2")  # 다른 안내 건의 행은 세지 않는다
        w.approve_directly()
        (mail,) = result_mails(send(w))
        self.assertEqual(
            mail["subject"], "[발송결과] 2026년 1차 결과 안내 · 완료 3 / 오류 1 / 확인필요 1 / 대기 1 / 발송중 남음 1 / 제외 1")
        self.assertEqual(
            mail["body"],
            "<p>발송 현황 · 발송완료 3 · 오류 1 · 확인필요 1 · 대기 1 · 발송중 1 · 제외 1 (전체 8명)</p>"
            "<p>확인이 필요한 행입니다. 오류는 수정 후 대기로, 확인필요·발송중은 공유 사서함 보낸 편지함을 확인하세요.</p>"
            "<table><tr><th>성명</th><th>이메일</th><th>상태</th><th>오류 내용</th></tr>"
            "<tr><td>대상자4</td><td>user4@example.com</td><td>오류</td><td>[PERMANENT] 받는 주소가 올바르지 않습니다</td></tr>"
            "<tr><td>대상자5</td><td>user5@example.com</td><td>확인필요</td><td>[UNCERTAIN] 서버 오류</td></tr>"
            "<tr><td>대상자6</td><td>user6@example.com</td><td>발송중</td><td></td></tr></table>" + self.BOUNCE_NOTE)

    def test_waiting_rows_that_were_not_sent_are_called_out_without_a_problem_table(self):
        w = World()
        w.add("대기")
        w.add("대기", check="주소 없음")
        w.approve_directly()
        (mail,) = result_mails(send(w))
        self.assertEqual(
            mail["subject"], "[발송결과] 2026년 1차 결과 안내 · 완료 1 / 오류 0 / 확인필요 0 / 대기 1 / 발송중 남음 0 / 제외 0")
        self.assertEqual(
            mail["body"],
            "<p>발송 현황 · 발송완료 1 · 오류 0 · 확인필요 0 · 대기 1 · 발송중 0 · 제외 0 (전체 2명)</p>"
            "<p>오류는 없지만 보내지 않은 대기 행이 남아 있습니다. 발송을 중단했거나 검증 결과가 OK가 아닌 행일 수 있으니 "
            "대상자 목록에서 확인하세요.</p>" + self.BOUNCE_NOTE)

    def test_the_subject_says_when_the_send_was_stopped(self):
        w = World()
        for _ in range(3):
            w.add("대기")
        w.approve_directly()
        w.mail_plan["user1@example.com"] = [FATAL_DENIED]
        (mail,) = result_mails(send(w))
        self.assertEqual(
            mail["subject"], "[중단] 2026년 1차 결과 안내 · 완료 0 / 오류 1 / 확인필요 0 / 대기 2 / 발송중 남음 0 / 제외 0")

    def test_if_the_final_count_cannot_be_read_only_the_alert_goes_out(self):
        w = World()
        for _ in range(2):
            w.add("대기")
        w.approve_directly()
        run = send(w, canned={"결과_조회": Fail("Failed", "500 Internal Server Error", status_code=500)})
        self.assertEqual(result_mails(run), [])
        self.assertEqual([m["subject"] for m in run.mails if m["action"] == "장애메일_발송"], ["[장애] 결과안내 본발송 흐름 오류"])
        self.assertEqual((w.notice_status, w.statuses()), ("발송중", {1: "발송완료", 2: "발송완료"}))


class NoticeCodeFormatTests(unittest.TestCase):
    """안내 코드의 모양(F6). 흐름은 코드를 쪼개거나 접두사로 비교하지 않고 통째로 정확 비교한다.

    그래서 `CONTOSO-{year}-{round}` 뒤에 분야 접미사가 붙은 `CONTOSO-{year}-{round}-{SUFFIX}`도 흐름을 바꾸지 않고 쓴다.
    접미사 규칙(앱 쪽 확정): 대문자 영문 · 숫자 · `_`만, 하이픈 없음. 분야 이름과 접미사의 대응은 앱이 정한다.
    """

    ROUND = "CONTOSO-2026-1"
    CODES = (ROUND, "CONTOSO-2026-10", f"{ROUND}-SW_WEB", f"{ROUND}-SW_APP")
    # 흐름이 코드를 쓰는 두 가지 꼴: 목록 · REST 주소의 정확 비교와 승인 지문에 코드를 통째로 담는 줄
    ALLOWED = (
        re.compile(r"NoticeCode eq '@\{body\('(?:안내_조회|안내_재조회)'\)\?\['NoticeCode'\]\}'"),
        re.compile(r'"NoticeCode": "@\{body\(\'(?:안내_조회|안내_재조회)\'\)\?\[\'NoticeCode\'\]\}"'),
    )

    def test_each_notice_touches_only_its_own_rows(self):
        for code in self.CODES:
            with self.subTest(code=code):
                w = World(code=code)
                own = [w.add("대기"), w.add("대기")]
                others = [w.add("대기", code=other) for other in self.CODES if other != code]
                untouched = copy.deepcopy(others)
                full_cycle(w)
                self.assertEqual(sorted(w.mailed()), [r["ID"] for r in own])
                self.assertEqual({ident for ident, _ in w.check_writes}, {r["ID"] for r in own})
                self.assertEqual([w.row(r["ID"]) for r in others], untouched)
                self.assertEqual(w.notice_trail, ["검증완료", "승인요청", "발송중", "발송종료"])

    def test_every_standard_field_suffix_is_sent_by_exact_match_and_is_safe_in_an_address(self):
        for suffix in SUFFIXES:
            code = f"{self.ROUND}-{suffix}"
            with self.subTest(code=code):
                self.assertRegex(suffix, r"^(?=[A-Z0-9_]*[A-Z])[A-Z0-9]+(?:_[A-Z0-9]+)*$")
                self.assertEqual(quote(code, safe=""), code)  # REST 주소에 인코딩 없이 끼워 넣어도 그대로다
                w = World(code=code)
                mine = w.add("대기")
                w.add("대기", code=self.ROUND)
                w.approve_directly()
                send(w)
                self.assertEqual(w.mailed(), [mine["ID"]])

    def test_flows_use_the_code_only_in_exact_comparisons_and_the_approval_snapshot(self):
        for name in FLOW_NAMES:
            with self.subTest(name):
                text = flow_text(name)
                for pattern in self.ALLOWED:
                    text = pattern.sub("", text)
                self.assertNotIn("NoticeCode", text)
                self.assertNotIn("RecipientKey", flow_text(name))  # 행 키는 앱이 만들고 흐름은 모른다

    def test_the_code_is_put_into_a_raw_rest_address_in_exactly_three_places(self):
        uses = sorted(
            (flow, "/".join(path + (name,)))
            for flow in FLOW_NAMES
            for path, name, spec in iter_actions(load_flow(flow)["properties"]["definition"]["actions"])
            if "NoticeCode" in str(action_parameters(spec).get("parameters/uri", "")))
        self.assertEqual(uses, [
            ("FL-M02", "본처리/대상자지문_조회"),
            ("FL-M02", "본처리/승인_여부/대상자지문_재조회"),
            ("FL-M03", "발송전_점검/대상자지문_조회"),
        ])

    def test_provisioning_scripts_do_not_know_the_code(self):
        scripts = sorted(Path(__file__).resolve().parent.glob("*.js"))
        self.assertTrue(scripts)
        for script in scripts:
            text = script.read_text(encoding="utf-8")
            self.assertNotIn("NoticeCode", text, script.name)
            self.assertIsNone(re.search(r"CONTOSO-\d", text), script.name)


class SendStatusWriteTests(unittest.TestCase):
    """어느 흐름이 SendStatus에 무엇을 쓰는지 흐름 JSON에서 고정한다(F7). 발송완료 행이 다시 나가지 않는 이유가 여기 있다.
    ① 본 발송은 `대기` 행만 고른다 ② 어떤 흐름도 행을 `대기`로 되돌리지 않는다(되돌리는 일은 앱의 「재발송 준비」뿐)
    ③ 수신자에게 메일을 보내는 동작은 둘뿐이고 둘 다 행을 잠근 뒤에 있다 ④ 발송완료는 메일이 나간 뒤에만 쓴다."""

    VALUE = re.compile(r"""SendStatus["']\s*[:,]\s*["']([^"']+)["']""")
    LOOP = "대상자별_반복/발송중_확인/"
    RETRY = LOOP + "실패처리/오류별_처리/"
    EXPECTED = {
        "FL-M03": {
            LOOP + "대상자_잠금": ["발송중"],
            LOOP + "성공처리/발송완료_기록": ["발송완료"],
            RETRY + "오류_기록": ["오류"],
            RETRY + "재발송완료_기록": ["발송완료"],
            RETRY + "재발송오류_기록": ["오류"],
            RETRY + "확인필요_기록": ["확인필요"],
            RETRY + "치명오류_기록": ["오류"],
        },
        "FL-M05": {"기록_확인/반송_기록": ["오류"]},
    }

    @classmethod
    def all_actions(cls):
        for flow in FLOW_NAMES:
            for path, name, spec in iter_actions(load_flow(flow)["properties"]["definition"]["actions"]):
                yield flow, "/".join(path + (name,)), spec

    def test_only_fl_m03_and_fl_m05_write_the_send_status_and_only_these_values(self):
        found = {}
        for flow, path, spec in self.all_actions():
            body = action_parameters(spec).get("parameters/body")
            values = self.VALUE.findall(str(body)) if body else []
            if values:
                found.setdefault(flow, {})[path] = values
        self.assertEqual(found, self.EXPECTED)

    def test_no_flow_sets_a_row_back_to_wait_or_to_excluded(self):
        written = {values[0] for flows in self.EXPECTED.values() for values in flows.values()}
        self.assertEqual(written & {"대기", "제외"}, set())

    def test_the_send_selects_only_waiting_rows_that_passed_validation_and_the_headline_counts_the_same_rows(self):
        expected = "NoticeCode eq '@{body('안내_조회')?['NoticeCode']}' and CheckResult eq 'OK' and SendStatus eq '대기'"
        send_actions = load_flow("FL-M03")["properties"]["definition"]["actions"]
        approval_actions = load_flow("FL-M02")["properties"]["definition"]["actions"]
        self.assertEqual(send_actions["대상자_조회"]["inputs"]["parameters"]["$filter"], expected)
        self.assertEqual(approval_actions["본처리"]["actions"]["대상자_조회"]["inputs"]["parameters"]["$filter"], expected)

    def test_only_two_actions_mail_a_recipient_and_both_come_after_the_row_lock(self):
        to_recipient = sorted(
            (flow, path) for flow, path, spec in self.all_actions()
            if "RecipientEmail" in str(action_parameters(spec).get("emailMessage/To", "")))
        self.assertEqual(to_recipient, [("FL-M03", self.LOOP + "발송시도/메일_발송"), ("FL-M03", self.RETRY + "메일_재발송")])
        loop = load_flow("FL-M03")["properties"]["definition"]["actions"]["대상자별_반복"]["actions"]["발송중_확인"]["actions"]
        self.assertEqual(loop["발송시도"]["runAfter"], {"대상자_잠금": ["Succeeded"]})
        self.assertEqual(loop["발송시도"]["actions"]["메일_발송"]["runAfter"], {"본문_만들기": ["Succeeded"]})

    def test_sent_is_written_only_after_the_mail_went_out_and_only_a_throttled_mail_is_sent_a_second_time(self):
        loop = load_flow("FL-M03")["properties"]["definition"]["actions"]["대상자별_반복"]["actions"]["발송중_확인"]["actions"]
        self.assertEqual(loop["성공처리"]["runAfter"], {"발송시도": ["Succeeded"]})
        self.assertEqual(loop["실패처리"]["runAfter"], {"발송시도": ["Failed", "TimedOut"]})
        switch = loop["실패처리"]["actions"]["오류별_처리"]
        self.assertEqual(switch["cases"]["분기_한도초과"]["case"], "THROTTLED")
        retry = switch["cases"]["분기_한도초과"]["actions"]
        self.assertEqual(retry["메일_재발송"]["runAfter"], {"재시도_대기": ["Succeeded"]})
        self.assertEqual(retry["재발송완료_기록"]["runAfter"], {"메일_재발송": ["Succeeded"]})
        self.assertEqual(retry["재발송오류_기록"]["runAfter"], {"메일_재발송": ["Failed", "TimedOut"]})


if __name__ == "__main__":
    unittest.main()
