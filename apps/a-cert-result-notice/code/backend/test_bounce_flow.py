"""반송 처리 흐름(FL-M05)을 오프라인에서 실제로 돌려 보는 시험.

발송 사서함 받은 편지함에 반송(배달 실패) 메일이 오면 FL-M05가 받는 주소를 읽어, 최근에 발송완료된 그 사람의 대상자 행을
`오류` + `반송: …`으로 바꾸는지, 같은 반송이 또 와도 한 번만 반영하는지, 행을 못 찾으면 담당자 알림 1통만 보내는지를
시나리오별로 확인한다. 반송 메일 표본은 모두 합성한 것이다(주소는 example.com·org·net).
실제 반송 메일의 모양·제목·받은 편지함 읽기 권한은 라이브에서만 확인할 수 있어(docs/라이브_반영_절차.md의 승인 대기)
표본은 흔한 모양을 흉내 낸 것이다. 라이브 시험(묶음 ⑦)에서 읽은 Exchange 반송의 모양(보낸 사람 = Exchange 시스템 사서함, 받는 사람 = 실패한
주소 자체, 본문에 …prod.outlook.com 꼴 메시지 ID 조각)은 합성 표본 EXCHANGE_TO_FAILED로 넣었다. 해석기는 test_notice_schedule_flows.py의 것을 쓴다.
"""
from __future__ import annotations

import json
import re
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from test_notice_schedule_flows import (  # noqa: E402
    ENV_VALUES, MINUTE_MS, OWNER, SENDER, ExpressionError, Fail, Run, T, iso_of_ms, load_flow,
)

ROOT = Path(__file__).resolve().parents[1]
ADDRESS = "hong@example.com"
POSTMASTER = "postmaster@example.com"
DAEMON = "mailer-daemon@example.org"
EXCHANGE_SYSTEM = "microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@example.com"  # Exchange Online이 반송을 보낼 때 쓰는 시스템 사서함 이름 꼴
MESSAGE_ID = "sa1pr05mb1234abcd5678ef90@sa1pr05mb1234.namprd05.prod.outlook.com"  # Exchange 내부 메시지 ID 꼴: 주소처럼 보이지만 주소가 아니다
RECEIVED = "2026-11-12T01:05:00+00:00"  # 커넥터가 돌려주는 +00:00 형식의 수신 시각
SENT = "2026-11-12T01:00:00Z"  # SharePoint가 돌려주는 Z 형식의 발송 시각
NOTICE_SUBJECT = "[기술인증] 홍길동님 결과 안내"
BOUNCE_PREFIX = "반송: "

EXCHANGE_EN = dict(
    subject=f"Undeliverable: {NOTICE_SUBJECT}", sender=POSTMASTER, to=SENDER,
    preview="Your message couldn't be delivered. hong@example.com couldn't be found, or doesn't exist.",
    body=(
        '<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"></head><body>'
        '<div style="font-family:Calibri,sans-serif"><img src="cid:image001.png@01D7A1B2.3C4D5E60" alt="">'
        "<h1>Your message couldn't be delivered</h1>"
        "<p>hong@example.com couldn't be found, or doesn't exist. Check the address and try again.</p>"
        "<table><tr><td>Office 365</td><td>hong@example.com<br>Recipient not found by SMTP address lookup</td></tr></table>"
        "<p>Diagnostic information for administrators:<br>Generating server: mail.example.com<br>hong@example.com<br>"
        "Remote Server returned '550 5.1.10 RESOLVER.ADR.RecipientNotFound; Recipient not found by SMTP address lookup'</p>"
        "<p>Original message headers:<br>Message-ID: &lt;abc123@mail.example.com&gt;<br>"
        f"From: HR Notice &lt;{SENDER}&gt;<br>To: hong@example.com<br>Subject: {NOTICE_SUBJECT}</p></div></body></html>"
    ),
)
EXCHANGE_KO = dict(
    subject=f"배달할 수 없음: {NOTICE_SUBJECT}", sender=POSTMASTER, to=SENDER,
    preview="받는 사람 홍길동 <hong@example.com>에게 메시지를 배달하지 못했습니다.",
    body=(
        "<html><body><p>받는 사람 <b>홍길동 &lt;hong@example.com&gt;</b>에게 메시지를 배달하지 못했습니다.</p>"
        "<p>받는 사람의 주소를 찾을 수 없거나 받는 사람이 없습니다. 주소를 확인한 뒤 다시 시도하세요.</p>"
        "<p>hong@example.com에게 배달할 수 없습니다. 원격 서버가 '550 5.1.10 받는 사람을 찾을 수 없습니다' 라고 응답했습니다.</p>"
        f"<p>원본 메시지 헤더<br>Message-ID: &lt;abc123@mail.example.com&gt;<br>보낸 사람: &lt;{SENDER}&gt;</p></body></html>"
    ),
)
GMAIL_PLAIN = dict(
    subject="Delivery Status Notification (Failure)", sender=DAEMON, to=SENDER,
    preview="Address not found Your message wasn't delivered to hong@example.com because the domain example.com couldn't be found.",
    body=(
        "<div>Address not found<br>Your message wasn't delivered to hong@example.com because the domain example.com "
        "couldn't be found. Check for typos or unnecessary spaces and try again.<br><br>The response was:<br>"
        "DNS Error: Domain name not found<br>Final-Recipient: rfc822; hong@example.com<br>"
        f"From: Mail Delivery Subsystem &lt;{DAEMON}&gt;</div>"
    ),
)
POSTFIX = dict(
    subject="Undelivered Mail Returned to Sender", sender=DAEMON, to=SENDER,
    preview="This is the mail system at host mail.example.org. I'm sorry to have to inform you that your message could not be delivered",
    body=(
        "This is the mail system at host mail.example.org.\r\n\r\nI'm sorry to have to inform you that your message could not\r\n"
        "be delivered to one or more recipients. It's attached below.\r\n\r\nFor further assistance, please send mail to\r\n"
        f"postmaster.\r\n\r\n                   The mail system\r\n\r\n<{ADDRESS}>: host mx.example.net[192.0.2.1] said: 550 5.1.1\r\n"
        f"    <{ADDRESS}>: Recipient address rejected: User unknown in virtual\r\n    mailbox table (in reply to RCPT TO command)\r\n"
    ),
)
# 라이브에서 읽은 Exchange 반송의 모양: 보낸 사람은 시스템 사서함, 받는 사람은 실패한 주소 자체. 본문에 실패한 주소 5번(첫 번째에는 한글 조사),
# 발송 사서함 3번, 메시지 ID 꼴 조각 2번이 나온다
EXCHANGE_TO_FAILED = dict(
    subject=f"Undeliverable: {NOTICE_SUBJECT}", sender=EXCHANGE_SYSTEM, to=ADDRESS,
    preview="hong@example.com에 메시지를 배달하지 못했습니다. 받는 사람의 주소를 찾을 수 없거나 받는 사람이 없습니다.",
    body=(
        "<html><body><p>hong@example.com에 메시지를 배달하지 못했습니다.</p>"
        "<p>받는 사람의 주소를 찾을 수 없거나 받는 사람이 없습니다. 주소를 확인한 뒤 다시 시도하세요.</p>"
        f"<table><tr><td>{SENDER}</td><td>hong@example.com<br>받는 사람 주소 조회에서 찾을 수 없습니다</td></tr></table>"
        "<p>관리자용 진단 정보<br>hong@example.com<br>원격 서버가 '550 5.1.10 RESOLVER.ADR.RecipientNotFound' 라고 응답했습니다.</p>"
        f"<p>원본 메시지 헤더<br>Message-ID: &lt;{MESSAGE_ID}&gt;<br>보낸 사람: &lt;{SENDER}&gt;<br>받는 사람: hong@example.com<br>"
        f"Message-ID: &lt;{MESSAGE_ID}&gt;<br>제목: {NOTICE_SUBJECT}<br>보낸 사람: {SENDER}<br>받는 사람: hong@example.com</p></body></html>"
    ),
)
SAMPLES = (("Exchange 영문", EXCHANGE_EN), ("Exchange 한글", EXCHANGE_KO), ("Gmail", GMAIL_PLAIN), ("Postfix", POSTFIX),
           ("Exchange 시스템 사서함(받는 사람 = 실패 주소)", EXCHANGE_TO_FAILED))


def row(row_id, email=ADDRESS, status="발송완료", sent_at=SENT, error=None):
    return {"ID": row_id, "@odata.etag": '"1"', "RecipientEmail": email, "SendStatus": {"Value": status},
            "SentAt": sent_at, "ErrorMessage": error}


class RecipientList:
    """대상자 목록 흉내: 조회는 $filter·$orderby·$top을 지켜 돌려주고, 쓰기는 ETag를 확인한 뒤 행에 반영한다"""

    def __init__(self, *rows):
        self.rows = [dict(r) for r in rows]
        self.reads = []

    def read(self, run, params):
        self.reads.append(params)
        match = re.fullmatch(r"RecipientEmail eq '([^']*)'", params["$filter"])
        assert match, f"예상하지 못한 $filter: {params['$filter']}"
        assert params["$orderby"] == "SentAt desc", params["$orderby"]
        wanted = match.group(1).lower()
        found = sorted((r for r in self.rows if (r.get("RecipientEmail") or "").lower() == wanted),
                       key=lambda r: r.get("SentAt") or "", reverse=True)
        return {"value": [dict(r) for r in found[: params["$top"]]]}

    def write(self, run, params):
        row_id = int(re.search(r"/items\((\d+)\)$", params["parameters/uri"]).group(1))
        target = next(r for r in self.rows if r["ID"] == row_id)
        if params["parameters/headers"]["IF-MATCH"] != target["@odata.etag"]:
            return Fail("Failed", "412 Precondition Failed")
        body = json.loads(params["parameters/body"])
        assert set(body) == {"SendStatus", "ErrorMessage"}, body
        target["SendStatus"] = {"Value": body["SendStatus"]}
        target["ErrorMessage"] = body["ErrorMessage"]
        target["@odata.etag"] = '"{}"'.format(int(target["@odata.etag"].strip('"')) + 1)
        return {}

    def get(self, row_id):
        return next(r for r in self.rows if r["ID"] == row_id)


def run_m05(*, lists=None, subject=f"Undeliverable: {NOTICE_SUBJECT}", sender=POSTMASTER, to=SENDER, body="", preview="",
            received=RECEIVED, alert_to=OWNER, canned=None, stop_after=(), hooks=None):
    """FL-M05를 반송(또는 일반) 메일 1통에 대해 처음부터 끝까지 돌린다. alert_to=None이면 알림을 받을 담당자가 없는 상태"""
    lists = RecipientList() if lists is None else lists
    trigger = {"body/subject": subject, "body/from": sender, "body/toRecipients": to, "body/body": body,
               "body/bodyPreview": preview, "body/receivedDateTime": received}
    answers = {"대상자_조회": lists.read, "반송_기록": lists.write,
               "알림_안내_조회": {"value": [] if alert_to is None else [{"TestRecipient": alert_to}]}}
    answers.update(canned or {})
    return Run(load_flow("FL-M05"), now_ms=T, trigger_outputs=trigger, canned=answers, stop_after=stop_after,
               hooks=hooks).execute()


def sample_run(sample, lists, **over):
    return run_m05(lists=lists, **{**sample, **over})


def walk(actions):
    for name, spec in actions.items():
        yield name, spec
        yield from walk(spec.get("actions", {}))
        yield from walk(spec.get("else", {}).get("actions", {}))


def flow_actions():
    return list(walk(load_flow("FL-M05")["properties"]["definition"]["actions"]))


class BounceRecordTests(unittest.TestCase):
    """반송 메일이 오면 그 사람의 발송완료 행이 오류 + '반송: …'으로 바뀐다"""

    def test_each_sample_marks_the_bounced_recipient_and_nobody_else(self):
        for label, sample in SAMPLES:
            with self.subTest(sample=label):
                lists = RecipientList(row(1), row(2, "kim@example.com"))
                run = sample_run(sample, lists)
                self.assertIsNone(run.terminated, label)
                self.assertEqual(run.value("실패_주소"), ADDRESS)
                self.assertEqual(run.value("판정"), "반송기록")
                self.assertEqual(len(run.writes), 1)
                self.assertEqual(run.mails, [])
                self.assertEqual(lists.get(1)["SendStatus"]["Value"], "오류")
                self.assertTrue(lists.get(1)["ErrorMessage"].startswith(BOUNCE_PREFIX))
                self.assertEqual(lists.get(2)["SendStatus"]["Value"], "발송완료")
                self.assertIsNone(lists.get(2)["ErrorMessage"])

    def test_the_write_is_one_etag_checked_merge_of_status_and_message_only(self):
        lists = RecipientList(row(5))
        run = sample_run(EXCHANGE_EN, lists)
        (write,) = run.writes
        self.assertEqual(write["method"], "POST")
        self.assertEqual(write["uri"], f"_api/web/lists(guid'{ENV_VALUES['cto_HRRecipientList']}')/items(5)")
        self.assertEqual(write["headers"]["X-HTTP-Method"], "MERGE")
        self.assertEqual(write["if_match"], '"1"')
        self.assertEqual(set(write["body"]), {"SendStatus", "ErrorMessage"})
        self.assertEqual(write["body"]["SendStatus"], "오류")

    def test_the_message_starts_with_the_bounce_prefix_and_carries_subject_cause_and_time(self):
        lists = RecipientList(row(1))
        sample_run(EXCHANGE_EN, lists)
        message = lists.get(1)["ErrorMessage"]
        self.assertTrue(message.startswith(BOUNCE_PREFIX))
        self.assertIn(EXCHANGE_EN["subject"], message)
        self.assertIn("couldn't be found", message)
        self.assertTrue(message.endswith(f"(수신 {RECEIVED})"))

    def test_long_subject_and_cause_are_cut_so_the_message_stays_short(self):
        lists = RecipientList(row(1))
        sample_run(EXCHANGE_EN, lists, subject="Undeliverable: " + "가" * 400, preview="사유 " * 400)
        message = lists.get(1)["ErrorMessage"]
        self.assertTrue(message.startswith(BOUNCE_PREFIX + "Undeliverable: " + "가" * 105))
        self.assertLessEqual(len(message), len(BOUNCE_PREFIX) + 120 + 3 + 200 + len(f" (수신 {RECEIVED})"))

    def test_a_bounce_without_a_preview_still_gets_the_prefix(self):
        lists = RecipientList(row(1))
        sample_run(EXCHANGE_EN, lists, preview="")
        self.assertEqual(lists.get(1)["ErrorMessage"], f"{BOUNCE_PREFIX}{EXCHANGE_EN['subject']} (수신 {RECEIVED})")

    def test_a_system_sender_alone_marks_a_notice_as_a_bounce_even_without_a_failure_subject(self):
        for sender in (DAEMON, POSTMASTER, "microsoftexchange329e71ec88ae4615bbc36ab6ce41109e@example.com"):
            with self.subTest(sender=sender):
                lists = RecipientList(row(1))
                run = sample_run(EXCHANGE_EN, lists, subject=NOTICE_SUBJECT, sender=sender)
                self.assertEqual(run.value("판정"), "반송기록")

    def test_received_time_may_use_z_or_plus_zero_offset_or_be_missing(self):
        for label, received in (("Z", "2026-11-12T01:05:00Z"), ("+00:00", RECEIVED), ("소수초", "2026-11-12T01:05:00.1234567+00:00"),
                                ("없음", None)):
            with self.subTest(received=label):
                lists = RecipientList(row(1, sent_at=iso_of_ms(T - 5 * MINUTE_MS) if received is None else SENT))
                run = sample_run(EXCHANGE_EN, lists, received=received)
                self.assertEqual(run.value("판정"), "반송기록")

    def test_a_very_long_body_is_read_only_up_to_the_limit(self):
        lists = RecipientList(row(1))
        padding = "x " * 15000
        run = sample_run(EXCHANGE_EN, lists, body=f"{ADDRESS} {padding} late@example.com")
        self.assertEqual(run.value("실패_주소"), ADDRESS)
        self.assertEqual(run.value("판정"), "반송기록")

    def test_a_missing_body_falls_back_to_the_preview(self):
        lists = RecipientList(row(1))
        run = sample_run(EXCHANGE_EN, lists, body=None)
        self.assertEqual(run.value("실패_주소"), ADDRESS)
        self.assertEqual(run.value("판정"), "반송기록")


class BounceMatchingTests(unittest.TestCase):
    """어느 행을 오류로 바꾸는가: 받는 주소가 정확히 같고, 반송을 받기 전 7일 안에 발송완료된 가장 최근 행"""

    def test_the_address_match_ignores_case_but_never_matches_a_longer_or_shorter_address(self):
        lists = RecipientList(row(1, "Hong@Example.COM"))
        self.assertEqual(sample_run(EXCHANGE_EN, lists).value("판정"), "반송기록")
        for stored in ("ahong@example.com", "hong@example.com.kr", "hong@mail.example.com", "hon@example.com"):
            with self.subTest(stored=stored):
                other = RecipientList(row(1, stored))
                run = sample_run(EXCHANGE_EN, other)
                self.assertEqual(run.value("판정"), "대상없음")
                self.assertEqual(run.writes, [])

    def test_a_lookup_that_returns_other_addresses_is_filtered_again_in_the_flow(self):
        wide = {"대상자_조회": {"value": [row(1, "aa@example.com"), row(2, "other@example.com")]}}
        run = run_m05(**EXCHANGE_EN, canned=wide)
        self.assertEqual(run.value("판정"), "대상없음")
        self.assertEqual(run.writes, [])

    def test_the_lookup_never_asks_for_an_empty_address(self):
        lists = RecipientList(row(1, ""))
        run = run_m05(lists=lists, subject="Undeliverable: x", body="주소가 없는 반송 안내문")
        self.assertEqual(run.value("판정"), "주소없음")
        self.assertEqual([p["$filter"] for p in lists.reads], ["RecipientEmail eq '-'"])
        self.assertEqual(run.writes, [])

    def test_the_most_recently_sent_row_is_the_one_marked(self):
        older, newer = iso_of_ms(T - 3 * 24 * 60 * MINUTE_MS), iso_of_ms(T - 60 * MINUTE_MS)
        lists = RecipientList(row(1, sent_at=older), row(2, sent_at=newer), row(3, sent_at=older))
        sample_run(EXCHANGE_EN, lists, received=iso_of_ms(T))
        self.assertEqual([lists.get(i)["SendStatus"]["Value"] for i in (1, 2, 3)], ["발송완료", "오류", "발송완료"])

    def test_only_rows_sent_within_the_window_before_the_bounce_count(self):
        received_ms = T
        received = iso_of_ms(received_ms)
        day = 24 * 60 * MINUTE_MS
        cases = (
            ("딱 7일 전", received_ms - 7 * day, "반송기록"),
            ("7일보다 1초 전", received_ms - 7 * day - 1000, "대상없음"),
            ("1분 전", received_ms - MINUTE_MS, "반송기록"),
            ("수신보다 10분 늦게 기록", received_ms + 10 * MINUTE_MS, "반송기록"),
            ("수신보다 11분 늦게 기록", received_ms + 11 * MINUTE_MS, "대상없음"),
            ("발송 시각이 비어 있음", None, "대상없음"),
        )
        for label, sent_ms, expected in cases:
            with self.subTest(case=label):
                lists = RecipientList(row(1, sent_at=None if sent_ms is None else iso_of_ms(sent_ms)))
                run = sample_run(EXCHANGE_EN, lists, received=received)
                self.assertEqual(run.value("판정"), expected)
                self.assertEqual(len(run.writes), 1 if expected == "반송기록" else 0)

    def test_only_rows_in_sent_state_can_become_a_bounce(self):
        for status in ("대기", "발송중", "확인필요", "제외", "오류"):
            with self.subTest(status=status):
                lists = RecipientList(row(1, status=status, error="발송 중 오류" if status == "오류" else None))
                run = sample_run(EXCHANGE_EN, lists)
                self.assertEqual(run.value("판정"), "대상없음")
                self.assertEqual(run.writes, [])
                self.assertEqual(lists.get(1)["SendStatus"]["Value"], status)
                self.assertEqual(len(run.mails), 1)

    def test_a_row_sent_in_a_failed_attempt_is_not_overwritten_by_a_bounce(self):
        lists = RecipientList(row(1, status="오류", error="메일 발송 실패: 사서함 오류"))
        sample_run(EXCHANGE_EN, lists)
        self.assertEqual(lists.get(1)["ErrorMessage"], "메일 발송 실패: 사서함 오류")


class BounceDuplicateTests(unittest.TestCase):
    """같은 반송이 또 와도 한 번만 반영한다"""

    def test_the_same_bounce_twice_changes_the_row_once_and_sends_nothing(self):
        lists = RecipientList(row(1))
        first = sample_run(EXCHANGE_EN, lists)
        second = sample_run(EXCHANGE_EN, lists)
        self.assertEqual((len(first.writes), len(second.writes)), (1, 0))
        self.assertEqual(second.value("판정"), "이미반송")
        self.assertEqual(second.mails, [])
        self.assertEqual(lists.get(1)["@odata.etag"], '"2"')

    def test_the_same_bounce_twice_does_not_mark_a_second_sent_row_of_the_same_person(self):
        lists = RecipientList(row(1, sent_at=iso_of_ms(T - 120 * MINUTE_MS)), row(2, sent_at=iso_of_ms(T - 60 * MINUTE_MS)))
        for _ in range(3):
            sample_run(EXCHANGE_EN, lists, received=iso_of_ms(T))
        self.assertEqual([lists.get(i)["SendStatus"]["Value"] for i in (1, 2)], ["발송완료", "오류"])

    def test_a_second_different_bounce_marks_the_other_sent_row(self):
        lists = RecipientList(row(1, sent_at=iso_of_ms(T - 120 * MINUTE_MS)), row(2, sent_at=iso_of_ms(T - 60 * MINUTE_MS)))
        sample_run(EXCHANGE_EN, lists, received=iso_of_ms(T))
        sample_run(EXCHANGE_EN, lists, received=iso_of_ms(T + MINUTE_MS))
        self.assertEqual([lists.get(i)["SendStatus"]["Value"] for i in (1, 2)], ["오류", "오류"])

    def test_another_bounce_for_an_already_recorded_send_is_ignored_without_an_alert(self):
        lists = RecipientList(row(1))
        sample_run(EXCHANGE_EN, lists, received="2026-11-12T01:05:00+00:00")
        later = sample_run(GMAIL_PLAIN, lists, received="2026-11-12T01:09:00+00:00")
        self.assertEqual(later.value("판정"), "이미반송")
        self.assertEqual((later.writes, later.mails), ([], []))

    def test_an_error_row_that_is_not_a_bounce_does_not_count_as_already_recorded(self):
        lists = RecipientList(row(1, status="오류", error="발송 중 오류"))
        run = sample_run(EXCHANGE_EN, lists)
        self.assertEqual(run.value("판정"), "대상없음")
        self.assertEqual(len(run.mails), 1)


class BounceIgnoredMailTests(unittest.TestCase):
    """반송이 아닌 메일은 읽지도 쓰지도 알리지도 않고 성공으로 끝난다"""

    CASES = (
        ("사람의 회신", dict(subject=f"RE: {NOTICE_SUBJECT}", sender="hong@example.com", body="<p>확인했습니다. 감사합니다.</p>")),
        ("자동 회신(부재중)", dict(subject=f"Automatic reply: {NOTICE_SUBJECT}", sender="hong@example.com", body="out of office")),
        ("지연 알림(Gmail)", dict(subject="Delivery Status Notification (Delay)", sender=DAEMON, body=f"delayed {ADDRESS}")),
        ("지연 알림(Exchange)", dict(subject=f"Delayed: {NOTICE_SUBJECT}", sender=POSTMASTER, body=f"delayed {ADDRESS}")),
        ("지연 알림(한글)", dict(subject=f"배달 지연: {NOTICE_SUBJECT}", sender=POSTMASTER, body=f"{ADDRESS}에게 지연")),
        ("지연 알림(Postfix)", dict(subject="Delayed Mail (still being retried)", sender=DAEMON, body=f"delayed {ADDRESS}")),
        ("제목 없음", dict(subject="", sender="hong@example.com", body="")),
        ("제목 없음(null)", dict(subject=None, sender=None, body=None)),
    )

    def test_ordinary_mail_ends_quietly_with_success(self):
        for label, mail in self.CASES:
            with self.subTest(case=label):
                lists = RecipientList(row(1))
                run = run_m05(lists=lists, **mail)
                self.assertEqual(run.terminated.action, "일반_메일_종료")
                self.assertEqual(run.terminated.status, "Succeeded")
                self.assertEqual(run.log, [])
                self.assertEqual(lists.get(1)["SendStatus"]["Value"], "발송완료")


class BounceNotFoundTests(unittest.TestCase):
    """대상자 행을 못 찾으면 담당자에게 알림 메일을 정확히 1통 보내고 아무것도 바꾸지 않는다"""

    def test_an_unknown_recipient_gives_one_alert_and_no_write(self):
        for label, sample in SAMPLES:
            with self.subTest(sample=label):
                run = sample_run(sample, RecipientList(row(9, "kim@example.com")))
                self.assertEqual(run.value("판정"), "대상없음")
                self.assertEqual(run.writes, [])
                self.assertEqual(len(run.mails), 1)
                mail = run.mails[0]
                self.assertEqual(mail["to"], OWNER)
                self.assertEqual(mail["subject"], "[반송 확인 필요] 대상자 행을 찾지 못했습니다")
                self.assertIn(ADDRESS, mail["body"])
                self.assertIn("/runs/run-id", mail["body"])
                self.assertIsNone(run.terminated)

    def test_a_missing_address_gives_one_alert_that_says_so(self):
        run = run_m05(lists=RecipientList(row(1)), subject="Undeliverable: x", body="주소가 없는 반송 안내문")
        self.assertEqual(run.value("판정"), "주소없음")
        self.assertEqual(len(run.mails), 1)
        self.assertEqual(run.mails[0]["subject"], "[반송 확인 필요] 받는 주소를 읽지 못했습니다")
        self.assertEqual(run.writes, [])

    def test_the_alert_never_puts_the_recipient_address_in_the_subject(self):
        run = sample_run(EXCHANGE_EN, RecipientList())
        self.assertNotIn("@", run.mails[0]["subject"])

    def test_the_alert_quotes_the_bounce_subject_with_html_characters_escaped(self):
        run = sample_run(EXCHANGE_EN, RecipientList(), subject="Undeliverable: <b>&x</b>")
        body = run.mails[0]["body"]
        self.assertIn("Undeliverable: &lt;b&gt;&amp;x&lt;/b&gt;", body)
        self.assertNotIn("<b>&x", body)

    def test_the_alert_goes_to_the_recipient_of_the_latest_sent_notice(self):
        run = sample_run(EXCHANGE_EN, RecipientList(), alert_to="  admin@example.com ")
        self.assertEqual(run.mails[0]["to"], "admin@example.com")

    def test_without_an_alert_recipient_the_run_fails_loudly_instead_of_staying_silent(self):
        run = sample_run(EXCHANGE_EN, RecipientList(), alert_to=None)
        self.assertEqual((run.terminated.status, run.terminated.code), ("Failed", "TestRecipientEmpty"))
        self.assertEqual((run.mails, run.writes), ([], []))
        blank = sample_run(EXCHANGE_EN, RecipientList(), alert_to="   ")
        self.assertEqual(blank.terminated.code, "TestRecipientEmpty")

    def test_an_alert_that_cannot_be_sent_fails_the_run(self):
        run = sample_run(EXCHANGE_EN, RecipientList(), canned={"미발견_알림": Fail("Failed", "메일 오류")})
        self.assertEqual(run.status("알림_확인"), "Failed")
        self.assertEqual(run.mails, [])

    def test_a_recorded_bounce_needs_no_alert(self):
        run = sample_run(EXCHANGE_EN, RecipientList(row(1)))
        self.assertEqual(run.mails, [])
        self.assertEqual(run.status("미발견_알림"), "NotRun")


class BounceFailureTests(unittest.TestCase):
    """기록 쓰기가 실패하거나 담당자를 못 읽는 경우도 조용히 넘어가지 않는다"""

    def test_a_row_changed_in_the_meantime_fails_the_write_and_alerts_once_and_fails_the_run(self):
        lists = RecipientList(row(1))

        def bump(run):
            lists.get(1)["@odata.etag"] = '"2"'

        run = sample_run(EXCHANGE_EN, lists, hooks={"대상자_조회": bump})
        self.assertEqual(run.status("반송_기록"), "Failed")
        self.assertEqual(run.writes, [])
        self.assertEqual(len(run.mails), 1)
        self.assertEqual(run.mails[0]["subject"], "[반송 기록 실패] 대상자 행을 오류로 바꾸지 못했습니다")
        self.assertEqual(run.mails[0]["to"], OWNER)
        self.assertEqual((run.terminated.status, run.terminated.code), ("Failed", "RecordFailed"))
        self.assertEqual(lists.get(1)["SendStatus"]["Value"], "발송완료")

    def test_a_failed_write_without_an_alert_recipient_still_fails_the_run(self):
        run = sample_run(EXCHANGE_EN, RecipientList(row(1)), alert_to=None,
                         canned={"반송_기록": Fail("Failed", "SharePoint 오류")})
        self.assertEqual(run.mails, [])
        self.assertEqual(run.terminated.code, "RecordFailed")

    def test_a_failed_alert_for_a_failed_write_still_fails_the_run(self):
        run = sample_run(EXCHANGE_EN, RecipientList(row(1)),
                         canned={"반송_기록": Fail("Failed", "SharePoint 오류"), "기록실패_알림": Fail("Failed", "메일 오류")})
        self.assertEqual(run.terminated.code, "RecordFailed")

    def test_the_bounce_is_recorded_even_when_the_alert_recipient_cannot_be_read(self):
        lists = RecipientList(row(1))
        run = sample_run(EXCHANGE_EN, lists, canned={"알림_안내_조회": Fail("Failed", "읽기 오류")})
        self.assertEqual(len(run.writes), 1)
        self.assertEqual(lists.get(1)["SendStatus"]["Value"], "오류")

    def test_when_the_alert_recipient_cannot_be_read_and_an_alert_is_needed_the_run_fails(self):
        with self.assertRaises(ExpressionError):
            sample_run(EXCHANGE_EN, RecipientList(), canned={"알림_안내_조회": Fail("Failed", "읽기 오류")})

    def test_a_failed_recipient_lookup_ends_the_run_as_failed_before_any_write_or_mail(self):
        run = sample_run(EXCHANGE_EN, RecipientList(row(1)), canned={"대상자_조회": Fail("Failed", "읽기 오류")})
        self.assertEqual(run.status("대상자_조회"), "Failed")
        self.assertEqual((run.terminated.action, run.terminated.status, run.terminated.code),
                         ("조회실패_종료", "Failed", "RecipientLookupFailed"))
        self.assertEqual((run.writes, run.mails), ([], []))
        self.assertEqual(run.status("판정"), "NotRun")


class AddressExtractionTests(unittest.TestCase):
    """반송 안내문 본문에서 반송된 받는 주소를 읽는 방법(흔한 모양들)"""

    CASES = (
        ("문장 한가운데", "Your message wasn't delivered to hong@example.com because the address couldn't be found.", ADDRESS),
        ("본문 끝의 마침표", "delivered to hong@example.com.", ADDRESS),
        ("마침표 뒤 줄바꿈", "delivered to hong@example.com.\r\nThe response was", ADDRESS),
        ("꺾쇠", "<hong@example.com>: host said 550", ADDRESS),
        ("HTML 꺾쇠 기호", "&lt;hong@example.com&gt; 은(는) 없습니다", ADDRESS),
        ("한글 조사가 붙음", "hong@example.com에게 배달할 수 없습니다", ADDRESS),
        ("한글 조사와 마침표", "수신자는 hong@example.com입니다.", ADDRESS),
        ("mailto 링크", '<a href="mailto:hong@example.com">hong@example.com</a>', ADDRESS),
        ("따옴표와 괄호", "address 'hong@example.com' (hong@example.com)", ADDRESS),
        ("대문자", "HONG.GILDONG@EXAMPLE.COM was rejected", "hong.gildong@example.com"),
        ("더하기 꼬리표", "hong+tag@example.com not found", "hong+tag@example.com"),
        ("밑줄·하이픈·하위 도메인", "hong_gil-dong@mail.example.co.kr not found", "hong_gil-dong@mail.example.co.kr"),
        ("쉼표·세미콜론", "rejected: hong@example.com; other text", ADDRESS),
        ("탭과 줄바꿈 사이", "To:\thong@example.com\r\nSubject", ADDRESS),
        ("그림 식별자(cid)가 먼저", '<img src="cid:image001.png@01D7A1B2.3C4D5E60"> hong@example.com', ADDRESS),
        ("보낸 곳·발송 사서함·postmaster가 먼저", f"From: {SENDER} To: {POSTMASTER} {DAEMON} hong@example.com", ADDRESS),
        ("여러 주소면 처음 것", "hong@example.com was rejected and kim@example.com too", ADDRESS),
        ("메시지 ID 같은 조각은 뒤", "hong@example.com <abc123@mail.example.com>", ADDRESS),
        ("Exchange 메시지 ID 꼴(prod.outlook.com)이 먼저", f"Message-ID: &lt;{MESSAGE_ID}&gt; hong@example.com", ADDRESS),
        ("Exchange 메시지 ID 꼴만 있으면 주소 없음", f"Message-ID: &lt;{MESSAGE_ID}&gt;", ""),
        ("outlook.com 개인 주소는 반송된 주소", "lee@outlook.com was rejected", "lee@outlook.com"),
        ("점 없는 도메인은 주소가 아님", "user@localhost hong@example.com", ADDRESS),
        ("점으로 시작하는 도메인은 주소가 아님", "user@.example.com hong@example.com", ADDRESS),
        ("주소 없음", "no address here", ""),
        ("@만 있는 조각", "@ @example.com hong@ x@ ", ""),
        ("알려진 한계: 글자가 앞에 붙은 주소는 버림", "받는사람hong@example.com", ""),
    )

    def test_the_address_is_read_as_expected(self):
        for label, body, expected in self.CASES:
            with self.subTest(case=label):
                run = run_m05(subject="Undeliverable: x", body=body, stop_after=("실패_주소",))
                self.assertEqual(run.value("실패_주소"), expected)

    def test_the_address_is_found_even_when_it_is_the_recipient_of_the_bounce_mail(self):
        """Exchange 반송은 받는 사람이 실패한 주소 자체다(라이브 묶음 ⑦). 받는 사람을 후보에서 빼면 그 주소가 사라져 다른 조각을 읽게 된다"""
        for label, body, expected in self.CASES:
            if not expected:
                continue
            with self.subTest(case=label):
                run = run_m05(subject="Undeliverable: x", to=expected, body=body, stop_after=("실패_주소",))
                self.assertEqual(run.value("실패_주소"), expected)

    def test_the_excluded_addresses_are_the_bounce_sender_and_the_sender_mailbox_only(self):
        run = run_m05(subject="Undeliverable: x", sender=EXCHANGE_SYSTEM, to=ADDRESS, body=ADDRESS, stop_after=("제외_주소",))
        self.assertEqual(sorted(run.value("제외_주소")), sorted([EXCHANGE_SYSTEM, SENDER]))


class BounceFlowStructureTests(unittest.TestCase):
    """흐름의 모양: 무엇을 읽고 무엇을 쓰고 무엇을 보내는지"""

    @classmethod
    def setUpClass(cls):
        cls.flow = load_flow("FL-M05")
        cls.definition = cls.flow["properties"]["definition"]
        cls.actions = flow_actions()

    def operation(self, spec):
        return spec["inputs"]["host"]["operationId"] if spec["type"] == "OpenApiConnection" else None

    def test_it_is_triggered_by_new_mail_in_the_sender_mailbox_inbox(self):
        (name, trigger), = self.definition["triggers"].items()
        self.assertEqual(name, "반송_메일_도착")
        host, params = trigger["inputs"]["host"], trigger["inputs"]["parameters"]
        self.assertEqual(host["operationId"], "SharedMailboxOnNewEmailV2")
        self.assertEqual(host["connectionName"], "shared_office365_sender")
        self.assertEqual(params["mailboxAddress"], "@parameters('HR 결과안내 발송 사서함 (cto_HRNoticeSenderMailbox)')")
        self.assertEqual(params["folderId"], "Inbox")
        self.assertEqual(trigger["recurrence"], {"frequency": "Minute", "interval": 1})
        self.assertEqual(trigger["splitOn"], "@triggerOutputs()?['body/value']")
        self.assertEqual(trigger["runtimeConfiguration"]["concurrency"]["runs"], 1)
        refs = self.flow["properties"]["connectionReferences"]
        self.assertEqual(refs["shared_office365_sender"]["connection"]["connectionReferenceLogicalName"], "cto_HRNoticeSender")

    def test_it_writes_exactly_one_thing_a_status_and_message_on_one_recipient_row(self):
        writes = [(n, s) for n, s in self.actions if self.operation(s) == "HttpRequest"]
        self.assertEqual([n for n, _ in writes], ["반송_기록"])
        params = writes[0][1]["inputs"]["parameters"]
        self.assertIn("(cto_HRRecipientList)", params["parameters/uri"])
        self.assertNotIn("(cto_HRNoticeList)", params["parameters/uri"])
        self.assertEqual(params["parameters/headers"]["X-HTTP-Method"], "MERGE")
        self.assertNotEqual(params["parameters/headers"]["IF-MATCH"], "*")
        self.assertIn("'SendStatus', '오류'", params["parameters/body"])
        self.assertIn("'ErrorMessage'", params["parameters/body"])
        self.assertEqual(params["parameters/body"].count("addProperty("), 2)

    def test_it_reads_only_the_recipient_list_and_the_notice_list(self):
        reads = [(n, s) for n, s in self.actions if self.operation(s) == "GetItems"]
        self.assertEqual([n for n, _ in reads], ["대상자_조회", "알림_안내_조회"])
        tables = {n: s["inputs"]["parameters"]["table"] for n, s in reads}
        self.assertEqual(tables["대상자_조회"], "@parameters('HR 결과안내 대상자 목록 (cto_HRRecipientList)')")
        self.assertEqual(tables["알림_안내_조회"], "@parameters('HR 결과안내 목록 (cto_HRNoticeList)')")

    def test_alerts_go_out_through_the_admins_own_connection_never_the_sender_mailbox(self):
        mails = [(n, s) for n, s in self.actions if self.operation(s) in ("SendEmailV2", "SharedMailboxSendEmailV2")]
        self.assertEqual(sorted(n for n, _ in mails), ["기록실패_알림", "미발견_알림"])
        for name, spec in mails:
            with self.subTest(action=name):
                self.assertEqual(spec["inputs"]["host"]["operationId"], "SendEmailV2")
                self.assertEqual(spec["inputs"]["host"]["connectionName"], "shared_office365")
                self.assertEqual(spec["inputs"]["parameters"]["emailMessage/To"], "@outputs('알림_수신자')")

    def test_the_alert_recipient_is_the_test_recipient_of_a_notice_that_was_actually_sent(self):
        spec = dict(self.actions)["알림_안내_조회"]["inputs"]["parameters"]
        statuses = set(re.findall(r"NoticeStatus eq '([^']+)'", spec["$filter"]))
        schema = json.loads((ROOT / "backend" / "notice_lists_schema.json").read_text(encoding="utf-8"))
        notice_list = next(x for x in schema["lists"] if any(f["name"] == "NoticeStatus" for f in x["fields"]))
        choices = next(f for f in notice_list["fields"] if f["name"] == "NoticeStatus")["choices"]
        self.assertEqual(statuses, {"발송중", "발송종료", "중단"})
        self.assertTrue(statuses <= set(choices), statuses - set(choices))
        self.assertEqual((spec["$orderby"], spec["$top"]), ("Modified desc", 1))

    def test_it_never_reads_the_notice_code_so_a_field_suffix_on_it_cannot_matter(self):
        text = json.dumps(self.flow, ensure_ascii=False)
        for word in ("NoticeCode", "RecipientKey", "EmployeeId", "PersonalBodyHtml"):
            self.assertNotIn(word, text)

    def test_the_flow_uses_two_argument_boolean_functions_like_the_other_flows(self):
        text = json.dumps(self.flow, ensure_ascii=False)
        for name in ("and", "or"):
            for match in re.finditer(rf"(?<![A-Za-z]){name}\(", text):
                depth, count, i, quoted = 1, 1, match.end(), False
                while depth:
                    c = text[i]
                    if quoted:
                        if c == "'":
                            quoted = text[i + 1] == "'" and not (i := i + 1) is None
                    elif c == "'":
                        quoted = True
                    elif c == "(":
                        depth += 1
                    elif c == ")":
                        depth -= 1
                    elif c == "," and depth == 1:
                        count += 1
                    i += 1
                self.assertEqual(count, 2, f"{name}( 인수 {count}개: {text[match.start():match.start() + 60]}")


if __name__ == "__main__":
    unittest.main()
